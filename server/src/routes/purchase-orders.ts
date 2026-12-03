import crypto from 'crypto';
import { Router, Response } from 'express';
import { z } from 'zod';
import { query } from '../config/database';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { attachOrganization, requireOrgRole, OrganizationRequest } from '../middleware/organization';
import { validate } from '../middleware/validation';
import { logger } from '../utils/logger';
import {
  ORDER_SELECT, mapOrder, prepareOrderForTicket, processOrderMailbox, PurchaseOrderStatus,
  ingestOrderDocument, OrderDocumentError,
  resetPurchaseOrders, startReprocess, getReprocessStatus, listIgnoredOrderMails, promoteIgnoredOrderMail,
} from '../services/purchaseOrderService';
import multer from 'multer';
import { receiveGoods, GoodsReceiptError } from '../services/goodsReceiptService';
import { getBillingCheck } from '../services/orderBillingService';
import { guessAssetType, lineNeedsSerials } from '../utils/assetTypeGuess';
import { hasFinanceAccess } from '../utils/orgRoles';

/**
 * WE-1 Bestellvorgänge (/api/purchase-orders).
 * Übersicht/Zuordnung/Status = Admin (Bereich Bestellungen ist admin-only);
 * Ticket-Karte + „Bestellung vorbereiten“ = Mitglieder (Techniker im Ticket).
 */
const router = Router();
router.use(authenticateToken, attachOrganization);
const orgId = (req: AuthRequest) => (req as unknown as OrganizationRequest).organization.id;

async function loadLines(orderIds: string[]) {
  if (orderIds.length === 0) return new Map<string, unknown[]>();
  const r = await query(
    `SELECT id, order_id, position, description, article_number, quantity, unit_price, total_price, item_type, received_quantity
       FROM purchase_order_lines WHERE order_id = ANY($1) ORDER BY position NULLS LAST, created_at`,
    [orderIds]
  );
  const map = new Map<string, unknown[]>();
  for (const l of r.rows) {
    const list = map.get(String(l.order_id)) ?? [];
    list.push({
      id: String(l.id), position: l.position, description: l.description, articleNumber: l.article_number,
      quantity: l.quantity !== null ? Number(l.quantity) : null,
      unitPrice: l.unit_price !== null ? Number(l.unit_price) : null,
      totalPrice: l.total_price !== null ? Number(l.total_price) : null,
      itemType: l.item_type, receivedQuantity: Number(l.received_quantity ?? 0),
      // Wareneingang (WE-2): Seriennummern abfragen + Geräte-Typ vorbelegen
      needsSerials: lineNeedsSerials(l.item_type, l.description),
      suggestedAssetType: guessAssetType(l.description),
    });
    map.set(String(l.order_id), list);
  }
  return map;
}

const listSchema = z.object({
  filter: z.enum(['open', 'unassigned', 'received', 'all']).default('open'),
  search: z.string().trim().max(100).optional(),
});

