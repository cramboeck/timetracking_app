import { query } from '../config/database';
import { buildBookstackQuery, extractDocSearchTerms } from '../utils/docSearchQuery';

/**
 * BookStack-Anbindung für die KI-Vorschläge im Ticket.
 * API gegen den BookStack-Quellcode geprüft (routes/api.php,
 * SearchApiController, ApiTokenGuard, PageExportApiController):
 *  - Auth: Header "Authorization: Token <token_id>:<token_secret>",
 *    der Nutzer des Tokens braucht die Berechtigung "Access System API".
 *  - GET /api/search?query=…&count=1..100 → { data: [{ id, name, slug,
 *    book_id, type, url, preview_html: { name, content }, book? }], total }
 *  - GET /api/pages/{id}/export/plaintext → Seiteninhalt als Text
 *  - GET /api/books?count=… → { data: [{ id, name, slug }], total }
 * Standard-Limit von BookStack: 180 Anfragen/Minute pro Nutzer.
 */

export interface BookstackConfig {
  organizationId: string;
  enabled: boolean;
  baseUrl: string;
  publicUrl: string | null;
  tokenId: string;
  tokenSecret: string;
  bookIds: number[];
  lastTestAt: Date | null;
  lastTestOk: boolean | null;
}

export interface DocSnippet {
  id: number;
  name: string;
  url: string;
  bookName: string | null;
  text: string;
}

export interface DocSource {
  name: string;
  url: string;
  bookName: string | null;
}

const TIMEOUT_MS = 8000;
const MAX_DOCS = 3;
const MAX_CHARS_PER_DOC = 1800;

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/api$/, '');
}

export async function getBookstackConfig(organizationId: string): Promise<BookstackConfig | null> {
  const res = await query(
    `SELECT organization_id, enabled, base_url, public_url, token_id, token_secret, book_ids,
            last_test_at, last_test_ok
       FROM bookstack_config WHERE organization_id = $1`,
    [organizationId]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    organizationId: r.organization_id,
    enabled: r.enabled,
    baseUrl: r.base_url,
    publicUrl: r.public_url,
    tokenId: r.token_id,
    tokenSecret: r.token_secret,
    bookIds: Array.isArray(r.book_ids) ? r.book_ids.map(Number).filter(Number.isFinite) : [],
    lastTestAt: r.last_test_at,
    lastTestOk: r.last_test_ok,
  };
}

async function bookstackFetch(
  cfg: Pick<BookstackConfig, 'baseUrl' | 'tokenId' | 'tokenSecret'>,
  path: string
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(`${normalizeBaseUrl(cfg.baseUrl)}/api/${path}`, {
      headers: {
        Authorization: `Token ${cfg.tokenId}:${cfg.tokenSecret}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Verständliche Fehlermeldung für die Einstellungen. */
function describeStatus(status: number): string {
  if (status === 401) return 'BookStack lehnt den Token ab (Token-ID oder Secret falsch).';
  if (status === 403) return 'Token gültig, aber dem BookStack-Benutzer fehlt die Berechtigung „Access System API“ oder der Token ist abgelaufen.';
  if (status === 404) return 'Unter dieser Adresse wurde keine BookStack-API gefunden.';
  if (status === 429) return 'BookStack meldet zu viele Anfragen – bitte kurz warten.';
  return `BookStack antwortet mit Fehler ${status}.`;
}

export async function testBookstack(
  cfg: Pick<BookstackConfig, 'baseUrl' | 'tokenId' | 'tokenSecret'>
): Promise<{ ok: true; books: { id: number; name: string }[] } | { ok: false; error: string }> {
  try {
    const res = await bookstackFetch(cfg, 'books?count=200');
    if (!res.ok) return { ok: false, error: describeStatus(res.status) };
    const body = (await res.json()) as { data?: { id: number; name: string }[] };
    const books = (body.data || []).map((b) => ({ id: Number(b.id), name: String(b.name) }));
    return { ok: true, books };
  } catch (err) {
    const msg = err instanceof Error && err.name === 'AbortError'
      ? 'BookStack antwortet nicht (Zeitüberschreitung).'
      : 'BookStack ist unter dieser Adresse nicht erreichbar.';
    return { ok: false, error: msg };
  }
}

function toPublicUrl(cfg: BookstackConfig, url: string): string {
  if (!cfg.publicUrl) return url;
  const base = normalizeBaseUrl(cfg.baseUrl);
  const pub = normalizeBaseUrl(cfg.publicUrl);
  return url.startsWith(base) ? pub + url.slice(base.length) : url;
}

interface SearchHit {
  id: number;
  name: string;
  type: string;
  url: string;
  book_id?: number;
  book?: { name?: string } | null;
}

/**
 * Doku-Seiten passend zum Ticket. Best effort: jeder Fehler liefert eine
 * leere Liste, damit der KI-Vorschlag nie an BookStack scheitert.
 */
export async function findDocsForTicket(
  organizationId: string | null,
  title: string,
  description: string
): Promise<DocSnippet[]> {
  if (!organizationId) return [];
  const cfg = await getBookstackConfig(organizationId);
  if (!cfg || !cfg.enabled) return [];
  const terms = extractDocSearchTerms(title, description);
  if (terms.length === 0) return [];

  try {
    const q = encodeURIComponent(buildBookstackQuery(terms));
    const res = await bookstackFetch(cfg, `search?query=${q}&count=30`);
    if (!res.ok) {
      console.warn(`📚 BookStack-Suche fehlgeschlagen: ${res.status}`);
      return [];
    }
    const body = (await res.json()) as { data?: SearchHit[] };
    const hits = (body.data || [])
      .filter((h) => h.type === 'page')
      .filter((h) => cfg.bookIds.length === 0 || cfg.bookIds.includes(Number(h.book_id)))
      .slice(0, MAX_DOCS);

    const docs: DocSnippet[] = [];
    for (const hit of hits) {
      const pageRes = await bookstackFetch(cfg, `pages/${Number(hit.id)}/export/plaintext`);
      if (!pageRes.ok) continue;
      const text = (await pageRes.text()).replace(/\n{3,}/g, '\n\n').trim();
      if (!text) continue;
      docs.push({
        id: Number(hit.id),
        name: String(hit.name),
        url: toPublicUrl(cfg, String(hit.url)),
        bookName: hit.book?.name ? String(hit.book.name) : null,
        text: text.length > MAX_CHARS_PER_DOC ? `${text.slice(0, MAX_CHARS_PER_DOC)} …` : text,
      });
    }
    return docs;
  } catch (err) {
    console.warn('📚 BookStack nicht erreichbar:', err instanceof Error ? err.message : err);
    return [];
  }
}
