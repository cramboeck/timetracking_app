import { useMemo, useState } from 'react';
import {
  MessageSquare, Reply, Lock, MailOpen, Mail, Clock, RotateCcw, UserCheck, UserX, Tag, Paperclip,
  Plus, ChevronDown, ChevronUp, Merge, Activity, ShoppingCart, Flag, Star,
} from 'lucide-react';
import { AgentBadge } from '../ui/AgentBadge';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { TicketComment, TicketActivity, TicketStatus, TicketPriority, TimeEntry, statusConfig, priorityConfig, formatDuration } from './types';
import type { TicketEmail } from '../../services/api/integrations';
import { getAbsoluteFileUrl } from '../../utils/fileUrls';
import { relativeTime } from '../../utils/relativeTime';

/**
 * EIN chronologischer Verlauf pro Ticket (ServiceNow „Activity Stream“):
 * Kundenantworten, Antworten an den Kunden, interne Arbeitsnotizen,
 * E-Mails (ein/aus), Status-/Zuweisungsänderungen und Zeitbuchungen.
 * Neueste oben, Filter für Antworten / Notizen / E-Mails / Verlauf.
 */
interface Props {
  comments: TicketComment[];
  emails: TicketEmail[];
  activities: TicketActivity[];
  timeEntries: TimeEntry[];
  loading?: boolean;
}

type Kind = 'customer' | 'reply' | 'note' | 'email_in' | 'email_out' | 'system' | 'time';
type Filter = 'all' | 'conversation' | 'notes' | 'emails' | 'history';

interface Entry {
  id: string;
  kind: Kind;
  at: string;
  author?: string | null;
  body?: string;
  subject?: string;
  meta?: string;
  icon?: typeof Mail;
  viaAgent?: boolean;
  agentName?: string | null;
  email?: TicketEmail;
}

// Diese Aktivitäten sind im Verlauf schon als eigener Eintrag sichtbar
const DUPLICATE_ACTIVITY = new Set(['comment_added', 'internal_comment_added', 'email_received', 'email_sent', 'time_logged']);

function activityText(a: TicketActivity): { text: string; icon: typeof Mail } {
  const actor = a.userName || a.contactName || 'System';
  const st = (v?: string | null) => statusConfig[v as TicketStatus]?.label || v || '';
  const pr = (v?: string | null) => priorityConfig[v as TicketPriority]?.label || v || '';
  switch (a.actionType) {
    case 'created': return { text: `${actor} hat das Ticket erstellt`, icon: Plus };
    case 'status_changed': return { text: `${actor}: Status ${st(a.oldValue)} → ${st(a.newValue)}`, icon: RotateCcw };
    case 'priority_changed': return { text: `${actor}: Priorität ${pr(a.oldValue)} → ${pr(a.newValue)}`, icon: Flag };
    case 'assigned': return { text: `${actor} hat ${a.newValueLabel || a.newValue || 'jemandem'} zugewiesen`, icon: UserCheck };
    case 'unassigned': return { text: `${actor} hat die Zuweisung${a.oldValueLabel ? ` von ${a.oldValueLabel}` : ''} entfernt`, icon: UserX };
    case 'attachment_added': return { text: `${actor} hat einen Anhang hinzugefügt`, icon: Paperclip };
    case 'tag_added': return { text: `${actor} hat den Tag „${a.newValue}“ hinzugefügt`, icon: Tag };
    case 'tag_removed': return { text: `${actor} hat den Tag „${a.oldValue}“ entfernt`, icon: Tag };
    case 'title_changed': return { text: `${actor} hat den Titel geändert`, icon: RotateCcw };
    case 'description_changed': return { text: `${actor} hat die Beschreibung geändert`, icon: RotateCcw };
    case 'resolved': return { text: `${actor} hat das Ticket als gelöst markiert`, icon: RotateCcw };
    case 'closed': return { text: `${actor} hat das Ticket geschlossen`, icon: RotateCcw };
    case 'reopened': return { text: `${actor} hat das Ticket wieder geöffnet`, icon: RotateCcw };
    case 'archived': return { text: `${actor} hat das Ticket archiviert`, icon: RotateCcw };
    case 'merged': return { text: `Mit einem anderen Ticket zusammengeführt`, icon: Merge };
    case 'feedback_received': return { text: `Kundenbewertung: ${'★'.repeat(Number(a.newValue) || 0)}${'☆'.repeat(5 - (Number(a.newValue) || 0))}${(a.metadata as { comment?: string } | null)?.comment ? ` – „${(a.metadata as { comment?: string }).comment}“` : ''}`, icon: Star };
    case 'alert_repeated': return { text: `Monitoring-Alarm erneut aufgetreten (${a.newValue}×)`, icon: Activity };
    case 'rating_added': return { text: `${actor} hat eine Bewertung abgegeben`, icon: Star };
    case 'order_update': return { text: a.newValue || 'Bestellung aktualisiert', icon: ShoppingCart };
    default: return { text: `${actor}: ${a.actionType.replace(/_/g, ' ')}`, icon: Clock };
  }
}

