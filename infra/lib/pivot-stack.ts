import { CfnOutput, CfnParameter, Fn, Stack, StackProps, Tags } from "aws-cdk-lib";
import { Certificate } from "aws-cdk-lib/aws-certificatemanager";
import { AaaaRecord, ARecord, HostedZone, RecordTarget } from "aws-cdk-lib/aws-route53";
import { CloudFrontTarget } from "aws-cdk-lib/aws-route53-targets";
import { Construct } from "constructs";
import { AppConfig } from "./config";
import { Api } from "./constructs/api";
import { Auth } from "./constructs/auth";
import { Backups } from "./constructs/backups";
import { Database } from "./constructs/database";
import { Events } from "./constructs/events";
import { EdgeSecret, Firewall } from "./constructs/firewall";
import { Importer } from "./constructs/importer";
import { Live } from "./constructs/live";
import { Web } from "./constructs/web";
import { Worker } from "./constructs/worker";

export interface PivotStackProps extends StackProps {
  cfg: AppConfig;
  apiCodeDir: string;
  workerCodeDir: string;
  opsCodeDir: string;
  importerCodeDir: string;
  liveCodeDir: string;
  siteDir: string;
  /**
   * The app's own address, such as pivot.example.com; without it the app
   * answers on its CloudFront address. Its zone must be on Route 53.
   */
  domainName?: string;
}

/**
 * Everything serverless, in one stack (no cross-stack exports to
 * get stuck on). Every resource here bills per request: idle cost is ~$0.
 * Cognito (Essentials plan) is free up to 10k MAU. Aurora Serverless v2
 * pauses at 0 ACU: idle cost is storage plus one secret.
 */
export class PivotStack extends Stack {
  readonly events: Events;
  readonly api: Api;
  readonly worker: Worker;
  readonly web: Web;
  readonly auth: Auth;
  readonly db: Database;
  readonly backups: Backups;
  readonly importer: Importer;
  readonly live: Live;

  /**
   * First two AZs resolved by CloudFormation (Fn::GetAZs) at deploy time, not
   * a context lookup, so synth needs no AWS credentials (CI) and no AZ name is
   * hardcoded (cfn-lint W3010). GetAZs lists AZs in name order, so this picks
   * the same "a" and "b" zones the subnets were created in.
   */
  override get availabilityZones(): string[] {
    return [Fn.select(0, Fn.getAzs()), Fn.select(1, Fn.getAzs())];
  }

  constructor(scope: Construct, id: string, props: PivotStackProps) {
    super(scope, id, props);
    const { cfg, domainName } = props;
    Tags.of(this).add("app", cfg.product.toLowerCase());

    this.events = new Events(this, "Events", cfg);
    this.db = new Database(this, "Db", { cfg, opsCodeDir: props.opsCodeDir });
    this.backups = new Backups(this, "Backups", { cfg, db: this.db });
    this.api = new Api(this, "Api", { cfg, codeDir: props.apiCodeDir, bus: this.events.bus, db: this.db });
    this.importer = new Importer(this, "Importer", { cfg, codeDir: props.importerCodeDir, db: this.db });
    for (const [k, v] of Object.entries(this.importer.env())) this.api.handler.addEnvironment(k, v);
    this.importer.grant(this.api.handler);
    this.live = new Live(this, "Live", { cfg, codeDir: props.liveCodeDir });
    this.live.connect(this.api.handler);
    this.live.connect(this.importer.handler);
    // New code never meets an old schema.
    this.db.migrate.executeBefore(this.api.handler, this.importer.handler);
    this.worker = new Worker(this, "Worker", {
      cfg,
      codeDir: props.workerCodeDir,
      queue: this.events.workQueue,
    });
    // Parameters, not lookups, so synth needs no AWS credentials (CI). scripts/app.sh finds both.
    const domain = domainName
      ? {
          name: domainName,
          certificate: Certificate.fromCertificateArn(
            this,
            "Cert",
            new CfnParameter(this, "CertificateArn", {
              description: `Certificate for ${domainName}, in us-east-1`,
            }).valueAsString,
          ),
        }
      : undefined;
    const edge = cfg.plan === "free" ? new EdgeSecret(this, "Edge", cfg) : undefined;
    this.web = new Web(this, "Web", {
      cfg,
      httpApi: this.api.httpApi,
      domain,
      liveOrigin: this.live.origin,
      edgeSecret: edge?.value,
    });
    edge?.requireIn(this.api.handler, this.web.distribution);
    // OAuth metadata names the app's own address, which the API can't see behind CloudFront.
    this.api.handler.addEnvironment("PIVOT_URL", `https://${this.web.host}`);
    if (domainName) {
      const zoneId = new CfnParameter(this, "HostedZoneId", {
        type: "AWS::Route53::HostedZone::Id",
        description: `Public Route 53 zone that holds ${domainName}`,
      });
      // Records use full names (trailing dot), so the zone's own name is never used.
      const zone = HostedZone.fromHostedZoneAttributes(this, "Zone", { hostedZoneId: zoneId.valueAsString, zoneName: domainName });
      const target = RecordTarget.fromAlias(new CloudFrontTarget(this.web.distribution));
      new ARecord(this, "A", { zone, recordName: `${domainName}.`, target });
      new AaaaRecord(this, "Aaaa", { zone, recordName: `${domainName}.`, target });
    }
    this.auth = new Auth(this, "Auth", {
      cfg,
      webDomain: this.web.host,
    });
    if (cfg.plan === "free") {
      new Firewall(this, "Firewall", { cfg, distribution: this.web.distribution, userPool: this.auth.userPool });
    }
    this.api.protect(this.auth.userPool, this.auth.client);
    this.web.deploySite(props.siteDir, {
      data: "api",
      region: this.region,
      userPoolId: this.auth.userPool.userPoolId,
      userPoolClientId: this.auth.client.userPoolClientId,
      signUps: cfg.signUps,
    });

    new CfnOutput(this, "EventBusName", { value: this.events.bus.eventBusName });
  }
}
