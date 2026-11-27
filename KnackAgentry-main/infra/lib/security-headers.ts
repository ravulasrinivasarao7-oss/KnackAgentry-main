import { Duration } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import { Construct } from 'constructs';

export function createSecurityHeadersPolicy(scope: Construct, id: string, region: string, environment: 'dev' | 'staging' | 'prod') {
  const cognito = `https://*.auth.${region}.amazoncognito.com`;
  // React style props require inline styles; inline script execution remains disallowed.
  const contentSecurityPolicy = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    `connect-src 'self' ${cognito}`,
    `form-action 'self' ${cognito}`,
    'upgrade-insecure-requests',
  ].join('; ');

  const securityHeadersBehavior = {
    contentSecurityPolicy: { contentSecurityPolicy, override: true },
    contentTypeOptions: { override: true },
    frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
    referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
    ...(environment === 'prod' ? {
      strictTransportSecurity: {
        accessControlMaxAge: Duration.days(365),
        includeSubdomains: true,
        preload: false,
        override: true,
      },
    } : {}),
  };

  return new cloudfront.ResponseHeadersPolicy(scope, id, {
    securityHeadersBehavior,
  });
}
