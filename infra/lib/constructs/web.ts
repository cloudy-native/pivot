import { CfnOutput, RemovalPolicy, Stack } from "aws-cdk-lib";
import { HttpApi } from "aws-cdk-lib/aws-apigatewayv2";
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CfFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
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
import { StageConfig } from "../config";

export interface WebProps {
  cfg: StageConfig;
  httpApi: HttpApi;
}

// Paths without a file extension are client-side routes: serve index.html.
const SPA_REWRITE = `function handler(event) {
  var req = event.request;
  if (req.uri.indexOf('.') === -1) { req.uri = '/index.html'; }
  return req;
}`;

/**
 * SolidJS SPA on private S3 behind CloudFront (OAC). `/api/*` is proxied to the
 * HTTP API so the browser talks to one origin: no CORS, one cert later.
 */
export class Web extends Construct {
  readonly bucket: Bucket;
  readonly distribution: Distribution;

  constructor(scope: Construct, id: string, props: WebProps) {
    super(scope, id);
    const { cfg } = props;

    this.bucket = new Bucket(this, "Site", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: cfg.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !cfg.retainData,
    });

    const spaRewrite = new CfFunction(this, "SpaRewrite", {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(SPA_REWRITE),
    });

    const apiDomain = `${props.httpApi.apiId}.execute-api.${props.httpApi.stack.region}.amazonaws.com`;

    // OACs are global (account-wide) and CDK's default name ignores the region,
    // so the same stack in a second region collides. Name it per stage+region.
    const oac = new S3OriginAccessControl(this, "Oac", {
      originAccessControlName: `pivot-${cfg.stage}-${Stack.of(this).region}-site`,
    });

    const apiOrigin = new HttpOrigin(apiDomain);
    const siteOrigin = S3BucketOrigin.withOriginAccessControl(this.bucket, { originAccessControl: oac });
    this.distribution = new Distribution(this, "Cdn", {
      comment: `Pivot web (${cfg.stage})`,
      defaultRootObject: "index.html",
      priceClass: PriceClass.PRICE_CLASS_100,
      httpVersion: HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: siteOrigin,
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [
          { function: spaRewrite, eventType: FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        ...Object.fromEntries(
          // /mcp: agents reach Pivot's MCP server at the same origin as the app.
          ["/api/*", "/mcp"].map((path) => [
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
        // Agent Skills index and files (web/skillsPlugin.ts): public, and readable by browser-based agents.
        "/.well-known/*": {
          origin: siteOrigin,
          viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: ResponseHeadersPolicy.CORS_ALLOW_ALL_ORIGINS_AND_SECURITY_HEADERS,
        },
      },
    });

    new CfnOutput(this, "WebUrl", { value: `https://${this.distribution.distributionDomainName}` });
  }

  /**
   * Upload the built SPA (e.g. web/dist) plus `/config.json`, the runtime
   * config (Cognito ids) the SPA reads at startup, so one build fits any stage.
   */
  deploySite(siteDir: string, runtimeConfig: Record<string, string>): void {
    new BucketDeployment(this, "Deploy", {
      sources: [Source.asset(siteDir), Source.jsonData("config.json", runtimeConfig)],
      destinationBucket: this.bucket,
      distribution: this.distribution,
      // A skill cached from an older deploy would fail the digest check in a fresh index.
      distributionPaths: ["/index.html", "/config.json", "/.well-known/*"],
      cacheControl: [],
      memoryLimit: 256,
    });
  }
}
