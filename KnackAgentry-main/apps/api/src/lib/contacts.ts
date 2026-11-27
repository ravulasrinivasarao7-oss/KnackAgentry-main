import { z } from 'zod';

const emailSchema = z.string().email();

export function isPlaceholderEmail(email: string | null | undefined): boolean {
  if (!email) return true;
  const domain = email.trim().toLowerCase().split('@').pop() ?? '';
  return ['.example', '.invalid', '.test', '.localhost'].some((suffix) => domain.endsWith(suffix));
}

export function isVerifiedContact(contact: { email?: string | null; verified?: boolean | null }): boolean {
  return contact.verified === true
    && typeof contact.email === 'string'
    && emailSchema.safeParse(contact.email).success
    && !isPlaceholderEmail(contact.email);
}

export function summarizeContactVerification(contacts: { email?: string | null; verified?: boolean | null; can_approve?: boolean | null }[]) {
  const verified = contacts.filter(isVerifiedContact).length;
  const approvers = contacts.filter((contact) => contact.can_approve && isVerifiedContact(contact)).length;
  return {
    total: contacts.length,
    verified,
    approvers,
    passed: contacts.length > 0 && verified === contacts.length && approvers > 0,
  };
}

export function overviewContact(contact: {
  name: string;
  title: string | null;
  role: string;
  can_approve: boolean;
  verified: boolean;
  email: string | null;
  phone: string | null;
}) {
  return {
    ...contact,
    verified: isVerifiedContact(contact),
    email_placeholder: isPlaceholderEmail(contact.email),
  };
}
