import { CfnOutput, CfnParameter, Stack, StackProps, Tags } from "aws-cdk-lib";
import { Certificate, CertificateValidation } from "aws-cdk-lib/aws-certificatemanager";
import { AaaaRecord, ARecord, HostedZone, RecordTarget } from "aws-cdk-lib/aws-route53";
import { CloudFrontTarget } from "aws-cdk-lib/aws-route53-targets";
import { Construct } from "constructs";
import { StaticSite } from "./constructs/static-site";

export interface SiteStackProps extends StackProps {
  /** Built website (website/dist). */
  siteDir: string;
  /** Address of the site, such as pivot.example.org. Its zone must be on Route 53. */
  domainName: string;
}

/**
 * The public website: home page, docs and skills at its own address, apart
 * from the app (no API, no data, no stages). Must be in us-east-1, where
 * CloudFront looks for certificates. Idle cost: S3 storage only.
 */
export class SiteStack extends Stack {
  constructor(scope: Construct, id: string, props: SiteStackProps) {
    super(scope, id, props);
    const { domainName, siteDir } = props;

    // A parameter, not a lookup, so synth needs no AWS credentials (CI). scripts/website.sh finds it.
    const zoneId = new CfnParameter(this, "HostedZoneId", {
      type: "AWS::Route53::HostedZone::Id",
      description: `Public Route 53 zone that holds ${domainName}`,
    });
    // Records use full names (trailing dot), so the zone's own name is never used.
    const zone = HostedZone.fromHostedZoneAttributes(this, "Zone", { hostedZoneId: zoneId.valueAsString, zoneName: domainName });
    const certificate = new Certificate(this, "Cert", { domainName, validation: CertificateValidation.fromDns(zone) });

    const site = new StaticSite(this, "Site", { siteDir, domain: { name: domainName, certificate } });
    const target = RecordTarget.fromAlias(new CloudFrontTarget(site.distribution));
    new ARecord(this, "A", { zone, recordName: `${domainName}.`, target });
    new AaaaRecord(this, "Aaaa", { zone, recordName: `${domainName}.`, target });

    new CfnOutput(this, "Url", { value: `https://${domainName}` });
    Tags.of(this).add("app", "pivot");
    Tags.of(this).add("component", "website");
  }
}
