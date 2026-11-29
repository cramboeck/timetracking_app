import express, { Response } from 'express';
import { z } from 'zod';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { attachOrganization, requireOrgRole, OrganizationRequest } from '../middleware/organization';
import { validate } from '../middleware/validation';
import { query } from '../config/database';
import {
  getBookstackConfig,
  normalizeBaseUrl,
  testBookstack,
} from '../services/bookstackService';

/**
 * BookStack als Wissensquelle für die KI-Vorschläge (nur Org-Admin/Owner).
 * Der Token-Secret verlässt den Server nie: GET liefert nur hasSecret.
 */
const router = express.Router();
router.use(authenticateToken, attachOrganization, requireOrgRole('admin'));

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\/[^\s/]+/i.test(v), 'Adresse muss mit http:// oder https:// beginnen');

const configSchema = z.object({
  enabled: z.boolean(),
  baseUrl: httpUrl,
  publicUrl: z.union([httpUrl, z.literal('')]).optional(),
  tokenId: z.string().trim().min(1).max(200),
  // leer = gespeicherten Secret behalten
  tokenSecret: z.string().trim().max(500).optional(),
  bookIds: z.array(z.number().int().positive()).max(200).default([]),
});

const testSchema = z.object({
  baseUrl: httpUrl,
  tokenId: z.string().trim().min(1).max(200),
  tokenSecret: z.string().trim().max(500).optional(),
});

function orgId(req: AuthRequest): string {
  return (req as unknown as OrganizationRequest).organization.id;
}

router.get('/config', async (req: AuthRequest, res: Response) => {
  try {
    const cfg = await getBookstackConfig(orgId(req));
    if (!cfg) return res.json({ success: true, data: null });
    res.json({
      success: true,
      data: {
        enabled: cfg.enabled,
        baseUrl: cfg.baseUrl,
        publicUrl: cfg.publicUrl,
        tokenId: cfg.tokenId,
        hasSecret: !!cfg.tokenSecret,
        bookIds: cfg.bookIds,
        lastTestAt: cfg.lastTestAt,
        lastTestOk: cfg.lastTestOk,
      },
    });
  } catch (error) {
    console.error('BookStack config error:', error);
    res.status(500).json({ success: false, error: 'Interner Serverfehler' });
  }
});

router.post('/test', validate(testSchema), async (req: AuthRequest, res: Response) => {
  try {
    const body = testSchema.parse(req.body);
    let secret = body.tokenSecret || '';
    if (!secret) {
      const saved = await getBookstackConfig(orgId(req));
      secret = saved?.tokenSecret || '';
    }
    if (!secret) return res.status(400).json({ success: false, error: 'Bitte das Token-Secret eingeben.' });
    const result = await testBookstack({ baseUrl: body.baseUrl, tokenId: body.tokenId, tokenSecret: secret });
    await query(
      `UPDATE bookstack_config SET last_test_at = NOW(), last_test_ok = $2 WHERE organization_id = $1`,
      [orgId(req), result.ok]
    );
    if (!result.ok) return res.json({ success: false, error: result.error });
    res.json({ success: true, data: { books: result.books } });
  } catch (error) {
    console.error('BookStack test error:', error);
    res.status(500).json({ success: false, error: 'Interner Serverfehler' });
  }
});

router.put('/config', validate(configSchema), async (req: AuthRequest, res: Response) => {
  try {
    const body = configSchema.parse(req.body);
    const saved = await getBookstackConfig(orgId(req));
    const secret = body.tokenSecret || saved?.tokenSecret || '';
    if (!secret) return res.status(400).json({ success: false, error: 'Bitte das Token-Secret eingeben.' });
    await query(
      `INSERT INTO bookstack_config
         (organization_id, enabled, base_url, public_url, token_id, token_secret, book_ids, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, NOW())
       ON CONFLICT (organization_id) DO UPDATE SET
         enabled = EXCLUDED.enabled, base_url = EXCLUDED.base_url, public_url = EXCLUDED.public_url,
         token_id = EXCLUDED.token_id, token_secret = EXCLUDED.token_secret, book_ids = EXCLUDED.book_ids,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [
        orgId(req),
        body.enabled,
        normalizeBaseUrl(body.baseUrl),
        body.publicUrl ? normalizeBaseUrl(body.publicUrl) : null,
        body.tokenId,
        secret,
        JSON.stringify(body.bookIds),
        req.user!.id,
      ]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('BookStack save error:', error);
    res.status(500).json({ success: false, error: 'Interner Serverfehler' });
  }
});

router.delete('/config', async (req: AuthRequest, res: Response) => {
  try {
    await query(`DELETE FROM bookstack_config WHERE organization_id = $1`, [orgId(req)]);
    res.json({ success: true });
  } catch (error) {
    console.error('BookStack delete error:', error);
    res.status(500).json({ success: false, error: 'Interner Serverfehler' });
  }
});

export default router;
