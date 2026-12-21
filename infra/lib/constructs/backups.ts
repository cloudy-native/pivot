import { CfnOutput, Duration, RemovalPolicy } from "aws-cdk-lib";
import { Rule, RuleTargetInput, Schedule } from "aws-cdk-lib/aws-events";
import { LambdaFunction } from "aws-cdk-lib/aws-events-targets";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { Construct } from "constructs";
import { StageConfig } from "../config";
import { Database } from "./database";

export interface BackupsProps {
  cfg: StageConfig;
  db: Database;
}

/**
 * Nightly logical backup: the ops Lambda writes every table as one JSON
 * document to `exports/YYYY/MM/DD/` in a versioned bucket that outlives the
 * stack (RETAIN in every stage). Restore with `scripts/ops.sh <stage> restore
 * <key or local file>`. This sits beside Aurora's own 35-day snapshots and
 * point-in-time restore: it survives a lost cluster and is readable without
 * AWS.
 *
 * Cost: S3 storage for a few small files, plus one Aurora resume per night
 * (compute until auto-pause).
 */
export class Backups extends Construct {
  readonly bucket: Bucket;

  constructor(scope: Construct, id: string, props: BackupsProps) {
    super(scope, id);
    const { cfg, db } = props;

    this.bucket = new Bucket(this, "Bucket", {
      versioned: true,
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          expiration: Duration.days(cfg.exports.keepDays),
          noncurrentVersionExpiration: Duration.days(cfg.exports.noncurrentDays),
          abortIncompleteMultipartUploadAfter: Duration.days(1),
        },
      ],
    });

    this.bucket.grantReadWrite(db.ops);
    db.ops.addEnvironment("BACKUP_BUCKET", this.bucket.bucketName);

    // 19:00 UTC: the small hours in Asia, evening in Europe, afternoon in the US.
    new Rule(this, "Nightly", {
      description: `Pivot ${cfg.stage}: nightly JSON export of all data`,
      schedule: Schedule.cron({ minute: "0", hour: "19" }),
      targets: [
        new LambdaFunction(db.ops, {
          event: RuleTargetInput.fromObject({ action: "export" }),
          retryAttempts: 2,
          maxEventAge: Duration.hours(2),
        }),
      ],
    });

    new CfnOutput(this, "BackupBucketName", { value: this.bucket.bucketName });
  }
}
