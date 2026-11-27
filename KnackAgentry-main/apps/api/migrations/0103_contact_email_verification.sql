-- Tie a successful portal code to the contact email that actually received it.
alter table link_codes add column recipient_email_hash bytea;
