export type RecordsDeadline = { status: string; step: number; due: string };

export function isUnmetRecordsDeadline(request: Pick<RecordsDeadline, 'status' | 'step'>): boolean {
  return request.status === 'open' && request.step <= 2;
}

export function recordsDeadlineSummary(requests: RecordsDeadline[], today: string) {
  const openCount = requests.filter((request) => request.status === 'open').length;
  const deadlines = requests.filter(isUnmetRecordsDeadline).sort((a, b) => a.due.localeCompare(b.due));
  const nextDue = deadlines[0]?.due ?? null;
  return { openCount, unmetCount: deadlines.length, nextDue, overdue: !!nextDue && nextDue < today };
}

/** Format a date-only deadline for API/UI output without a local-timezone shift. */
export function formatRecordsDeadlineDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  if (value.toISOString().slice(0, 10) !== date) return '';
  return value.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}
