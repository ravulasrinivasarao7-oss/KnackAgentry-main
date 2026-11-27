import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecsPatterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as appscaling from 'aws-cdk-lib/aws-applicationautoscaling';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import type { EnvConfig } from './config';
import { createSecurityHeadersPolicy } from './security-headers';

const ROOT = path.join(__dirname, '..', '..');

/**
 * KnackAgentry for one environment (spec 9): VPC, RDS PostgreSQL, ECS Fargate API + worker,
 * SQS with DLQs, S3 + CloudFront (web and /v1 API on one origin), Cognito with MFA, scheduled jobs, alarms.
 */
export class AppStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps & { cfg: EnvConfig; webAclArn?: string }) {
    super(scope, id, props);
    const { cfg } = props;
    const isProd = cfg.name === 'prod';
    const removal = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    // ── Network ──
    const vpc = new ec2.Vpc(this, 'Vpc', {
      availabilityZones: [`${cfg.region}a`, `${cfg.region}b`],
      natGateways: cfg.natGateways,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 22 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    vpc.addGatewayEndpoint('S3', { service: ec2.GatewayVpcEndpointAwsService.S3 });

    const key = new kms.Key(this, 'DataKey', { enableKeyRotation: true, alias: `alias/knackagentry-${cfg.name}`, removalPolicy: removal });

    // ── Data: PostgreSQL on RDS (Multi-AZ + PITR in prod) ──
    const dbSg = new ec2.SecurityGroup(this, 'DbSg', { vpc, description: 'PostgreSQL', allowAllOutbound: false });
    const db = new rds.DatabaseInstance(this, 'Db', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_18 }),
      instanceType: new ec2.InstanceType(cfg.dbInstance),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [dbSg],
      credentials: rds.Credentials.fromGeneratedSecret('knack_admin', { secretName: `knackagentry/${cfg.name}/db` }),
      databaseName: 'knackagentry',
      multiAz: cfg.dbMultiAz,
      allocatedStorage: 20,
      maxAllocatedStorage: 200,
      storageEncrypted: true,
      storageEncryptionKey: key,
      backupRetention: Duration.days(cfg.dbBackupDays),
      deletionProtection: cfg.deletionProtection,
      removalPolicy: isProd ? RemovalPolicy.SNAPSHOT : RemovalPolicy.DESTROY,
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_MONTH,
      parameters: { 'rds.force_ssl': '1', log_min_duration_statement: '500' },
      autoMinorVersionUpgrade: true,
    });

    // ── Files (evidence uploads, scan raw results, reports) ──
    const files = new s3.Bucket(this, 'Files', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: key,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: removal,
      autoDeleteObjects: !isProd,
    });

    // ── Secrets ──
    const anthropic = new secrets.Secret(this, 'AnthropicKey', {
      secretName: `knackagentry/${cfg.name}/anthropic-api-key`,
      description: 'Anthropic API key. Put the key in this secret, then set context aiLive=true and redeploy.',
    });
    const originVerify = new secrets.Secret(this, 'OriginVerify', {
      secretName: `knackagentry/${cfg.name}/origin-verify`,
      generateSecretString: { excludePunctuation: true, passwordLength: 40 },
    });

    // ── Queues: one per job type, each with a DLQ; max 5 tries (spec 8.3) ──
    const alarmTopic = new sns.Topic(this, 'Alarms', { displayName: `KnackAgentry ${cfg.name} alarms` });
    if (cfg.alarmEmail) alarmTopic.addSubscription(new subs.EmailSubscription(cfg.alarmEmail));
    const queues: Record<string, sqs.Queue> = {};
    for (const name of ['mail', 'scan', 'ai', 'graph_sync', 'report_render', 'reminder']) {
      const dlq = new sqs.Queue(this, `${name}-dlq`, { retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true });
      queues[name] = new sqs.Queue(this, `${name}-queue`, {
        visibilityTimeout: Duration.minutes(5),
        deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
        encryption: sqs.QueueEncryption.SQS_MANAGED,
        enforceSSL: true,
      });
      new cw.Alarm(this, `${name}-dlq-depth`, {
        alarmDescription: `DLQ ${name} has messages`,
        metric: dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
        threshold: 1, evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cwActions.SnsAction(alarmTopic));
    }

    // ── Web bucket + CloudFront (one origin for web and API so portal cookies are first-party) ──
    const web = new s3.Bucket(this, 'Web', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true,
    });

    // ── API load balancer: only CloudFront (with the secret origin header) gets through ──
    const albSg = new ec2.SecurityGroup(this, 'AlbSg', { vpc, description: 'API ALB' });
    albSg.addIngressRule(ec2.Peer.prefixList(this.cloudFrontPrefixList()), ec2.Port.tcp(80), 'CloudFront origin-facing');
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', { vpc, internetFacing: true, securityGroup: albSg, dropInvalidHeaderFields: true });
    const listener = alb.addListener('Http', {
      port: 80, open: false,
      defaultAction: elbv2.ListenerAction.fixedResponse(403, { contentType: 'text/plain', messageBody: 'Forbidden' }),
    });

    const spaRewrite = new cloudfront.Function(this, 'SpaRewrite', {
      code: cloudfront.FunctionCode.fromInline(
        `function handler(event){var r=event.request;if(r.uri.indexOf('.')===-1){r.uri='/index.html';}return r;}`,
      ),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
    });
    const apiOrigin = new origins.HttpOrigin(alb.loadBalancerDnsName, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
      customHeaders: { 'X-Origin-Verify': originVerify.secretValue.unsafeUnwrap() },
      readTimeout: Duration.seconds(60),
    });
    const securityHeaders = createSecurityHeadersPolicy(this, 'SecurityHeaders', cfg.region, cfg.name);
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: apiOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: securityHeaders,
    };
    const dist = new cloudfront.Distribution(this, 'Cdn', {
      comment: `KnackAgentry ${cfg.name}`,
      defaultRootObject: 'index.html',
      webAclId: props.webAclArn,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(web),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
        functionAssociations: [{ function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: { '/v1/*': apiBehavior, '/health': apiBehavior },
    });
    const appUrl = `https://${dist.distributionDomainName}`;

    // ── Cognito: staff sign-in with MFA required (spec 9, 12) ──
    const pool = new cognito.UserPool(this, 'Staff', {
      userPoolName: `knackagentry-${cfg.name}-staff`,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { otp: true, sms: false },
      passwordPolicy: { minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: removal,
    });
    const domainPrefix = `knackagentry-${cfg.name}-${this.account}`;
    pool.addDomain('Domain', { cognitoDomain: { domainPrefix } });
    const client = pool.addClient('Web', {
      generateSecret: false,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`${appUrl}/auth/callback`, ...(isProd ? [] : ['http://localhost:5173/auth/callback'])],
        logoutUrls: [`${appUrl}/`, ...(isProd ? [] : ['http://localhost:5173/'])],
      },
      idTokenValidity: Duration.hours(8),
      preventUserExistenceErrors: true,
    });

    // ── ECS: API, worker, scheduled jobs ──
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc, containerInsightsV2: ecs.ContainerInsights.ENABLED });
    const assetExclude = ['**/node_modules', 'node_modules', 'infra/cdk.out', 'cdk.out', '.git', 'docs', 'apps/web/dist', '**/.env'];
    const apiImage = ecs.ContainerImage.fromAsset(ROOT, { file: 'Dockerfile', target: 'api', exclude: assetExclude });
    const workerImage = ecs.ContainerImage.fromAsset(ROOT, { file: 'Dockerfile', target: 'worker', exclude: assetExclude });

    const aiLive = this.node.tryGetContext('aiLive') === 'true' || this.node.tryGetContext('aiLive') === true;
    const queueEnv = Object.fromEntries(Object.entries(queues).map(([k, q]) => [`QUEUE_${k === 'graph_sync' ? 'GRAPH' : k === 'report_render' ? 'REPORT' : k.toUpperCase()}_URL`, q.queueUrl]));
    const commonEnv: Record<string, string> = {
      NODE_ENV: 'production',
      APP_ENV: cfg.name,
      DB_SECRET_ARN: db.secret!.secretArn,
      FILES_BUCKET: files.bucketName,
      ...queueEnv,
      ...(cfg.recordsHolidaysJson ? { RECORDS_HOLIDAYS_JSON: cfg.recordsHolidaysJson } : {}),
      ...(cfg.supportEmail ? { KH_CONTACT_EMAIL: cfg.supportEmail } : {}),
      ...(cfg.supportEmailVerified ? { KH_CONTACT_EMAIL_VERIFIED: 'true' } : {}),
      ...(cfg.supportPhone ? { KH_CONTACT_PHONE: cfg.supportPhone } : {}),
      ...(cfg.supportPhoneVerified ? { KH_CONTACT_PHONE_VERIFIED: 'true' } : {}),
    };

    const apiSg = new ec2.SecurityGroup(this, 'ApiSg', { vpc, description: 'API tasks' });
    const workerSg = new ec2.SecurityGroup(this, 'WorkerSg', { vpc, description: 'Worker tasks' });
    dbSg.addIngressRule(apiSg, ec2.Port.tcp(5432), 'API');
    dbSg.addIngressRule(workerSg, ec2.Port.tcp(5432), 'Worker');

    const apiTask = new ecs.FargateTaskDefinition(this, 'ApiTask', { cpu: cfg.apiCpu, memoryLimitMiB: cfg.apiMemory, runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX } });
    apiTask.addContainer('api', {
      image: apiImage,
      portMappings: [{ containerPort: 3000 }],
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'api', logRetention: logs.RetentionDays.THREE_MONTHS }),
      environment: {
        ...commonEnv,
        PORT: '3000',
        AUTH_MODE: 'cognito',
        COGNITO_USER_POOL_ID: pool.userPoolId,
        COGNITO_CLIENT_ID: client.userPoolClientId,
        WEB_ORIGIN: appUrl,
        PUBLIC_BASE_URL: appUrl,
        AI_MODE: aiLive ? 'live' : 'stub',
        ANTHROPIC_SECRET_ARN: aiLive ? anthropic.secretArn : '',
        SEED_SAMPLE: isProd ? 'false' : 'true',
      },
      healthCheck: { command: ['CMD-SHELL', 'wget -qO- http://localhost:3000/health || exit 1'], interval: Duration.seconds(30), startPeriod: Duration.seconds(90) },
    });
    const api = new ecs.FargateService(this, 'Api', {
      cluster, taskDefinition: apiTask, desiredCount: cfg.apiTasks, securityGroups: [apiSg],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      circuitBreaker: { rollback: true },
      minHealthyPercent: 100,
    });
    listener.addTargets('Api', {
      port: 3000, protocol: elbv2.ApplicationProtocol.HTTP, targets: [api], priority: 10,
      conditions: [elbv2.ListenerCondition.httpHeader('X-Origin-Verify', [originVerify.secretValue.unsafeUnwrap()])],
      healthCheck: { path: '/health', healthyHttpCodes: '200', interval: Duration.seconds(20) },
      deregistrationDelay: Duration.seconds(20),
    });
    apiSg.addIngressRule(albSg, ec2.Port.tcp(3000), 'ALB');
    const scaling = api.autoScaleTaskCount({ minCapacity: cfg.apiTasks, maxCapacity: cfg.apiTasks * 4 });
    scaling.scaleOnCpuUtilization('Cpu', { targetUtilizationPercent: 60 });

    const workerTask = new ecs.FargateTaskDefinition(this, 'WorkerTask', { cpu: 256, memoryLimitMiB: 512 });
    workerTask.addContainer('worker', {
      image: workerImage,
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'worker', logRetention: logs.RetentionDays.THREE_MONTHS }),
      environment: { ...commonEnv, ...(cfg.sesFrom ? { SES_FROM: cfg.sesFrom } : {}) },
    });
    new ecs.FargateService(this, 'Worker', {
      cluster, taskDefinition: workerTask, desiredCount: 1, securityGroups: [workerSg],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }, circuitBreaker: { rollback: true }, minHealthyPercent: 0,
    });

    // Scheduled work from EventBridge (spec 8.3)
    const schedules: [string, appscaling.Schedule][] = [
      ['expire_links', appscaling.Schedule.rate(Duration.hours(1))],
      ['intake_reminders', appscaling.Schedule.cron({ hour: '16', minute: '0' })],
      ['idle_close', appscaling.Schedule.cron({ hour: '9', minute: '15' })],
      ['partitions', appscaling.Schedule.cron({ day: '1', hour: '8', minute: '0' })],
    ];
    for (const [task, schedule] of schedules) {
      const st = new ecsPatterns.ScheduledFargateTask(this, `Job-${task}`, {
        cluster, schedule, securityGroups: [workerSg], subnetSelection: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
        scheduledFargateTaskImageOptions: {
          image: workerImage, cpu: 256, memoryLimitMiB: 512,
          environment: { ...commonEnv, WORKER_TASK: task, ...(cfg.sesFrom ? { SES_FROM: cfg.sesFrom } : {}) },
          logDriver: ecs.LogDrivers.awsLogs({ streamPrefix: `job-${task}`, logRetention: logs.RetentionDays.ONE_MONTH }),
        },
      });
      db.secret!.grantRead(st.taskDefinition.taskRole);
      key.grantDecrypt(st.taskDefinition.taskRole);
    }

    // Permissions (least privilege)
    for (const role of [apiTask.taskRole, workerTask.taskRole]) {
      db.secret!.grantRead(role);
      files.grantReadWrite(role);
      key.grantEncryptDecrypt(role);
    }
    anthropic.grantRead(apiTask.taskRole);
    for (const q of Object.values(queues)) {
      q.grantSendMessages(apiTask.taskRole);
      q.grantSendMessages(workerTask.taskRole);
      q.grantConsumeMessages(workerTask.taskRole);
    }
    workerTask.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['ses:SendEmail', 'ses:SendRawEmail'], resources: ['*'] }));

    // ── Web deploy: built SPA + runtime config ──
    const webDist = path.join(ROOT, 'apps', 'web', 'dist');
    if (existsSync(webDist)) {
      new s3deploy.BucketDeployment(this, 'WebDeploy', {
        destinationBucket: web,
        sources: [
          s3deploy.Source.asset(webDist),
          s3deploy.Source.jsonData('config.json', {
            authMode: 'cognito',
            cognitoDomain: `${domainPrefix}.auth.${this.region}.amazoncognito.com`,
            clientId: client.userPoolClientId,
            env: cfg.name,
          }),
        ],
        distribution: dist,
        distributionPaths: ['/*'],
        memoryLimit: 512,
      });
    }

    // ── Alarms ──
    const alarm = (name: string, metric: cw.IMetric, threshold: number) =>
      new cw.Alarm(this, name, { metric, threshold, evaluationPeriods: 2, treatMissingData: cw.TreatMissingData.NOT_BREACHING })
        .addAlarmAction(new cwActions.SnsAction(alarmTopic));
    alarm('Api5xx', alb.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: Duration.minutes(5) }), 10);
    alarm('ApiLatencyP95', alb.metrics.targetResponseTime({ statistic: 'p95', period: Duration.minutes(5) }), 0.3);
    alarm('DbCpu', db.metricCPUUtilization({ period: Duration.minutes(5) }), 80);
    new cw.Alarm(this, 'DbStorageLow', {
      alarmDescription: 'RDS free storage below 2 GB',
      metric: db.metricFreeStorageSpace({ period: Duration.minutes(15), statistic: 'Minimum' }),
      threshold: 2 * 1024 ** 3, evaluationPeriods: 1, comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
    }).addAlarmAction(new cwActions.SnsAction(alarmTopic));

    new CfnOutput(this, 'AppUrl', { value: appUrl });
    new CfnOutput(this, 'UserPoolId', { value: pool.userPoolId });
    new CfnOutput(this, 'CognitoDomain', { value: `${domainPrefix}.auth.${this.region}.amazoncognito.com` });
    new CfnOutput(this, 'AnthropicSecretName', { value: anthropic.secretName });
    new CfnOutput(this, 'DbEndpoint', { value: db.dbInstanceEndpointAddress });
    new CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
    new CfnOutput(this, 'AlarmTopicArn', { value: alarmTopic.topicArn });
  }

  /** Fixed AZs: synth needs no AWS lookups (CI synthesizes without credentials). */
  get availabilityZones(): string[] {
    return [`${this.region}a`, `${this.region}b`];
  }

  /** AWS-managed prefix list for CloudFront origin-facing IPs in this region. */
  private cloudFrontPrefixList(): string {
    const ctx = this.node.tryGetContext('cloudFrontPrefixListId');
    if (ctx) return ctx;
    // Known IDs of com.amazonaws.global.cloudfront.origin-facing
    const known: Record<string, string> = { 'us-west-2': 'pl-82a045eb', 'us-east-1': 'pl-3b927c52' };
    return known[this.region] ?? 'pl-82a045eb';
  }
}
