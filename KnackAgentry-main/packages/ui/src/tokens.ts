// Design tokens (spec 5). Components use tokens only; apps/web/src/styles.css mirrors these as CSS variables.
export const color = {
  ground: '#F5F4EF', surface: '#FFFFFF', ink: '#111827',
  muted: '#5B6270', line: '#E4E2DA', line2: '#EEECE5',
  nav: '#0E1A2B', navActive: '#1C2B44', nav2: '#13223A', navText: '#C9D2E0', navMuted: '#93A3BA',
  accent: '#2952E3', accentSoft: '#E8EDFD', accentText: '#1C3BB0',
  danger: '#B42318', dangerSoft: '#FDECEA',
  warn: '#C2410C', warnText: '#9A3412', warnSoft: '#FDF1E4',
  ok: '#15803D', okText: '#166534', okSoft: '#E7F4EC',
  neutralSoft: '#EEF1F6', neutralText: '#334155',
  segTrack: '#EDECE6', tableHead: '#FAFAF7', emptyBorder: '#D6D3C8',
  ruleFill: '#F3F6FE', ruleBorder: '#C7D3FB',
  srcScan: '#15803D', srcDoc: '#2952E3', srcSaid: '#C2410C',
} as const;

export const font = {
  body: 'Inter, system-ui, sans-serif',
  display: "'Space Grotesk', sans-serif",
  mono: "'JetBrains Mono', monospace",
} as const;

export const radius = { chip: 8, input: 12, tile: 16, card: 20, pill: 999 } as const;
export const control = { height: 44, dense: 36 } as const;

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral' | 'crit';
export const tone: Record<Tone, { bg: string; fg: string }> = {
  ok: { bg: color.okSoft, fg: color.okText },
  warn: { bg: color.warnSoft, fg: color.warnText },
  bad: { bg: color.dangerSoft, fg: color.danger },
  info: { bg: color.accentSoft, fg: color.accentText },
  neutral: { bg: color.neutralSoft, fg: color.neutralText },
  crit: { bg: color.danger, fg: '#FFFFFF' },
};
