import { Stack, StackProps, CfnOutput, Duration } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { GITHUB_REPO } from './config';

/**
 * One-time, per AWS account, deployed by an administrator:
 *   npx cdk deploy KnackAgentry-GitHubOidc --profile knackhook
 * Creates the GitHub OIDC provider and the role GitHub Actions assumes. No long-lived keys in GitHub.
 * The role can only assume the CDK bootstrap roles (which perform the deploy), so its own rights stay small.
 */
export class GitHubOidcStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps & { existingProviderArn?: string }) {
    super(scope, id, props);

    const provider = props.existingProviderArn
      ? iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, 'GitHub', props.existingProviderArn)
      : new iam.OpenIdConnectProvider(this, 'GitHub', {
          url: 'https://token.actions.githubusercontent.com',
          clientIds: ['sts.amazonaws.com'],
        });

    const role = new iam.Role(this, 'DeployRole', {
      roleName: 'knackagentry-github-deploy',
      maxSessionDuration: Duration.hours(2),
      assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
        StringLike: {
          // main branch and the protected GitHub environments only
          'token.actions.githubusercontent.com:sub': [
            `repo:${GITHUB_REPO}:ref:refs/heads/main`,
            `repo:${GITHUB_REPO}:environment:dev`,
            `repo:${GITHUB_REPO}:environment:staging`,
            `repo:${GITHUB_REPO}:environment:prod`,
          ],
        },
      }),
    });
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['sts:AssumeRole'],
      resources: [`arn:aws:iam::${this.account}:role/cdk-*`],
    }));
    role.addToPolicy(new iam.PolicyStatement({
      // Read stack outputs and run one-off ECS tasks (migrations, smoke checks)
      actions: ['cloudformation:DescribeStacks', 'ecs:RunTask', 'ecs:DescribeTasks', 'iam:PassRole', 'cloudfront:CreateInvalidation'],
      resources: ['*'],
    }));

    new CfnOutput(this, 'DeployRoleArn', { value: role.roleArn, description: 'Set as GitHub secret AWS_DEPLOY_ROLE_ARN' });
  }
}
