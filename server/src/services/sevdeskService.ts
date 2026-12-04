import { query } from '../config/database';
import { logger } from '../utils/logger';
import { v4 as uuidv4 } from 'uuid';
import { toSevdeskHtml } from '../utils/sevdeskText';
import { pickUnits, type SevdeskUnits } from '../utils/sevdeskUnits';
export { pickUnits };
export type { SevdeskUnits };

// sevDesk API Base URL
const SEVDESK_API_URL = 'https://my.sevdesk.de/api/v1';

// Types
export interface SevdeskConfig {
  id: string;
  userId: string;
  apiToken: string | null;
  defaultHourlyRate: number;
  paymentTermsDays: number;
  taxRate: number;
  autoSyncCustomers: boolean;
  createAsFinal: boolean;
  /** Wie das sevDesk-Konto `InvoicePos.price` liest: netto oder brutto */
  priceEntryMode: PriceEntryMode;
  lastSyncAt: string | null;
}

export type PriceEntryMode = 'net' | 'gross';

/**
 * sevDesk interpretiert `price` einer Position je nach Kontoeinstellung als
 * Netto- ODER Bruttopreis. Wir rechnen den Nettopreis deshalb in die
 * Erfassungsart des Kontos um (priceNet/priceGross bleiben informativ).
 */
export function toEntryPrice(net: number, taxRate: number, mode: PriceEntryMode): number {
  if (mode === 'gross') return Math.round(net * (1 + taxRate / 100) * 100) / 100;
  return net;
}

export interface SevdeskCustomer {
  id: string;
  customerNumber: string;
  name: string;
  category?: { id: number; name: string };
  email?: string;
  phone?: string;
  // Parent company info for sub-contacts (Ansprechpartner)
  parent?: { id: string; name: string };
  isSubContact?: boolean;
  // Type of customer: 'company' if has company name, 'individual' if only person name
  customerType?: 'company' | 'individual';
}

export interface SevdeskInvoice {
  id: string;
  invoiceNumber: string;
  contact: { id: number; name: string };
  invoiceDate: string;
  status: number;
  sumNet: number;
  sumGross: number;
}

interface TimeEntryForBilling {
  id: string;
  duration: number;
  description: string;
  ticketNumber?: string;
  ticketTitle?: string;
  projectName?: string;
  startTime: string;
}

// Helper to make sevDesk API requests
async function sevdeskFetch(
  apiToken: string,
  endpoint: string,
  options: RequestInit = {}
): Promise<any> {
  const url = `${SEVDESK_API_URL}${endpoint}`;
  logger.info(`sevDesk API call: ${options.method || 'GET'} ${url}`);

  const response = await fetch(url, {
    ...options,
    headers: {
      'Authorization': apiToken,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`sevDesk API error: ${response.status} ${response.statusText}`, errorText);
    let errorMessage = `sevDesk API error: ${response.status}`;
    try {
      const errorData = JSON.parse(errorText);
      errorMessage = errorData.error?.message || errorData.message || errorMessage;
    } catch {
      // Ignore JSON parse errors
    }
    throw new Error(errorMessage);
  }

  return response.json();
}

// ---------------------------------------------------------------------------
// Einheiten (Unity) kommen aus dem sevDesk-Konto — die ID für „Stunde“ ist
// nicht fest dokumentiert (früher hart 9 → bei manchen Konten „Stück“).
// Pro Token einmal geladen und gemerkt; Fallback auf die alten IDs.
// ---------------------------------------------------------------------------
const unitCache = new Map<string, { units: SevdeskUnits; at: number }>();
const UNIT_CACHE_MS = 6 * 60 * 60 * 1000;

export async function getSevdeskUnits(apiToken: string): Promise<SevdeskUnits> {
  const cached = unitCache.get(apiToken);
  if (cached && Date.now() - cached.at < UNIT_CACHE_MS) return cached.units;
  try {
    const res = await sevdeskFetch(apiToken, '/Unity?limit=100');
    const objects = Array.isArray(res?.objects) ? res.objects : [];
    const units = pickUnits(objects);
    logger.info('[sevDesk] Einheiten aus dem Konto', {
      chosen: units,
      available: objects.slice(0, 30).map((o: { id?: unknown; name?: unknown; translationCode?: unknown }) => `${o.id}:${o.name}:${o.translationCode ?? ''}`),
    });
    unitCache.set(apiToken, { units, at: Date.now() });
    return units;
  } catch (error) {
    logger.warn('[sevDesk] Einheiten konnten nicht geladen werden — Fallback Stunde=9/Stück=1', error);
    return { hour: 9, piece: 1, source: 'fallback' };
  }
}

/** 'YYYY-MM-DD' → Date um 12:00 UTC (zeitzonenfester Kalendertag) */
export function ymdNoonUtc(ymd: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)) : new Date(ymd);
}

