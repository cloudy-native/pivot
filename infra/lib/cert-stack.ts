import { CfnOutput, CfnParameter, Stack, StackProps, Tags } from "aws-cdk-lib";
import { Certificate, CertificateValidation } from "aws-cdk-lib/aws-certificatemanager";
import { HostedZone } from "aws-cdk-lib/aws-route53";
import { Construct } from "constructs";

export interface CertStackProps extends StackProps {
  /** Address of the app, such as pivot.example.com. Its zone must be on Route 53. */
  domainName: string;
}

/**
 * The certificate for the app's own domain. Apart from the app because
 * CloudFront only takes certificates from us-east-1, and the app can live in
 * any region. scripts/app.sh deploys it first and hands its ARN to the app.
 */
export class CertStack extends Stack {
  constructor(scope: Construct, id: string, props: CertStackProps) {
    super(scope, id, props);
    const { domainName } = props;
    const zoneId = new CfnParameter(this, "HostedZoneId", {
      type: "AWS::Route53::HostedZone::Id",
      description: `Public Route 53 zone that holds ${domainName}`,
    });
    const zone = HostedZone.fromHostedZoneAttributes(this, "Zone", { hostedZoneId: zoneId.valueAsString, zoneName: domainName });
    const cert = new Certificate(this, "Cert", { domainName, validation: CertificateValidation.fromDns(zone) });
    new CfnOutput(this, "CertificateArn", { value: cert.certificateArn });
    Tags.of(this).add("app", id.split("-")[0].toLowerCase());
  }
}
