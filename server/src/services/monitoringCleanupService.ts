import { query } from '../config/database';
import { computeAlertKey, alertSeverityFromTitle } from '../utils/alertKey';
import { logTicketActivity } from '../routes/tickets/shared';
import { logger } from '../utils/logger';

/**
 * Aufräumen der Monitoring-Ticket-Flut (NinjaOne). Löscht NIE etwas:
 * - Duplikate zusammenführen: pro Gerät + gleicher Meldung bleibt das älteste
 *   Ticket offen (Zähler = Anzahl), die übrigen werden geschlossen und mit ihm
 *   verknüpft (merged_into_id).
 * - Nach Schweregrad schließen: z. B. alle offenen [INFO]-Alarme.
 */

const MONITORING_SOURCES = ['ninja_webhook', 'ninja_alert'];
const OPEN_STATUSES = ['open', 'in_progress', 'waiting'];

interface OpenMonitoringTicket {
  id: string;
  ticket_number: string;
  title: string;
  device_id: string | null;
  customer_id: string | null;
  customer_name: string | null;
  device_name: string | null;
  created_at: Date;
  alert_count: number | null;
  alert_key: string | null;
  assigned_to: string | null;
  has_comments: boolean;
  description: string | null;
}

export interface CleanupGroup {
  key: string;
  label: string;
  severity: string | null;
  customerName: string | null;
  deviceName: string | null;
  count: number;
  oldest: string;
  newest: string;
}

async function loadOpenMonitoringTickets(organizationId: string): Promise<OpenMonitoringTicket[]> {
  const r = await query(
    `SELECT t.id, t.ticket_number, t.title, t.device_id, t.customer_id, c.name AS customer_name,
            d.display_name AS device_name, t.created_at, t.alert_count, t.alert_key, t.assigned_to,
            EXISTS (SELECT 1 FROM ticket_comments tc WHERE tc.ticket_id = t.id) AS has_comments,
            LEFT(t.description, 600) AS description
       FROM tickets t
       LEFT JOIN customers c ON c.id = t.customer_id
       LEFT JOIN ninjarmm_devices d ON d.id = t.device_id
      WHERE t.organization_id = $1 AND t.source = ANY($2) AND t.status = ANY($3)
      ORDER BY t.created_at ASC`,
    [organizationId, MONITORING_SOURCES, OPEN_STATUSES]
  );
  return r.rows;
}

/** Gerätename aus der automatisch erzeugten Beschreibung („**Gerät:** NAME“ / „Gerät: NAME“). */
export function deviceFromDescription(desc: string | null): string | null {
  const m = (desc || '').match(/Ger(?:ä|ae)t:\**\s*([^\n*]+)/i);
  const name = m?.[1]?.trim();
  return name && !/^unbekannt/i.test(name) ? name : null;
}

function groupKey(t: OpenMonitoringTicket): string {
  // Gerät bevorzugt (ID, sonst Name aus der Beschreibung), erst dann der Kunde —
  // verschiedene Geräte desselben Kunden dürfen nie verschmelzen
  if (t.alert_key) return t.alert_key;
  const device = t.device_id || deviceFromDescription(t.description);
  return computeAlertKey(device || `customer:${t.customer_id || '-'}`, t.title);
}

/** Lesbare Gruppenbeschriftung: Titel ohne Schweregrad, Zeitstempel durch „…“ ersetzt. */
function displayLabel(title: string): string {
  return title
    .replace(/^\s*\[[A-Z]+\]\s*/i, '')
    .replace(/'?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?Z?'?/g, '…')
    .slice(0, 160);
}

function groupTickets(tickets: OpenMonitoringTicket[]): Map<string, OpenMonitoringTicket[]> {
  const groups = new Map<string, OpenMonitoringTicket[]>();
  for (const t of tickets) {
    const k = groupKey(t);
    const list = groups.get(k);
    if (list) list.push(t); else groups.set(k, [t]);
  }
  return groups;
}

