import { CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { HttpApi } from "aws-cdk-lib/aws-apigatewayv2";
import { ICertificate } from "aws-cdk-lib/aws-certificatemanager";
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CfFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  OriginRequestPolicy,
  PriceClass,
  ResponseHeadersPolicy,
  S3OriginAccessControl,
  ViewerProtocolPolicy,
} from "aws-cdk-lib/aws-cloudfront";
import { HttpOrigin, S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { BucketDeployment, Source } from "aws-cdk-lib/aws-s3-deployment";
import { Construct } from "constructs";
import { AppConfig } from "../config";
import { EDGE_HEADER } from "./firewall";

export interface WebProps {
  cfg: AppConfig;
  httpApi: HttpApi;
  /** The app's own address. The certificate must be in us-east-1. */
  domain?: { name: string; certificate: ICertificate };
  /** The live-updates WebSocket (`wss://…`), which the app may connect to. */
  liveOrigin: string;
  /** Sent with every call to the API, which refuses calls without it. Only a hosted stack has one. */
  edgeSecret?: string;
}

/**
 * What the app's pages may load and talk to. Text from agents is rendered from elements alone
 * (web/src/app/Markdown.tsx); this is the second line if that ever slips: no inline or foreign script, no
 * plugins, no framing, and connections only to this origin, Cognito and the live WebSocket. Forms may also go to
 * GitHub: Settings posts the one that makes a workspace's app (web/src/app/postForm.ts). Styles allow inline
 * because Solid's templates set style attributes.
 */
export function contentSecurityPolicy(region: string, liveOrigin: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' https://cognito-idp.${region}.amazonaws.com ${liveOrigin}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self' https://github.com",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

// Paths without a file extension are client-side routes: serve index.html.
const SPA_REWRITE = `function handler(event) {
  var req = event.request;
  if (req.uri.indexOf('.') === -1) { req.uri = '/index.html'; }
  return req;
}`;

/**
 * SolidJS SPA on private S3 behind CloudFront (OAC). `/api/*` is proxied to the
 * HTTP API so the browser talks to one origin: no CORS, one certificate.
 */
export class Web extends Construct {
  readonly bucket: Bucket;
  readonly distribution: Distribution;
  /** Host people open: the own domain, else CloudFront's. */
  readonly host: string;

  constructor(scope: Construct, id: string, props: WebProps) {
    super(scope, id);
    const { cfg, domain } = props;

    this.bucket = new Bucket(this, "Site", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const spaRewrite = new CfFunction(this, "SpaRewrite", {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(SPA_REWRITE),
    });

    const apiDomain = `${props.httpApi.apiId}.execute-api.${props.httpApi.stack.region}.amazonaws.com`;

    // OACs are global (account-wide) and CDK's default name ignores the region,
    // so the same stack in a second region collides. Name it per stack+region.
    const oac = new S3OriginAccessControl(this, "Oac", {
      originAccessControlName: `${cfg.name}-${Stack.of(this).region}-site`,
    });

    const region = props.httpApi.stack.region;
    const headers = new ResponseHeadersPolicy(this, "Headers", {
      responseHeadersPolicyName: `${cfg.name}-${region}-web`,
      comment: `${cfg.product} web headers (${cfg.name})`,
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: contentSecurityPolicy(region, props.liveOrigin), override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        xssProtection: { protection: true, modeBlock: true, override: true },
      },
    });

    const apiOrigin = new HttpOrigin(apiDomain, {
      ...(props.edgeSecret && { customHeaders: { [EDGE_HEADER]: props.edgeSecret } }),
    });
    const siteOrigin = S3BucketOrigin.withOriginAccessControl(this.bucket, { originAccessControl: oac });
    this.distribution = new Distribution(this, "Cdn", {
      comment: `${cfg.product} web (${cfg.name})`,
      defaultRootObject: "index.html",
      priceClass: PriceClass.PRICE_CLASS_100,
      httpVersion: HttpVersion.HTTP2_AND_3,
      ...(domain && { domainNames: [domain.name], certificate: domain.certificate }),
      defaultBehavior: {
        origin: siteOrigin,
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        functionAssociations: [
          { function: spaRewrite, eventType: FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        ...Object.fromEntries(
          // /mcp: agents reach Pivot's MCP server at the same origin as the app.
          // Then OAuth for it; /oauth/authorize itself is a page of the app. /hooks: GitHub's webhooks.
          ["/api/*", "/mcp", "/.well-known/*", "/oauth/register", "/oauth/token", "/hooks/*"].map((path) => [
            path,
            {
              origin: apiOrigin,
              viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
              allowedMethods: AllowedMethods.ALLOW_ALL,
              cachePolicy: CachePolicy.CACHING_DISABLED,
              originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
            },
          ]),
        ),
      },
    });

    this.host = domain?.name ?? this.distribution.distributionDomainName;
    new CfnOutput(this, "WebUrl", { value: `https://${this.host}` });
  }

  /**
   * Upload the built SPA (e.g. web/dist) plus `/config.json`, the runtime
   * config (Cognito ids) the SPA reads at startup, so one build fits any stack.
   */
  deploySite(siteDir: string, runtimeConfig: Record<string, string>): void {
    new BucketDeployment(this, "Deploy", {
      sources: [Source.asset(siteDir), Source.jsonData("config.json", runtimeConfig)],
      destinationBucket: this.bucket,
      distribution: this.distribution,
      distributionPaths: ["/index.html", "/config.json", "/sw.js", "/theme.js", "/manifest.json", "/favicon.svg", "/*.png"],
      cacheControl: [],
      memoryLimit: 256,
    });
  }
}
