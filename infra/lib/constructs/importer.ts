import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { IFunction } from "aws-cdk-lib/aws-lambda";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";
import { Queue, QueueEncryption } from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import { StageConfig } from "../config";
import { Database } from "./database";
import { RustFunction } from "./rust-function";

export interface ImporterProps {
  cfg: StageConfig;
  codeDir: string;
  db: Database;
}

/**
 * Jira import, read-only against Jira. The API starts a job and puts it on
 * the import queue; this Lambda runs it in steps (one message each, re-queued
 * until done, delayed on Jira rate limits). Jira API tokens are sealed with
 * AES-256-GCM under a key derived from the SealKey secret, so the database
 * only holds ciphertext. Idle cost: one secret (~$0.40/month); the queue and
 * Lambda bill per use.
 */
export class Importer extends Construct {
  readonly handler: RustFunction;
  readonly queue: Queue;
  readonly sealKey: Secret;

  constructor(scope: Construct, id: string, props: ImporterProps) {
    super(scope, id);
    const { cfg } = props;
    const timeout = Duration.minutes(5);

    this.sealKey = new Secret(this, "SealKey", {
      description: `Pivot ${cfg.stage}: key material for sealing Jira API tokens`,
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy: cfg.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });

    const dlq = new Queue(this, "ImportDlq", {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: Duration.days(14),
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.queue = new Queue(this, "ImportQueue", {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      // 6x the Lambda timeout, per AWS guidance for event sources.
      visibilityTimeout: Duration.minutes(30),
      deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.handler = new RustFunction(this, "Handler", {
      codeDir: props.codeDir,
      description: `Pivot Jira importer, read-only against Jira (${cfg.stage})`,
      memorySize: 512,
      timeout,
      logRetention: cfg.logRetention,
      retainLogs: cfg.retainData,
      environment: { RELAY_STAGE: cfg.stage, ...props.db.env(cfg), ...this.env() },
    });
    props.db.grant(this.handler);
    this.grant(this.handler);
    this.handler.addEventSource(
      new SqsEventSource(this.queue, {
        batchSize: 1,
        reportBatchItemFailures: true,
        // Two jobs at a time is plenty and keeps Jira rate limits friendly.
        maxConcurrency: 2,
      }),
    );
  }

  env(): Record<string, string> {
    return { IMPORT_QUEUE_URL: this.queue.queueUrl, JIRA_SEAL_SECRET_ARN: this.sealKey.secretArn };
  }

  /** Start jobs (send to the queue) and seal or open tokens. */
  grant(fn: IFunction): void {
    this.queue.grantSendMessages(fn);
    this.sealKey.grantRead(fn);
  }
}