// Get or create sevDesk config for user
export async function getConfig(userId: string): Promise<SevdeskConfig | null> {
  const result = await query(
    'SELECT * FROM sevdesk_config WHERE user_id = $1',
    [userId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  const row = result.rows[0];
  return {
    id: row.id,
    userId: row.user_id,
    apiToken: row.api_token,
    defaultHourlyRate: parseFloat(row.default_hourly_rate),
    paymentTermsDays: row.payment_terms_days,
    taxRate: parseFloat(row.tax_rate),
    autoSyncCustomers: row.auto_sync_customers,
    createAsFinal: row.create_as_final,
    priceEntryMode: row.price_entry_mode === 'gross' ? 'gross' : 'net',
    lastSyncAt: row.last_sync_at,
  };
}

// Save sevDesk config
export async function saveConfig(
  userId: string,
  config: Partial<Omit<SevdeskConfig, 'id' | 'userId'>>
): Promise<SevdeskConfig> {
  const existing = await getConfig(userId);

  if (existing) {
    // Update existing config
    const updates: string[] = [];
    const values: any[] = [];
    let paramCount = 1;

    if (config.apiToken !== undefined) {
      updates.push(`api_token = $${paramCount++}`);
      values.push(config.apiToken);
    }
    if (config.defaultHourlyRate !== undefined) {
      updates.push(`default_hourly_rate = $${paramCount++}`);
      values.push(config.defaultHourlyRate);
    }
    if (config.paymentTermsDays !== undefined) {
      updates.push(`payment_terms_days = $${paramCount++}`);
      values.push(config.paymentTermsDays);
    }
    if (config.taxRate !== undefined) {
      updates.push(`tax_rate = $${paramCount++}`);
      values.push(config.taxRate);
    }
    if (config.autoSyncCustomers !== undefined) {
      updates.push(`auto_sync_customers = $${paramCount++}`);
      values.push(config.autoSyncCustomers);
    }
    if (config.createAsFinal !== undefined) {
      updates.push(`create_as_final = $${paramCount++}`);
      values.push(config.createAsFinal);
    }
    if (config.priceEntryMode !== undefined) {
      updates.push(`price_entry_mode = $${paramCount++}`);
      values.push(config.priceEntryMode);
    }

    updates.push('updated_at = NOW()');
    values.push(userId);

    await query(
      `UPDATE sevdesk_config SET ${updates.join(', ')} WHERE user_id = $${paramCount}`,
      values
    );

    return (await getConfig(userId))!;
  } else {
    // Create new config
    const id = uuidv4();
    await query(
      `INSERT INTO sevdesk_config (id, user_id, api_token, default_hourly_rate, payment_terms_days, tax_rate, auto_sync_customers, create_as_final)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        userId,
        config.apiToken || null,
        config.defaultHourlyRate || 95.00,
        config.paymentTermsDays || 14,
        config.taxRate || 19.00,
        config.autoSyncCustomers || false,
        config.createAsFinal || false,
      ]
    );

    return (await getConfig(userId))!;
  }
}

// Test sevDesk connection
export async function testConnection(apiToken: string): Promise<{ success: boolean; companyName?: string; error?: string }> {
  try {
    // First try to get SevClient info directly
    const clientResponse = await sevdeskFetch(apiToken, '/SevClient');
    const client = clientResponse.objects?.[0];

    if (client?.name) {
      return {
        success: true,
        companyName: client.name,
      };
    }

    // Fallback: try SevUser endpoint
    const userResponse = await sevdeskFetch(apiToken, '/SevUser');
    const user = userResponse.objects?.[0];

    if (user) {
      // Try different paths for company name
      const companyName =
        user.sevClient?.name ||
        user.client?.name ||
        user.username ||
        'Verbunden';

      return {
        success: true,
        companyName,
      };
    }

    return { success: false, error: 'Keine Benutzerdaten gefunden' };
  } catch (error: any) {
    logger.error('sevDesk testConnection error:', error);
    return { success: false, error: error.message };
  }
}

// Get customers from sevDesk
// sevDesk category IDs: 3 = Customer, 4 = Supplier, 28 = Partner
// Options:
// - showAll: Include all categories (not just customers)
// - includeSuppliers: Include suppliers (category 4)
// - includeSubContacts: Include sub-contacts (Ansprechpartner) with parent info
export async function getSevdeskCustomers(apiToken: string, options?: { includeSuppliers?: boolean; showAll?: boolean; includeSubContacts?: boolean }): Promise<SevdeskCustomer[]> {
  // When showAll is true, don't filter by category at all to get all contacts
  // When includeSuppliers is true, also remove category filter
  // By default, only fetch customers (category 3), not suppliers
  const categoryFilter = (options?.showAll || options?.includeSuppliers) ? '' : '&category[id]=3&category[objectName]=Category';
  const response = await sevdeskFetch(apiToken, `/Contact?depth=1&embed=category,parent${categoryFilter}`);

  // Helper to map contact to SevdeskCustomer
  const mapContact = (contact: any): SevdeskCustomer => {
    const hasParent = contact.parent && contact.parent.id;
    // Detect customer type: 'company' if has company name field, 'individual' if only person name
    const hasCompanyName = contact.name && contact.name.trim() !== '';
    const customerType: 'company' | 'individual' = hasCompanyName ? 'company' : 'individual';
    return {
      id: contact.id,
      customerNumber: contact.customerNumber || '',
      // Build name from company name or person name
      name: contact.name || [contact.surename, contact.familyname].filter(Boolean).join(' ') || `Kontakt ${contact.id}`,
      category: contact.category ? { id: contact.category.id, name: contact.category.name } : undefined,
      email: contact.email,
      phone: contact.phone,
      // Include parent info for sub-contacts
      parent: hasParent ? { id: contact.parent.id.toString(), name: contact.parent.name || '' } : undefined,
      isSubContact: hasParent,
      customerType,
    };
  };

  // If showAll is true, return all contacts (optionally including sub-contacts)
  if (options?.showAll) {
    return (response.objects || [])
      .filter((contact: any) => {
        const isTopLevel = !contact.parent || !contact.parent.id;
        // Include sub-contacts if option is set
        if (options?.includeSubContacts) return true;
        return isTopLevel;
      })
      .map(mapContact);
  }

  // Filter contacts based on options
  const filteredContacts = (response.objects || []).filter((contact: any) => {
    const isTopLevel = !contact.parent || !contact.parent.id;
    // Must have some form of name (company name OR person name)
    const hasAnyName = (contact.name && contact.name.trim() !== '') ||
                       (contact.surename && contact.surename.trim() !== '') ||
                       (contact.familyname && contact.familyname.trim() !== '');

    // Include sub-contacts if option is set, otherwise only top-level
    if (options?.includeSubContacts) {
      return hasAnyName;
    }
    return isTopLevel && hasAnyName;
  });

  return filteredContacts.map(mapContact);
}

// Sync sevDesk customer to local customer
export async function linkCustomerToSevdesk(
  customerId: string,
  sevdeskCustomerId: string
): Promise<void> {
  await query(
    'UPDATE customers SET sevdesk_customer_id = $1 WHERE id = $2',
    [sevdeskCustomerId, customerId]
  );
}

// Offene Zeiten eines Kunden — von ALLEN Mitarbeitern (04.12.2026).
// Vorher nur die des Daten-Eigentümers (te.user_id): Team-Zeiten standen in der
// Abrechnungs-Übersicht, fielen beim Erstellen der Rechnung aber still heraus.
// Gleiche Regeln wie getBillingSummary: Kunde des Daten-Eigentümers (Org-Scope),
// nur abgeschlossene + abrechenbare Einträge, Zeitraum als Kalendertage (der
// letzte Tag zählt mit — vorher fiel er bei 'YYYY-MM-DD' weg).
export async function getUnbilledTimeEntries(
  userId: string,
  customerId: string,
  startDate: string,
  endDate: string
): Promise<TimeEntryForBilling[]> {
  const result = await query(
    `SELECT te.id, te.duration, te.description, te.start_time,
            t.ticket_number, t.title as ticket_title,
            p.name as project_name
     FROM time_entries te
     JOIN projects p ON te.project_id = p.id
     JOIN customers c ON c.id = p.customer_id
     LEFT JOIN tickets t ON te.ticket_id = t.id
     WHERE c.user_id = $1
       AND c.id = $2
       AND te.invoice_export_id IS NULL
       AND te.end_time IS NOT NULL
       AND te.is_billable = true
       AND DATE(te.start_time) >= $3::date
       AND DATE(te.start_time) <= $4::date
     ORDER BY te.start_time`,
    [userId, customerId, startDate, endDate]
  );

  return result.rows.map(row => ({
    id: row.id,
    duration: row.duration,
    description: row.description,
    ticketNumber: row.ticket_number,
    ticketTitle: row.ticket_title,
    projectName: row.project_name,
    startTime: row.start_time,
  }));
}

// Get billing summary by customer
// Helper function to round up seconds to nearest interval (in minutes)
function roundUpToInterval(seconds: number, intervalMinutes: number): number {
  if (intervalMinutes <= 0) return seconds;
  const intervalSeconds = intervalMinutes * 60;
  return Math.ceil(seconds / intervalSeconds) * intervalSeconds;
}

export async function getBillingSummary(
  userId: string,
  startDate: string,
  endDate: string
): Promise<Array<{
  customerId: string;
  customerName: string;
  customerColor: string | null;
  customerLogoUrl: string | null;
  hourlyRate: number | null;
  sevdeskCustomerId: string | null;
  timeRoundingInterval: number;
  paymentTermsDays: number;
  totalSeconds: number;
  totalHours: number;
  roundedSeconds: number;
  roundedHours: number;
  totalAmount: number | null;
  isBilled: boolean;
  hasPositionTemplate: boolean;
  entries: TimeEntryForBilling[];
}>> {
  // Get default hourly rate from config
  const config = await getConfig(userId);
  const defaultRate = config?.defaultHourlyRate || 95;

  // Get ALL entries (billed and unbilled) grouped by customer
  // Only include completed entries (end_time IS NOT NULL) - running entries should not be billed
  // Use DATE() cast to ensure full day inclusion for the end date
  const result = await query(
    `SELECT c.id as customer_id, c.name as customer_name, c.color as customer_color,
            c.logo_url as customer_logo_url, c.hourly_rate, c.sevdesk_customer_id,
            c.time_rounding_interval, c.payment_terms_days, c.sevdesk_position_template,
            te.id as entry_id, te.duration, te.description, te.start_time,
            te.invoice_export_id,
            t.ticket_number, t.title as ticket_title,
            p.name as project_name
     FROM customers c
     JOIN projects p ON p.customer_id = c.id
     JOIN time_entries te ON te.project_id = p.id
     LEFT JOIN tickets t ON te.ticket_id = t.id
     WHERE c.user_id = $1
       AND DATE(te.start_time) >= $2::date
       AND DATE(te.start_time) <= $3::date
       AND te.end_time IS NOT NULL
       AND te.is_billable = true
     ORDER BY c.name, te.start_time`,
    [userId, startDate, endDate]
  );

  // Group by customer AND billing status
  const customerMap = new Map<string, {
    customerId: string;
    customerName: string;
    customerColor: string | null;
    customerLogoUrl: string | null;
    hourlyRate: number | null;
    sevdeskCustomerId: string | null;
    timeRoundingInterval: number;
    paymentTermsDays: number;
    totalSeconds: number;
    roundedSeconds: number;
    isBilled: boolean;
    hasPositionTemplate: boolean;
    entries: TimeEntryForBilling[];
  }>();

  for (const row of result.rows) {
    const isBilled = row.invoice_export_id !== null;
    const key = `${row.customer_id}_${isBilled ? 'billed' : 'unbilled'}`;
    const roundingInterval = row.time_rounding_interval || 15; // Default 15 minutes
    const paymentTermsDays = row.payment_terms_days || 14; // Default 14 days

    if (!customerMap.has(key)) {
      customerMap.set(key, {
        customerId: row.customer_id,
        customerName: row.customer_name,
        customerColor: row.customer_color || null,
        customerLogoUrl: row.customer_logo_url || null,
        hourlyRate: row.hourly_rate ? parseFloat(row.hourly_rate) : null,
        sevdeskCustomerId: row.sevdesk_customer_id,
        timeRoundingInterval: roundingInterval,
        paymentTermsDays: paymentTermsDays,
        totalSeconds: 0,
        roundedSeconds: 0,
        isBilled,
        // Dialog lässt seine Standard-Positionsbeschreibung weg, wenn das
        // Kunden-Template den Text liefert (sonst doppelter Boilerplate)
        hasPositionTemplate: !!(row.sevdesk_position_template && String(row.sevdesk_position_template).trim()),
        entries: [],
      });
    }

    const customer = customerMap.get(key)!;
    const duration = row.duration || 0;
    customer.totalSeconds += duration;
    // Round up each entry individually to the nearest interval
    customer.roundedSeconds += roundUpToInterval(duration, roundingInterval);
    customer.entries.push({
      id: row.entry_id,
      duration: duration,
      description: row.description,
      ticketNumber: row.ticket_number,
      ticketTitle: row.ticket_title,
      projectName: row.project_name,
      startTime: row.start_time,
    });
  }

  // Calculate totals
  return Array.from(customerMap.values()).map(customer => {
    const rate = customer.hourlyRate || defaultRate;
    const totalHours = customer.totalSeconds / 3600;
    const roundedHours = customer.roundedSeconds / 3600;
    return {
      ...customer,
      totalHours: Math.round(totalHours * 100) / 100,
      roundedHours: Math.round(roundedHours * 100) / 100,
      // Amount is calculated based on ROUNDED hours
      totalAmount: rate ? Math.round(roundedHours * rate * 100) / 100 : null,
    };
  });
}

// Custom invoice data interface
interface PositionTemplateContext {
  contractNumber?: string;
  contractTitle?: string;
  customerName?: string;
  projectName?: string; // Per-position; injected before applyTemplate
  periodMonth?: string;
  periodYear?: string;
  periodLabel?: string;
  reportFilename?: string;
}

interface CustomInvoiceData {
  header?: string;
  headText?: string;
  footText?: string;
  positions?: Array<{
    title: string;
    description: string;
    hours: number;
    amount: number;
    hourlyRate?: number;
    isHeader?: boolean; // Header positions have quantity 0 and display as bold
    // Weiterberechnungen (Lizenzen/Hardware): Menge × Einzelpreis, Einheit Stück
    quantity?: number;
    unitPrice?: number;
  }>;
  // Per-customer free-text template appended to every position's `text` after
  // placeholder substitution. {unknown} placeholders stay as-is so typos are
  // immediately visible in the output.
  positionTemplate?: string;
  templateContext?: PositionTemplateContext;
  /** Rechnungsdatum YYYY-MM-DD (Standard: heute) */
  invoiceDate?: string;
}

// Substitute {placeholder} occurrences. Unknown keys are left unchanged.
function applyTemplate(template: string, ctx: Record<string, string | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => ctx[key] ?? `{${key}}`);
}

// Resolve the per-customer position-text by appending the rendered template
// (if any) to the position's own description. Header positions are skipped —
// they typically already serve as section dividers and adding a contract
// reference under each one would feel spammy.
function buildPositionText(
  baseText: string | null | undefined,
  template: string | undefined,
  ctx: PositionTemplateContext,
  projectName?: string,
): string {
  const tmpl = template?.trim();
  if (!tmpl) return baseText ?? '';
  const rendered = applyTemplate(tmpl, { ...ctx, projectName: projectName ?? ctx.projectName ?? '' });
  // Doppelte Texte vermeiden: steckt das gerenderte Template schon in der
  // Beschreibung (oder umgekehrt — z.B. weil der Dialog denselben Boilerplate
  // vorbefüllt hat), nur die längere Variante behalten statt beide anzuhängen
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  if (baseText && baseText.trim()) {
    const nBase = norm(baseText);
    const nRendered = norm(rendered);
    if (nBase.includes(nRendered)) return baseText;
    if (nRendered.includes(nBase)) return rendered;
  }
  return [baseText, rendered].filter(s => s && s.length > 0).join('\n\n');
}

/**
 * Stellt sicher, dass der sevDesk-Kontakt eine E-Mail-Adresse trägt.
 * Hintergrund: sevDesk befüllt die Empfänger-Adresse beim (E-)Rechnungs-
 * Versand aus dem Kontakt (CommunicationWay type EMAIL) — fehlt sie, steht
 * dort die eigene Absender-Adresse vorausgefüllt. Best effort: Fehler hier
 * blockieren die Rechnungserstellung nie.
 */
export async function ensureContactEmail(
  apiToken: string,
  sevdeskContactId: string,
  email: string | null | undefined,
  /** Rechnungs-E-Mail: auch ergänzen, wenn der Kontakt schon ANDERE Adressen hat */
  isBillingEmail = false
): Promise<void> {
  const trimmedEmail = email?.trim();
  if (!trimmedEmail) return;
  try {
    const existing = await sevdeskFetch(
      apiToken,
      `/CommunicationWay?contact[id]=${encodeURIComponent(sevdeskContactId)}&contact[objectName]=Contact&type=EMAIL`
    );
    const ways: Array<{ value?: string }> = Array.isArray(existing?.objects) ? existing.objects : [];
    if (ways.some(w => (w.value ?? '').trim().toLowerCase() === trimmedEmail.toLowerCase())) return;
    // Allgemeine Kunden-Mail nur, wenn der Kontakt noch GAR KEINE hat (wie bisher);
    // eine gepflegte Rechnungs-E-Mail wird immer ergänzt.
    if (ways.length > 0 && !isBillingEmail) return;
    const makeMain = ways.length === 0;

    await sevdeskFetch(apiToken, '/CommunicationWay', {
      method: 'POST',
      body: JSON.stringify({
        contact: { id: parseInt(sevdeskContactId, 10), objectName: 'Contact' },
        type: 'EMAIL',
        value: trimmedEmail,
        // Hauptadresse nur, wenn es noch keine gibt — eine bestehende Hauptadresse
        // überschreiben wir nicht ungefragt
        main: makeMain ? 1 : 0,
        key: { id: 2, objectName: 'CommunicationWayKey' }, // 2 = Arbeit
      }),
    });
    logger.info(`sevDesk-Kontakt ${sevdeskContactId}: E-Mail ${trimmedEmail} als CommunicationWay hinterlegt (E-Rechnungs-Empfänger)`);
  } catch (err: any) {
    logger.error(`ensureContactEmail für Kontakt ${sevdeskContactId} fehlgeschlagen (nicht blockierend): ${err.message}`);
  }
}

// Create invoice in sevDesk
export async function createInvoice(
  apiToken: string,
  config: SevdeskConfig,
  sevdeskCustomerId: string,
  entries: TimeEntryForBilling[],
  hourlyRate: number,
  periodStart: string,
  periodEnd: string,
  customData?: CustomInvoiceData
): Promise<{ invoiceId: string; invoiceNumber: string; expectedNet: number }> {
  // Format the period for display
  // Kalendertage auf 12:00 UTC verankern — Mitternacht UTC kann je nach
  // Zeitzone von sevDesk/Server auf den Vortag kippen
  const startDate = ymdNoonUtc(periodStart);
  const endDate = ymdNoonUtc(periodEnd);
  const periodLabel = `${startDate.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })} - ${endDate.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })}`;

  logger.info(`Creating sevDesk invoice for contact ${sevdeskCustomerId}, period ${periodLabel}, ${entries.length} entries`);
  logger.info('Custom data provided:', { provided: !!customData, customPositions: customData?.positions?.length || 0 });

  const units = await getSevdeskUnits(apiToken);
  // Create invoice positions - use custom positions if provided, otherwise create from entries
  let positions: any[];

  const templateCtx: PositionTemplateContext = customData?.templateContext ?? {};

  if (customData?.positions && customData.positions.length > 0) {
    // Use grouped positions from frontend
    logger.info('Using custom grouped positions');
    positions = customData.positions.map((pos, index) => {
      // Header positions (quantity 0) are displayed as bold headers in sevDesk.
      // NUR explizite Überschriften — vorher wurde jede Position mit 0 Stunden
      // (also auch jede Weiterberechnung!) zur 0-€-Überschrift.
      const isExpense = !pos.isHeader && (pos.hours || 0) === 0 && ((pos.quantity ?? 0) > 0 || (pos.amount ?? 0) !== 0);
      if (isExpense) {
        const qty = pos.quantity && pos.quantity > 0 ? pos.quantity : 1;
        const unitPrice = pos.unitPrice ?? Math.round(((pos.amount ?? 0) / qty) * 100) / 100;
        return {
          objectName: 'InvoicePos',
          mapAll: true,
          quantity: qty,
          price: unitPrice,
          name: pos.title,
          text: pos.description || null,
          unity: { id: units.piece, objectName: 'Unity' },
          taxRate: config.taxRate,
          positionNumber: index,
        };
      }
      if (pos.isHeader || pos.hours === 0) {
        return {
          objectName: 'InvoicePos',
          mapAll: true,
          quantity: 0,
          price: 0,
          name: pos.title,
          text: pos.description || null,
          unity: { id: units.piece, objectName: 'Unity' },
          taxRate: config.taxRate,
          positionNumber: index,
        };
      }

      // Regular positions with hours — append per-customer template
      const posHourlyRate = pos.hourlyRate || hourlyRate;
      return {
        objectName: 'InvoicePos',
        mapAll: true,
        quantity: Math.round(pos.hours * 100) / 100,
        price: posHourlyRate,
        name: pos.title,
        text: buildPositionText(pos.description, customData.positionTemplate, templateCtx, pos.title) || null,
        unity: { id: units.hour, objectName: 'Unity' },
        taxRate: config.taxRate,
        positionNumber: index,
      };
    });
  } else {
    // Fallback: create positions from individual entries
    logger.info('Using individual entry positions (fallback)');
    positions = entries.map((entry, index) => {
      const hours = entry.duration / 3600;
      let name = entry.description || 'Dienstleistung';

      if (entry.ticketNumber) {
        name = `${entry.ticketNumber}: ${entry.ticketTitle || entry.description || 'Support'}`;
      } else if (entry.projectName) {
        name = `${entry.projectName}: ${entry.description || 'Arbeitszeit'}`;
      }

      return {
        objectName: 'InvoicePos',
        mapAll: true,
        quantity: Math.round(hours * 100) / 100,
        price: hourlyRate,
        name: name,
        text: buildPositionText(null, customData?.positionTemplate, templateCtx, entry.projectName) || null,
        unity: { id: units.hour, objectName: 'Unity' },
        taxRate: config.taxRate,
        positionNumber: index + 1,
      };
    });
  }

  // Use custom texts if provided, otherwise use defaults
  const invoiceHeader = customData?.header || `Leistungen ${periodLabel}`;
  const invoiceHeadText = customData?.headText || `Abrechnung für den Zeitraum ${periodLabel}`;
  const invoiceFootText = customData?.footText || 'Vielen Dank für Ihr Vertrauen.';

  // Validate sevdesk_customer_id is a non-empty numeric string. parseInt is
  // forgiving (returns NaN silently), and sevDesk accepts invoices without a
  // valid contact-link instead of rejecting them — symptom is a draft invoice
  // with an empty "Kunde"-field that needs manual selection.
  const trimmedSevdeskId = String(sevdeskCustomerId ?? '').trim();
  const sevdeskContactIdNumeric = parseInt(trimmedSevdeskId, 10);
  if (!trimmedSevdeskId || !Number.isFinite(sevdeskContactIdNumeric) || String(sevdeskContactIdNumeric) !== trimmedSevdeskId) {
    throw new Error(`sevdeskCustomerId ist nicht gültig: "${sevdeskCustomerId}". Bitte den Kunden erneut mit sevdesk verknüpfen.`);
  }

  // Fetch required data: SevUser (for contactPerson), contact with address
  const [userResponse, contactResponse, addressResponse] = await Promise.all([
    sevdeskFetch(apiToken, '/SevUser'),
    sevdeskFetch(apiToken, `/Contact/${trimmedSevdeskId}`),
    sevdeskFetch(apiToken, `/ContactAddress?contact[id]=${trimmedSevdeskId}&contact[objectName]=Contact`),
  ]);

  const sevUser = userResponse.objects?.[0];
  if (!sevUser) {
    throw new Error('Could not get sevDesk user for contactPerson');
  }

  // sevdesk returns /Contact/{id} as either { objects: contact } or
  // { objects: [contact] } depending on endpoint/version. Handle both.
  const rawContact = contactResponse.objects;
  const contact = Array.isArray(rawContact) ? rawContact[0] : rawContact;
  const addresses = addressResponse.objects || [];
  const mainAddress = addresses[0] || {};

  logger.info('[sevDesk] Contact resolved', {
    sevdeskCustomerId: trimmedSevdeskId,
    contactIsArray: Array.isArray(rawContact),
    contactKeys: contact ? Object.keys(contact) : [],
    contactName: contact?.name,
    contactSurename: contact?.surename,
    contactFamilyname: contact?.familyname,
    addressCount: addresses.length,
  });

  // Build address fields
  const addressName = contact?.name || `${contact?.surename || ''} ${contact?.familyname || ''}`.trim() || '';
  const addressStreet = mainAddress.street || null;
  const addressZip = mainAddress.zip || null;
  const addressCity = mainAddress.city || null;

  // Build combined address
  const addressParts: string[] = [];
  if (addressName) addressParts.push(addressName);
  if (addressStreet) addressParts.push(addressStreet);
  if (addressZip || addressCity) addressParts.push([addressZip, addressCity].filter(Boolean).join(' '));
  const fullAddress = addressParts.join('\n');

  logger.info('[sevDesk] Using SevUser as contactPerson:', sevUser.id);
  logger.info('[sevDesk] Address:', fullAddress);

  // Use Unix timestamp for date (like the quote creation)
  const invoiceDateTimestamp = Math.floor((customData?.invoiceDate ? ymdNoonUtc(customData.invoiceDate) : new Date()).getTime() / 1000);
  const taxRate = config.taxRate || 19;

  // Build invoice data structure matching sevDesk format (similar to quote creation)
  const invoiceData: Record<string, unknown> = {
    invoice: {
      objectName: 'Invoice',
      contact: {
        id: sevdeskContactIdNumeric,
        objectName: 'Contact',
      },
      invoiceDate: invoiceDateTimestamp,
      // Leistungszeitraum: sevDesk zeigt deliveryDate + deliveryDateUntil
      // als Zeitraum ("Lieferdatum") auf der Rechnung an
      deliveryDate: Math.floor(startDate.getTime() / 1000),
      deliveryDateUntil: Math.floor(endDate.getTime() / 1000),
      header: invoiceHeader,
      // HTML-Felder: Zeilenumbrüche/Leerzeilen sonst im PDF verloren
      headText: toSevdeskHtml(invoiceHeadText),
      footText: toSevdeskHtml(invoiceFootText),
      timeToPay: config.paymentTermsDays,
      discount: 0,
      status: config.createAsFinal ? 200 : 100,
      // Address fields
      addressName: addressName,
      addressStreet: addressStreet,
      addressZip: addressZip,
      addressCity: addressCity,
      address: fullAddress,
      addressCountry: {
        id: mainAddress.country?.id || 1,
        objectName: 'StaticCountry',
      },
      // Contact person (SevUser, not Contact)
      contactPerson: {
        id: parseInt(sevUser.id),
        objectName: 'SevUser',
      },
      taxRate: 0,
      taxType: null,
      taxRule: {
        id: 1,
        objectName: 'TaxRule',
      },
      invoiceType: 'RE',
      currency: 'EUR',
      showNet: true,
      mapAll: true,
      version: 0,
      smallSettlement: false,
    },
    invoicePosSave: positions.map((pos, index) => ({
      quantity: pos.quantity,
      price: toEntryPrice(Number(pos.price) || 0, Number(pos.taxRate) || taxRate, config.priceEntryMode),
      priceNet: pos.price,
      priceTax: 0,
      priceGross: pos.price * (1 + taxRate / 100),
      name: pos.name || null,
      unity: pos.unity ?? { id: units.hour, objectName: 'Unity' },
      positionNumber: index,
      text: pos.text || '',
      discount: null,
      taxRate: taxRate,
      objectName: 'InvoicePos',
      mapAll: true,
    })),
    invoicePosDelete: null,
  };

  // Convert to form-urlencoded format (like quote creation)
  const formBody = objectToFormData(invoiceData);

  logger.info('[sevDesk] Creating invoice — contact link:', {
    contactId: sevdeskContactIdNumeric,
    addressName,
    addressStreet,
    addressZip,
    addressCity,
  });
  logger.info('[sevDesk] Form body (first 500 chars):', formBody.substring(0, 500));

  // Create invoice with retry mechanism
  let response: Response;
  let retries = 0;
  const maxRetries = 3;

  while (retries < maxRetries) {
    try {
      response = await fetch(`${SEVDESK_API_URL}/Invoice/Factory/saveInvoice`, {
        method: 'POST',
        headers: {
          'Authorization': apiToken,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formBody,
      });

      const responseText = await response.text();
      logger.info('[sevDesk] Response:', { status: response.status, body: responseText.substring(0, 500) });

      if (!response.ok) {
        const errorMessage = responseText;
        // Check if retryable error
        if (errorMessage.includes('Correct number abort') && retries < maxRetries - 1) {
          retries++;
          logger.info(`Invoice creation attempt ${retries} failed, retrying in ${retries * 2000}ms...`);
          await new Promise(resolve => setTimeout(resolve, retries * 2000));
          continue;
        }
        // sevDesk liefert JSON {error:{message}} — nur die Meldung weitergeben
        let detail = responseText;
        try {
          const parsed = JSON.parse(responseText) as { error?: { message?: string } };
          if (parsed?.error?.message) detail = parsed.error.message;
        } catch { /* kein JSON */ }
        throw new Error(`sevDesk hat die Rechnung abgelehnt: ${detail.slice(0, 300)}`);
      }

      const invoiceResponse = JSON.parse(responseText) as { objects: { invoice: { id: string; invoiceNumber: string } } };
      const invoiceId = invoiceResponse.objects.invoice.id;
      const invoiceNumber = invoiceResponse.objects.invoice.invoiceNumber;

      logger.info('[sevDesk] Invoice created:', { invoiceId, invoiceNumber });

      // Erwartete Nettosumme (für die Gegenprobe nach dem Anlegen)
      const expectedNet = Math.round(
        positions.reduce((sum: number, p: { quantity?: number; price?: number }) => sum + (Number(p.quantity) || 0) * (Number(p.price) || 0), 0) * 100
      ) / 100;

      return {
        invoiceId,
        invoiceNumber,
        expectedNet,
      };
    } catch (error: any) {
      if (error.message?.includes('Correct number abort') && retries < maxRetries - 1) {
        retries++;
        logger.info(`Invoice creation attempt ${retries} failed:`, error.message);
        await new Promise(resolve => setTimeout(resolve, retries * 2000));
        continue;
      }
      throw error;
    }
  }

  throw new Error('Failed to create invoice after maximum retries');
}

// Record invoice export
export async function recordInvoiceExport(
  userId: string,
  customerId: string,
  entryIds: string[],
  sevdeskInvoiceId: string | null,
  sevdeskInvoiceNumber: string | null,
  periodStart: string,
  periodEnd: string,
  totalHours: number,
  totalAmount: number
): Promise<string> {
  const exportId = uuidv4();

  await query(
    `INSERT INTO invoice_exports (id, user_id, customer_id, sevdesk_invoice_id, sevdesk_invoice_number, period_start, period_end, total_hours, total_amount, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [exportId, userId, customerId, sevdeskInvoiceId, sevdeskInvoiceNumber, periodStart, periodEnd, totalHours, totalAmount, 'draft']
  );

  // Mark time entries as billed
  if (entryIds.length > 0) {
    await query(
      `UPDATE time_entries SET invoice_export_id = $1 WHERE id = ANY($2)`,
      [exportId, entryIds]
    );
  }

  return exportId;
}

