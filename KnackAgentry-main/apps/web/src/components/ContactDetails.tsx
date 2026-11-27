import { contactDisplay } from '../lib/contact-display.js';

type Contact = {
  name: string;
  title: string | null;
  role: string;
  email: string | null;
  phone: string | null;
  can_approve: boolean;
  verified: boolean;
  email_placeholder: boolean;
};

export function ContactDetails({ contacts, approvalRule, approverOnFile }: {
  contacts: Contact[];
  approvalRule: string | null;
  approverOnFile: boolean;
}) {
  return (
    <>
      {contacts.length === 0 && <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>No contacts on file.</p>}
      {contacts.map((contact, index) => {
        const display = contactDisplay(contact);
        return (
          <div key={`${contact.name}-${index}`} style={{ fontSize: 12, borderTop: '1px solid var(--line2)', padding: '7px 0', marginTop: 3 }}>
          <div>
            <b>{contact.title ?? contact.role}</b>
            <span className="muted"> {contact.name} · {contact.role} · {contact.can_approve ? 'Can approve' : 'Cannot approve'}</span>
          </div>
          <div>{display.email}</div>
          <div>{display.phone}</div>
          <div className="muted">{display.verification}</div>
          </div>
        );
      })}
      {approvalRule ? (
        <div style={{ background: 'var(--warn-soft)', borderRadius: 10, padding: 10, fontSize: 12, color: 'var(--warn-text)', marginTop: 8, lineHeight: 1.45 }}>{approvalRule}</div>
      ) : (
        <div className="error" style={{ fontSize: 12, marginTop: 8 }}>
          {approverOnFile
            ? 'No verified approver with a valid email address. Approval workflows remain blocked until an approver email is confirmed.'
            : 'No approver named. Changes that need a written OK cannot go ahead until one is added.'}
        </div>
      )}
    </>
  );
}
