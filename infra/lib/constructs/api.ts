import { CfnOutput } from "aws-cdk-lib";
import { CfnStage, HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpJwtAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { IUserPool, IUserPoolClient } from "aws-cdk-lib/aws-cognito";
import { IEventBus } from "aws-cdk-lib/aws-events";
import { Construct } from "constructs";
import { AppConfig } from "../config";
import { Database } from "./database";
import { RustFunction } from "./rust-function";

export interface ApiProps {
  cfg: AppConfig;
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
      description: `${cfg.product} API (${cfg.name})`,
      memorySize: cfg.apiMemoryMb,
      timeout: cfg.apiTimeout,
      logRetention: cfg.logRetention,
      reservedConcurrentExecutions: cfg.apiConcurrency,
      environment: {
        PIVOT_PLAN: cfg.plan,
        EVENT_BUS_NAME: props.bus.eventBusName,
        ...props.db.env(),
      },
    });
    props.bus.grantPutEventsTo(this.handler);
    props.db.grant(this.handler);

    this.integration = new HttpLambdaIntegration("LambdaIntegration", this.handler);
    this.httpApi = new HttpApi(this, "HttpApi", {
      apiName: cfg.name,
      description: `${cfg.product} API (${cfg.name})`,
      // No CORS: the SPA calls the API same-origin, through CloudFront or the dev server's proxy.
    });
    this.httpApi.addRoutes({
      path: "/api/health",
      methods: [HttpMethod.GET],
      integration: this.integration,
    });
    // MCP (Streamable HTTP) for agents: no JWT authorizer here, because agents
    // send a Pivot token, personal or from OAuth sign-in, that the Lambda checks itself.
    this.httpApi.addRoutes({
      path: "/mcp",
      methods: [HttpMethod.GET, HttpMethod.POST, HttpMethod.DELETE],
      integration: this.integration,
    });
    // OAuth for MCP clients: discovery, client registration and tokens. The
    // consent page is the web app's, and its calls go through /api.
    this.httpApi.addRoutes({
      path: "/.well-known/{proxy+}",
      methods: [HttpMethod.GET],
      integration: this.integration,
    });
    for (const path of ["/oauth/register", "/oauth/token"]) {
      this.httpApi.addRoutes({ path, methods: [HttpMethod.POST], integration: this.integration });
    }
    // GitHub's webhooks: the Lambda checks their signature.
    this.httpApi.addRoutes({ path: "/hooks/{proxy+}", methods: [HttpMethod.POST], integration: this.integration });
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
