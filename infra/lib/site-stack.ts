import { Stack, StackProps, Tags } from "aws-cdk-lib";
import { Construct } from "constructs";
import { StageConfig } from "./config";
import { StaticSite } from "./constructs/static-site";

export interface SiteStackProps extends StackProps {
  cfg: StageConfig;
  /** Built marketing site (website/dist). */
  siteDir: string;
  domain?: { names: string[]; certificateArn: string };
}

/**
 * The marketing website, separate from the app stack: it ships on its own,
 * has no API or data, and can take the apex domain while the app moves to a
 * subdomain. Idle cost: S3 storage only.
 */
export class SiteStack extends Stack {
  readonly site: StaticSite;

  constructor(scope: Construct, id: string, props: SiteStackProps) {
    super(scope, id, props);
    this.site = new StaticSite(this, "Site", { cfg: props.cfg, siteDir: props.siteDir, domain: props.domain });
    Tags.of(this).add("app", "relay");
    Tags.of(this).add("stage", props.cfg.stage);
    Tags.of(this).add("component", "website");
  }
}
