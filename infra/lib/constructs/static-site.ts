import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { ICertificate } from "aws-cdk-lib/aws-certificatemanager";
import {
  CachePolicy,
  Distribution,
  Function as CfFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  PriceClass,
  ResponseHeadersPolicy,
  S3OriginAccessControl,
  ViewerProtocolPolicy,
} from "aws-cdk-lib/aws-cloudfront";
import { S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { BucketDeployment, CacheControl, Source } from "aws-cdk-lib/aws-s3-deployment";
import { Construct } from "constructs";
import path from "node:path";

export interface StaticSiteProps {
  /** Built static site, e.g. website/dist. Hashed assets live in `<assetsDir>/`. */
  siteDir: string;
  /** Folder of content-hashed files, cached for a year. Astro: `_astro`. */
  assetsDir?: string;
  /** `oldName` redirects to `name`. The certificate covers both, and must be in us-east-1. */
  domain: { name: string; oldName: string; certificate: ICertificate };
}

/** The old address answers with the same page at the new one, query and all. */
const redirect = (from: string, to: string) => `
  if (req.headers.host && req.headers.host.value === '${from}') {
    var q = Object.keys(req.querystring).map(function (k) {
      var v = req.querystring[k];
      return (v.multiValue || [v]).map(function (x) { return x.value ? k + '=' + x.value : k; }).join('&');
    }).join('&');
    return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: 'https://${to}' + req.uri + (q ? '?' + q : '') } } };
  }`;

export const redirectOnly = (from: string, to: string) => `function handler(event) {
  var req = event.request;${redirect(from, to)}
  return req;
}`;

// Directory URLs: "/about/" and "/about" both serve "/about/index.html".
export const redirectAndIndex = (from: string, to: string) => `function handler(event) {
  var req = event.request;${redirect(from, to)}
  var uri = req.uri;
  if (uri.endsWith('/')) { req.uri = uri + 'index.html'; }
  else if (uri.lastIndexOf('.') < uri.lastIndexOf('/')) { req.uri = uri + '/index.html'; }
  return req;
}`;

/**
 * A static website (no API) on private S3 behind CloudFront (OAC).
 * Hashed assets: `public, max-age=31536000, immutable`. HTML and the rest:
 * browsers revalidate every time, CloudFront keeps them until the next upload
 * invalidates `/*`. Missing paths get `/404.html` with a 404 status.
 */
export class StaticSite extends Construct {
  readonly bucket: Bucket;
  readonly distribution: Distribution;

  constructor(scope: Construct, id: string, props: StaticSiteProps) {
    super(scope, id);
    const { siteDir, domain, assetsDir = "_astro" } = props;

    this.bucket = new Bucket(this, "Bucket", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      // Nothing here that a rebuild from the repo doesn't bring back.
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // OACs and response headers policies are account-global: named after the site, one per account.
    const prefix = domain.name.replaceAll(".", "-");
    const oac = new S3OriginAccessControl(this, "Oac", { originAccessControlName: prefix });
    const origin = S3BucketOrigin.withOriginAccessControl(this.bucket, { originAccessControl: oac });

    const headers = new ResponseHeadersPolicy(this, "Headers", {
      responseHeadersPolicyName: `${prefix}-headers`,
      comment: `Security headers for ${domain.name}`,
      securityHeadersBehavior: {
        // Script files from the site only, plus the speculation-rules hint used for hover prerender.
        contentSecurityPolicy: {
          contentSecurityPolicy:
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
            "script-src 'self' 'inline-speculation-rules'; base-uri 'self'; form-action 'self'; " +
            "frame-ancestors 'none'; object-src 'none'",
          override: true,
        },
        // Not for subdomains: the site is at the top of its domain, which has other things under it.
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: false, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
      },
    });

    const rewrite = new CfFunction(this, "IndexRewrite", {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(redirectAndIndex(domain.oldName, domain.name)),
    });
    const moved = new CfFunction(this, "Moved", {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(redirectOnly(domain.oldName, domain.name)),
    });

    this.distribution = new Distribution(this, "Cdn", {
      comment: `Stephen website (${domain.name})`,
      defaultRootObject: "index.html",
      priceClass: PriceClass.PRICE_CLASS_100,
      httpVersion: HttpVersion.HTTP2_AND_3,
      domainNames: [domain.name, domain.oldName],
      certificate: domain.certificate,
      defaultBehavior: {
        origin,
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        compress: true,
        responseHeadersPolicy: headers,
        functionAssociations: [{ function: rewrite, eventType: FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        // Agent Skills index and files: readable by browser-based agents too.
        "/.well-known/*": {
          origin,
          viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: CachePolicy.CACHING_OPTIMIZED,
          compress: true,
          responseHeadersPolicy: ResponseHeadersPolicy.CORS_ALLOW_ALL_ORIGINS_AND_SECURITY_HEADERS,
          functionAssociations: [{ function: moved, eventType: FunctionEventType.VIEWER_REQUEST }],
        },
      },
      // Without s3:ListBucket, S3 answers a missing key with 403.
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 404,
        responsePagePath: "/404.html",
        ttl: Duration.minutes(5),
      })),
    });

    // Hashed assets first, never pruned: pages still cached in a browser may reference older ones.
    const assets = new BucketDeployment(this, "UploadAssets", {
      sources: [Source.asset(path.join(siteDir, assetsDir))],
      destinationBucket: this.bucket,
      destinationKeyPrefix: `${assetsDir}/`,
      prune: false,
      cacheControl: [CacheControl.fromString("public, max-age=31536000, immutable")],
      memoryLimit: 256,
    });

    // Then pages and the rest, pruned (assets excluded from pruning), with a full invalidation.
    const pages = new BucketDeployment(this, "UploadPages", {
      sources: [Source.asset(siteDir, { exclude: [`${assetsDir}/*`] })],
      destinationBucket: this.bucket,
      exclude: [`${assetsDir}/*`],
      cacheControl: [CacheControl.fromString("public, max-age=0, s-maxage=31536000, must-revalidate")],
      distribution: this.distribution,
      distributionPaths: ["/*"],
      memoryLimit: 256,
    });
    pages.node.addDependency(assets);
  }
}
