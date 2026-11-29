import { describe, it, expect } from 'vitest';
import { normalizeAlertText, computeAlertKey, alertSeverityFromTitle, severityRank } from '../src/utils/alertKey';

describe('alertKey', () => {
  const a = "[INFO] Das System wurde nicht mehr neu gestartet seit 30 Tagen. Letzter Neustart: '2026-10-29T15:31:08Z'";
  const b = "[INFO] Das System wurde nicht mehr neu gestartet seit 31 Tagen. Letzter Neustart: '2026-10-13T07:04:25Z'";
  it('gleiche Meldung mit anderem Zeitstempel/Zahl → gleicher Schlüssel', () => {
    expect(normalizeAlertText(a)).toBe(normalizeAlertText(b));
    expect(computeAlertKey('dev-1', a)).toBe(computeAlertKey('dev-1', b));
  });
  it('anderes Gerät → anderer Schlüssel', () => {
    expect(computeAlertKey('dev-1', a)).not.toBe(computeAlertKey('dev-2', a));
  });
  it('andere Meldung → anderer Schlüssel', () => {
    expect(computeAlertKey('dev-1', a)).not.toBe(computeAlertKey('dev-1', '[MAJOR] Festplatte C: fast voll (95 %)'));
  });
  it('Prozentwerte/Datum werden neutralisiert', () => {
    expect(normalizeAlertText('[MAJOR] Festplatte C: 91 % belegt am 01.11.2026 12:00'))
      .toBe(normalizeAlertText('[MAJOR] Festplatte C: 97 % belegt am 03.11.2026 08:30'));
  });
  it('Schweregrad aus Titel und Rang', () => {
    expect(alertSeverityFromTitle(a)).toBe('INFO');
    expect(alertSeverityFromTitle('Drucker kaputt')).toBeNull();
    expect(severityRank('MAJOR')).toBe(3);
    expect(severityRank('info')).toBe(0);
    expect(severityRank('UNKNOWN_LEVEL')).toBeNull();
    expect(severityRank(undefined)).toBeNull();
  });
});
