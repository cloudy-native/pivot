import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { WebSocketApi, WebSocketStage } from "aws-cdk-lib/aws-apigatewayv2";
import { WebSocketLambdaIntegration, WebSocketMockIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { AttributeType, BillingMode, Table } from "aws-cdk-lib/aws-dynamodb";
import { Construct } from "constructs";
import { AppConfig } from "../config";
import { RustFunction } from "./rust-function";

export interface LiveProps {
  cfg: AppConfig;
  codeDir: string;
}

/**
 * Live updates (services/live): open tabs hold a WebSocket and hear "something
 * changed" after each write. Tickets, connections and versions are in DynamoDB,
 * so an open tab never wakes Aurora. All of it bills per use: about a cent a
 * month for one person, nothing while no tab is open.
 */
export class Live extends Construct {
  private readonly table: Table;
  private readonly stage: WebSocketStage;
  /** Where tabs open the WebSocket, for the app's Content-Security-Policy. */
  readonly origin: string;

  constructor(scope: Construct, id: string, props: LiveProps) {
    super(scope, id);
    const { cfg } = props;

    this.table = new Table(this, "Table", {
      partitionKey: { name: "pk", type: AttributeType.STRING },
      sortKey: { name: "sk", type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "expires",
      removalPolicy: RemovalPolicy.DESTROY, // transient data only
    });

    const handler = new RustFunction(this, "Connect", {
      codeDir: props.codeDir,
      description: `${cfg.product} live updates: lets a browser connect (${cfg.name})`,
      memorySize: 128,
      timeout: Duration.seconds(5),
      logRetention: cfg.logRetention,
      environment: { LIVE_TABLE: this.table.tableName },
    });
    this.table.grantReadWriteData(handler);

    const api = new WebSocketApi(this, "Api", {
      apiName: `${cfg.name}-live`,
      description: `${cfg.product} live updates (${cfg.name})`,
      connectRouteOptions: { integration: new WebSocketLambdaIntegration("ConnectIntegration", handler) },
      // Tabs only ever send keep-alives; answering them must not cost a Lambda call.
      defaultRouteOptions: {
        integration: new WebSocketMockIntegration("KeepAlive", {
          requestTemplates: { "200": '{"statusCode":200}' },
          templateSelectionExpression: "200",
        }),
      },
    });
    this.origin = `wss://${api.apiId}.execute-api.${Stack.of(this).region}.amazonaws.com`;
    this.stage = new WebSocketStage(this, "Stage", {
      webSocketApi: api,
      stageName: "live",
      autoDeploy: true,
      throttle: { rateLimit: cfg.apiThrottle.rateLimit, burstLimit: cfg.apiThrottle.burstLimit },
    });
  }

  /** Let a function announce changes. */
  connect(fn: RustFunction): void {
    fn.addEnvironment("LIVE_TABLE", this.table.tableName);
    fn.addEnvironment("LIVE_URL", this.stage.url);
    this.table.grantReadWriteData(fn);
    this.stage.grantManagementApiAccess(fn);
  }
}
