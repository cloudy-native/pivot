import { CfnOutput, CfnParameter, Duration, Stack, StackProps, Tags } from "aws-cdk-lib";
import { Certificate, CertificateValidation } from "aws-cdk-lib/aws-certificatemanager";
import { PolicyStatement, Role, WebIdentityPrincipal } from "aws-cdk-lib/aws-iam";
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
  /** The GitHub Actions job that may replace the site's files: the `sub` of its token. */
  deploySubject: string;
}

/**
 * The public website: home page, docs and skills at its own address, apart
 * from the app (no API, no data, no stages). Must be in us-east-1, where
 * CloudFront looks for certificates. Idle cost: S3 storage only.
 */
export class SiteStack extends Stack {
  constructor(scope: Construct, id: string, props: SiteStackProps) {
    super(scope, id, props);
    const { domainName, oldDomainName, siteDir, deploySubject } = props;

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

    // For .github/workflows/website.yml: GitHub vouches for the job, so no AWS key is stored there. The role can replace
    // the files and nothing else, neither this stack nor the app's. scripts/website.sh makes the provider.
    const provider = `arn:${this.partition}:iam::${this.account}:oidc-provider/token.actions.githubusercontent.com`;
    const role = new Role(this, "DeployRole", {
      description: "GitHub Actions: put the website's files in place",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(provider, {
        StringEquals: {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": deploySubject,
        },
      }),
    });
    const allow = (actions: string[], resource: string) =>
      role.addToPolicy(new PolicyStatement({ actions, resources: [resource] }));
    allow(["s3:ListBucket"], site.bucket.bucketArn);
    allow(["s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"], site.bucket.arnForObjects("*"));
    allow(["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"], site.distribution.distributionArn);
    allow(["cloudformation:DescribeStacks"], this.stackId);

    new CfnOutput(this, "Url", { value: `https://${domainName}` });
    // Read by scripts/website-upload.sh and scripts/website-ci.sh.
    new CfnOutput(this, "Bucket", { value: site.bucket.bucketName });
    new CfnOutput(this, "Distribution", { value: site.distribution.distributionId });
    new CfnOutput(this, "DeployRoleArn", { key: "DeployRole", value: role.roleArn });
    Tags.of(this).add("app", "pivot");
    Tags.of(this).add("component", "website");
  }
}
