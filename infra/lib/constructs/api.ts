import { CfnOutput } from "aws-cdk-lib";
import { CfnStage, CorsHttpMethod, HttpApi } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { IEventBus } from "aws-cdk-lib/aws-events";
import { Construct } from "constructs";
import { StageConfig } from "../config";
import { RustFunction } from "./rust-function";

export interface ApiProps {
  cfg: StageConfig;
  codeDir: string;
  bus: IEventBus;
}

/**
 * One HTTP API with a single `$default` route to one Rust Lambda (modular
 * monolith). Routing happens in the app. Cognito JWT authorizer attaches here
 * later (DIN-353/354): see `httpApi`.
 */
export class Api extends Construct {
  readonly httpApi: HttpApi;
  readonly handler: RustFunction;

  constructor(scope: Construct, id: string, props: ApiProps) {
    super(scope, id);
    const { cfg } = props;

    this.handler = new RustFunction(this, "Handler", {
      codeDir: props.codeDir,
      description: `Relay API (${cfg.stage})`,
      memorySize: cfg.apiMemoryMb,
      timeout: cfg.apiTimeout,
      logRetention: cfg.logRetention,
      retainLogs: cfg.retainData,
      environment: {
        RELAY_STAGE: cfg.stage,
        EVENT_BUS_NAME: props.bus.eventBusName,
      },
    });
    props.bus.grantPutEventsTo(this.handler);

    this.httpApi = new HttpApi(this, "HttpApi", {
      apiName: `relay-${cfg.stage}`,
      description: `Relay API (${cfg.stage})`,
      defaultIntegration: new HttpLambdaIntegration("LambdaIntegration", this.handler),
      // The SPA calls the API same-origin through CloudFront; CORS is only
      // for local dev servers.
      corsPreflight:
        cfg.stage === "dev"
          ? {
              allowOrigins: ["http://localhost:5173"],
              allowMethods: [CorsHttpMethod.ANY],
              allowHeaders: ["authorization", "content-type"],
            }
          : undefined,
    });
    const stage = this.httpApi.defaultStage!.node.defaultChild as CfnStage;
    stage.defaultRouteSettings = {
      throttlingRateLimit: cfg.apiThrottle.rateLimit,
      throttlingBurstLimit: cfg.apiThrottle.burstLimit,
    };

    new CfnOutput(this, "ApiUrl", { value: this.httpApi.apiEndpoint });
  }
}
