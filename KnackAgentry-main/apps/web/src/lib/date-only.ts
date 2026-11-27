export function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function formatDateOnly(value: string, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }): string {
  if (!isDateOnly(value)) return '';
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.toISOString().slice(0, 10) !== value) return '';
  return date.toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}
