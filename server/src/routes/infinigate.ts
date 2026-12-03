import { sanitizeErrorMessage } from '../utils/sanitizeError';
import { Router, Response } from 'express';
import { z } from 'zod';
import { AuthRequest, authenticateToken } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { attachOrganization, requireOrgRole, OrganizationRequest } from '../middleware/organization';
import { query } from '../config/database';
import * as infinigateService from '../services/infinigateService';
import { resolveIntegrationOwner } from '../services/integrationOwner';
import { billingAccess, BUSINESS_PACKAGE_MISSING } from '../services/billingAccess';
import { logger } from '../utils/logger';

const router = Router();

// Wie in sevdesk.ts: Distributor-Integration hängt am Billing-Feature-Flag.
async function requireBillingFeature(req: AuthRequest, res: Response, next: Function) {
  try {
    const ownerId = await resolveIntegrationOwner('sevdesk_config', req.user!.id, (req as unknown as OrganizationRequest).organization?.id);
    const access = await billingAccess(req.user!.id, ownerId);
    if (!access.orgEnabled) {
      return res.status(403).json({ success: false, error: 'Billing feature is not enabled for your account', code: 'FEATURE_NOT_ENABLED' });
    }
    if (!access.userHasPackage) {
      return res.status(403).json({ success: false, error: BUSINESS_PACKAGE_MISSING, code: 'BUSINESS_PACKAGE_MISSING' });
    }
    next();
  } catch (error) {
    logger.error('Infinigate feature check error:', error);
    res.status(500).json({ success: false, error: 'Failed to check feature access' });
  }
}

const configSchema = z.object({
  clientId: z.string().max(200).optional(),
  clientSecret: z.string().max(500).optional(),
  apiKey: z.string().max(200).optional(),
  environment: z.enum(['production', 'test']).optional(),
  autoSync: z.boolean().optional(),
});

