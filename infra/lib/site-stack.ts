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
  /** Its earlier address: every page there redirects to the same page at `domainName`. In a zone of its own. */
  oldDomainName: string;
}

/**
 * The public website: home page, docs and skills at its own address, apart
 * from the app (no API, no data, no stages). Must be in us-east-1, where
 * CloudFront looks for certificates. Idle cost: S3 storage only.
 */
export class SiteStack extends Stack {
  constructor(scope: Construct, id: string, props: SiteStackProps) {
    super(scope, id, props);
    const { domainName, oldDomainName, siteDir } = props;

    // Parameters, not lookups, so synth needs no AWS credentials (CI). scripts/website.sh finds them.
    // Records use full names (trailing dot), so the zone's own name is never used.
    const zoneOf = (id: string, param: string, name: string) =>
      HostedZone.fromHostedZoneAttributes(this, id, {
        hostedZoneId: new CfnParameter(this, param, {
          type: "AWS::Route53::HostedZone::Id",
          description: `Public Route 53 zone that holds ${name}`,
        }).valueAsString,
        zoneName: name,
      });
    // The old address keeps the ids it had when it was the only one. With new ids, CloudFormation would try to create
    // its records again while they still exist, and fail.
    const oldZone = zoneOf("Zone", "HostedZoneId", oldDomainName);
    const zone = zoneOf("SiteZone", "SiteHostedZoneId", domainName);
    const certificate = new Certificate(this, "Cert", {
      domainName,
      subjectAlternativeNames: [oldDomainName],
      validation: CertificateValidation.fromDnsMultiZone({ [domainName]: zone, [oldDomainName]: oldZone }),
    });

    const site = new StaticSite(this, "Site", { siteDir, domain: { name: domainName, oldName: oldDomainName, certificate } });
    const target = RecordTarget.fromAlias(new CloudFrontTarget(site.distribution));
    new ARecord(this, "A", { zone: oldZone, recordName: `${oldDomainName}.`, target });
    new AaaaRecord(this, "Aaaa", { zone: oldZone, recordName: `${oldDomainName}.`, target });
    new ARecord(this, "SiteA", { zone, recordName: `${domainName}.`, target });
    new AaaaRecord(this, "SiteAaaa", { zone, recordName: `${domainName}.`, target });

    new CfnOutput(this, "Url", { value: `https://${domainName}` });
    Tags.of(this).add("app", "pivot");
    Tags.of(this).add("component", "website");
  }
}
