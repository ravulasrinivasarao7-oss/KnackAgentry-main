const SEEDED_SAMPLE_STAFF_IDS = new Set([
  '0190a000-0000-7000-8000-0000000000a1',
  '0190a000-0000-7000-8000-0000000000a2',
  '0190a000-0000-7000-8000-0000000000a3',
  '0190a000-0000-7000-8000-0000000000a4',
  '0190a000-0000-7000-8000-0000000000a5',
]);

export function isProductionEnvironment(nodeEnv: string | undefined, appEnv: string | undefined): boolean {
  const environment = appEnv?.trim().toLowerCase();
  if (environment === 'prod' || environment === 'production') return true;
  if (environment === 'staging') return false;
  return nodeEnv?.trim().toLowerCase() === 'production';
}

export function shouldSeedSampleData(
  nodeEnv: string | undefined,
  appEnv: string | undefined,
  seedSample: string | undefined,
): boolean {
  return !isProductionEnvironment(nodeEnv, appEnv) && seedSample?.trim().toLowerCase() !== 'false';
}

export function databaseResetMode(
  args: readonly string[],
  nodeEnv: string | undefined,
  appEnv: string | undefined,
): 'migrate' | 'reset' | 'dry-run' {
  if (!args.includes('--reset')) return 'migrate';
  if (args.includes('--dry-run')) return 'dry-run';
  if (isProductionEnvironment(nodeEnv, appEnv)) throw new Error('Refusing to reset a production database');
  return 'reset';
}

export function isSampleStaffAccount(email: string, name: string, id?: string): boolean {
  const normalizedName = name.trim();
  const localPart = email.trim().toLowerCase().split('@')[0] ?? '';
  return (id !== undefined && SEEDED_SAMPLE_STAFF_IDS.has(id.trim().toLowerCase())) ||
    localPart.endsWith('.sample') || /\(sample\)$/i.test(normalizedName);
}

export function staffAccountAllowed(isProduction: boolean, email: string, name: string, id?: string): boolean {
  return !isProduction || !isSampleStaffAccount(email, name, id);
}