// GET /api/infinigate/config - Config lesen (Secrets maskiert)
// Lesen (Geheimnisse maskiert) auch für die Buchhaltung — Finanz-Ansichten prüfen, ob eingerichtet
router.get('/config', authenticateToken, attachOrganization, requireOrgRole('finance'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const config = await infinigateService.getConfig(req.user!.id);
    res.json({
      success: true,
      data: config
        ? {
            configured: !!(config.clientId && config.clientSecret && config.apiKey),
            hasClientId: !!config.clientId,
            hasClientSecret: !!config.clientSecret,
            hasApiKey: !!config.apiKey,
            environment: config.environment,
            autoSync: config.autoSync,
            lastSyncAt: config.lastSyncAt,
          }
        : { configured: false, hasClientId: false, hasClientSecret: false, hasApiKey: false, environment: 'production', autoSync: false, lastSyncAt: null },
    });
  } catch (error: any) {
    logger.error('Infinigate get config error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/infinigate/config - Config speichern (leere Felder = unverändert)
router.post('/config', authenticateToken, attachOrganization, requireOrgRole('admin'), requireBillingFeature, validate(configSchema), async (req: AuthRequest, res: Response) => {
  try {
    const { clientId, clientSecret, apiKey, environment, autoSync } = req.body;
    const ownerId = await resolveIntegrationOwner('infinigate_config', req.user!.id, (req as unknown as OrganizationRequest).organization?.id);
    await infinigateService.saveConfig(ownerId, {
      clientId: clientId || undefined,
      clientSecret: clientSecret || undefined,
      apiKey: apiKey || undefined,
      environment,
      autoSync,
    });
    res.json({ success: true });
  } catch (error: any) {
    logger.error('Infinigate save config error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/infinigate/test - Verbindungstest (Token + 1 Rechnung abrufen)
router.post('/test', authenticateToken, attachOrganization, requireOrgRole('admin'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const result = await infinigateService.testConnection(req.user!.id);
    res.json({ success: result.ok, message: result.message, invoiceCount: result.invoiceCount });
  } catch (error: any) {
    logger.error('Infinigate test error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/infinigate/sync - Rechnungs-/Lizenz-Sync manuell anstoßen
router.post('/sync', authenticateToken, attachOrganization, requireOrgRole('finance'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const result = await infinigateService.syncInvoices(req.user!.id);
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate sync error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ─── Bestellungen (Phase 2b): Preisliste + Angebote ─────────────────────────

// GET /api/infinigate/pricelist/search?q=&take=&skip= - EK-Preissuche
router.get('/pricelist/search', authenticateToken, attachOrganization, requireOrgRole('finance'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 2 || q.length > 100) {
      return res.status(400).json({ success: false, error: 'Suchbegriff muss 2–100 Zeichen lang sein' });
    }
    const take = Math.min(Math.max(parseInt(String(req.query.take)) || 25, 1), 100);
    const skip = Math.max(parseInt(String(req.query.skip)) || 0, 0);
    const result = await infinigateService.searchPricelist(req.user!.id, q, take, skip);
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate pricelist search error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/infinigate/quotes - Angebote des Resellers
router.get('/quotes', authenticateToken, attachOrganization, requireOrgRole('finance'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const quotes = await infinigateService.getQuotes(req.user!.id);
    res.json({ success: true, data: quotes });
  } catch (error: any) {
    logger.error('Infinigate quotes error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

const quoteActionSchema = z.object({
  documentNumber: z.string().min(1).max(100),
  documentRevision: z.number().int().min(0),
  comment: z.string().max(1000).optional(),
});

// POST /api/infinigate/quotes/accept - ⚠️ Angebot annehmen = VERBINDLICHE
// Bestellung beim Distributor (acceptedByUserMail = eingeloggter User)
router.post('/quotes/accept', authenticateToken, attachOrganization, requireOrgRole('finance'), requireBillingFeature, validate(quoteActionSchema), async (req: AuthRequest, res: Response) => {
  try {
    const result = await infinigateService.acceptQuote(req.user!.id, {
      documentNumber: req.body.documentNumber,
      documentRevision: req.body.documentRevision,
    });
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate accept quote error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/infinigate/quotes/reject - Angebot ablehnen (optional mit Kommentar)
router.post('/quotes/reject', authenticateToken, attachOrganization, requireOrgRole('finance'), requireBillingFeature, validate(quoteActionSchema), async (req: AuthRequest, res: Response) => {
  try {
    const result = await infinigateService.rejectQuote(req.user!.id, {
      documentNumber: req.body.documentNumber,
      documentRevision: req.body.documentRevision,
      comment: req.body.comment,
    });
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate reject quote error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

const quoteRequestSchema = z.object({
  lines: z.array(z.object({
    itemNumber: z.string().min(1).max(100),
    quantity: z.number().int().min(1).max(100000),
    itemDescription: z.string().max(500).optional(),
    manufacturerItemNumber: z.string().max(100).optional(),
  })).min(1).max(50),
  comment: z.string().max(2000).optional(),
  yourReference: z.string().max(100).optional(),
  // customers.id ist UUID, aber analog Regel 14 kein .uuid()-Zwang — die
  // Org-Zugehörigkeit prüft der Service per WHERE
  customerId: z.string().min(1).max(100).optional(),
});

// POST /api/infinigate/quotes/request - unverbindliche Angebotsanfrage
// (FIN-3). Erzeugt beim Distributor ein Angebot, das danach in der
// Angebote-Liste erscheint und angenommen/abgelehnt werden kann.
router.post('/quotes/request', authenticateToken, attachOrganization, requireOrgRole('finance'), requireBillingFeature, validate(quoteRequestSchema), async (req: AuthRequest, res: Response) => {
  try {
    const organizationId = (req as unknown as OrganizationRequest).organization.id;
    const result = await infinigateService.requestQuote(req.user!.id, {
      lines: req.body.lines,
      comment: req.body.comment,
      yourReference: req.body.yourReference,
      customerId: req.body.customerId,
      organizationId,
    });
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate quote request error:', error);
    const message = sanitizeErrorMessage(error);
    res.status(message === 'Endkunde nicht gefunden' ? 404 : 500).json({ success: false, error: message });
  }
});

// GET /api/infinigate/debug/orders?q= - Struktur-Dump Preisliste + Angebote
// (echte Feldnamen, gekürzte Werte) zum Nachschärfen der Normalisierung
router.get('/debug/orders', authenticateToken, attachOrganization, requireOrgRole('admin'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const q = String(req.query.q || 'microsoft').trim().slice(0, 100);
    const result = await infinigateService.inspectOrdersStructure(req.user!.id, q);
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate debug orders error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/infinigate/debug/structure - Feldstruktur einer echten Rechnung
// (Typen + gekürzte Beispielwerte) — zum Abgleich Mapping vs. echte API
router.get('/debug/structure', authenticateToken, attachOrganization, requireOrgRole('admin'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const structure = await infinigateService.inspectFirstInvoiceStructure(req.user!.id);
    res.json({ success: true, data: structure });
  } catch (error: any) {
    logger.error('Infinigate debug structure error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/infinigate/debug/pdf - Download-Endpoint-Kandidaten für Beleg-PDFs
// gegen die echte API proben (Status/Content-Type/%PDF-Magic je Kandidat)
router.get('/debug/pdf', authenticateToken, attachOrganization, requireOrgRole('admin'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const result = await infinigateService.probePdfEndpoints(req.user!.id);
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate debug pdf error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/infinigate/fetch-pdfs - Beleg-PDFs für bereits importierte
// Infinigate-Belege ohne Dokument nachladen (Backfill)
router.post('/fetch-pdfs', authenticateToken, attachOrganization, requireOrgRole('admin'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const result = await infinigateService.fetchMissingInvoicePdfs(req.user!.id);
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate fetch pdfs error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/infinigate/resync - Unbearbeitete Infinigate-Belege löschen und
// komplett neu importieren (nach einem Mapping-Fix; bearbeitete bleiben)
router.post('/resync', authenticateToken, attachOrganization, requireOrgRole('admin'), requireBillingFeature, async (req: AuthRequest, res: Response) => {
  try {
    const result = await infinigateService.resyncInvoices(req.user!.id);
    res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('Infinigate resync error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

export default router;
