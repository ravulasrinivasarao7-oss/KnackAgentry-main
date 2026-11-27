import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { addBusinessDays, calendarStrip, createHolidayCalendar, parseHolidayOverrides } from '../src/lib/business-days.js';
import { isPlaceholderEmail, isVerifiedContact, overviewContact, summarizeContactVerification } from '../src/lib/contacts.js';
import { homeTodoHref } from '../src/lib/home.js';
import { formatRecordsDeadlineDate, recordsDeadlineSummary } from '../src/lib/records-deadlines.js';
import { databaseResetMode, isProductionEnvironment, isSampleStaffAccount, shouldSeedSampleData, staffAccountAllowed } from '../src/lib/seed-policy.js';
import { configuredSupportEmail, configuredSupportPhone } from '../src/lib/support.js';
import { inactiveLinkAnswerState } from '../src/lib/links.js';
import { portalLinkMessages } from '../../web/src/portal/link-messaging.js';
import { contactDisplay } from '../../web/src/lib/contact-display.js';
import { formatDateOnly } from '../../web/src/lib/date-only.js';
import { consumeOAuthState, generateOAuthState, sameSiteReturnPath, withValidOAuthState } from '../../web/src/lib/oauth-state.js';
import { priceVendor } from '../src/lib/packages.js';
import { backupRetentionLabel } from '../src/routes/backup.js';
import { incidentDiscoveryDate } from '../src/routes/incidents.js';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe('records deadline calendar', () => {
  it('counts from the following business day after a holiday receipt', () => {
    expect(addBusinessDays('2026-11-26', 5)).toBe('2026-12-04');
    const strip = calendarStrip('2026-11-26', '2026-12-04', '2026-11-26', 9);
    expect(strip.find((day) => day.date === '2026-11-27')).toMatchObject({ kind: 'holiday', holiday: 'Native American Heritage Day' });
    expect(strip.find((day) => day.date === '2026-12-04')).toMatchObject({ kind: 'business', business_day: 5, due: true });
  });

  it('uses configured public holidays in the same deadline calculator', () => {
    const holidays = createHolidayCalendar(parseHolidayOverrides('[{"date":"2026-12-01","name":"Agency closure"}]'));
    expect(addBusinessDays('2026-11-24', 5, holidays)).toBe('2026-12-04');
    const strip = calendarStrip('2026-11-24', '2026-12-04', '2026-12-01', 15, holidays);
    expect(strip.find((day) => day.date === '2026-12-01')).toMatchObject({ kind: 'holiday', holiday: 'Agency closure' });
    expect(strip.find((day) => day.due)).toMatchObject({ date: '2026-12-04', business_day: 5 });
  });

  it('rejects invalid configured holiday dates', () => {
    expect(() => parseHolidayOverrides('[{"date":"2026-02-30","name":"Invalid"}]')).toThrow();
    expect(() => parseHolidayOverrides('[{"date":"2026-13-01","name":"Invalid"}]')).toThrow();
    expect(() => parseHolidayOverrides('{"date":"2026-12-01","name":"Not an array"}')).toThrow();
    expect(() => parseHolidayOverrides('[{"date":"2026-12-01","name":""}]')).toThrow();
    expect(() => parseHolidayOverrides('not-json')).toThrow();
  });
});

