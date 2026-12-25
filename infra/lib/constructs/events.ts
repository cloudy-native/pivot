import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { EventBus, Match, Rule } from "aws-cdk-lib/aws-events";
import { SqsQueue } from "aws-cdk-lib/aws-events-targets";
import { Queue, QueueEncryption } from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import { AppConfig } from "../config";

/**
 * Domain event backbone: a custom EventBridge bus, and an SQS work queue (with
 * DLQ) that receives every event the app publishes. Both are pay-per-use.
 */
export class Events extends Construct {
  readonly bus: EventBus;
  readonly workQueue: Queue;
  readonly deadLetterQueue: Queue;

  constructor(scope: Construct, id: string, cfg: AppConfig) {
    super(scope, id);
    const removalPolicy = RemovalPolicy.DESTROY; // queues hold transient data only

    this.bus = new EventBus(this, "Bus", { eventBusName: cfg.name });

    this.deadLetterQueue = new Queue(this, "WorkDlq", {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: Duration.days(14),
      removalPolicy,
    });
    this.workQueue = new Queue(this, "WorkQueue", {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      // >= 6x the worker timeout, per AWS guidance for Lambda event sources.
      visibilityTimeout: Duration.minutes(3),
      deadLetterQueue: { queue: this.deadLetterQueue, maxReceiveCount: 5 },
      removalPolicy,
    });

    new Rule(this, "AppEventsToWork", {
      eventBus: this.bus,
      description: `Route all ${cfg.product} domain events to the work queue`,
      eventPattern: { source: Match.prefix("pivot.") },
      targets: [new SqsQueue(this.workQueue, { deadLetterQueue: this.deadLetterQueue })],
    });
  }
}
