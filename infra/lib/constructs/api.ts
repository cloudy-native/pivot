import { CfnOutput } from "aws-cdk-lib";
import { CfnStage, CorsHttpMethod, HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpJwtAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { IUserPool, IUserPoolClient } from "aws-cdk-lib/aws-cognito";
import { IEventBus } from "aws-cdk-lib/aws-events";
import { Construct } from "constructs";
import { StageConfig } from "../config";
import { Database } from "./database";
import { RustFunction } from "./rust-function";

export interface ApiProps {
  cfg: StageConfig;
  codeDir: string;
  bus: IEventBus;
  db: Database;
}

/**
 * One HTTP API to one Rust Lambda (modular monolith); routing happens in the
 * app. `GET /api/health` is public; everything else under `/api` needs a
 * Cognito ID token (see `protect`, called once the user pool exists).
 */
export class Api extends Construct {
  readonly httpApi: HttpApi;
  readonly handler: RustFunction;
  private readonly integration: HttpLambdaIntegration;

  constructor(scope: Construct, id: string, props: ApiProps) {
    super(scope, id);
    const { cfg } = props;

    this.handler = new RustFunction(this, "Handler", {
      codeDir: props.codeDir,
      description: `Pivot API (${cfg.stage})`,
      memorySize: cfg.apiMemoryMb,
      timeout: cfg.apiTimeout,
      logRetention: cfg.logRetention,
      retainLogs: cfg.retainData,
      environment: {
        RELAY_STAGE: cfg.stage,
        EVENT_BUS_NAME: props.bus.eventBusName,
        ...props.db.env(cfg),
      },
    });
    props.bus.grantPutEventsTo(this.handler);
    props.db.grant(this.handler);

    this.integration = new HttpLambdaIntegration("LambdaIntegration", this.handler);
    this.httpApi = new HttpApi(this, "HttpApi", {
      apiName: `pivot-${cfg.stage}`,
      description: `Pivot API (${cfg.stage})`,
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
    this.httpApi.addRoutes({
      path: "/api/health",
      methods: [HttpMethod.GET],
      integration: this.integration,
    });
    // MCP (Streamable HTTP) for agents: no JWT authorizer here, because agents
    // send a Pivot personal access token that the Lambda checks itself.
    this.httpApi.addRoutes({
      path: "/mcp",
      methods: [HttpMethod.GET, HttpMethod.POST, HttpMethod.DELETE],
      integration: this.integration,
    });
    const stage = this.httpApi.defaultStage!.node.defaultChild as CfnStage;
    stage.defaultRouteSettings = {
      throttlingRateLimit: cfg.apiThrottle.rateLimit,
      throttlingBurstLimit: cfg.apiThrottle.burstLimit,
    };

    new CfnOutput(this, "ApiUrl", { value: this.httpApi.apiEndpoint });
  }

  /** Route the rest of `/api` through a Cognito JWT authorizer (ID tokens). */
  protect(userPool: IUserPool, client: IUserPoolClient): void {
    const authorizer = new HttpJwtAuthorizer(
      "Cognito",
      `https://cognito-idp.${userPool.stack.region}.amazonaws.com/${userPool.userPoolId}`,
      { jwtAudience: [client.userPoolClientId] },
    );
    this.httpApi.addRoutes({
      path: "/api/{proxy+}",
      methods: [HttpMethod.GET, HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE],
      integration: this.integration,
      authorizer,
    });
  }
}
