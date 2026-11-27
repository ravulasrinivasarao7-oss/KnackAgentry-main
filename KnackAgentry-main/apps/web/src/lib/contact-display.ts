type ContactDisplayInput = {
  email: string | null;
  phone: string | null;
  verified: boolean;
  email_placeholder: boolean;
};

export function contactDisplay(contact: ContactDisplayInput) {
  return {
    email: `Email: ${contact.email ?? 'Not provided'}${contact.email_placeholder ? ' · placeholder address' : ''}`,
    phone: `Phone: ${contact.phone ?? 'Not provided'}`,
    verification: contact.email_placeholder ? 'Placeholder email · not verified' : contact.verified ? 'Verified' : 'Not verified',
  };
}
