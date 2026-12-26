import { CfnResource, Stack } from "aws-cdk-lib";
import { Distribution } from "aws-cdk-lib/aws-cloudfront";
import { UserPool } from "aws-cdk-lib/aws-cognito";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";
import { CfnIPSet, CfnWebACL, CfnWebACLAssociation } from "aws-cdk-lib/aws-wafv2";
import { Construct } from "constructs";
import { AppConfig } from "../config";
import { RustFunction } from "./rust-function";

/** The header CloudFront adds to API calls, holding a secret the API checks (services/api/src/edge.rs). */
export const EDGE_HEADER = "x-stephen-edge";

/**
 * Where Anthropic's services call from: claude.ai connectors and cloud sessions of every customer share these
 * addresses. https://platform.claude.com/docs/en/api/ip-addresses
 */
const ANTHROPIC = ["160.79.104.0/21", "153.61.208.0/20"];

/** Requests one IP address may make in 5 minutes. */
const LIMITS = { oauth: 100, mcp: 2000, api: 2000, claude: 10_000, codes: 20, cognito: 300 };

type Statement = CfnWebACL.StatementProperty;

// CloudFront decodes and tidies a path before it picks a behavior, so /%6dcp is /mcp here too.
const path = (searchString: string, positionalConstraint: "EXACTLY" | "STARTS_WITH"): Statement => ({
  byteMatchStatement: {
    fieldToMatch: { uriPath: {} },
    positionalConstraint,
    searchString,
    textTransformations: [
      { priority: 0, type: "URL_DECODE" },
      { priority: 1, type: "NORMALIZE_PATH" },
    ],
  },
});

/** The Cognito operation, which the browser names in a header, such as AWSCognitoIdentityProviderService.SignUp. */
const operation = (name: string): Statement => ({
  byteMatchStatement: {
    fieldToMatch: { singleHeader: { Name: "x-amz-target" } },
    positionalConstraint: "ENDS_WITH",
    searchString: `.${name.toLowerCase()}`,
    textTransformations: [{ priority: 0, type: "LOWERCASE" }],
  },
});

const any = (...statements: Statement[]): Statement => ({ orStatement: { statements } });

export interface FirewallProps {
  cfg: AppConfig;
  distribution: Distribution;
  userPool: UserPool;
}

/**
 * Limits on what one IP address can ask of a hosted (free) stack: a web ACL on CloudFront, and one on the user pool,
 * which browsers call directly. While sign-ups are closed the rules only count, so real use can be compared with the
 * limits; opening sign-ups makes them block.
 */
export class Firewall extends Construct {
  constructor(scope: Construct, id: string, props: FirewallProps) {
    super(scope, id);
    const { cfg } = props;
    if (Stack.of(this).region !== "us-east-1") {
      throw new Error("A stack on the free plan must be in us-east-1: CloudFront's firewall can't be made anywhere else");
    }

    const claude = new CfnIPSet(this, "Anthropic", {
      name: `${cfg.name}-anthropic`,
      scope: "CLOUDFRONT",
      ipAddressVersion: "IPV4",
      addresses: ANTHROPIC,
    });
    const fromClaude: Statement = { ipSetReferenceStatement: { arn: claude.attrArn } };
    const others = (s: Statement): Statement => ({
      andStatement: { statements: [s, { notStatement: { statement: fromClaude } }] },
    });
    const web = this.acl("Web", "CLOUDFRONT", cfg, [
      ["oauth", LIMITS.oauth, others(any(path("/oauth/register", "EXACTLY"), path("/oauth/token", "EXACTLY")))],
      ["mcp", LIMITS.mcp, others(path("/mcp", "EXACTLY"))],
      ["api", LIMITS.api, others(any(...["/api/", "/.well-known/", "/hooks/"].map((p) => path(p, "STARTS_WITH"))))],
      ["claude", LIMITS.claude, fromClaude],
    ]);
    props.distribution.attachWebAclId(web.attrArn);

    const accounts = this.acl("Accounts", "REGIONAL", cfg, [
      // Each of these sends an email.
      ["codes", LIMITS.codes, any(...["SignUp", "ResendConfirmationCode", "ForgotPassword"].map(operation))],
      ["cognito", LIMITS.cognito],
    ]);
    new CfnWebACLAssociation(this, "AccountsAssociation", {
      resourceArn: props.userPool.userPoolArn,
      webAclArn: accounts.attrArn,
    });
  }

  private acl(
    id: string,
    scope: "CLOUDFRONT" | "REGIONAL",
    cfg: AppConfig,
    rules: [name: string, limit: number, only?: Statement][],
  ): CfnWebACL {
    const visibilityConfig = (metricName: string) => ({
      cloudWatchMetricsEnabled: true,
      sampledRequestsEnabled: true,
      metricName,
    });
    return new CfnWebACL(this, id, {
      name: `${cfg.name}-${id.toLowerCase()}`,
      description: `${cfg.product} limits for each IP address: ${cfg.name}`,
      scope,
      defaultAction: { allow: {} },
      visibilityConfig: visibilityConfig(id.toLowerCase()),
      customResponseBodies: {
        slow: {
          contentType: "APPLICATION_JSON",
          content: JSON.stringify({
            error: "rate_limited",
            message: "Too many requests from your network. Try again in a few minutes.",
          }),
        },
      },
      rules: rules.map(([name, limit, scopeDownStatement], priority) => ({
        name,
        priority,
        statement: {
          rateBasedStatement: { aggregateKeyType: "IP", evaluationWindowSec: 300, limit, scopeDownStatement },
        },
        action:
          cfg.signUps === "open"
            ? {
                block: {
                  customResponse: {
                    responseCode: 429,
                    customResponseBodyKey: "slow",
                    responseHeaders: [{ name: "retry-after", value: "300" }],
                  },
                },
              }
            : { count: {} },
        visibilityConfig: visibilityConfig(name),
      })),
    });
  }
}

/**
 * The secret that proves a call came through CloudFront. API Gateway's own address can't have a firewall, so without
 * this anyone who learned it could go around the limits.
 */
export class EdgeSecret extends Construct {
  readonly value: string;

  constructor(scope: Construct, id: string, cfg: AppConfig) {
    super(scope, id);
    const secret = new Secret(this, "Secret", {
      description: `${cfg.product}: proves to the API that a call came through CloudFront (${cfg.name})`,
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });
    // A reference that CloudFormation fills in when it deploys: the template never holds the secret.
    this.value = secret.secretValue.unsafeUnwrap();
  }

  /** Make the API insist on the secret, once CloudFront sends it everywhere. */
  requireIn(handler: RustFunction, distribution: Distribution): void {
    handler.addEnvironment("PIVOT_EDGE_SECRET", this.value);
    (handler.node.defaultChild as CfnResource).addResourceDependency(distribution.node.defaultChild as CfnResource);
  }
}
