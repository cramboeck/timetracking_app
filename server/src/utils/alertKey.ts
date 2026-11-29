import crypto from 'crypto';

/**
 * Monitoring-Alarme (NinjaOne) vergleichbar machen: dieselbe Bedingung auf
 * demselben Gerät soll EIN Ticket bleiben, auch wenn sich Zeitstempel,
 * Prozentwerte oder Zähler in der Meldung ändern.
 */

const SEVERITY_PREFIX = /^\s*\[(CRITICAL|MAJOR|MODERATE|MINOR|INFO|NONE|[A-Z]+)\]\s*/i;

/** Meldungstext ohne Schweregrad-Präfix, Zeitstempel, Zahlen und IDs. */
export function normalizeAlertText(text: string): string {
  return (text || '')
    .replace(SEVERITY_PREFIX, '')
    .toLowerCase()
    // ISO-Zeitstempel, Datumsangaben, Uhrzeiten
    .replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(:\d{2})?(\.\d+)?z?/g, '#')
    .replace(/\d{1,2}\.\d{1,2}\.\d{2,4}/g, '#')
    .replace(/\d{1,2}:\d{2}(:\d{2})?/g, '#')
    // GUIDs / lange Hex-IDs
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '#')
    // Zahlen (auch mit Komma/Punkt, Prozent, Einheiten bleiben stehen)
    .replace(/\d+([.,]\d+)?/g, '#')
    // Anführungszeichen um Platzhalter
    .replace(/['"„“`]+/g, '')
    .replace(/#(\s*#)+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Schweregrad aus einem Ticket-Titel wie „[INFO] …“ (Großschreibung) oder null. */
export function alertSeverityFromTitle(title: string): string | null {
  const m = (title || '').match(SEVERITY_PREFIX);
  return m ? m[1].toUpperCase() : null;
}

/** Stabiler Schlüssel: Gerät + normalisierte Meldung. */
export function computeAlertKey(deviceRef: string | null | undefined, text: string): string {
  const base = `${(deviceRef || '').toLowerCase()}|${normalizeAlertText(text)}`;
  return crypto.createHash('sha1').update(base).digest('hex');
}

/** Bekannte NinjaOne-Schweregrade → Rang; unbekannt = null (nie raten). */
export const ALERT_SEVERITY_RANK: Record<string, number> = {
  CRITICAL: 4, MAJOR: 3, MODERATE: 2, MINOR: 1, INFO: 0, NONE: 0,
};

export function severityRank(sev: string | null | undefined): number | null {
  if (!sev) return null;
  const r = ALERT_SEVERITY_RANK[sev.toUpperCase()];
  return r === undefined ? null : r;
}
