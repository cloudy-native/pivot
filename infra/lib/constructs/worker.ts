import { Duration } from "aws-cdk-lib";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { IQueue } from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import { AppConfig } from "../config";
import { RustFunction } from "./rust-function";

export interface WorkerProps {
  cfg: AppConfig;
  codeDir: string;
  queue: IQueue;
}

/** SQS consumer for domain events. Agent / Step Functions work comes later. */
export class Worker extends Construct {
  readonly handler: RustFunction;

  constructor(scope: Construct, id: string, props: WorkerProps) {
    super(scope, id);
    const { cfg } = props;
    this.handler = new RustFunction(this, "Handler", {
      codeDir: props.codeDir,
      description: `${cfg.product} event worker (${cfg.name})`,
      memorySize: 256,
      timeout: Duration.seconds(30),
      logRetention: cfg.logRetention,
    });
    this.handler.addEventSource(
      new SqsEventSource(props.queue, {
        batchSize: 10,
        maxBatchingWindow: Duration.seconds(1),
        reportBatchItemFailures: true,
        maxConcurrency: 5,
      }),
    );
  }
}
