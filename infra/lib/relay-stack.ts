import { CfnOutput, Stack, StackProps, Tags } from "aws-cdk-lib";
import { Construct } from "constructs";
import { StageConfig } from "./config";
import { Api } from "./constructs/api";
import { Auth } from "./constructs/auth";
import { Events } from "./constructs/events";
import { Web } from "./constructs/web";
import { Worker } from "./constructs/worker";

export interface RelayStackProps extends StackProps {
  cfg: StageConfig;
  apiCodeDir: string;
  workerCodeDir: string;
  siteDir: string;
}

/**
 * Everything serverless for one stage, in one stack (no cross-stack exports to
 * get stuck on). Every resource here bills per request: idle cost is ~$0.
 * Cognito (Essentials plan) is free up to 10k MAU. Aurora lands separately.
 */
export class RelayStack extends Stack {
  readonly events: Events;
  readonly api: Api;
  readonly worker: Worker;
  readonly web: Web;
  readonly auth: Auth;

  constructor(scope: Construct, id: string, props: RelayStackProps) {
    super(scope, id, props);
    const { cfg } = props;
    Tags.of(this).add("app", "relay");
    Tags.of(this).add("stage", cfg.stage);

    this.events = new Events(this, "Events", cfg);
    this.api = new Api(this, "Api", { cfg, codeDir: props.apiCodeDir, bus: this.events.bus });
    this.worker = new Worker(this, "Worker", {
      cfg,
      codeDir: props.workerCodeDir,
      queue: this.events.workQueue,
    });
    this.web = new Web(this, "Web", { cfg, httpApi: this.api.httpApi });
    this.auth = new Auth(this, "Auth", {
      cfg,
      webDomain: this.web.distribution.distributionDomainName,
    });
    this.web.deploySite(props.siteDir, {
      region: this.region,
      userPoolId: this.auth.userPool.userPoolId,
      userPoolClientId: this.auth.client.userPoolClientId,
    });

    new CfnOutput(this, "EventBusName", { value: this.events.bus.eventBusName });
  }
}
