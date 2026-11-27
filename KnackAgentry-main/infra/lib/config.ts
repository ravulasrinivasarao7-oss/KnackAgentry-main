/** Per-environment settings. Region us-west-2 (spec 9). Override account IDs with CDK context or env vars. */
export type EnvName = 'dev' | 'staging' | 'prod';

export type EnvConfig = {
  name: EnvName;
  account?: string;
  region: string;
  dbInstance: string;          // RDS instance class
  dbMultiAz: boolean;
  dbBackupDays: number;
  natGateways: number;
  apiTasks: number;
  apiCpu: number;
  apiMemory: number;
  deletionProtection: boolean;
  sesFrom?: string;            // verified SES sender, e.g. assist@knackhook.com
  domainName?: string;         // optional custom domain (needs ACM cert in us-east-1)
  alarmEmail?: string;
  recordsHolidaysJson?: string;
  supportEmail?: string;
  supportEmailVerified?: boolean;
  supportPhone?: string;
  supportPhoneVerified?: boolean;
};

export const ENVS: Record<EnvName, EnvConfig> = {
  dev: {
    name: 'dev', region: 'us-west-2', dbInstance: 't4g.micro', dbMultiAz: false, dbBackupDays: 7, natGateways: 1,
    apiTasks: 1, apiCpu: 512, apiMemory: 1024, deletionProtection: false,
  },
  staging: {
    name: 'staging', region: 'us-west-2', dbInstance: 't4g.small', dbMultiAz: false, dbBackupDays: 7, natGateways: 1,
    apiTasks: 1, apiCpu: 512, apiMemory: 1024, deletionProtection: false,
  },
  prod: {
    // RDS Multi-AZ, point-in-time recovery, 35-day backups (spec 8.6)
    name: 'prod', region: 'us-west-2', dbInstance: 'm7g.large', dbMultiAz: true, dbBackupDays: 35, natGateways: 2,
    apiTasks: 2, apiCpu: 1024, apiMemory: 2048, deletionProtection: true,
  },
};

export const GITHUB_REPO = 'KnackHook/KnackAgentry';