export async function previewMonitoringCleanup(organizationId: string) {
  const tickets = await loadOpenMonitoringTickets(organizationId);
  const groups = groupTickets(tickets);
  const bySeverity: Record<string, number> = {};
  for (const t of tickets) {
    const sev = alertSeverityFromTitle(t.title) || 'UNBEKANNT';
    bySeverity[sev] = (bySeverity[sev] || 0) + 1;
  }
  const list: CleanupGroup[] = [...groups.entries()].map(([key, ts]) => {
    const first = ts[0];
    return {
      key,
      label: displayLabel(first.title) || first.title,
      severity: alertSeverityFromTitle(first.title),
      customerName: first.customer_name,
      deviceName: first.device_name || deviceFromDescription(first.description),
      count: ts.length,
      oldest: ts[0].created_at.toISOString(),
      newest: ts[ts.length - 1].created_at.toISOString(),
    };
  }).sort((a, b) => b.count - a.count);

  return {
    totalOpen: tickets.length,
    groupCount: groups.size,
    duplicateCount: [...groups.values()].reduce((s, ts) => s + ts.length - 1, 0),
    bySeverity,
    groups: list.slice(0, 50),
  };
}

export type CleanupMode = 'merge_duplicates' | 'close_severity';

export async function runMonitoringCleanup(
  organizationId: string,
  userId: string,
  opts: { mode: CleanupMode; severities?: string[]; includeWorked?: boolean }
): Promise<{ closed: number; kept: number; skippedWorked: number }> {
  const tickets = await loadOpenMonitoringTickets(organizationId);
  // Tickets, an denen schon jemand arbeitet (Bearbeiter oder Kommentar), bleiben unangetastet,
  // außer es wird ausdrücklich gewünscht
  const isWorked = (t: OpenMonitoringTicket) => !!t.assigned_to || t.has_comments;
  let closed = 0;
  let kept = 0;
  let skippedWorked = 0;

  const close = async (t: OpenMonitoringTicket, solution: string, mergedInto: string | null, meta: Record<string, unknown>) => {
    await query(
      `UPDATE tickets SET status = 'closed', closed_at = NOW(), updated_at = NOW(),
              solution = COALESCE(solution, $2), resolution_type = COALESCE(resolution_type, $5),
              merged_into_id = COALESCE($3, merged_into_id)
        WHERE id = $1 AND organization_id = $4`,
      // Erlaubte Werte laut CHECK: duplicate / resolved_itself
      [t.id, solution, mergedInto, organizationId, mergedInto ? 'duplicate' : 'resolved_itself']
    );
    await logTicketActivity(t.id, userId, null, mergedInto ? 'merged' : 'status_changed', 'open', 'closed', meta);
    closed++;
  };

  if (opts.mode === 'merge_duplicates') {
    for (const [key, ts] of groupTickets(tickets)) {
      if (ts.length < 2) continue;
      // Bevorzugt das Ticket behalten, an dem schon gearbeitet wurde, sonst das älteste
      const keep = ts.find(isWorked) || ts[0];
      let added = 0;
      for (const t of ts) {
        if (t.id === keep.id) continue;
        if (isWorked(t) && !opts.includeWorked) { skippedWorked++; continue; }
        await close(t, `Zusammengeführt mit ${keep.ticket_number} (gleicher Monitoring-Alarm)`, keep.id,
          { reason: 'monitoring_cleanup', mergedInto: keep.ticket_number });
        added += t.alert_count || 1;
      }
      if (added > 0) {
        await query(
          `UPDATE tickets SET alert_key = COALESCE(alert_key, $2), alert_count = COALESCE(alert_count, 1) + $3,
                  last_alert_at = GREATEST(COALESCE(last_alert_at, created_at), $4), updated_at = NOW()
            WHERE id = $1`,
          [keep.id, key, added, ts[ts.length - 1].created_at]
        );
        await logTicketActivity(keep.id, userId, null, 'alert_repeated', String(keep.alert_count || 1),
          String((keep.alert_count || 1) + added), { reason: 'monitoring_cleanup', merged: added });
        kept++;
      }
    }
  } else {
    const wanted = new Set((opts.severities || []).map(s => s.toUpperCase()));
    if (wanted.size === 0) return { closed: 0, kept: 0, skippedWorked: 0 };
    for (const t of tickets) {
      const sev = alertSeverityFromTitle(t.title) || 'UNBEKANNT';
      if (!wanted.has(sev)) continue;
      if (isWorked(t) && !opts.includeWorked) { skippedWorked++; continue; }
      await close(t, `Monitoring-Bereinigung: ${sev}-Alarm gesammelt geschlossen`, null,
        { reason: 'monitoring_cleanup', severity: sev });
    }
  }
  logger.info(`🧹 Monitoring-Bereinigung (${opts.mode}) org ${organizationId}: ${closed} geschlossen, ${skippedWorked} in Arbeit übersprungen`);
  return { closed, kept, skippedWorked };
}
