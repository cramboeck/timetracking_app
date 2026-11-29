import { describe, it, expect } from 'vitest';
import { buildBookstackQuery, extractDocSearchTerms } from '../src/utils/docSearchQuery';

describe('extractDocSearchTerms', () => {
  it('nimmt Fachbegriffe, wirft Füllwörter und Grußformeln raus', () => {
    const terms = extractDocSearchTerms(
      'Outlook startet nicht nach Update',
      'Hallo, seit heute startet Outlook leider nicht mehr. Fehler beim Profil laden. Viele Grüße'
    );
    expect(terms[0]).toBe('Outlook');
    expect(terms).toContain('Profil');
    expect(terms).not.toContain('Hallo');
    expect(terms).not.toContain('leider');
    expect(terms.map((t) => t.toLowerCase())).not.toContain('grüße');
  });

  it('ignoriert Links, Mailadressen und reine Zahlen', () => {
    const terms = extractDocSearchTerms('VPN 2024', 'Siehe https://example.com/x und max@firma.de 12345');
    expect(terms).toEqual(['VPN', 'Siehe']);
  });

  it('begrenzt die Anzahl', () => {
    const terms = extractDocSearchTerms('alpha beta gamma delta epsilon zeta theta iota kappa lambda', '', 5);
    expect(terms).toHaveLength(5);
  });
});

describe('buildBookstackQuery', () => {
  it('entfernt Syntaxzeichen und filtert auf Seiten', () => {
    expect(buildBookstackQuery(['Drucker', '{in_name:x}', '"Fritz"', '-ab'])).toBe(
      'Drucker in_name:x Fritz {type:page}'
    );
  });
});
