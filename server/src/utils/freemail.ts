/** Öffentliche Mail-Anbieter: Eine Adresse dort sagt nichts über die Firma. */
export const FREEMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'web.de', 'gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch',
  'outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'live.de', 'live.com', 'msn.com',
  't-online.de', 'icloud.com', 'me.com', 'mac.com', 'yahoo.com', 'yahoo.de',
  'aol.com', 'aol.de', 'freenet.de', 'mail.de', 'posteo.de', 'mailbox.org',
  'proton.me', 'protonmail.com', 'online.de', 'arcor.de', 'vodafone.de', 'email.de',
]);

export function isFreemailDomain(domain: string): boolean {
  return FREEMAIL_DOMAINS.has(domain.trim().toLowerCase());
}

/** Domain einer Mailadresse (klein, ohne Leerzeichen) oder null. */
export function emailDomainOf(email: string): string | null {
  const m = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(email.trim().toLowerCase());
  return m ? m[1] : null;
}
