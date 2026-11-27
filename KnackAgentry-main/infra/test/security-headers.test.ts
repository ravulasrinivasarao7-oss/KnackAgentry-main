import assert from 'node:assert/strict';
import test from 'node:test';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { createSecurityHeadersPolicy } from '../lib/security-headers';

test('production CloudFront policy includes required headers, HSTS, and app resources', () => {
  const stack = new Stack(new App(), 'HeadersTest');
  createSecurityHeadersPolicy(stack, 'Headers', 'us-west-2', 'prod');
  const template = Template.fromStack(stack).toJSON();
  const policy = Object.values(template.Resources).find(
    (resource: any) => resource.Type === 'AWS::CloudFront::ResponseHeadersPolicy',
  ) as any;
  assert.ok(policy);
  const headers = policy.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig;
  assert.equal(headers.StrictTransportSecurity.AccessControlMaxAgeSec, 31536000);
  assert.equal(headers.StrictTransportSecurity.IncludeSubdomains, true);
  assert.equal(headers.ContentTypeOptions.Override, true);
  assert.equal(headers.FrameOptions.FrameOption, 'DENY');
  assert.equal(headers.ReferrerPolicy.ReferrerPolicy, 'strict-origin-when-cross-origin');
  const csp = headers.ContentSecurityPolicy.ContentSecurityPolicy as string;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /https:\/\/\*\.auth\.us-west-2\.amazoncognito\.com/);
  assert.match(csp, /fonts\.googleapis\.com/);
  assert.doesNotMatch(csp, /unsafe-eval/);
});

test('development and staging CloudFront policies omit HSTS', () => {
  for (const environment of ['dev', 'staging'] as const) {
    const stack = new Stack(new App(), `Headers-${environment}`);
    createSecurityHeadersPolicy(stack, 'Headers', 'us-west-2', environment);
    const template = Template.fromStack(stack).toJSON();
    const policy = Object.values(template.Resources).find(
      (resource: any) => resource.Type === 'AWS::CloudFront::ResponseHeadersPolicy',
    ) as any;
    const headers = policy.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig;
    assert.equal(headers.StrictTransportSecurity, undefined);
    assert.equal(headers.ContentTypeOptions.Override, true);
    assert.equal(headers.FrameOptions.FrameOption, 'DENY');
  }
});
