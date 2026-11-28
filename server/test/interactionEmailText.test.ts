import { describe, it, expect } from 'vitest';
import { emailBodyToInteractionText, INTERACTION_TEXT_LIMIT } from '../src/utils/emailText';

describe('emailBodyToInteractionText', () => {
  it('erhält Absätze aus HTML-Mails', () => {
    const html = '<html><head><style>p{}</style></head><body><p>Hallo Christoph,</p><p>der Drucker &amp; Scanner gehen nicht.<br>Bitte melden.</p><p>Mit freundlichen Grüßen<br>Anna Huber</p></body></html>';
    const t = emailBodyToInteractionText(html, 'html');
    expect(t).toContain('Hallo Christoph,\n');
    expect(t).toContain('der Drucker & Scanner gehen nicht.\nBitte melden.');
    expect(t).toContain('Anna Huber'); // Signatur bleibt in der Kommunikation erhalten
    expect(t).not.toContain('p{}');
  });

  it('normalisiert Text-Mails (CRLF, viele Leerzeilen)', () => {
    expect(emailBodyToInteractionText('Zeile 1\r\nZeile 2\r\n\r\n\r\n\r\nZeile 3', 'text')).toBe('Zeile 1\nZeile 2\n\nZeile 3');
  });

  it('kürzt sehr lange Mails mit Hinweis', () => {
    const t = emailBodyToInteractionText('x'.repeat(INTERACTION_TEXT_LIMIT + 100), 'text');
    expect(t.length).toBe(INTERACTION_TEXT_LIMIT + 2);
    expect(t.endsWith('\n…')).toBe(true);
  });
});