router.get('/', requireOrgRole('finance'), async (req: AuthRequest, res: Response) => {
  try {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ success: false, error: 'Ungültige Filter' });
    const { filter, search } = parsed.data;
    const params: unknown[] = [orgId(req)];
    let where = 'o.organization_id = $1';
    if (filter === 'open') where += ` AND o.status IN ('expected', 'ordered', 'shipped')`;
    if (filter === 'received') where += ` AND o.status = 'received'`;
    if (filter === 'unassigned') where += ` AND o.status <> 'cancelled' AND o.customer_id IS NULL AND o.ticket_id IS NULL AND o.is_internal = false`;
    if (filter === 'all') where += ` AND o.status <> 'cancelled'`;
    if (search) {
      params.push(`%${search}%`);
      const p = `$${params.length}`;
      where += ` AND (o.order_number ILIKE ${p} OR o.supplier_name ILIKE ${p} OR o.reference_text ILIKE ${p} OR c.name ILIKE ${p} OR t.ticket_number ILIKE ${p})`;
    }
    const r = await query(`${ORDER_SELECT} WHERE ${where} ORDER BY o.created_at DESC LIMIT 200`, params);
    const orders = r.rows.map(mapOrder);
    const lines = await loadLines(orders.map(o => o.id));
    const counts = await query(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('expected','ordered','shipped'))::int AS open,
         COUNT(*) FILTER (WHERE status <> 'cancelled' AND customer_id IS NULL AND ticket_id IS NULL AND is_internal = false)::int AS unassigned
       FROM purchase_orders WHERE organization_id = $1`,
      [orgId(req)]
    );
    res.json({
      success: true,
      data: orders.map(o => ({ ...o, lines: lines.get(o.id) ?? [] })),
      counts: { open: Number(counts.rows[0]?.open ?? 0), unassigned: Number(counts.rows[0]?.unassigned ?? 0) },
    });
  } catch (error) {
    logger.error('List purchase orders error:', error);
    res.status(500).json({ success: false, error: 'Bestellungen konnten nicht geladen werden' });
  }
});

// WE-3 Abrechnungs-Sicherung: gelieferte Kunden-Bestellungen, die noch nicht
// weiterberechnet sind (Admin — Beträge). Vor allen /:id-Routen.
router.get('/billing-check', requireOrgRole('finance'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await getBillingCheck(orgId(req)) });
  } catch (error) {
    logger.error('Purchase order billing check error:', error);
    res.status(500).json({ success: false, error: 'Abrechnungs-Prüfung fehlgeschlagen' });
  }
});

router.get('/by-ticket/:ticketId', requireOrgRole('viewer'), async (req: AuthRequest, res: Response) => {
  try {
    const r = await query(
      `${ORDER_SELECT} WHERE o.organization_id = $1 AND o.ticket_id = $2 AND o.status <> 'cancelled' ORDER BY o.created_at DESC`,
      [orgId(req), req.params.ticketId]
    );
    const orders = r.rows.map(mapOrder);
    const lines = await loadLines(orders.map(o => o.id));
    // Mitglieder sehen keine Preise (wie bei Verträgen/Stundensätzen)
    const role = (req as unknown as OrganizationRequest).organization.role;
    const isAdmin = hasFinanceAccess(role);
    res.json({
      success: true,
      data: orders.map(o => ({
        ...o,
        ...(isAdmin ? {} : { netAmount: null, grossAmount: null }),
        lines: (lines.get(o.id) ?? []).map(l => (isAdmin ? l : { ...(l as Record<string, unknown>), unitPrice: null, totalPrice: null })),
      })),
    });
  } catch (error) {
    logger.error('Ticket purchase orders error:', error);
    res.status(500).json({ success: false, error: 'Bestellungen konnten nicht geladen werden' });
  }
});

const prepareSchema = z.object({ ticketId: z.string().min(1).max(100) });
router.post('/prepare', requireOrgRole('member'), validate(prepareSchema), async (req: AuthRequest, res: Response) => {
  try {
    const result = await prepareOrderForTicket(orgId(req), req.userId!, (req.body as { ticketId: string }).ticketId);
    if (!result) return res.status(404).json({ success: false, error: 'Ticket nicht gefunden' });
    res.status(result.created ? 201 : 200).json({ success: true, data: result });
  } catch (error) {
    logger.error('Prepare purchase order error:', error);
    res.status(500).json({ success: false, error: 'Bestellung konnte nicht vorbereitet werden' });
  }
});

router.post('/process', requireOrgRole('finance'), async (req: AuthRequest, res: Response) => {
  try {
    const result = await processOrderMailbox(orgId(req));
    if (!result.success) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Process order mailbox error:', error);
    res.status(500).json({ success: false, error: 'Bestell-Postfach konnte nicht abgerufen werden' });
  }
});

// Beleg hochladen (Drag & Drop / Datei / Foto): Auftragsbestätigung oder
// Lieferschein auslesen → neuer Vorgang bzw. bestehenden ergänzen (?orderId=).
// Nur im Speicher verarbeitet, die Datei wird nicht abgelegt.
const ORDER_DOC_MIMES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, ORDER_DOC_MIMES.includes(file.mimetype)),
});
router.post('/document', requireOrgRole('finance'), (req, res, next) => {
  docUpload.single('file')(req, res, err => {
    if (err) return res.status(400).json({ success: false, error: err.code === 'LIMIT_FILE_SIZE' ? 'Datei zu groß (max. 15 MB)' : 'Upload fehlgeschlagen' });
    next();
  });
}, async (req: AuthRequest, res: Response) => {
  try {
    const file = (req as unknown as { file?: Express.Multer.File }).file;
    if (!file) return res.status(400).json({ success: false, error: 'Bitte ein PDF oder Foto (PNG/JPG) hochladen' });
    const orderId = typeof req.query.orderId === 'string' && req.query.orderId.length <= 100 ? req.query.orderId : undefined;
    const result = await ingestOrderDocument(orgId(req), req.userId!, { orderId, filename: file.originalname, buffer: file.buffer, mime: file.mimetype });
    const full = await query(`${ORDER_SELECT} WHERE o.id = $1`, [result.orderId]);
    res.json({ success: true, data: { ...result, order: mapOrder(full.rows[0]) } });
  } catch (error) {
    if (error instanceof OrderDocumentError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error('Order document upload error:', error);
    res.status(500).json({ success: false, error: 'Beleg konnte nicht verarbeitet werden' });
  }
});

// Zurücksetzen + Postfach neu einlesen (Erkennung v2). Admin; läuft im Hintergrund.
const resetSchema = z.object({ days: z.number().int().min(1).max(90).default(30), reprocess: z.boolean().default(true) });
router.post('/reset', requireOrgRole('admin'), validate(resetSchema), async (req: AuthRequest, res: Response) => {
  try {
    const b = resetSchema.parse(req.body);
    if (getReprocessStatus(orgId(req)).running) return res.status(409).json({ success: false, error: 'Das Neueinlesen läuft bereits' });
    const result = await resetPurchaseOrders(orgId(req));
    const status = b.reprocess ? startReprocess(orgId(req), b.days) : getReprocessStatus(orgId(req));
    res.json({ success: true, data: { ...result, status } });
  } catch (error) {
    logger.error('Purchase order reset error:', error);
    res.status(500).json({ success: false, error: 'Zurücksetzen fehlgeschlagen' });
  }
});

router.get('/reprocess-status', requireOrgRole('finance'), (req: AuthRequest, res: Response) => {
  res.json({ success: true, data: getReprocessStatus(orgId(req)) });
});

// Nicht als Bestellung erkannte Mails (Kontrolle) + „doch übernehmen“
router.get('/ignored', requireOrgRole('finance'), async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await listIgnoredOrderMails(orgId(req)) });
  } catch (error) {
    logger.error('List ignored order mails error:', error);
    res.status(500).json({ success: false, error: 'Liste konnte nicht geladen werden' });
  }
});
router.post('/ignored/:id/promote', requireOrgRole('finance'), async (req: AuthRequest, res: Response) => {
  try {
    const r = await promoteIgnoredOrderMail(orgId(req), req.params.id);
    if (!r) return res.status(404).json({ success: false, error: 'Mail nicht gefunden (oder ohne gespeicherten Text)' });
    if (!r.orderId) return res.status(422).json({ success: false, error: 'Daraus ließ sich kein Vorgang anlegen' });
    res.json({ success: true, data: r });
  } catch (error) {
    logger.error('Promote order mail error:', error);
    res.status(500).json({ success: false, error: 'Übernehmen fehlgeschlagen' });
  }
});

const assignSchema = z.object({
  ticketId: z.string().min(1).max(100).optional(),
  customerId: z.string().min(1).max(100).optional(),
  internal: z.boolean().optional(),
}).refine(b => [b.ticketId, b.customerId, b.internal ? 'x' : undefined].filter(Boolean).length === 1, {
  message: 'Genau eines: ticketId, customerId oder internal',
});
router.post('/:id/assign', requireOrgRole('finance'), validate(assignSchema), async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body as z.infer<typeof assignSchema>;
    const organizationId = orgId(req);
    let ticketId: string | null = null;
    let customerId: string | null = null;
    let internal = false;
    if (b.ticketId) {
      const t = await query('SELECT id, customer_id FROM tickets WHERE id = $1 AND organization_id = $2', [b.ticketId, organizationId]);
      if (!t.rows[0]) return res.status(404).json({ success: false, error: 'Ticket nicht gefunden' });
      ticketId = String(t.rows[0].id);
      customerId = t.rows[0].customer_id ? String(t.rows[0].customer_id) : null;
      internal = !customerId;
    } else if (b.customerId) {
      const c = await query('SELECT id FROM customers WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL', [b.customerId, organizationId]);
      if (!c.rows[0]) return res.status(404).json({ success: false, error: 'Kunde nicht gefunden' });
      customerId = String(c.rows[0].id);
    } else {
      internal = true;
    }
    const r = await query(
      `UPDATE purchase_orders SET ticket_id = $3, customer_id = $4, is_internal = $5, assignment_source = 'manual', updated_at = NOW()
        WHERE id = $1 AND organization_id = $2 RETURNING id, order_number, supplier_name`,
      [req.params.id, organizationId, ticketId, customerId, internal]
    );
    if (!r.rows[0]) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden' });
    if (ticketId) {
      await query(
        `INSERT INTO ticket_activities (id, ticket_id, user_id, action_type, new_value, metadata, created_at)
         VALUES ($5, $1, $2, 'order_update', $3, $4, NOW())`,
        [ticketId, req.userId, `Bestellung ${r.rows[0].order_number ?? ''} ${r.rows[0].supplier_name ? `bei ${r.rows[0].supplier_name}` : ''} zugeordnet`.replace(/\s+/g, ' ').trim(),
          JSON.stringify({ orderId: req.params.id }), crypto.randomUUID()]
      ).catch(err => logger.warn('Ticket-Aktivität für Bestellzuordnung fehlgeschlagen:', err));
    }
    const full = await query(`${ORDER_SELECT} WHERE o.id = $1`, [req.params.id]);
    res.json({ success: true, data: mapOrder(full.rows[0]) });
  } catch (error) {
    logger.error('Assign purchase order error:', error);
    res.status(500).json({ success: false, error: 'Zuordnung fehlgeschlagen' });
  }
});

// WE-2 Wareneingang: Mengen buchen + Seriennummern → Geräte. Mitglieder dürfen
// (Techniker nimmt die Ware an); Preise spielen hier keine Rolle.
const receiveSchema = z.object({
  lines: z.array(z.object({
    lineId: z.string().min(1).max(100),
    quantity: z.number().int().min(0).max(10000),
    serials: z.array(z.string().max(100)).max(500).optional(),
    assetType: z.string().max(30).optional(),
  })).max(200),
  extraLines: z.array(z.object({
    description: z.string().max(500),
    quantity: z.number().int().min(0).max(10000),
    serials: z.array(z.string().max(100)).max(500).optional(),
    assetType: z.string().max(30).optional(),
  })).max(50).optional(),
  complete: z.boolean().optional(),
});
router.post('/:id/receive', requireOrgRole('member'), validate(receiveSchema), async (req: AuthRequest, res: Response) => {
  try {
    const result = await receiveGoods(orgId(req), req.userId!, req.params.id, req.body as z.infer<typeof receiveSchema>);
    res.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof GoodsReceiptError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error('Goods receipt error:', error);
    res.status(500).json({ success: false, error: 'Wareneingang konnte nicht gebucht werden' });
  }
});

// „Ohne Weiterberechnung erledigt“ (z.B. Kunde zahlt direkt beim Lieferanten,
// steckt im Pauschalpreis) — oder rückgängig machen.
const clearSchema = z.object({ cleared: z.boolean(), note: z.string().trim().max(500).optional() });
router.post('/:id/billing-clear', requireOrgRole('finance'), validate(clearSchema), async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body as z.infer<typeof clearSchema>;
    const r = await query(
      `UPDATE purchase_orders SET
          billing_cleared_at = CASE WHEN $3 THEN NOW() ELSE NULL END,
          billing_cleared_by = CASE WHEN $3 THEN $4 ELSE NULL END,
          billing_note = CASE WHEN $3 THEN $5 ELSE NULL END,
          updated_at = NOW()
        WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [req.params.id, orgId(req), b.cleared, req.userId, b.note ?? null]
    );
    if (!r.rows[0]) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden' });
    res.json({ success: true });
  } catch (error) {
    logger.error('Purchase order billing clear error:', error);
    res.status(500).json({ success: false, error: 'Konnte nicht gespeichert werden' });
  }
});

const patchSchema = z.object({
  status: z.enum(['expected', 'ordered', 'shipped', 'received', 'cancelled']).optional(),
  notes: z.string().max(2000).nullable().optional(),
});
router.patch('/:id', requireOrgRole('finance'), validate(patchSchema), async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body as { status?: PurchaseOrderStatus; notes?: string | null };
    const r = await query(
      `UPDATE purchase_orders SET
          status = COALESCE($3, status),
          notes = CASE WHEN $4::boolean THEN $5 ELSE notes END,
          received_at = CASE WHEN $3 = 'received' AND received_at IS NULL THEN NOW() ELSE received_at END,
          updated_at = NOW()
        WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [req.params.id, orgId(req), b.status ?? null, b.notes !== undefined, b.notes ?? null]
    );
    if (!r.rows[0]) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden' });
    const full = await query(`${ORDER_SELECT} WHERE o.id = $1`, [req.params.id]);
    res.json({ success: true, data: mapOrder(full.rows[0]) });
  } catch (error) {
    logger.error('Update purchase order error:', error);
    res.status(500).json({ success: false, error: 'Bestellung konnte nicht geändert werden' });
  }
});

export default router;
