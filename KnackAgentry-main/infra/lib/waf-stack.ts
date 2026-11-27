import { Stack, StackProps } from 'aws-cdk-lib';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';

/** CloudFront WAF must live in us-east-1 (spec 8.4: WAF on CloudFront; rate limits per IP). */
export class WafStack extends Stack {
  public readonly webAclArn: string;

  constructor(scope: Construct, id: string, props: StackProps & { envName: string }) {
    super(scope, id, props);
    const managed = (name: string, priority: number) => ({
      name, priority, overrideAction: { none: {} },
      statement: { managedRuleGroupStatement: { vendorName: 'AWS', name } },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: name, sampledRequestsEnabled: true },
    });
    const acl = new wafv2.CfnWebACL(this, 'WebAcl', {
      name: `knackagentry-${props.envName}`,
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: `knackagentry-${props.envName}`, sampledRequestsEnabled: true },
      rules: [
        managed('AWSManagedRulesCommonRuleSet', 1),
        managed('AWSManagedRulesKnownBadInputsRuleSet', 2),
        managed('AWSManagedRulesAmazonIpReputationList', 3),
        {
          // Client links: rate limit per IP on /p/ and /v1/portal/
          name: 'PortalRateLimit', priority: 10, action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 300, aggregateKeyType: 'IP',
              scopeDownStatement: {
                byteMatchStatement: { fieldToMatch: { uriPath: {} }, positionalConstraint: 'STARTS_WITH', searchString: '/v1/portal/', textTransformations: [{ priority: 0, type: 'NONE' }] },
              },
            },
          },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'PortalRateLimit', sampledRequestsEnabled: true },
        },
        {
          name: 'GlobalRateLimit', priority: 11, action: { block: {} },
          statement: { rateBasedStatement: { limit: 3000, aggregateKeyType: 'IP' } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'GlobalRateLimit', sampledRequestsEnabled: true },
        },
      ],
    });
    this.webAclArn = acl.attrArn;
  }
}
