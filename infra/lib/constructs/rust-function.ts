import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { Architecture, Code, Function, LoggingFormat, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";

export interface RustFunctionProps {
  /** Directory holding the `bootstrap` binary built by `cargo lambda build --arm64`. */
  codeDir: string;
  memorySize: number;
  timeout: Duration;
  logRetention: RetentionDays;
  environment?: Record<string, string>;
  description: string;
  functionName?: string;
  reservedConcurrentExecutions?: number;
}

/** Rust on arm64 / provided.al2023: ~tens of ms cold start, zero idle cost. */
export class RustFunction extends Function {
  constructor(scope: Construct, id: string, props: RustFunctionProps) {
    const logGroup = new LogGroup(scope, `${id}Logs`, {
      retention: props.logRetention,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    super(scope, id, {
      runtime: Runtime.PROVIDED_AL2023,
      architecture: Architecture.ARM_64,
      handler: "bootstrap",
      code: Code.fromAsset(props.codeDir),
      memorySize: props.memorySize,
      timeout: props.timeout,
      description: props.description,
      functionName: props.functionName,
      reservedConcurrentExecutions: props.reservedConcurrentExecutions,
      loggingFormat: LoggingFormat.JSON,
      logGroup,
      environment: { RUST_LOG: "info", ...props.environment },
    });
  }
}