const KIND_STYLE: Record<Kind, { label: string; icon: typeof Mail; node: string; card: string; badge: string }> = {
  customer: {
    label: 'Kunde', icon: MessageSquare,
    node: 'bg-sky-500 text-white',
    card: 'border-sky-200 dark:border-sky-900/60 bg-sky-50/60 dark:bg-sky-900/15',
    badge: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
  },
  reply: {
    label: 'Antwort an Kunden', icon: Reply,
    node: 'bg-accent-primary text-white',
    card: 'border-accent-primary/30 bg-white dark:bg-dark-100',
    badge: 'bg-accent-primary/10 text-accent-dark dark:text-accent-primary',
  },
  note: {
    label: 'Arbeitsnotiz', icon: Lock,
    node: 'bg-amber-400 text-white',
    card: 'border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-900/15',
    badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  },
  email_in: {
    label: 'E-Mail eingegangen', icon: MailOpen,
    node: 'bg-indigo-500 text-white',
    card: 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-900/15',
    badge: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300',
  },
  email_out: {
    label: 'E-Mail gesendet', icon: Mail,
    node: 'bg-indigo-400 text-white',
    card: 'border-indigo-200 dark:border-indigo-900/60 bg-white dark:bg-dark-100',
    badge: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300',
  },
  system: { label: 'Änderung', icon: RotateCcw, node: 'bg-gray-200 dark:bg-dark-300 text-gray-600 dark:text-dark-400', card: '', badge: '' },
  time: { label: 'Zeit erfasst', icon: Clock, node: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300', card: '', badge: '' },
};

const FILTERS: { id: Filter; label: string; kinds: Kind[] }[] = [
  { id: 'all', label: 'Alle', kinds: ['customer', 'reply', 'note', 'email_in', 'email_out', 'system', 'time'] },
  { id: 'conversation', label: 'Kommunikation', kinds: ['customer', 'reply', 'email_in', 'email_out'] },
  { id: 'notes', label: 'Arbeitsnotizen', kinds: ['note'] },
  { id: 'emails', label: 'E-Mails', kinds: ['email_in', 'email_out'] },
  { id: 'history', label: 'Änderungen & Zeiten', kinds: ['system', 'time'] },
];

function fullDate(iso: string) {
  return new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function EmailBody({ email }: { email: TicketEmail }) {
  const [open, setOpen] = useState(false);
  const text = (email.body_text || email.body_preview || '').replace(/\r\n/g, '\n').trim();
  const long = text.length > 600;
  const recipients = (email.to_recipients || []).map(r => r.email || r.name).filter(Boolean).join(', ');
  return (
    <div className="space-y-2">
      <dl className="text-xs text-gray-600 dark:text-dark-400 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
        <dt className="text-gray-400">Von</dt><dd className="truncate">{email.from_name ? `${email.from_name} <${email.from_email}>` : email.from_email}</dd>
        {recipients && (<><dt className="text-gray-400">An</dt><dd className="truncate">{recipients}</dd></>)}
        {email.subject && (<><dt className="text-gray-400">Betreff</dt><dd className="truncate font-medium text-gray-800 dark:text-dark-500">{email.subject}</dd></>)}
      </dl>
      <div className={`text-sm text-gray-800 dark:text-dark-500 whitespace-pre-wrap [overflow-wrap:anywhere] ${!open && long ? 'max-h-40 overflow-hidden relative' : ''}`}>
        {text || <span className="italic text-gray-400">Kein Text</span>}
        {!open && long && <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-indigo-50/90 dark:from-dark-100 to-transparent" />}
      </div>
      {long && (
        <button type="button" onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:underline">
          {open ? <><ChevronUp size={13} />Weniger</> : <><ChevronDown size={13} />Ganze E-Mail</>}
        </button>
      )}
      {email.attachments && email.attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {email.attachments.map(att => att.localPath ? (
            <a key={att.id} href={getAbsoluteFileUrl(att.localPath)} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-xs text-gray-700 dark:text-dark-500 hover:border-indigo-300">
              <Paperclip size={11} />{att.name}
            </a>
          ) : (
            <span key={att.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-gray-100 dark:bg-dark-200 text-xs text-gray-500"><Paperclip size={11} />{att.name}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export function TicketActivityStream({ comments, emails, activities, timeEntries, loading }: Props) {
  const [filter, setFilter] = useState<Filter>('all');

  const entries = useMemo<Entry[]>(() => {
    const list: Entry[] = [];
    for (const c of comments) {
      const kind: Kind = c.authorType === 'customer' ? 'customer' : c.isInternal ? 'note' : 'reply';
      list.push({ id: `c-${c.id}`, kind, at: c.createdAt, author: c.authorName, body: c.content, viaAgent: c.viaAgent, agentName: c.agentName });
    }
    for (const e of emails) {
      list.push({
        id: `e-${e.id}`, kind: e.direction === 'outbound' ? 'email_out' : 'email_in',
        at: e.received_at || e.sent_at || e.created_at, author: e.from_name || e.from_email, email: e,
      });
    }
    for (const a of activities) {
      if (DUPLICATE_ACTIVITY.has(a.actionType)) continue;
      const { text, icon } = activityText(a);
      list.push({ id: `a-${a.id}`, kind: 'system', at: a.createdAt, body: text, icon });
    }
    for (const t of timeEntries) {
      list.push({
        id: `t-${t.id}`, kind: 'time', at: t.startTime,
        body: `${formatDuration(t.duration || 0)} erfasst${t.description ? ` – ${t.description}` : ''}`,
      });
    }
    return list.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime());
  }, [comments, emails, activities, timeEntries]);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, conversation: 0, notes: 0, emails: 0, history: 0 };
    for (const f of FILTERS) c[f.id] = entries.filter(e => f.kinds.includes(e.kind)).length;
    return c;
  }, [entries]);

  const visible = entries.filter(e => FILTERS.find(f => f.id === filter)!.kinds.includes(e.kind));

  return (
    <section aria-label="Aktivitäten">
      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Aktivitäten</h2>
        <div className="flex gap-1 overflow-x-auto scrollbar-hide" data-no-swipe>
          {FILTERS.map(f => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              aria-pressed={filter === f.id}
              className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${filter === f.id
                ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900 dark:border-white'
                : 'border-gray-200 dark:border-dark-border text-gray-600 dark:text-dark-400 hover:border-gray-300'}`}
            >
              {f.label} <span className="tabular-nums opacity-70">{counts[f.id]}</span>
            </button>
          ))}
        </div>
      </div>

      {loading && entries.length === 0 ? (
        <div className="py-8 text-center text-sm text-gray-500">Lädt…</div>
      ) : visible.length === 0 ? (
        <div className="py-8 text-center text-sm text-gray-500 dark:text-dark-400 border border-dashed border-gray-200 dark:border-dark-border rounded-xl">
          Noch keine Einträge in dieser Ansicht
        </div>
      ) : (
        <ol className="relative">
          <span className="absolute left-[15px] top-2 bottom-2 w-px bg-gray-200 dark:bg-dark-border" aria-hidden />
          {visible.map(e => {
            const s = KIND_STYLE[e.kind];
            const Icon = e.icon || s.icon;
            const compact = e.kind === 'system' || e.kind === 'time';
            return (
              <li key={e.id} className={`relative pl-10 ${compact ? 'py-1.5' : 'py-2'}`}>
                <span className={`absolute left-0 ${compact ? 'top-1.5 h-7 w-7 left-[2px]' : 'top-2.5 h-8 w-8'} rounded-full inline-flex items-center justify-center ring-4 ring-white dark:ring-dark-50 ${s.node}`}>
                  <Icon size={compact ? 13 : 15} />
                </span>
                {compact ? (
                  <div className="flex items-baseline gap-2 min-h-[28px] pt-1.5">
                    <span className="text-sm text-gray-600 dark:text-dark-400">{e.body}</span>
                    <span className="text-xs text-gray-400 whitespace-nowrap" title={fullDate(e.at)}>{relativeTime(e.at)}</span>
                  </div>
                ) : (
                  <article className={`rounded-xl border ${s.card} px-4 py-3`}>
                    <header className="flex items-center gap-2 flex-wrap mb-1.5">
                      <span className="text-sm font-semibold text-gray-900 dark:text-white">{e.author || 'Unbekannt'}</span>
                      <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded ${s.badge}`}>{s.label}</span>
                      {e.kind === 'reply' && <span className="text-[11px] text-gray-500 dark:text-dark-400">für Kunde sichtbar</span>}
                      {e.viaAgent && <AgentBadge name={e.agentName} />}
                      <span className="ml-auto text-xs text-gray-500 dark:text-dark-400" title={fullDate(e.at)}>
                        {relativeTime(e.at)} · {new Date(e.at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </header>
                    {e.email ? <EmailBody email={e.email} /> : (
                      <div className="text-sm text-gray-800 dark:text-dark-500 [overflow-wrap:anywhere]">
                        <MarkdownRenderer content={e.body || ''} className="text-sm leading-relaxed" />
                      </div>
                    )}
                  </article>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export default TicketActivityStream;