// Get invoice exports for a user
export async function getInvoiceExports(
  userId: string,
  limit: number = 50
): Promise<Array<{
  id: string;
  customerId: string;
  customerName: string;
  sevdeskInvoiceNumber: string | null;
  periodStart: string;
  periodEnd: string;
  totalHours: number;
  totalAmount: number;
  status: string;
  createdAt: string;
}>> {
  const result = await query(
    `SELECT ie.*, c.name as customer_name
     FROM invoice_exports ie
     JOIN customers c ON ie.customer_id = c.id
     WHERE ie.user_id = $1
     ORDER BY ie.created_at DESC
     LIMIT $2`,
    [userId, limit]
  );

  return result.rows.map(row => ({
    id: row.id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    sevdeskInvoiceNumber: row.sevdesk_invoice_number,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    totalHours: parseFloat(row.total_hours),
    totalAmount: parseFloat(row.total_amount),
    status: row.status,
    createdAt: row.created_at,
  }));
}

// Delete an invoice export (undo billing)
export async function deleteInvoiceExport(
  userId: string,
  exportId: string
): Promise<void> {
  // First, verify the export exists and belongs to this user
  const exportResult = await query(
    `SELECT id FROM invoice_exports WHERE id = $1 AND user_id = $2`,
    [exportId, userId]
  );

  if (exportResult.rows.length === 0) {
    throw new Error('Export not found');
  }

  // Start transaction
  await query('BEGIN');

  try {
    // Unlink time entries from this export (set invoice_export_id to NULL)
    await query(
      `UPDATE time_entries SET invoice_export_id = NULL WHERE invoice_export_id = $1`,
      [exportId]
    );

    // Delete the export record
    await query(
      `DELETE FROM invoice_exports WHERE id = $1 AND user_id = $2`,
      [exportId, userId]
    );

    await query('COMMIT');
  } catch (error) {
    await query('ROLLBACK');
    throw error;
  }
}

