import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vitest/config';

if (!process.env.DATABASE_URL) {
  const envFile = resolve(process.cwd(), '.env');
  if (existsSync(envFile)) {
    const databaseUrl = parseEnv(readFileSync(envFile, 'utf8')).DATABASE_URL;
    if (databaseUrl) process.env.DATABASE_URL = databaseUrl;
  }
}

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    env: { AUTH_MODE: 'dev', AI_MODE: 'stub', LOG_LEVEL: 'silent' },
  },
  resolve: { alias: { '@kh/shared': new URL('../../packages/shared/src/index.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') } },
});
