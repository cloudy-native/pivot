import { CfnOutput, Duration, RemovalPolicy } from "aws-cdk-lib";
import { IpAddresses, SubnetType, Vpc } from "aws-cdk-lib/aws-ec2";
import { IFunction } from "aws-cdk-lib/aws-lambda";
import {
  AuroraPostgresEngineVersion,
  ClusterInstance,
  Credentials,
  DatabaseCluster,
  DatabaseClusterEngine,
} from "aws-cdk-lib/aws-rds";
import { InvocationType, Trigger } from "aws-cdk-lib/triggers";
import { Construct } from "constructs";
import { StageConfig } from "../config";
import { RustFunction } from "./rust-function";

export interface DatabaseProps {
  cfg: StageConfig;
  /** `bootstrap` for the ops Lambda (migrate, export, restore, reset). */
  opsCodeDir: string;
}

export const DB_NAME = "relay";

/**
 * Aurora Serverless v2 PostgreSQL at 0 ACU min (auto-pause), reached only via
 * the Data API over HTTPS: Lambdas stay out of the VPC, so no NAT, no RDS
 * Proxy, no endpoints. The VPC holds isolated subnets only (free).
 *
 * Idle cost: storage + one Secrets Manager secret. First request after a pause
 * gets DatabaseResumingException for ~15 s; the API returns 503 and the SPA
 * retries.
 *
 * Migrations run on every deploy that changes the ops Lambda (CDK Trigger),
 * and on demand via `scripts/ops.sh <stage> migrate`.
 */
export class Database extends Construct {
  readonly cluster: DatabaseCluster;
  readonly ops: RustFunction;

  constructor(scope: Construct, id: string, props: DatabaseProps) {
    super(scope, id);
    const { cfg } = props;

    const vpc = new Vpc(this, "Vpc", {
      ipAddresses: IpAddresses.cidr("10.40.0.0/16"),
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [{ name: "db", subnetType: SubnetType.PRIVATE_ISOLATED, cidrMask: 24 }],
    });

    this.cluster = new DatabaseCluster(this, "Cluster", {
      engine: DatabaseClusterEngine.auroraPostgres({ version: AuroraPostgresEngineVersion.VER_17_9 }),
      writer: ClusterInstance.serverlessV2("writer"),
      serverlessV2MinCapacity: 0,
      serverlessV2MaxCapacity: cfg.db.maxAcu,
      serverlessV2AutoPauseDuration: cfg.db.autoPause,
      enableDataApi: true,
      credentials: Credentials.fromGeneratedSecret("relay_admin"),
      defaultDatabaseName: DB_NAME,
      vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
      storageEncrypted: true,
      backup: { retention: Duration.days(cfg.db.backupDays) },
      // Pivot data is real in every stage: a stack delete or replacement
      // cannot drop the cluster (turn protection off first) and leaves a
      // final snapshot if it does.
      deletionProtection: true,
      removalPolicy: RemovalPolicy.SNAPSHOT,
      copyTagsToSnapshot: true,
    });

    this.ops = new RustFunction(this, "Ops", {
      codeDir: props.opsCodeDir,
      functionName: `pivot-${cfg.stage}-ops`,
      description: `Pivot DB ops: migrate, export, restore, reset demo data (${cfg.stage})`,
      memorySize: 512,
      timeout: Duration.minutes(10),
      logRetention: cfg.logRetention,
      retainLogs: cfg.retainData,
      environment: { RELAY_STAGE: cfg.stage, ...this.env(cfg) },
    });
    this.grant(this.ops);

    new Trigger(this, "Migrate", {
      handler: this.ops,
      invocationType: InvocationType.REQUEST_RESPONSE,
      timeout: Duration.minutes(11),
      executeAfter: [this.cluster],
    });

    new CfnOutput(this, "ClusterArn", { value: this.cluster.clusterArn });
    new CfnOutput(this, "OpsFunction", { value: this.ops.functionName });
  }

  /** Env a Data API client needs. */
  env(cfg: StageConfig): Record<string, string> {
    return {
      DB_CLUSTER_ARN: this.cluster.clusterArn,
      DB_SECRET_ARN: this.cluster.secret!.secretArn,
      DB_NAME,
      ALLOW_DEMO_RESET: String(cfg.allowDemoReset),
    };
  }

  grant(fn: IFunction): void {
    this.cluster.grantDataApiAccess(fn);
  }
}