// Types for sevDesk documents
export interface SevdeskInvoiceDetail {
  id: string;
  invoiceNumber: string;
  contact: {
    id: string;
    name: string;
  };
  invoiceDate: string;
  deliveryDate: string | null;
  status: number; // 100=Draft, 200=Open, 1000=Paid
  statusName: string;
  header: string;
  headText: string | null;
  footText: string | null;
  sumNet: number;
  sumGross: number;
  sumTax: number;
  currency: string;
  positions: Array<{
    id: string;
    name: string;
    text: string | null;
    quantity: number;
    price: number;
    sumNet: number;
  }>;
}

export interface SevdeskQuoteDetail {
  id: string;
  quoteNumber: string;
  contact: {
    id: string;
    name: string;
  };
  quoteDate: string;
  status: number;
  statusName: string;
  header: string;
  headText: string | null;
  footText: string | null;
  sumNet: number;
  sumGross: number;
  currency: string;
  positions: Array<{
    id: string;
    name: string;
    text: string | null;
    quantity: number;
    price: number;
    sumNet: number;
  }>;
}

// Voucher (Beleg) interface
export interface SevdeskVoucherDetail {
  id: string;
  voucherNumber: string;
  voucherDate: string;
  description: string;
  status: number;
  statusName: string;
  voucherType: string; // VOU = Beleg, VOU_R = Recurring
  creditDebit: string; // C = Credit (Gutschrift), D = Debit (Ausgabe)
  supplier: {
    id: string;
    name: string;
  } | null;
  sumNet: number;
  sumGross: number;
  sumTax: number;
  taxRate: number;
  currency: string;
  paidAt: string | null;
  document: {
    id: string;
    filename: string;
  } | null;
}

// Get status name for invoices
function getInvoiceStatusName(status: number): string {
  switch (status) {
    case 50: return 'Deaktiviert';
    case 100: return 'Entwurf';
    case 200: return 'Offen';
    case 750: return 'Teilbezahlt';
    case 1000: return 'Bezahlt';
    default: return `Status ${status}`;
  }
}

// Get status name for quotes/orders
function getQuoteStatusName(status: number): string {
  switch (status) {
    case 100: return 'Entwurf';
    case 200: return 'Gesendet';
    case 300: return 'Bestätigt';
    case 500: return 'Teilberechnet';
    case 750: return 'Abgeschlossen';
    case 1000: return 'Storniert';
    default: return `Status ${status}`;
  }
}

// Get status name for vouchers
function getVoucherStatusName(status: number): string {
  switch (status) {
    case 50: return 'Entwurf';
    case 100: return 'Unpaid';
    case 1000: return 'Bezahlt';
    default: return `Status ${status}`;
  }
}

// Get invoices from sevDesk
export async function getInvoices(
  apiToken: string,
  options: {
    limit?: number;
    offset?: number;
    contactId?: string;
    status?: number;
    startDate?: string;
    endDate?: string;
  } = {}
): Promise<SevdeskInvoiceDetail[]> {
  const params = new URLSearchParams();
  params.append('depth', '1');
  params.append('embed', 'contact');
  // Sort by invoice date descending (newest first)
  params.append('countAll', 'true');

  if (options.limit) params.append('limit', options.limit.toString());
  if (options.offset) params.append('offset', options.offset.toString());
  if (options.contactId) params.append('contact[id]', options.contactId);
  if (options.status) params.append('status', options.status.toString());
  if (options.startDate) params.append('startDate', options.startDate);
  if (options.endDate) params.append('endDate', options.endDate);

  const response = await sevdeskFetch(apiToken, `/Invoice?${params.toString()}`);

  // Sort by invoiceDate descending (newest first) since sevDesk doesn't guarantee order
  const invoices = (response.objects || []).map((inv: any) => ({
    id: inv.id?.toString(),
    invoiceNumber: inv.invoiceNumber || '',
    contact: inv.contact ? {
      id: inv.contact.id?.toString(),
      name: inv.contact.name || 'Unbekannt',
    } : { id: '', name: 'Unbekannt' },
    invoiceDate: inv.invoiceDate,
    deliveryDate: inv.deliveryDate,
    status: parseInt(inv.status) || 0,
    statusName: getInvoiceStatusName(parseInt(inv.status) || 0),
    header: inv.header || '',
    headText: inv.headText,
    footText: inv.footText,
    sumNet: parseFloat(inv.sumNet) || 0,
    sumGross: parseFloat(inv.sumGross) || 0,
    sumTax: parseFloat(inv.sumTax) || 0,
    currency: inv.currency || 'EUR',
    positions: [], // Will be loaded separately if needed
  }));

  // Sort by date descending
  invoices.sort((a: SevdeskInvoiceDetail, b: SevdeskInvoiceDetail) => {
    const dateA = a.invoiceDate ? new Date(a.invoiceDate).getTime() : 0;
    const dateB = b.invoiceDate ? new Date(b.invoiceDate).getTime() : 0;
    return dateB - dateA;
  });

  return invoices;
}

// Get single invoice with positions
export async function getInvoiceWithPositions(
  apiToken: string,
  invoiceId: string
): Promise<SevdeskInvoiceDetail | null> {
  const invoiceResponse = await sevdeskFetch(apiToken, `/Invoice/${invoiceId}?depth=1&embed=contact`);

  // sevDesk API returns different formats:
  // - For lists: { objects: [...] }
  // - For single item by ID: { objects: { ... } } (single object, not array)
  let inv = invoiceResponse.objects;

  // Handle case where objects is an array (some API versions)
  if (Array.isArray(inv)) {
    inv = inv[0];
  }

  logger.info('Invoice response type:', { type: typeof inv, kind: Array.isArray(invoiceResponse.objects) ? 'array' : 'object' });

  if (!inv) {
    logger.error('No invoice data in response:', invoiceResponse);
    return null;
  }

  // Get positions - sevDesk requires both invoice[id] and invoice[objectName]
  const positionsResponse = await sevdeskFetch(apiToken, `/InvoicePos?invoice[id]=${invoiceId}&invoice[objectName]=Invoice`);

  return {
    id: inv.id?.toString(),
    invoiceNumber: inv.invoiceNumber || '',
    contact: inv.contact ? {
      id: inv.contact.id?.toString(),
      name: inv.contact.name || 'Unbekannt',
    } : { id: '', name: 'Unbekannt' },
    invoiceDate: inv.invoiceDate,
    deliveryDate: inv.deliveryDate,
    status: parseInt(inv.status) || 0,
    statusName: getInvoiceStatusName(parseInt(inv.status) || 0),
    header: inv.header || '',
    headText: inv.headText,
    footText: inv.footText,
    sumNet: parseFloat(inv.sumNet) || 0,
    sumGross: parseFloat(inv.sumGross) || 0,
    sumTax: parseFloat(inv.sumTax) || 0,
    currency: inv.currency || 'EUR',
    positions: (positionsResponse.objects || []).map((pos: any) => ({
      id: pos.id?.toString(),
      name: pos.name || '',
      text: pos.text || null,
      quantity: parseFloat(pos.quantity) || 0,
      price: parseFloat(pos.price) || 0,
      sumNet: parseFloat(pos.sumNet) || 0,
    })),
  };
}

// Get quotes/offers from sevDesk
export async function getQuotes(
  apiToken: string,
  options: {
    limit?: number;
    offset?: number;
    contactId?: string;
    status?: number;
  } = {}
): Promise<SevdeskQuoteDetail[]> {
  const params = new URLSearchParams();
  params.append('depth', '1');
  params.append('embed', 'contact');
  params.append('countAll', 'true');

  if (options.limit) params.append('limit', options.limit.toString());
  if (options.offset) params.append('offset', options.offset.toString());
  if (options.contactId) params.append('contact[id]', options.contactId);
  if (options.status) params.append('status', options.status.toString());

  const response = await sevdeskFetch(apiToken, `/Order?${params.toString()}`);

  const quotes = (response.objects || []).map((quote: any) => ({
    id: quote.id?.toString(),
    quoteNumber: quote.orderNumber || '',
    contact: quote.contact ? {
      id: quote.contact.id?.toString(),
      name: quote.contact.name || 'Unbekannt',
    } : { id: '', name: 'Unbekannt' },
    quoteDate: quote.orderDate,
    status: parseInt(quote.status) || 0,
    statusName: getQuoteStatusName(parseInt(quote.status) || 0),
    header: quote.header || '',
    headText: quote.headText,
    footText: quote.footText,
    sumNet: parseFloat(quote.sumNet) || 0,
    sumGross: parseFloat(quote.sumGross) || 0,
    currency: quote.currency || 'EUR',
    positions: [],
  }));

  // Sort by date descending (newest first)
  quotes.sort((a: SevdeskQuoteDetail, b: SevdeskQuoteDetail) => {
    const dateA = a.quoteDate ? new Date(a.quoteDate).getTime() : 0;
    const dateB = b.quoteDate ? new Date(b.quoteDate).getTime() : 0;
    return dateB - dateA;
  });

  return quotes;
}

// Get single quote with positions
export async function getQuoteWithPositions(
  apiToken: string,
  quoteId: string
): Promise<SevdeskQuoteDetail | null> {
  const quoteResponse = await sevdeskFetch(apiToken, `/Order/${quoteId}?depth=1&embed=contact`);

  // sevDesk API returns different formats:
  // - For lists: { objects: [...] }
  // - For single item by ID: { objects: { ... } } (single object, not array)
  let quote = quoteResponse.objects;

  // Handle case where objects is an array (some API versions)
  if (Array.isArray(quote)) {
    quote = quote[0];
  }

  logger.info('Quote response type:', { type: typeof quote, kind: Array.isArray(quoteResponse.objects) ? 'array' : 'object' });

  if (!quote) {
    logger.error('No quote data in response:', quoteResponse);
    return null;
  }

  // Get positions - sevDesk requires both order[id] and order[objectName]
  const positionsResponse = await sevdeskFetch(apiToken, `/OrderPos?order[id]=${quoteId}&order[objectName]=Order`);

  return {
    id: quote.id?.toString(),
    quoteNumber: quote.orderNumber || '',
    contact: quote.contact ? {
      id: quote.contact.id?.toString(),
      name: quote.contact.name || 'Unbekannt',
    } : { id: '', name: 'Unbekannt' },
    quoteDate: quote.orderDate,
    status: parseInt(quote.status) || 0,
    statusName: getQuoteStatusName(parseInt(quote.status) || 0),
    header: quote.header || '',
    headText: quote.headText,
    footText: quote.footText,
    sumNet: parseFloat(quote.sumNet) || 0,
    sumGross: parseFloat(quote.sumGross) || 0,
    currency: quote.currency || 'EUR',
    positions: (positionsResponse.objects || []).map((pos: any) => ({
      id: pos.id?.toString(),
      name: pos.name || '',
      text: pos.text || null,
      quantity: parseFloat(pos.quantity) || 0,
      price: parseFloat(pos.price) || 0,
      sumNet: parseFloat(pos.sumNet) || 0,
    })),
  };
}

// ============================================
// Voucher (Beleg) Functions
// ============================================

// Get vouchers from sevDesk
export async function getVouchers(
  apiToken: string,
  options: {
    limit?: number;
    offset?: number;
    status?: number;
    creditDebit?: 'C' | 'D'; // C = Credit, D = Debit
  } = {}
): Promise<SevdeskVoucherDetail[]> {
  const params = new URLSearchParams();
  params.append('depth', '1');
  params.append('embed', 'supplier,document');
  params.append('countAll', 'true');

  if (options.limit) params.append('limit', options.limit.toString());
  if (options.offset) params.append('offset', options.offset.toString());
  if (options.status) params.append('status', options.status.toString());
  if (options.creditDebit) params.append('creditDebit', options.creditDebit);

  const response = await sevdeskFetch(apiToken, `/Voucher?${params.toString()}`);

  const vouchers = (response.objects || []).map((v: any) => ({
    id: v.id?.toString(),
    voucherNumber: v.voucherNumber || v.description || '',
    voucherDate: v.voucherDate,
    description: v.description || '',
    status: parseInt(v.status) || 0,
    statusName: getVoucherStatusName(parseInt(v.status) || 0),
    voucherType: v.voucherType || 'VOU',
    creditDebit: v.creditDebit || 'D',
    supplier: v.supplier ? {
      id: v.supplier.id?.toString(),
      name: v.supplier.name || 'Unbekannt',
    } : null,
    sumNet: parseFloat(v.sumNet) || 0,
    sumGross: parseFloat(v.sumGross) || 0,
    sumTax: parseFloat(v.sumTax) || 0,
    taxRate: parseFloat(v.taxRate) || 0,
    currency: v.currency || 'EUR',
    paidAt: v.paidDate || null,
    document: v.document ? {
      id: v.document.id?.toString(),
      filename: v.document.filename || '',
    } : null,
  }));

  // Sort by date descending (newest first)
  vouchers.sort((a: SevdeskVoucherDetail, b: SevdeskVoucherDetail) => {
    const dateA = a.voucherDate ? new Date(a.voucherDate).getTime() : 0;
    const dateB = b.voucherDate ? new Date(b.voucherDate).getTime() : 0;
    return dateB - dateA;
  });

  return vouchers;
}