describe('date-only formatting', () => {
  it('preserves the same calendar date across user time zones', () => {
    const original = process.env.TZ;
    try {
      for (const zone of ['Pacific/Honolulu', 'America/Los_Angeles', 'Asia/Tokyo']) {
        process.env.TZ = zone;
        expect(formatDateOnly('2026-12-03', { month: 'long', day: 'numeric', year: 'numeric' })).toBe('December 3, 2026');
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});

describe('unmet records deadlines', () => {
  it('excludes PR-02 at Produce and other satisfied requests', () => {
    expect(recordsDeadlineSummary([
      { status: 'open', step: 5, due: '2026-11-09' },
      { status: 'open', step: 3, due: '2026-11-19' },
      { status: 'open', step: 2, due: '2026-12-03' },
      { status: 'closed', step: 2, due: '2026-11-18' },
    ], '2026-11-27')).toMatchObject({ openCount: 3, unmetCount: 1, nextDue: '2026-12-03', overdue: false });
  });

  it('excludes completed and closed requests', () => {
    expect(recordsDeadlineSummary([
      { status: 'closed', step: 2, due: '2026-11-19' },
      { status: 'open', step: 6, due: '2026-11-20' },
    ], '2026-11-27')).toMatchObject({ unmetCount: 0, nextDue: null, overdue: false });
  });

  it('selects a genuinely outstanding future deadline', () => {
    expect(recordsDeadlineSummary([
      { status: 'open', step: 2, due: '2026-12-03' },
      { status: 'open', step: 1, due: '2026-12-01' },
    ], '2026-11-27')).toMatchObject({ unmetCount: 2, nextDue: '2026-12-01', overdue: false });
  });

  it('keeps and labels a genuinely overdue outstanding deadline', () => {
    expect(recordsDeadlineSummary([
      { status: 'open', step: 1, due: '2026-11-20' },
      { status: 'open', step: 2, due: '2026-11-25' },
    ], '2026-11-27')).toMatchObject({ unmetCount: 2, nextDue: '2026-11-20', overdue: true });
  });

  it('sorts multiple outstanding deadlines chronologically', () => {
    expect(recordsDeadlineSummary([
      { status: 'open', step: 2, due: '2026-12-10' },
      { status: 'open', step: 1, due: '2026-12-01' },
      { status: 'open', step: 2, due: '2026-12-04' },
    ], '2026-11-27')).toMatchObject({ nextDue: '2026-12-01', unmetCount: 3 });
  });

  it('returns no stale deadline when there are no outstanding requests', () => {
    expect(recordsDeadlineSummary([
      { status: 'open', step: 3, due: '2026-11-09' },
      { status: 'open', step: 5, due: '2026-11-09' },
      { status: 'closed', step: 2, due: '2026-11-18' },
    ], '2026-11-27')).toMatchObject({ nextDue: null, unmetCount: 0, overdue: false });
  });

  it('formats deadline dates consistently across time zones', () => {
    const original = process.env.TZ;
    try {
      for (const zone of ['Pacific/Honolulu', 'America/Los_Angeles', 'Asia/Tokyo']) {
        process.env.TZ = zone;
        expect(formatRecordsDeadlineDate('2026-11-20')).toBe('Fri, Nov 20');
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});

describe('Home work-item links', () => {
  it('opens the exact AI draft while retaining its request context', () => {
    const href = homeTodoHref('org-1', 'desk', 'request-1', 'draft-1');
    expect(href).toBe('/desk?r=request-1&draft=draft-1');
    expect(href).not.toBe('/clients/org-1/overview');
  });

  it('keeps exact request, record, and incident destinations', () => {
    expect(homeTodoHref('org-1', 'desk', 'request-1')).toBe('/desk?r=request-1');
    expect(homeTodoHref('org-1', 'records', 'record-1')).toBe('/clients/org-1/records?req=record-1');
    expect(homeTodoHref('org-1', 'incidents', 'incident-1')).toBe('/clients/org-1/incidents?inc=incident-1');
    expect(homeTodoHref('org-1', 'proposal')).toBe('/clients/org-1/proposal');
  });
});

describe('contact verification and placeholder protection', () => {
  it('never counts either NEPDA placeholder address as verified', () => {
    expect(isVerifiedContact({ email: 'director@nepda.example', verified: true })).toBe(false);
    expect(isVerifiedContact({ email: 'office@nepda.example', verified: true })).toBe(false);
    expect(isPlaceholderEmail('office@agency.example')).toBe(true);
    expect(isPlaceholderEmail('lead@agency.invalid')).toBe(true);
    expect(isVerifiedContact({ email: 'office@agency.example', verified: true })).toBe(false);
    expect(isVerifiedContact({ email: 'lead@agency.org', verified: false })).toBe(false);
    expect(isVerifiedContact({ email: 'lead@agency.org', verified: true })).toBe(true);
    expect(isVerifiedContact({ email: 'not-an-email', verified: true })).toBe(false);
    expect(isVerifiedContact({ email: null, verified: true })).toBe(false);
  });

  it('uses effective verification for handoff approval counts', () => {
    expect(summarizeContactVerification([
      { email: 'office@nepda.example', verified: true, can_approve: false },
      { email: 'director@nepda.example', verified: true, can_approve: true },
    ])).toEqual({ total: 2, verified: 0, approvers: 0, passed: false });
    expect(summarizeContactVerification([
      { email: 'director@agency.org', verified: true, can_approve: true },
    ])).toEqual({ total: 1, verified: 1, approvers: 1, passed: true });
  });

  it('returns contact email, phone, permissions, and effective status for the overview API', () => {
    expect(overviewContact({
      name: 'Executive director (NEPDA)',
      title: 'Executive director',
      role: 'approver',
      email: 'director@nepda.example',
      phone: null,
      can_approve: true,
      verified: true,
    })).toEqual({
      name: 'Executive director (NEPDA)',
      title: 'Executive director',
      role: 'approver',
      email: 'director@nepda.example',
      phone: null,
      can_approve: true,
      verified: false,
      email_placeholder: true,
    });
    expect(overviewContact({
      name: 'Test contact',
      title: 'Director',
      role: 'approver',
      email: 'director@agency.org',
      phone: '555-0100',
      can_approve: true,
      verified: true,
    })).toMatchObject({ email: 'director@agency.org', phone: '555-0100', verified: true });
  });

  it('formats contact details with an explicit missing-phone and placeholder state', () => {
    expect(contactDisplay({
      email: 'director@nepda.example',
      phone: null,
      verified: false,
      email_placeholder: true,
    })).toEqual({
      email: 'Email: director@nepda.example · placeholder address',
      phone: 'Phone: Not provided',
      verification: 'Placeholder email · not verified',
    });
    expect(contactDisplay({
      email: 'director@agency.org',
      phone: '555-0100',
      verified: true,
      email_placeholder: false,
    })).toEqual({
      email: 'Email: director@agency.org',
      phone: 'Phone: 555-0100',
      verification: 'Verified',
    });
  });
});

describe('OAuth callback state', () => {
  it('uses cryptographic randomness to generate and store a high-entropy state', () => {
    const storage = memoryStorage();
    const randomValues = vi.spyOn(globalThis.crypto, 'getRandomValues');
    try {
      const state = generateOAuthState(storage);
      expect(randomValues).toHaveBeenCalledOnce();
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(storage.getItem('kh_oauth_state')).toBe(state);
      expect(consumeOAuthState(state, storage)).toBe(true);
      expect(consumeOAuthState(state, storage)).toBe(false);
    } finally {
      randomValues.mockRestore();
    }
  });

  it('rejects missing and incorrect state and consumes it after validation attempts', () => {
    const missingStorage = memoryStorage();
    generateOAuthState(missingStorage);
    expect(consumeOAuthState(null, missingStorage)).toBe(false);
    expect(missingStorage.getItem('kh_oauth_state')).toBeNull();

    const mismatchStorage = memoryStorage();
    generateOAuthState(mismatchStorage);
    expect(consumeOAuthState('incorrect-state', mismatchStorage)).toBe(false);
    expect(mismatchStorage.getItem('kh_oauth_state')).toBeNull();
  });

  it('does not exchange an authorization code unless state validates first', async () => {
    const storage = memoryStorage();
    generateOAuthState(storage);
    const exchange = vi.fn(async () => 'token');
    expect(await withValidOAuthState('incorrect-state', storage, exchange)).toEqual({ valid: false });
    expect(exchange).not.toHaveBeenCalled();

    const validState = generateOAuthState(storage);
    expect(await withValidOAuthState(validState, storage, exchange)).toEqual({ valid: true, value: 'token' });
    expect(exchange).toHaveBeenCalledOnce();
  });

  it('rejects a missing state without exchanging the authorization code', async () => {
    const storage = memoryStorage();
    const exchange = vi.fn(async () => 'token');
    expect(await withValidOAuthState(null, storage, exchange)).toEqual({ valid: false });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('rejects a reused state before a second authorization-code exchange', async () => {
    const storage = memoryStorage();
    const state = generateOAuthState(storage);
    const exchange = vi.fn(async () => 'token');
    expect(await withValidOAuthState(state, storage, exchange)).toMatchObject({ valid: true });
    expect(await withValidOAuthState(state, storage, exchange)).toEqual({ valid: false });
    expect(exchange).toHaveBeenCalledOnce();
  });

  it('allows a safe same-origin relative redirect', () => {
    expect(sameSiteReturnPath('/clients/a/overview?tab=records#contacts', 'https://app.example')).toBe('/clients/a/overview?tab=records#contacts');
  });

  it.each([
    ['external URL', 'https://attacker.example/path'],
    ['protocol-relative URL', '//attacker.example/path'],
    ['backslash URL', '/\\\\attacker.example/path'],
    ['encoded backslash URL', '/%5C%5Cattacker.example/path'],
    ['callback path', '/auth/callback'],
    ['nested callback path', '/auth/callback/finish'],
    ['error path', '/auth/error'],
    ['nested error path', '/auth/error/details'],
    ['malformed percent escape', '/path/%ZZ'],
    ['control character', '/path?value=\n'],
    ['encoded control character', '/path?value=%0A'],
    ['delete control character', '/path?value=\u007f'],
  ])('falls back to /home for a %s', (_label, next) => {
    expect(sameSiteReturnPath(next, 'https://app.example')).toBe('/home');
  });

  it('falls back to /home for missing redirects', () => {
    expect(sameSiteReturnPath(null, 'https://app.example')).toBe('/home');
  });
});

describe('support phone configuration', () => {
  it('only exposes verified configured support contacts and rejects placeholder numbers', () => {
    expect(configuredSupportEmail(' support@example.org ', true)).toBe('support@example.org');
    expect(configuredSupportEmail('support@example.org')).toBeUndefined();
    expect(configuredSupportEmail('not an email', true)).toBeUndefined();
    expect(configuredSupportPhone('  +1 206 234 5678  ', true)).toBe('+1 206 234 5678');
    expect(configuredSupportPhone('+1 206 234 5678')).toBeUndefined();
    expect(configuredSupportPhone('(509) 555-0100', true)).toBeUndefined();
    expect(configuredSupportPhone(undefined, true)).toBeUndefined();
    expect(configuredSupportPhone('  ', true)).toBeUndefined();
  });

  it('distinguishes confirmed saved, unsaved, and unavailable answer states', () => {
    expect(inactiveLinkAnswerState({ purpose: 'intake', progress: 35, uses: 0 })).toBe('saved');
    expect(inactiveLinkAnswerState({ purpose: 'intake', progress: 0, uses: 0 })).toBe('unsaved');
    expect(inactiveLinkAnswerState({ purpose: 'request', progress: 0, uses: 1 })).toBe('saved');
    expect(inactiveLinkAnswerState({ purpose: 'request', progress: 0, uses: 0 })).toBe('unsaved');
    expect(inactiveLinkAnswerState({ purpose: 'approve', progress: 0, uses: 0 })).toBe('unavailable');
  });

  it('shows specific invalid, expired, and revoked messages without making unconfirmed save claims', () => {
    expect(portalLinkMessages('link_not_found', 'unavailable')).toMatchObject({
      heading: 'This link is not valid.',
      answers: 'We could not confirm whether any answers were saved.',
    });
    expect(portalLinkMessages('link_expired', 'saved')).toMatchObject({
      heading: 'This link has expired.',
      answers: 'Your answers so far are safe.',
    });
    expect(portalLinkMessages('link_revoked', 'unsaved')).toMatchObject({
      heading: 'This link has been replaced or turned off.',
      answers: 'No answers were saved with this link.',
    });
  });
});

describe('sample seed policy', () => {
  it('blocks production while retaining fixtures in development and staging', () => {
    expect(shouldSeedSampleData('production', 'prod', 'true')).toBe(false);
    expect(shouldSeedSampleData('production', undefined, 'true')).toBe(false);
    expect(shouldSeedSampleData('Production', ' PROD ', 'true')).toBe(false);
    expect(shouldSeedSampleData('production', 'staging', 'true')).toBe(true);
    expect(shouldSeedSampleData('development', 'dev', undefined)).toBe(true);
    expect(shouldSeedSampleData('test', undefined, undefined)).toBe(true);
    expect(shouldSeedSampleData('development', 'dev', 'false')).toBe(false);
    expect(shouldSeedSampleData('development', 'dev', 'FALSE')).toBe(false);
  });

  describe('vendor attribution and backup retention labels', () => {
    it('keeps Microsoft products with Microsoft and reports KnackHook prices under KnackHook', () => {
      const library = JSON.parse(readFileSync(new URL('../seeds/library/library.json', import.meta.url), 'utf8')) as {
        prices: { sku: string; vendor: string }[];
      };
      expect(library.prices.find((price) => price.sku === 'KH-CARE-HR')).toMatchObject({ vendor: 'KnackHook' });
      expect(library.prices.find((price) => price.sku === 'SKU-M365BP')).toMatchObject({ vendor: 'Microsoft' });
      expect(priceVendor('KH-CARE-HR', 'Microsoft')).toBe('KnackHook');
      expect(priceVendor('SKU-M365BP', 'Microsoft')).toBe('Microsoft');
      expect(priceVendor('VENDOR-CUSTOM', 'Other vendor')).toBe('Other vendor');
    });

    it('replaces legacy restore-point placeholders without inventing a retention period', () => {
      expect(backupRetentionLabel('Restore points [confirm]')).toBe('Not confirmed');
      expect(backupRetentionLabel('12 monthly exports')).toBe('12 monthly exports');
      expect(backupRetentionLabel(null)).toBeNull();
    });
  });

  describe('incident discovery date', () => {
    it('uses a stable UTC date-only value for the report timestamp', () => {
      expect(incidentDiscoveryDate(new Date('2026-03-01T00:30:00+14:00'))).toBe('2026-02-28');
    });
  });

  it('identifies sample staff accounts for production authentication denial', () => {
    expect(isSampleStaffAccount('alex.sample@knackhook.com', 'Alex Rivera (sample)')).toBe(true);
    expect(isSampleStaffAccount('someone@agency.gov', 'Agency staff', '0190a000-0000-7000-8000-0000000000a1')).toBe(true);
    expect(isSampleStaffAccount('staff@agency.gov', 'Agency staff')).toBe(false);
    expect(staffAccountAllowed(true, 'alex.sample@knackhook.com', 'Alex Rivera (sample)')).toBe(false);
    expect(staffAccountAllowed(true, 'someone@agency.gov', 'Agency staff', '0190a000-0000-7000-8000-0000000000a1')).toBe(false);
    expect(staffAccountAllowed(false, 'alex.sample@knackhook.com', 'Alex Rivera (sample)')).toBe(true);
    expect(staffAccountAllowed(true, 'staff@agency.gov', 'Agency staff')).toBe(true);
  });

  it('detects production consistently and blocks destructive reset except in dry-run mode', () => {
    expect(isProductionEnvironment('production', undefined)).toBe(true);
    expect(isProductionEnvironment(undefined, ' Production ')).toBe(true);
    expect(isProductionEnvironment('production', 'staging')).toBe(false);
    expect(isProductionEnvironment('production', 'dev')).toBe(true);
    expect(databaseResetMode(['--reset', '--dry-run'], 'production', 'prod')).toBe('dry-run');
    expect(() => databaseResetMode(['--reset'], undefined, 'production')).toThrow(/production database/);
    expect(databaseResetMode(['--reset'], 'development', 'dev')).toBe('reset');
  });
});
