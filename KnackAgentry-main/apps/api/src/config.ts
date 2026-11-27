import { createHolidayCalendar, parseHolidayOverrides } from './lib/business-days.js';
import { isProductionEnvironment } from './lib/seed-policy.js';
import { configuredSupportEmail, configuredSupportPhone } from './lib/support.js';

let recordsHolidayOverrides: ReturnType<typeof parseHolidayOverrides> = [];
if (process.env.RECORDS_HOLIDAYS_JSON?.trim()) {
  try {
    recordsHolidayOverrides = parseHolidayOverrides(process.env.RECORDS_HOLIDAYS_JSON);
  } catch (error) {
    console.error('Ignoring invalid RECORDS_HOLIDAYS_JSON:', error instanceof Error ? error.message : String(error));
  }
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres@localhost:5433/knackassist',
  authMode: (process.env.AUTH_MODE ?? 'cognito') as 'dev' | 'cognito',
  cognitoUserPoolId: process.env.COGNITO_USER_POOL_ID ?? '',
  cognitoClientId: process.env.COGNITO_CLIENT_ID ?? '',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? 'http://localhost:5173',
  aiMode: (process.env.AI_MODE ?? 'stub') as 'stub' | 'live',
  anthropicSecretArn: process.env.ANTHROPIC_SECRET_ARN ?? '',
  dbSecretArn: process.env.DB_SECRET_ARN ?? '',
  queueUrls: {
    mail: process.env.QUEUE_MAIL_URL ?? '',
    scan: process.env.QUEUE_SCAN_URL ?? '',
    ai: process.env.QUEUE_AI_URL ?? '',
  },
  supportEmail: configuredSupportEmail(process.env.KH_CONTACT_EMAIL, process.env.KH_CONTACT_EMAIL_VERIFIED === 'true'),
  supportPhone: configuredSupportPhone(process.env.KH_CONTACT_PHONE, process.env.KH_CONTACT_PHONE_VERIFIED === 'true'),
  recordsHolidayCalendar: createHolidayCalendar(recordsHolidayOverrides),
  isProductionEnvironment: isProductionEnvironment(process.env.NODE_ENV, process.env.APP_ENV),
  isProd: process.env.NODE_ENV === 'production',
};

if (config.isProductionEnvironment && config.authMode === 'dev') {
  throw new Error('AUTH_MODE=dev is not allowed in production');
}