// Get single voucher details
export async function getVoucherDetail(
  apiToken: string,
  voucherId: string
): Promise<SevdeskVoucherDetail | null> {
  const response = await sevdeskFetch(apiToken, `/Voucher/${voucherId}?depth=1&embed=supplier,document`);

  let v = response.objects;
  if (Array.isArray(v)) {
    v = v[0];
  }

  if (!v) {
    return null;
  }

  return {
    id: v.id?.toString(),
    voucherNumber: v.voucherNumber || v.description || '',
    voucherDate: v.voucherDate,
    description: v.description || '',
    status: parseInt(v.status) || 0,
    statusName: getVoucherStatusName(parseInt(v.status) || 0),
    voucherType: v.voucherType || 'VOU',
    creditDebit: v.creditDebit || 'D',
    supplier: v.supplier ? {
      id: v.supplier.id?.toString(),
      name: v.supplier.name || 'Unbekannt',
    } : null,
    sumNet: parseFloat(v.sumNet) || 0,
    sumGross: parseFloat(v.sumGross) || 0,
    sumTax: parseFloat(v.sumTax) || 0,
    taxRate: parseFloat(v.taxRate) || 0,
    currency: v.currency || 'EUR',
    paidAt: v.paidDate || null,
    document: v.document ? {
      id: v.document.id?.toString(),
      filename: v.document.filename || '',
    } : null,
  };
}

// Download original voucher PDF/image from sevDesk. Voucher hat ein
// embedded document-Objekt (via embed=document), darin liegt die ID. Wir
// nutzen den /Document/{id}/file-Endpoint, der das Roh-File als Binary
// ausliefert (nicht JSON). Returns null wenn kein document vorhanden ist
// (kann bei manuell angelegten Vouchers ohne Datei passieren).
export async function downloadVoucherFile(
  apiToken: string,
  voucherDocumentId: string,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const url = `${SEVDESK_API_URL}/Document/${voucherDocumentId}/file`;
  const response = await fetch(url, {
    method: 'GET',
    headers: { 'Authorization': apiToken },
  });
  if (!response.ok) {
    if (response.status === 404) return null;
    throw new Error(`sevDesk Document download failed: ${response.status} ${response.statusText}`);
  }
  const mimeType = response.headers.get('content-type') || 'application/pdf';
  const arrayBuffer = await response.arrayBuffer();
  return { buffer: Buffer.from(arrayBuffer), mimeType };
}

// Upload voucher file to sevDesk
export async function uploadVoucherFile(
  apiToken: string,
  file: Buffer,
  filename: string,
  mimeType: string
): Promise<{ id: string; filename: string }> {
  logger.info(`Uploading voucher file: ${filename} (${mimeType}, ${file.length} bytes)`);

  // Natives undici-FormData/Blob verwenden: das npm-Paket 'form-data'
  // (Node-Stream + getHeaders()) ist mit dem globalen fetch inkompatibel —
  // der Body kam leer bei sevDesk an ("uploadTempFile(): Argument #1 ($file)
  // not passed"). Mit undici-FormData setzt fetch Boundary + Body selbst.
  const formData = new globalThis.FormData();
  formData.append('file', new Blob([file], { type: mimeType }), filename);

  const response = await fetch(`${SEVDESK_API_URL}/Voucher/Factory/uploadTempFile`, {
    method: 'POST',
    headers: {
      'Authorization': apiToken,
    },
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`Voucher file upload failed: ${errorText}`);
    throw new Error(`Upload failed: ${errorText}`);
  }

  const data = await response.json() as { objects?: { id?: string | number; filename?: string } };
  const result = {
    id: data.objects?.id?.toString() || '',
    filename: data.objects?.filename || filename,
  };

  logger.info(`Voucher file uploaded successfully: id=${result.id}, filename=${result.filename}`);
  return result;
}

// ============================================
// Buchungskategorie (AccountingType) Vorauswahl
// ============================================
// Lädt die im sevDesk-Konto tatsächlich verfügbaren Buchungskategorien
// (1h-Cache) und matcht sie per Keyword-Heuristik gegen Lieferant/
// Beschreibung. Liefert null, wenn nichts überzeugend passt — dann greift
// der bisherige Fallback (26 = Sonstige betriebliche Aufwendungen).

interface AccountingTypeEntry { id: number; name: string }
const accountingTypeCache = new Map<string, { list: AccountingTypeEntry[]; fetchedAt: number }>();

async function getAccountingTypes(apiToken: string): Promise<AccountingTypeEntry[]> {
  const cacheKey = apiToken.slice(0, 12);
  const cached = accountingTypeCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 60 * 60 * 1000) {
    return cached.list;
  }
  const response = await sevdeskFetch(apiToken, '/AccountingType?limit=500');
  const list: AccountingTypeEntry[] = (response.objects || [])
    .filter((t: any) => t?.id && (t?.name || t?.translationCode))
    .map((t: any) => ({ id: Number(t.id), name: String(t.name || t.translationCode) }));
  accountingTypeCache.set(cacheKey, { list, fetchedAt: Date.now() });
  return list;
}

// Hinweis-Keywords (aus Lieferant/Beschreibung) → Suchbegriffe für den
// Kategorienamen. Reihenfolge = Priorität, erster Treffer gewinnt.
const CATEGORY_RULES: Array<{ hints: RegExp; search: string[] }> = [
  { hints: /telekom|vodafone|o2\b|1und1|1&1|festnetz|mobilfunk|telefon|drei\.at|magenta/i, search: ['telefon', 'telekommunikation', 'internet'] },
  { hints: /microsoft|adobe|lizenz|subscription|abo\b|saas|cloud|hosting|domain|server|software|jetbrains|github|google\s*workspace/i, search: ['software', 'lizenzen', 'edv', 'it-kosten', 'internet'] },
  { hints: /hardware|notebook|laptop|monitor|drucker|toner|server(?!vertrag)|switch|router|kabel/i, search: ['edv', 'hardware', 'geringwertige', 'büroausstattung'] },
  { hints: /bahn|flug|hotel|übernachtung|mietwagen|taxi|uber\b/i, search: ['reisekosten', 'übernachtung', 'fahrtkosten'] },
  { hints: /restaurant|bewirtung|catering|essen/i, search: ['bewirtung'] },
  { hints: /tank|shell|aral|omv|jet\b|kfz|werkstatt|reifen|autobahn|vignette|maut/i, search: ['kfz', 'fahrzeug', 'laufende kfz'] },
  { hints: /versicherung|allianz|axa|uniqa|generali/i, search: ['versicherung'] },
  { hints: /miete|nebenkosten|strom|energie|gas\b|stadtwerke/i, search: ['miete', 'raumkosten', 'strom', 'nebenkosten'] },
  { hints: /porto|post\b|dhl|ups\b|fedex|versand/i, search: ['porto', 'versand'] },
  { hints: /büro|papier|stifte|ordner|amazon/i, search: ['bürobedarf', 'büromaterial'] },
  { hints: /fortbildung|schulung|seminar|kurs|udemy|training/i, search: ['fortbildung', 'weiterbildung'] },
  { hints: /werbung|marketing|anzeige|ads\b|linkedin|facebook|instagram/i, search: ['werbe', 'marketing'] },
  { hints: /steuerberat|rechtsanwalt|notar|buchhaltung/i, search: ['rechts', 'beratung', 'abschluss'] },
  { hints: /wareneinkauf|händler|distributor|infinigate|adn\b|also\b|ingram/i, search: ['waren', 'wareneingang', 'fremdleistung'] },
];

export async function findBestAccountingType(
  apiToken: string,
  hintText: string
): Promise<number | null> {
  try {
    const rule = CATEGORY_RULES.find(r => r.hints.test(hintText));
    if (!rule) return null;

    const types = await getAccountingTypes(apiToken);
    if (types.length === 0) return null;

    for (const term of rule.search) {
      const match = types.find(t => t.name.toLowerCase().includes(term));
      if (match) {
        logger.info(`Buchungskategorie vorausgewählt: "${match.name}" (id=${match.id}) für Hinweis "${hintText.slice(0, 80)}"`);
        return match.id;
      }
    }
    return null;
  } catch (error: any) {
    logger.warn(`AccountingType-Matching fehlgeschlagen (nutze Fallback): ${error.message}`);
    return null;
  }
}

