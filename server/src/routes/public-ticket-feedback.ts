import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query } from '../config/database';
import { validate } from '../middleware/validation';
import { logger } from '../utils/logger';
import { verifyFeedbackToken } from '../utils/feedbackToken';
import { logTicketActivity } from './tickets/shared';

/**
 * Öffentliche Kundenbewertung nach Ticket-Abschluss (Link aus der Mail, ohne Login).
 * GET zeigt nur Nummer/Betreff — gespeichert wird ausschließlich per POST
 * (Klick auf „Senden“), damit Link-Scanner in Postfächern nichts auslösen.
 */
const router = Router();

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

async function loadTicket(token: string) {
  const v = verifyFeedbackToken(token);
  if (!v) return null;
  const r = await query(
    `SELECT t.id, t.ticket_number, t.title, t.status, t.satisfaction_rating, t.satisfaction_feedback,
            COALESCE(ci.name, o.name) AS company_name
       FROM tickets t
       LEFT JOIN organizations o ON o.id = t.organization_id
       LEFT JOIN LATERAL (
         SELECT name FROM company_info c
          WHERE c.organization_id = t.organization_id OR c.user_id = o.owner_user_id
          ORDER BY (c.organization_id = t.organization_id) DESC NULLS LAST LIMIT 1
       ) ci ON true
      WHERE t.id = $1`,
    [v.ticketId]
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  return r.rows[0] ?? null;
}

router.get('/:token', limiter, async (req: Request, res: Response) => {
  try {
    const t = await loadTicket(String(req.params.token));
    if (!t) return res.status(404).json({ error: 'Link ungültig oder abgelaufen' });
    res.json({
      success: true,
      data: {
        ticketNumber: t.ticket_number,
        title: t.title,
        companyName: t.company_name || null,
        rating: t.satisfaction_rating ?? null,
        comment: t.satisfaction_feedback ?? null,
      },
    });
  } catch (error) {
    logger.error('Public ticket feedback (GET) error:', error);
    res.status(500).json({ error: 'Interner Serverfehler' });
  }
});

const feedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(2000).optional().nullable(),
});

router.post('/:token', limiter, validate(feedbackSchema), async (req: Request, res: Response) => {
  try {
    const t = await loadTicket(String(req.params.token));
    if (!t) return res.status(404).json({ error: 'Link ungültig oder abgelaufen' });
    const { rating, comment } = req.body as z.infer<typeof feedbackSchema>;
    const text = comment?.trim() ? comment.trim() : null;
    await query(
      `UPDATE tickets SET satisfaction_rating = $1, satisfaction_feedback = $2 WHERE id = $3`,
      [rating, text, t.id]
    );
    await logTicketActivity(String(t.id), null, null, 'feedback_received',
      t.satisfaction_rating != null ? String(t.satisfaction_rating) : null, String(rating),
      text ? { comment: text.slice(0, 500) } : undefined);
    res.json({ success: true });
  } catch (error) {
    logger.error('Public ticket feedback (POST) error:', error);
    res.status(500).json({ error: 'Interner Serverfehler' });
  }
});

export default router;
