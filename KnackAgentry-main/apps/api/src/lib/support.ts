export function configuredSupportEmail(value: string | undefined, verified = false): string | undefined {
  const email = value?.trim();
  return verified && email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
}

export function configuredSupportPhone(value: string | undefined, verified = false): string | undefined {
  const phone = value?.trim();
  if (!verified || !phone || /\b555[-.\s]?\d{4}\b/.test(phone)) return undefined;
  return phone;
}