// Create voucher from uploaded file
export async function createVoucherFromFile(
  apiToken: string,
  fileId: string,
  voucherData: {
    voucherDate: string;
    description?: string;
    invoiceNumber?: string;  // Rechnungsnummer für sevDesk
    supplierName?: string;
    sevdeskContactId?: string;  // Direkter sevDesk-Kontakt (überschreibt supplierName-Suche)
    sumNet?: number | string;
    sumGross?: number | string;
    sumTax?: number | string;
    taxRate?: number;
    creditDebit?: 'C' | 'D';
    accountingTypeId?: number;  // sevDesk AccountingType (Buchungskategorie)
  }
): Promise<{ voucherId: string; validationWarnings?: string[] }> {
  const validationWarnings: string[] = [];

  // First, we need to get or create the supplier if provided
  let supplierId: string | null = null;

  // Use directly provided sevDesk contact ID if available
  if (voucherData.sevdeskContactId) {
    supplierId = voucherData.sevdeskContactId;
  } else if (voucherData.supplierName) {
    // Otherwise search for existing supplier by name
    const searchResponse = await sevdeskFetch(
      apiToken,
      `/Contact?name=${encodeURIComponent(voucherData.supplierName)}&category[id]=4&category[objectName]=Category`
    );

    if (searchResponse.objects && searchResponse.objects.length > 0) {
      supplierId = searchResponse.objects[0].id?.toString();
    }
    // If no supplier found, we'll create the voucher without one
  }

  // Build voucher data - handle both number and string inputs
  let taxRate = voucherData.taxRate || 19;
  const sumNetInput = typeof voucherData.sumNet === 'string' ? parseFloat(voucherData.sumNet) : voucherData.sumNet;
  const sumGrossInput = typeof voucherData.sumGross === 'string' ? parseFloat(voucherData.sumGross) : voucherData.sumGross;
  const sumTaxInput = typeof voucherData.sumTax === 'string' ? parseFloat(voucherData.sumTax) : voucherData.sumTax;

  // Smart calculation with validation
  let sumNet = sumNetInput || 0;
  let sumGross = sumGrossInput || 0;
  let sumTax = sumTaxInput || 0;

  // Case 1: We have all three values - validate consistency
  if (sumNetInput && sumGrossInput && sumTaxInput) {
    const calculatedGross = sumNetInput + sumTaxInput;
    const diff = Math.abs(sumGrossInput - calculatedGross);
    if (diff > 0.02) {
      validationWarnings.push(
        `Betragsinkonsistenz: Netto ${sumNetInput.toFixed(2)}€ + MwSt ${sumTaxInput.toFixed(2)}€ = ${calculatedGross.toFixed(2)}€ ≠ Brutto ${sumGrossInput.toFixed(2)}€`
      );
      // Trust net + tax over gross
      sumGross = calculatedGross;
    }
    // Calculate actual tax rate from amounts
    const actualTaxRate = (sumTaxInput / sumNetInput) * 100;
    if (Math.abs(actualTaxRate - taxRate) > 0.5) {
      validationWarnings.push(
        `MwSt-Satz korrigiert: ${taxRate}% → ${Math.round(actualTaxRate)}% (basierend auf Beträgen)`
      );
      taxRate = Math.round(actualTaxRate);
    }
  }
  // Case 2: We have net and tax - calculate gross
  else if (sumNetInput && sumTaxInput) {
    sumGross = sumNetInput + sumTaxInput;
    const actualTaxRate = (sumTaxInput / sumNetInput) * 100;
    if (Math.abs(actualTaxRate - taxRate) > 0.5) {
      taxRate = Math.round(actualTaxRate);
    }
  }
  // Case 3: We have gross and tax - calculate net
  else if (sumGrossInput && sumTaxInput) {
    sumNet = sumGrossInput - sumTaxInput;
    const actualTaxRate = (sumTaxInput / sumNet) * 100;
    if (Math.abs(actualTaxRate - taxRate) > 0.5) {
      taxRate = Math.round(actualTaxRate);
    }
  }
  // Case 4: Only gross - calculate net from taxRate
  else if (sumGrossInput && !sumNetInput) {
    sumNet = sumGrossInput / (1 + taxRate / 100);
    sumTax = sumGrossInput - sumNet;
  }
  // Case 5: Only net - calculate gross from taxRate
  else if (sumNetInput && !sumGrossInput) {
    sumGross = sumNetInput * (1 + taxRate / 100);
    sumTax = sumGross - sumNetInput;
  }

  // sevDesk zeigt das description-Feld als "Belegnummer" an — dort gehört
  // NUR die Rechnungsnummer hin, nicht der E-Mail-Betreff ("Fwd: ...").
  // Ohne Rechnungsnummer: bereinigter Betreff (Fwd:/AW:/Re: entfernt).
  let description: string;
  if (voucherData.invoiceNumber) {
    description = voucherData.invoiceNumber;
  } else {
    description = (voucherData.description || 'Beleg')
      .replace(/^((fwd|aw|re|wg)\s*:\s*)+/i, '')
      .trim() || 'Beleg';
  }

  const voucherPayload: Record<string, unknown> = {
    voucher: {
      objectName: 'Voucher',
      mapAll: true,
      voucherDate: Math.floor(new Date(voucherData.voucherDate).getTime() / 1000),
      description: description,
      status: 50, // Draft
      voucherType: 'VOU',
      creditDebit: voucherData.creditDebit || 'D',
      taxType: 'default',
      currency: 'EUR',
    },
    voucherPosSave: [{
      objectName: 'VoucherPos',
      mapAll: true,
      taxRate: taxRate,
      // Explizite Netto/Brutto-Felder: das alte `sum` + `net: true` wurde von
      // sevDesk als BRUTTO interpretiert (Betrag musste manuell auf Netto
      // umgestellt werden — verifiziert 30.7.2026).
      sumNet: Math.round(sumNet * 100) / 100,
      sumGross: Math.round(sumGross * 100) / 100,
      accountingType: {
        id: voucherData.accountingTypeId || 26, // Fallback: Sonstige betriebliche Aufwendungen
        objectName: 'AccountingType',
      },
    }],
    filename: fileId,
  };

  if (supplierId) {
    (voucherPayload.voucher as Record<string, unknown>).supplier = {
      id: parseInt(supplierId),
      objectName: 'Contact',
    };
  }

  // Log validation warnings
  if (validationWarnings.length > 0) {
    logger.info(`Voucher validation warnings for file ${fileId}:`, validationWarnings);
  }

  const response = await fetch(`${SEVDESK_API_URL}/Voucher/Factory/saveVoucher`, {
    method: 'POST',
    headers: {
      'Authorization': apiToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(voucherPayload),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to create voucher: ${errorText}`);
  }

  const data = await response.json() as { objects?: { voucher?: { id?: string | number } } };
  return {
    voucherId: data.objects?.voucher?.id?.toString() || '',
    validationWarnings: validationWarnings.length > 0 ? validationWarnings : undefined,
  };
}

// ============================================
// Document Sync & Search Functions
// ============================================

interface SyncResult {
  synced: number;
  errors: number;
  type: 'invoice' | 'quote';
}

// Build full text from positions for search
function buildFullText(positions: Array<{ name: string; text: string | null }>): string {
  return positions
    .map(p => `${p.name || ''} ${p.text || ''}`)
    .join(' ')
    .trim();
}

// Sync all invoices to local database
export async function syncInvoices(
  userId: string,
  apiToken: string
): Promise<SyncResult> {
  let synced = 0;
  let errors = 0;

  try {
    // Fetch all invoices (paginated)
    let offset = 0;
    const limit = 100;
    let hasMore = true;

    while (hasMore) {
      const invoices = await getInvoices(apiToken, { limit, offset });

      if (invoices.length === 0) {
        hasMore = false;
        break;
      }

      for (const inv of invoices) {
        try {
          // Get full invoice with positions
          const detail = await getInvoiceWithPositions(apiToken, inv.id);
          if (!detail) continue;

          const fullText = buildFullText(detail.positions);
          const id = `inv_${userId}_${inv.id}`;

          await query(
            `INSERT INTO sevdesk_documents (
              id, user_id, sevdesk_id, document_type, document_number,
              contact_id, contact_name, document_date, status, status_name,
              header, head_text, foot_text, sum_net, sum_gross, sum_tax,
              currency, positions_json, full_text, synced_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW())
            ON CONFLICT (user_id, sevdesk_id, document_type)
            DO UPDATE SET
              document_number = EXCLUDED.document_number,
              contact_name = EXCLUDED.contact_name,
              document_date = EXCLUDED.document_date,
              status = EXCLUDED.status,
              status_name = EXCLUDED.status_name,
              header = EXCLUDED.header,
              head_text = EXCLUDED.head_text,
              foot_text = EXCLUDED.foot_text,
              sum_net = EXCLUDED.sum_net,
              sum_gross = EXCLUDED.sum_gross,
              sum_tax = EXCLUDED.sum_tax,
              positions_json = EXCLUDED.positions_json,
              full_text = EXCLUDED.full_text,
              synced_at = NOW()`,
            [
              id, userId, inv.id, 'invoice', detail.invoiceNumber,
              detail.contact.id, detail.contact.name, detail.invoiceDate,
              detail.status, detail.statusName, detail.header,
              detail.headText, detail.footText, detail.sumNet,
              detail.sumGross, detail.sumTax, detail.currency,
              JSON.stringify(detail.positions), fullText
            ]
          );
          synced++;
        } catch (err) {
          logger.error(`Error syncing invoice ${inv.id}:`, err);
          errors++;
        }
      }

      offset += limit;
      if (invoices.length < limit) {
        hasMore = false;
      }
    }
  } catch (err) {
    logger.error('Error fetching invoices for sync:', err);
    errors++;
  }

  return { synced, errors, type: 'invoice' };
}

// Sync all quotes to local database
export async function syncQuotes(
  userId: string,
  apiToken: string
): Promise<SyncResult> {
  let synced = 0;
  let errors = 0;

  try {
    let offset = 0;
    const limit = 100;
    let hasMore = true;

    while (hasMore) {
      const quotes = await getQuotes(apiToken, { limit, offset });

      if (quotes.length === 0) {
        hasMore = false;
        break;
      }

      for (const quote of quotes) {
        try {
          const detail = await getQuoteWithPositions(apiToken, quote.id);
          if (!detail) continue;

          const fullText = buildFullText(detail.positions);
          const id = `quote_${userId}_${quote.id}`;

          await query(
            `INSERT INTO sevdesk_documents (
              id, user_id, sevdesk_id, document_type, document_number,
              contact_id, contact_name, document_date, status, status_name,
              header, head_text, foot_text, sum_net, sum_gross,
              currency, positions_json, full_text, synced_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW())
            ON CONFLICT (user_id, sevdesk_id, document_type)
            DO UPDATE SET
              document_number = EXCLUDED.document_number,
              contact_name = EXCLUDED.contact_name,
              document_date = EXCLUDED.document_date,
              status = EXCLUDED.status,
              status_name = EXCLUDED.status_name,
              header = EXCLUDED.header,
              head_text = EXCLUDED.head_text,
              foot_text = EXCLUDED.foot_text,
              sum_net = EXCLUDED.sum_net,
              sum_gross = EXCLUDED.sum_gross,
              positions_json = EXCLUDED.positions_json,
              full_text = EXCLUDED.full_text,
              synced_at = NOW()`,
            [
              id, userId, quote.id, 'quote', detail.quoteNumber,
              detail.contact.id, detail.contact.name, detail.quoteDate,
              detail.status, detail.statusName, detail.header,
              detail.headText, detail.footText, detail.sumNet,
              detail.sumGross, detail.currency,
              JSON.stringify(detail.positions), fullText
            ]
          );
          synced++;
        } catch (err) {
          logger.error(`Error syncing quote ${quote.id}:`, err);
          errors++;
        }
      }

      offset += limit;
      if (quotes.length < limit) {
        hasMore = false;
      }
    }
  } catch (err) {
    logger.error('Error fetching quotes for sync:', err);
    errors++;
  }

  return { synced, errors, type: 'quote' };
}

// Full sync - invoices and quotes
export async function syncAllDocuments(
  userId: string,
  apiToken: string
): Promise<{ invoices: SyncResult; quotes: SyncResult }> {
  const invoices = await syncInvoices(userId, apiToken);
  const quotes = await syncQuotes(userId, apiToken);
  return { invoices, quotes };
}

// Search documents using full-text search
export interface DocumentSearchResult {
  id: string;
  sevdeskId: string;
  documentType: 'invoice' | 'quote';
  documentNumber: string;
  contactId: string | null;
  contactName: string;
  documentDate: string;
  status: number;
  statusName: string;
  header: string;
  sumNet: number;
  sumGross: number;
  sumTax: number | null;
  currency: string;
  positions: Array<{ name: string; text: string | null; quantity: number; price: number; sumNet: number }>;
  rank: number;
}

export async function searchDocuments(
  userId: string,
  searchQuery: string,
  options: {
    type?: 'invoice' | 'quote';
    limit?: number;
    offset?: number;
  } = {}
): Promise<DocumentSearchResult[]> {
  const { type, limit = 50, offset = 0 } = options;

  // Build search query with German stemming
  const searchTerms = searchQuery.trim().split(/\s+/).map(t => `${t}:*`).join(' & ');

  let sql = `
    SELECT
      id, sevdesk_id, document_type, document_number,
      contact_id, contact_name, document_date, status, status_name,
      header, sum_net, sum_gross, sum_tax, currency, positions_json,
      ts_rank(search_vector, to_tsquery('german', $2)) as rank
    FROM sevdesk_documents
    WHERE user_id = $1
      AND search_vector @@ to_tsquery('german', $2)
  `;

  const params: any[] = [userId, searchTerms];

  if (type) {
    sql += ` AND document_type = $3`;
    params.push(type);
  }

  sql += ` ORDER BY rank DESC, document_date DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
  params.push(limit, offset);

  const result = await query(sql, params);

  return result.rows.map(row => ({
    id: row.id,
    sevdeskId: row.sevdesk_id,
    documentType: row.document_type,
    documentNumber: row.document_number,
    contactId: row.contact_id,
    contactName: row.contact_name,
    documentDate: row.document_date,
    status: row.status,
    statusName: row.status_name,
    header: row.header,
    sumNet: parseFloat(row.sum_net) || 0,
    sumGross: parseFloat(row.sum_gross) || 0,
    sumTax: row.sum_tax ? parseFloat(row.sum_tax) : null,
    currency: row.currency,
    positions: row.positions_json || [],
    rank: row.rank,
  }));
}

// Get sync status
export async function getSyncStatus(userId: string): Promise<{
  lastSync: string | null;
  invoiceCount: number;
  quoteCount: number;
}> {
  const result = await query(
    `SELECT
      MAX(synced_at) as last_sync,
      COUNT(*) FILTER (WHERE document_type = 'invoice') as invoice_count,
      COUNT(*) FILTER (WHERE document_type = 'quote') as quote_count
    FROM sevdesk_documents
    WHERE user_id = $1`,
    [userId]
  );

  const row = result.rows[0];
  return {
    lastSync: row?.last_sync || null,
    invoiceCount: parseInt(row?.invoice_count) || 0,
    quoteCount: parseInt(row?.quote_count) || 0,
  };
}

// ============================================
// Position Search & Quote Creation
// ============================================

export interface PositionSearchResult {
  id: string;
  name: string;
  text: string | null;
  quantity: number;
  price: number;
  sumNet: number;
  // Context from source document
  sourceDocumentId: string;
  sourceDocumentNumber: string;
  sourceDocumentType: 'invoice' | 'quote';
  sourceContactName: string;
  sourceDocumentDate: string;
}

// Search positions across all synced documents
export async function searchPositions(
  userId: string,
  searchQuery: string,
  options: {
    documentType?: 'invoice' | 'quote';
    limit?: number;
  } = {}
): Promise<PositionSearchResult[]> {
  const { documentType, limit = 30 } = options;

  // Search in JSONB positions_json array
  // Using ILIKE for case-insensitive search in name and text fields
  let sql = `
    SELECT
      d.id as doc_id,
      d.sevdesk_id,
      d.document_number,
      d.document_type,
      d.contact_name,
      d.document_date,
      pos.value as position
    FROM sevdesk_documents d,
    jsonb_array_elements(d.positions_json) as pos
    WHERE d.user_id = $1
      AND (
        pos.value->>'name' ILIKE $2
        OR pos.value->>'text' ILIKE $2
      )
  `;

  const searchPattern = `%${searchQuery}%`;
  const params: any[] = [userId, searchPattern];

  if (documentType) {
    sql += ` AND d.document_type = $3`;
    params.push(documentType);
  }

  sql += ` ORDER BY d.document_date DESC LIMIT $${params.length + 1}`;
  params.push(limit);

  const result = await query(sql, params);

  return result.rows.map((row, index) => {
    const pos = row.position;
    return {
      id: `${row.doc_id}-${index}`,
      name: pos.name || '',
      text: pos.text || null,
      quantity: parseFloat(pos.quantity) || 1,
      price: parseFloat(pos.price) || 0,
      sumNet: parseFloat(pos.sumNet) || 0,
      sourceDocumentId: row.sevdesk_id,
      sourceDocumentNumber: row.document_number,
      sourceDocumentType: row.document_type,
      sourceContactName: row.contact_name,
      sourceDocumentDate: row.document_date,
    };
  });
}

// Get unique position names for autocomplete
export async function getPositionSuggestions(
  userId: string,
  prefix: string,
  limit: number = 20
): Promise<string[]> {
  const sql = `
    SELECT DISTINCT pos.value->>'name' as name
    FROM sevdesk_documents d,
    jsonb_array_elements(d.positions_json) as pos
    WHERE d.user_id = $1
      AND pos.value->>'name' ILIKE $2
      AND pos.value->>'name' IS NOT NULL
      AND pos.value->>'name' != ''
    ORDER BY name
    LIMIT $3
  `;

  const result = await query(sql, [userId, `${prefix}%`, limit]);
  return result.rows.map(row => row.name);
}

// Interface for creating quotes
export interface CreateQuoteInput {
  contactId: string;  // sevDesk contact ID
  quoteDate?: string; // ISO date, defaults to today
  header: string;
  headText?: string;
  footText?: string;
  positions: Array<{
    name: string;
    text?: string;
    quantity: number;
    price: number;
    taxRate?: number;  // defaults to config taxRate
  }>;
  status?: number;  // 100 = Draft, 200 = Sent
}

// Helper function to convert nested object to URL-encoded form data with bracket notation
function objectToFormData(obj: Record<string, unknown>, prefix = ''): string {
  const parts: string[] = [];

  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}[${key}]` : key;

    if (value === null || value === undefined) {
      parts.push(`${encodeURIComponent(fullKey)}=null`);
    } else if (typeof value === 'object' && !Array.isArray(value)) {
      parts.push(objectToFormData(value as Record<string, unknown>, fullKey));
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item === 'object') {
          parts.push(objectToFormData(item as Record<string, unknown>, `${fullKey}[${index}]`));
        } else {
          parts.push(`${encodeURIComponent(`${fullKey}[${index}]`)}=${encodeURIComponent(String(item))}`);
        }
      });
    } else {
      // Booleans bewusst als „true“/„false“: mit 1/0 las saveInvoice mapAll
      // nicht als gesetzt und verwarf die Felder („Invalid invoiceType“, 28.11.)
      parts.push(`${encodeURIComponent(fullKey)}=${encodeURIComponent(String(value))}`);
    }
  }

  return parts.filter(p => p).join('&');
}

// Create a quote in sevDesk using form-urlencoded format (like the web UI)
export async function createQuote(
  apiToken: string,
  config: SevdeskConfig,
  input: CreateQuoteInput
): Promise<{ quoteId: string; quoteNumber: string }> {
  // Fetch required data including contact with addresses
  const [userResponse, orderNumberResponse, contactResponse, addressResponse] = await Promise.all([
    sevdeskFetch(apiToken, '/SevUser'),
    sevdeskFetch(apiToken, '/Order/getCorrectOrderNumber?type=AN'),
    sevdeskFetch(apiToken, `/Contact/${input.contactId}`),
    sevdeskFetch(apiToken, `/ContactAddress?contact[id]=${input.contactId}&contact[objectName]=Contact`),
  ]);

  const sevUser = userResponse.objects?.[0];
  if (!sevUser) {
    throw new Error('Could not get sevDesk user for contactPerson');
  }

  const orderNumber = orderNumberResponse.objects || 'AN-0000';
  const contact = contactResponse.objects;
  const addresses = addressResponse.objects || [];

  logger.info('[sevDesk] Contact response:', contact);
  logger.info('[sevDesk] Addresses response:', addresses);

  // Get the main address (or first address)
  const mainAddress = addresses[0] || {};

  // Build address fields - use contact name for addressName
  // For companies: use company name. For persons: use familyname, surename
  const addressName = contact?.name || `${contact?.surename || ''} ${contact?.familyname || ''}`.trim() || '';
  const addressStreet = mainAddress.street || null;
  const addressZip = mainAddress.zip || null;
  const addressCity = mainAddress.city || null;

  // Build combined address like sevDesk does
  const addressParts: string[] = [];
  if (addressName) addressParts.push(addressName);
  if (addressStreet) addressParts.push(addressStreet);
  if (addressZip || addressCity) addressParts.push([addressZip, addressCity].filter(Boolean).join(' '));
  const fullAddress = addressParts.join('\n');

  logger.info('[sevDesk] Address fields', { name: addressName, street: addressStreet, zip: addressZip, city: addressCity });
  logger.info('[sevDesk] Full address:', fullAddress);

  // Use Unix timestamp for date
  const dateObj = input.quoteDate ? new Date(input.quoteDate) : new Date();
  const orderDateTimestamp = Math.floor(dateObj.getTime() / 1000);
  const taxRate = config.taxRate || 19;
  const quoteUnits = await getSevdeskUnits(apiToken);

  // Build order data structure matching sevDesk web UI format
  const orderData: Record<string, unknown> = {
    order: {
      orderNumber: orderNumber,
      contact: {
        id: parseInt(input.contactId),
        objectName: 'Contact',
      },
      orderDate: orderDateTimestamp,
      status: 100,
      header: input.header || `Angebot ${orderNumber}`,
      headText: toSevdeskHtml(input.headText),
      footText: toSevdeskHtml(input.footText),
      // Address fields
      addressName: addressName,
      addressStreet: addressStreet,
      addressZip: addressZip,
      addressCity: addressCity,
      address: fullAddress,
      addressCountry: {
        id: mainAddress.country?.id || 1,
        objectName: 'StaticCountry',
      },
      version: 0,
      smallSettlement: false,
      contactPerson: {
        id: parseInt(sevUser.id),
        objectName: 'SevUser',
      },
      taxRate: 0,
      taxType: null,
      taxRule: {
        id: 1,
        objectName: 'TaxRule',
      },
      orderType: 'AN',
      currency: 'EUR',
      showNet: false,
      mapAll: true,
      objectName: 'Order',
    },
    orderPosSave: input.positions.map((pos, index) => ({
      quantity: pos.quantity,
      price: toEntryPrice(Number(pos.price) || 0, Number(pos.taxRate) || taxRate, config.priceEntryMode),
      priceNet: pos.price,
      priceTax: 0,
      priceGross: pos.price * (1 + taxRate / 100),
      name: pos.name || null,
      unity: { id: quoteUnits.hour, objectName: 'Unity' },
      positionNumber: index,
      text: pos.text || '',
      discount: null,
      optional: false,
      taxRate: pos.taxRate || taxRate,
      objectName: 'OrderPos',
      mapAll: true,
    })),
    orderPosDelete: null,
  };

  const formBody = objectToFormData(orderData);

  logger.info('[sevDesk] Creating quote with form-urlencoded data');
  logger.info('[sevDesk] Form body (first 500 chars):', formBody.substring(0, 500));

  const response = await fetch(`${SEVDESK_API_URL}/Order/Factory/saveOrder`, {
    method: 'POST',
    headers: {
      'Authorization': apiToken,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formBody,
  });

  const responseText = await response.text();
  logger.info('[sevDesk] Response:', { status: response.status, body: responseText.substring(0, 500) });

  if (!response.ok) {
    throw new Error(`Failed to create quote: ${responseText}`);
  }

  const quoteData = JSON.parse(responseText) as { objects: { order: { id: string; orderNumber: string } } };
  const quoteId = quoteData.objects.order.id;
  const quoteNumber = quoteData.objects.order.orderNumber;

  logger.info('[sevDesk] Quote created:', { quoteId, quoteNumber });

  return {
    quoteId,
    quoteNumber,
  };
}

// Update an existing quote in sevDesk
export async function updateQuote(
  apiToken: string,
  config: SevdeskConfig,
  quoteId: string,
  input: CreateQuoteInput
): Promise<{ quoteId: string; quoteNumber: string }> {
  // Get existing quote details to preserve some fields
  const existingQuote = await getQuoteWithPositions(apiToken, quoteId);
  if (!existingQuote) {
    throw new Error('Angebot nicht gefunden');
  }

  // Get existing positions IDs for deletion
  const positionsResponse = await sevdeskFetch(apiToken, `/OrderPos?order[id]=${quoteId}&order[objectName]=Order`);
  const existingPositionIds = (positionsResponse.objects || []).map((p: any) => p.id);

  // Fetch required data
  const [userResponse, contactResponse, addressResponse] = await Promise.all([
    sevdeskFetch(apiToken, '/SevUser'),
    sevdeskFetch(apiToken, `/Contact/${input.contactId}`),
    sevdeskFetch(apiToken, `/ContactAddress?contact[id]=${input.contactId}&contact[objectName]=Contact`),
  ]);

  const sevUser = userResponse.objects?.[0];
  if (!sevUser) {
    throw new Error('Could not get sevDesk user for contactPerson');
  }

  const contact = contactResponse.objects;
  const addresses = addressResponse.objects || [];
  const mainAddress = addresses[0] || {};

  // Build address fields
  const addressName = contact?.name || `${contact?.surename || ''} ${contact?.familyname || ''}`.trim() || '';
  const addressStreet = mainAddress.street || null;
  const addressZip = mainAddress.zip || null;
  const addressCity = mainAddress.city || null;

  const addressParts: string[] = [];
  if (addressName) addressParts.push(addressName);
  if (addressStreet) addressParts.push(addressStreet);
  if (addressZip || addressCity) addressParts.push([addressZip, addressCity].filter(Boolean).join(' '));
  const fullAddress = addressParts.join('\n');

  // Use Unix timestamp for date
  const dateObj = input.quoteDate ? new Date(input.quoteDate) : new Date();
  const orderDateTimestamp = Math.floor(dateObj.getTime() / 1000);
  const taxRate = config.taxRate || 19;
  const quoteUnits = await getSevdeskUnits(apiToken);

  // Build order data with ID for update
  const orderData: Record<string, unknown> = {
    order: {
      id: parseInt(quoteId),
      orderNumber: existingQuote.quoteNumber,
      contact: {
        id: parseInt(input.contactId),
        objectName: 'Contact',
      },
      orderDate: orderDateTimestamp,
      status: input.status || existingQuote.status || 100,
      header: input.header || existingQuote.header,
      headText: toSevdeskHtml(input.headText ?? existingQuote.headText ?? ''),
      footText: toSevdeskHtml(input.footText ?? existingQuote.footText ?? ''),
      addressName: addressName,
      addressStreet: addressStreet,
      addressZip: addressZip,
      addressCity: addressCity,
      address: fullAddress,
      addressCountry: {
        id: mainAddress.country?.id || 1,
        objectName: 'StaticCountry',
      },
      version: 0,
      smallSettlement: false,
      contactPerson: {
        id: parseInt(sevUser.id),
        objectName: 'SevUser',
      },
      taxRate: 0,
      taxType: null,
      taxRule: {
        id: 1,
        objectName: 'TaxRule',
      },
      orderType: 'AN',
      currency: 'EUR',
      showNet: false,
      mapAll: true,
      objectName: 'Order',
    },
    orderPosSave: input.positions.map((pos, index) => ({
      quantity: pos.quantity,
      price: toEntryPrice(Number(pos.price) || 0, Number(pos.taxRate) || taxRate, config.priceEntryMode),
      priceNet: pos.price,
      priceTax: 0,
      priceGross: pos.price * (1 + taxRate / 100),
      name: pos.name || null,
      unity: { id: quoteUnits.hour, objectName: 'Unity' },
      positionNumber: index,
      text: pos.text || '',
      discount: null,
      optional: false,
      taxRate: pos.taxRate || taxRate,
      objectName: 'OrderPos',
      mapAll: true,
    })),
    orderPosDelete: existingPositionIds.length > 0 ? existingPositionIds.map((id: string) => ({
      id: parseInt(id),
      objectName: 'OrderPos',
    })) : null,
  };

  const formBody = objectToFormData(orderData);

  logger.info('[sevDesk] Updating quote with form-urlencoded data');

  const response = await fetch(`${SEVDESK_API_URL}/Order/Factory/saveOrder`, {
    method: 'POST',
    headers: {
      'Authorization': apiToken,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formBody,
  });

  const responseText = await response.text();
  logger.info('[sevDesk] Update response:', { status: response.status, body: responseText.substring(0, 500) });

  if (!response.ok) {
    throw new Error(`Failed to update quote: ${responseText}`);
  }

  const quoteData = JSON.parse(responseText) as { objects: { order: { id: string; orderNumber: string } } };
  const updatedQuoteNumber = quoteData.objects.order.orderNumber;

  logger.info('[sevDesk] Quote updated:', { quoteId, quoteNumber: updatedQuoteNumber });

  return {
    quoteId,
    quoteNumber: updatedQuoteNumber,
  };
}

// Get previous invoices for a contact (from local DB)
export async function getPreviousInvoicesForContact(
  userId: string,
  contactId: string,
  limit: number = 10
): Promise<Array<{
  documentNumber: string;
  documentDate: string;
  header: string;
  headText: string;
  footText: string;
  positions: Array<{ name: string; quantity: number; price: number }>;
}>> {
  const result = await query(
    `SELECT document_number, document_date, header, head_text, foot_text, positions_json
     FROM sevdesk_documents
     WHERE user_id = $1
       AND contact_id = $2
       AND document_type = 'invoice'
     ORDER BY document_date DESC
     LIMIT $3`,
    [userId, contactId, limit]
  );

  return result.rows.map(row => ({
    documentNumber: row.document_number,
    documentDate: row.document_date,
    header: row.header || '',
    headText: row.head_text || '',
    footText: row.foot_text || '',
    positions: (row.positions_json || []).map((p: any) => ({
      name: p.name || '',
      quantity: parseFloat(p.quantity) || 0,
      price: parseFloat(p.price) || 0,
    })),
  }));
}

// ============================================
// Customer Import Functions
// ============================================

export interface CustomerImportPreview {
  sevdeskId: string;
  sevdeskCustomerNumber: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  // Parent company info for sub-contacts
  parent?: { id: string; name: string };
  isSubContact?: boolean;
  // Type of customer
  customerType?: 'company' | 'individual';
  // Matching info
  matchStatus: 'new' | 'linked' | 'name_match';
  localCustomerId?: string;
  localCustomerName?: string;
}

// Get import preview - compare sevDesk contacts with local customers
export async function getCustomerImportPreview(
  userId: string,
  apiToken: string,
  options?: { showAll?: boolean; includeSubContacts?: boolean }
): Promise<CustomerImportPreview[]> {
  // Get all sevDesk contacts (optionally including all without filtering)
  const sevdeskCustomers = await getSevdeskCustomers(apiToken, {
    showAll: options?.showAll,
    includeSubContacts: options?.includeSubContacts,
  });

  // Get all local customers with their sevdesk links
  const localResult = await query(
    `SELECT id, name, sevdesk_customer_id, import_aliases
     FROM customers
     WHERE user_id = $1`,
    [userId]
  );
  const localCustomers = localResult.rows;

  // Build lookup maps
  const linkedSevdeskIds = new Map<string, { id: string; name: string }>();
  const localNameMap = new Map<string, { id: string; name: string }>();

  for (const local of localCustomers) {
    if (local.sevdesk_customer_id) {
      linkedSevdeskIds.set(local.sevdesk_customer_id, { id: local.id, name: local.name });
    }
    // Normalize name for matching
    const normalizedName = local.name.toLowerCase().trim();
    localNameMap.set(normalizedName, { id: local.id, name: local.name });

    // Also check import_aliases
    if (local.import_aliases && Array.isArray(local.import_aliases)) {
      for (const alias of local.import_aliases) {
        localNameMap.set(alias.toLowerCase().trim(), { id: local.id, name: local.name });
      }
    }
  }

  // Get addresses for sevDesk contacts
  const contactAddresses = new Map<string, string>();
  try {
    const addressResponse = await sevdeskFetch(apiToken, '/ContactAddress');
    for (const addr of addressResponse.objects || []) {
      if (addr.contact?.id) {
        const parts = [
          addr.street,
          [addr.zip, addr.city].filter(Boolean).join(' '),
          addr.country?.name
        ].filter(Boolean);
        contactAddresses.set(addr.contact.id.toString(), parts.join(', '));
      }
    }
  } catch (err) {
    logger.error('Failed to fetch contact addresses:', err);
  }

  // Build preview list
  const preview: CustomerImportPreview[] = [];

  for (const sevdesk of sevdeskCustomers) {
    const sevdeskId = sevdesk.id.toString();

    // Check if already linked
    if (linkedSevdeskIds.has(sevdeskId)) {
      const local = linkedSevdeskIds.get(sevdeskId)!;
      preview.push({
        sevdeskId,
        sevdeskCustomerNumber: sevdesk.customerNumber,
        name: sevdesk.name,
        email: sevdesk.email,
        phone: sevdesk.phone,
        address: contactAddresses.get(sevdeskId),
        parent: sevdesk.parent,
        isSubContact: sevdesk.isSubContact,
        customerType: sevdesk.customerType,
        matchStatus: 'linked',
        localCustomerId: local.id,
        localCustomerName: local.name,
      });
      continue;
    }

    // Check if name matches an existing customer
    const normalizedName = sevdesk.name.toLowerCase().trim();
    if (localNameMap.has(normalizedName)) {
      const local = localNameMap.get(normalizedName)!;
      preview.push({
        sevdeskId,
        sevdeskCustomerNumber: sevdesk.customerNumber,
        name: sevdesk.name,
        email: sevdesk.email,
        phone: sevdesk.phone,
        address: contactAddresses.get(sevdeskId),
        parent: sevdesk.parent,
        isSubContact: sevdesk.isSubContact,
        customerType: sevdesk.customerType,
        matchStatus: 'name_match',
        localCustomerId: local.id,
        localCustomerName: local.name,
      });
      continue;
    }

    // New customer
    preview.push({
      sevdeskId,
      sevdeskCustomerNumber: sevdesk.customerNumber,
      name: sevdesk.name,
      email: sevdesk.email,
      phone: sevdesk.phone,
      address: contactAddresses.get(sevdeskId),
      parent: sevdesk.parent,
      isSubContact: sevdesk.isSubContact,
      customerType: sevdesk.customerType,
      matchStatus: 'new',
    });
  }

  // Sort: new first, then name_match, then linked
  const statusOrder = { new: 0, name_match: 1, linked: 2 };
  preview.sort((a, b) => statusOrder[a.matchStatus] - statusOrder[b.matchStatus]);

  return preview;
}

// Import a single sevDesk contact as a new customer
export async function importSevdeskCustomer(
  userId: string,
  sevdeskContact: {
    sevdeskId: string;
    name: string;
    customerNumber?: string;
    email?: string;
    address?: string;
    customerType?: 'company' | 'individual';
  },
  options: {
    color?: string;
    hourlyRate?: number;
  } = {}
): Promise<{ customerId: string }> {
  const customerId = uuidv4();
  const color = options.color || '#3B82F6'; // Default blue

  // Get the user's organization_id from organization_members
  const orgResult = await query(
    'SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1',
    [userId]
  );
  const organizationId = orgResult.rows[0]?.organization_id || null;

  await query(
    `INSERT INTO customers (id, user_id, organization_id, name, color, customer_number, email, address, sevdesk_customer_id, hourly_rate, customer_type, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
    [
      customerId,
      userId,
      organizationId,
      sevdeskContact.name,
      color,
      sevdeskContact.customerNumber || null,
      sevdeskContact.email || null,
      sevdeskContact.address || null,
      sevdeskContact.sevdeskId,
      options.hourlyRate || null,
      sevdeskContact.customerType || null,
    ]
  );

  return { customerId };
}

// Link an existing local customer to a sevDesk contact
export async function linkExistingCustomerToSevdesk(
  userId: string,
  customerId: string,
  sevdeskId: string
): Promise<void> {
  const result = await query(
    `UPDATE customers
     SET sevdesk_customer_id = $1
     WHERE id = $2 AND user_id = $3`,
    [sevdeskId, customerId, userId]
  );

  if (result.rowCount === 0) {
    throw new Error('Customer not found');
  }
}

// Batch import multiple customers
export async function batchImportSevdeskCustomers(
  userId: string,
  apiToken: string,
  imports: Array<{
    sevdeskId: string;
    action: 'import' | 'link' | 'skip';
    linkToCustomerId?: string;  // For 'link' action
    color?: string;             // For 'import' action
    hourlyRate?: number;        // For 'import' action
  }>
): Promise<{
  imported: number;
  linked: number;
  skipped: number;
  errors: string[];
}> {
  const result = { imported: 0, linked: 0, skipped: 0, errors: [] as string[] };

  // Get full sevDesk customer data - include ALL contacts (showAll + includeSubContacts)
  // to ensure we can find any contact that was shown in the preview
  const allCustomers = await getSevdeskCustomers(apiToken, { showAll: true, includeSubContacts: true });
  const customerMap = new Map(allCustomers.map(c => [c.id.toString(), c]));

  // Get addresses
  const addressMap = new Map<string, string>();
  try {
    const addressResponse = await sevdeskFetch(apiToken, '/ContactAddress');
    for (const addr of addressResponse.objects || []) {
      if (addr.contact?.id) {
        const parts = [
          addr.street,
          [addr.zip, addr.city].filter(Boolean).join(' ')
        ].filter(Boolean);
        addressMap.set(addr.contact.id.toString(), parts.join(', '));
      }
    }
  } catch (err) {
    logger.error('Failed to fetch addresses:', err);
  }

  for (const item of imports) {
    try {
      if (item.action === 'skip') {
        result.skipped++;
        continue;
      }

      const sevdeskCustomer = customerMap.get(item.sevdeskId);
      if (!sevdeskCustomer) {
        result.errors.push(`sevDesk contact ${item.sevdeskId} not found`);
        continue;
      }

      if (item.action === 'import') {
        await importSevdeskCustomer(userId, {
          sevdeskId: item.sevdeskId,
          name: sevdeskCustomer.name,
          customerNumber: sevdeskCustomer.customerNumber,
          email: sevdeskCustomer.email,
          address: addressMap.get(item.sevdeskId),
          customerType: sevdeskCustomer.customerType,
        }, {
          color: item.color,
          hourlyRate: item.hourlyRate,
        });
        result.imported++;
      } else if (item.action === 'link' && item.linkToCustomerId) {
        await linkExistingCustomerToSevdesk(userId, item.linkToCustomerId, item.sevdeskId);
        result.linked++;
      }
    } catch (err: any) {
      result.errors.push(`${item.sevdeskId}: ${err.message}`);
    }
  }

  return result;
}


/**
 * Gegenprobe nach dem Anlegen: liest die Nettosumme der Rechnung aus sevDesk.
 * Weicht sie genau um die Steuer ab, hat sevDesk die Preise in der anderen
 * Erfassungsart gelesen → Einstellung wird umgestellt, damit die NÄCHSTE
 * Rechnung stimmt. Fehler beim Lesen = Ergebnis „unbekannt“ (nie Abbruch).
 */
export async function verifyInvoiceNet(
  userId: string,
  apiToken: string,
  config: SevdeskConfig,
  invoiceId: string,
  expectedNet: number
): Promise<{ status: 'ok' | 'mismatch' | 'unknown'; expectedNet: number; sevdeskNet: number | null; switchedTo?: PriceEntryMode; showNet?: string | null }> {
  try {
    const inv = await getInvoiceWithPositions(apiToken, invoiceId);
    if (!inv) return { status: 'unknown', expectedNet, sevdeskNet: null };
    const sevdeskNet = Math.round((Number(inv.sumNet) || 0) * 100) / 100;
    // Diagnose: was hat sevDesk tatsächlich gespeichert? (Netto-Anzeige,
    // Kleinunternehmer-Kennzeichen, Einheiten der Positionen) — nur Log
    let showNet: string | null = null;
    try {
      const raw = await sevdeskFetch(apiToken, `/Invoice/${invoiceId}`);
      const obj = Array.isArray(raw?.objects) ? raw.objects[0] : raw?.objects;
      showNet = obj?.showNet != null ? String(obj.showNet) : null;
      const pos = await sevdeskFetch(apiToken, `/InvoicePos?invoice[id]=${invoiceId}&invoice[objectName]=Invoice&embed=unity`);
      logger.info('[sevDesk] Rechnung gespeichert als', {
        invoiceId,
        showNet,
        smallSettlement: obj?.smallSettlement ?? null,
        taxType: obj?.taxType ?? null,
        positions: (Array.isArray(pos?.objects) ? pos.objects : []).slice(0, 10).map((p: { name?: string; quantity?: unknown; price?: unknown; priceNet?: unknown; unity?: { id?: unknown; name?: unknown } }) =>
          ({ name: String(p.name ?? '').slice(0, 40), quantity: p.quantity, price: p.price, priceNet: p.priceNet, unity: p.unity ? `${p.unity.id}:${p.unity.name ?? ''}` : null })),
      });
    } catch {
      /* Diagnose ist optional */
    }
    if (Math.abs(sevdeskNet - expectedNet) <= 0.05) return { status: 'ok', expectedNet, sevdeskNet, showNet };
    const factor = 1 + (config.taxRate || 19) / 100;
    let switchedTo: PriceEntryMode | undefined;
    if (config.priceEntryMode === 'net' && Math.abs(sevdeskNet - expectedNet / factor) <= 0.1) switchedTo = 'gross';
    if (config.priceEntryMode === 'gross' && Math.abs(sevdeskNet - expectedNet * factor) <= 0.1) switchedTo = 'net';
    if (switchedTo) {
      await query('UPDATE sevdesk_config SET price_entry_mode = $1, updated_at = NOW() WHERE user_id = $2', [switchedTo, userId]);
      logger.warn(`[sevDesk] Preis-Erfassungsart war falsch — umgestellt auf ${switchedTo}`, { invoiceId, expectedNet, sevdeskNet });
    }
    return { status: 'mismatch', expectedNet, sevdeskNet, switchedTo };
  } catch (error) {
    logger.warn('[sevDesk] Gegenprobe der Rechnungssumme fehlgeschlagen', error);
    return { status: 'unknown', expectedNet, sevdeskNet: null };
  }
}
