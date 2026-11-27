#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { AppStack } from '../lib/app-stack';
import { WafStack } from '../lib/waf-stack';
import { GitHubOidcStack } from '../lib/bootstrap-stack';
import { ENVS, type EnvName } from '../lib/config';

/**
 * Usage:
 *   npx cdk deploy KnackAgentry-GitHubOidc                 (once per account, admin)
 *   npx cdk deploy --all -c env=dev                       (pipeline does this)
 * Account comes from -c account=... or CDK_DEFAULT_ACCOUNT (the credentials in use).
 */
const app = new App();
const envName = (app.node.tryGetContext('env') ?? 'dev') as EnvName;
const cfg = { ...ENVS[envName] };
if (!cfg) throw new Error(`Unknown env ${envName}`);
cfg.account = app.node.tryGetContext('account') ?? process.env.CDK_DEFAULT_ACCOUNT;
cfg.sesFrom = app.node.tryGetContext('sesFrom') ?? cfg.sesFrom;
cfg.alarmEmail = app.node.tryGetContext('alarmEmail') ?? cfg.alarmEmail;
cfg.recordsHolidaysJson = app.node.tryGetContext('recordsHolidaysJson') ?? cfg.recordsHolidaysJson;

const tags = { app: 'knackagentry', env: cfg.name };

new GitHubOidcStack(app, 'KnackAgentry-GitHubOidc', {
  env: { account: cfg.account, region: cfg.region },
  existingProviderArn: app.node.tryGetContext('githubOidcProviderArn'),
  tags,
});

const waf = new WafStack(app, `KnackAgentry-${cfg.name}-Waf`, {
  env: { account: cfg.account, region: 'us-east-1' },
  crossRegionReferences: true,
  envName: cfg.name,
  tags,
});

const stack = new AppStack(app, `KnackAgentry-${cfg.name}`, {
  env: { account: cfg.account, region: cfg.region },
  crossRegionReferences: true,
  cfg,
  webAclArn: waf.webAclArn,
  tags,
});
stack.addStackDependency(waf);
