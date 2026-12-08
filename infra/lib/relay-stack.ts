import { CfnOutput, Stack, StackProps, Tags, Validations } from "aws-cdk-lib";
import { Construct } from "constructs";
import { StageConfig } from "./config";
import { Api } from "./constructs/api";
import { Auth } from "./constructs/auth";
import { Database } from "./constructs/database";
import { Events } from "./constructs/events";
import { Web } from "./constructs/web";
import { Worker } from "./constructs/worker";

export interface RelayStackProps extends StackProps {
  cfg: StageConfig;
  apiCodeDir: string;
  workerCodeDir: string;
  opsCodeDir: string;
  siteDir: string;
}

/**
 * Everything serverless for one stage, in one stack (no cross-stack exports to
 * get stuck on). Every resource here bills per request: idle cost is ~$0.
 * Cognito (Essentials plan) is free up to 10k MAU. Aurora Serverless v2
 * pauses at 0 ACU: idle cost is storage plus one secret.
 */
export class RelayStack extends Stack {
  readonly events: Events;
  readonly api: Api;
  readonly worker: Worker;
  readonly web: Web;
  readonly auth: Auth;
  readonly db: Database;

  /**
   * Fixed AZ names instead of a context lookup, so synth needs no AWS
   * credentials (CI). Every region has "a" and "b".
   */
  override get availabilityZones(): string[] {
    return [`${this.region}a`, `${this.region}b`];
  }

  constructor(scope: Construct, id: string, props: RelayStackProps) {
    super(scope, id, props);
    const { cfg } = props;
    Tags.of(this).add("app", "relay");
    Tags.of(this).add("stage", cfg.stage);
    // Outside us-east-1 the validator flags the fixed AZs above, which would
    // fail `synth --strict`; they are deliberate.
    Validations.of(this).acknowledge({
      id: "CloudFormation-Validate::W3010",
      reason: "AZs a/b are fixed so synth needs no AWS credentials",
    });

    this.events = new Events(this, "Events", cfg);
    this.db = new Database(this, "Db", { cfg, opsCodeDir: props.opsCodeDir });
    this.api = new Api(this, "Api", { cfg, codeDir: props.apiCodeDir, bus: this.events.bus, db: this.db });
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
    this.api.protect(this.auth.userPool, this.auth.client);
    this.web.deploySite(props.siteDir, {
      stage: cfg.stage,
      data: "api",
      region: this.region,
      userPoolId: this.auth.userPool.userPoolId,
      userPoolClientId: this.auth.client.userPoolClientId,
    });

    new CfnOutput(this, "EventBusName", { value: this.events.bus.eventBusName });
  }
}
