# Deploying KnackAgentry to AWS

## What gets created (per environment)

Region **us-west-2** (the WAF for CloudFront lives in us-east-1).

| Piece | Service | Notes |
|---|---|---|
| Web app | S3 + CloudFront | One HTTPS origin: `/*` is the React app, `/v1/*` goes to the API. WAF with managed rules and per-IP rate limits |
| API | ECS Fargate behind an ALB | ALB only accepts CloudFront traffic (origin prefix list + secret header). Runs migrations and the library seed on start |
| Worker | ECS Fargate | Outbox relay to SQS, email via SES |
| Scheduled jobs | EventBridge + Fargate | Link expiry (hourly), intake reminders, 30-day idle close, monthly partitions |
| Database | RDS PostgreSQL 18 | Encrypted (KMS), forced TLS, private subnets. dev: single-AZ t4g.micro. prod: Multi-AZ m7g.large, 35-day point-in-time recovery, deletion protection |
| Queues | SQS | mail, scan, ai, graph_sync, report_render, reminder; each with a DLQ (5 tries) and a depth alarm |
| Files | S3 (KMS, versioned) | Evidence uploads, raw scan results, reports |
| Staff sign-in | Cognito | Self sign-up off, MFA required (authenticator app), Hosted UI with PKCE |
| Secrets | Secrets Manager | DB credentials (generated), Anthropic API key (you set it) |
| Alarms | CloudWatch + SNS | API 5xx and p95 latency, DB CPU and storage, DLQ depth |

Rough dev cost: about $120–180 per month (NAT gateway, RDS, two small Fargate tasks, ALB). prod costs more: Multi-AZ, two NAT gateways, two API tasks.

## One-time setup (an AWS administrator)

1. **AWS CLI profile** for the KnackHook account (765366202361), with admin rights:
   `aws configure sso --profile knackhook` (or `aws configure --profile knackhook` with an access key), region `us-west-2`.
2. **CDK bootstrap** both regions:
   ```bash
   cd infra
   npx cdk bootstrap aws://765366202361/us-west-2 aws://765366202361/us-east-1 --profile knackhook
   ```
3. **GitHub deploy role** (OIDC, no stored keys):
   ```bash
   npx cdk deploy KnackAgentry-GitHubOidc --profile knackhook
   ```
   If the account already has a GitHub OIDC provider, add `-c githubOidcProviderArn=arn:aws:iam::765366202361:oidc-provider/token.actions.githubusercontent.com`.
   Copy the `DeployRoleArn` output.
4. **GitHub settings** (repo KnackHook/KnackAgentry):
   - Secret `AWS_DEPLOY_ROLE_ARN` = the role ARN.
   - Environments `dev`, `staging`, `prod`; add required reviewers to `staging` and `prod`.
   - Variable `DEPLOY_ENABLED` = `true` (the deploy job is skipped until this is set).
   - Variables (optional): `SES_FROM` (for example `assist@knackhook.com`), `ALARM_EMAIL`, `AI_LIVE` (`true` once the Anthropic key is set).
5. **SES**: verify the sending domain (knackhook.com) in SES us-west-2 and request production access. Until then email only reaches verified addresses.
6. **First deploy**: merge to `main`, or run the Deploy workflow with `dev`. Or from a laptop:
   ```bash
   npm ci && npm run build -w @kh/web
   cd infra && npx cdk deploy --all -c env=dev --profile knackhook
   ```
   The `AppUrl` output is the app.
7. **Staff users**: create each person in the Cognito user pool (console: Users, Create user, email as username). They set up MFA at first sign-in. Their email must also exist in `staff_users`. dev and staging seed the sample staff; in prod, add people with the add-staff task:
   ```bash
   aws ecs run-task --cluster <ClusterName> --launch-type FARGATE --task-definition <ApiTask> \
     --network-configuration ... --overrides '{"containerOverrides":[{"name":"api","command":["node","dist/add-staff.mjs","madhu@knackhook.com","Madhu","admin","--all-clients"]}]}'
   ```
8. **Claude**: put the Anthropic API key in the secret named by the `AnthropicSecretName` output, then set the GitHub variable `AI_LIVE=true` and redeploy. Until then the AI runs in stub mode (deterministic text, no API calls). Confirm zero data retention with Anthropic in writing before live client data is sent (spec 7.3).

## Pipeline

- **CI** (every pull request and push to main): install, typecheck, migrate and seed a Postgres 18 service, run tests (rules engine, AI validator, stage gates, client isolation across every endpoint), build all apps, `cdk synth`.
- **Deploy** (after CI passes on main, to dev; manual for staging and prod with approval): build web, assume the deploy role via OIDC, `cdk deploy --all` (builds the API and worker images and pushes them to the CDK asset repository), then smoke-test `/health` through CloudFront. ECS circuit breakers roll back a failed API or worker release.

## Operations

- **Logs**: CloudWatch log groups `api`, `worker`, `job-*` (structured JSON with request ID; no personal data).
- **Database restore test** (quarterly, spec 8.6): restore the RDS instance to a point in time as a new instance, point a staging API at it, check Home loads, then delete the copy.
- **Rotate the Anthropic key**: update the secret, then force a new API deployment.
- **Custom domain** (for example `agentry.knackhook.com`): add an ACM certificate in us-east-1 and the domain to `infra/lib/config.ts`, then add the new callback URL to the Cognito client.
