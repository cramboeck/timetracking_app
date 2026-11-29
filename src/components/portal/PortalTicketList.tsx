import { useEffect, useMemo, useState } from 'react';
import { Plus, AlertCircle, RefreshCw, Search, MessageSquare, ChevronRight, Star } from 'lucide-react';
import { customerPortalApi, PortalTicket, PortalContact } from '../../services/api';
import { StatusPill, isDone, relative, initials } from './tickets/portalTicketUi';

interface PortalTicketListProps {
  contact: PortalContact;
  onTicketSelect: (ticket: PortalTicket) => void;
  onCreateTicket: () => void;
}

type Tab = 'active' | 'waiting' | 'done' | 'all';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'active', label: 'Offen' },
  { id: 'waiting', label: 'Wartet auf Sie' },
  { id: 'done', label: 'Erledigt' },
  { id: 'all', label: 'Alle' },
];

/**
 * Portal-Ticketliste: Reiter nach dem, was den Kunden interessiert (Offen /
 * Wartet auf Sie / Erledigt), letzte Nachricht als Vorschau, Tickets mit
 * nötiger Rückmeldung deutlich hervorgehoben.
 */
export const PortalTicketList = ({ contact, onTicketSelect, onCreateTicket }: PortalTicketListProps) => {
  const [tickets, setTickets] = useState<PortalTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('active');
  const [search, setSearch] = useState('');

  const load = async () => {
    try {
      setLoading(true);
      setError(null);
      setTickets(await customerPortalApi.getTickets());
    } catch {
      setError('Die Tickets konnten nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const counts = useMemo(() => ({
    active: tickets.filter(t => !isDone(t.status)).length,
    waiting: tickets.filter(t => t.status === 'waiting').length,
    done: tickets.filter(t => isDone(t.status)).length,
    all: tickets.length,
  }), [tickets]);

  // Ohne offene Tickets direkt die Erledigten zeigen statt einer leeren Liste
  useEffect(() => {
    if (!loading && tab === 'active' && counts.active === 0 && counts.done > 0) setTab('done');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets
      .filter(t => tab === 'all' ? true : tab === 'waiting' ? t.status === 'waiting' : tab === 'done' ? isDone(t.status) : !isDone(t.status))
      .filter(t => !q || t.title.toLowerCase().includes(q) || t.ticketNumber.toLowerCase().includes(q))
      // Rückmeldung nötig zuerst, dann zuletzt aktiv
      .sort((a, b) => (Number(b.status === 'waiting') - Number(a.status === 'waiting'))
        || (new Date(b.lastMessageAt || b.updatedAt).getTime() - new Date(a.lastMessageAt || a.updatedAt).getTime()));
  }, [tickets, tab, search]);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Meine Tickets</h2>
          <p className="text-sm text-gray-500 dark:text-dark-400 mt-0.5">
            {counts.waiting > 0
              ? `${counts.waiting} ${counts.waiting === 1 ? 'Ticket wartet' : 'Tickets warten'} auf Ihre Rückmeldung`
              : `${counts.active} offen · ${counts.done} erledigt`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} className="p-2 text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-200 rounded-lg" title="Aktualisieren" aria-label="Aktualisieren">
            <RefreshCw size={18} />
          </button>
          {contact.canCreateTickets && (
            <button onClick={onCreateTicket} className="flex items-center gap-2 px-3.5 py-2 bg-accent-primary hover:opacity-90 text-white rounded-xl font-medium text-sm">
              <Plus size={18} />
              <span className="hidden sm:inline">Neues Ticket</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex gap-1 overflow-x-auto scrollbar-hide -mx-1 px-1" role="tablist" data-no-swipe>
          {TABS.map(t => {
            const active = tab === t.id;
            const n = counts[t.id];
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${active
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'bg-white dark:bg-dark-100 text-gray-600 dark:text-dark-500 border border-gray-200 dark:border-dark-border hover:border-gray-300'}`}
              >
                {t.label}
                <span className={`text-xs ${active ? 'opacity-80' : t.id === 'waiting' && n > 0 ? 'text-amber-600 font-semibold' : 'opacity-60'}`}>{n}</span>
              </button>
            );
          })}
        </div>
        <div className="relative sm:ml-auto sm:w-64">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Suchen: Nummer oder Betreff"
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-white dark:bg-dark-100 border border-gray-200 dark:border-dark-border text-sm text-gray-900 dark:text-white focus:outline-none focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15"
          />
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">{[0, 1, 2].map(i => <div key={i} className="h-20 rounded-xl bg-gray-100 dark:bg-dark-100 animate-pulse" />)}</div>
      ) : error ? (
        <div className="text-center py-10">
          <AlertCircle className="mx-auto mb-2 text-red-500" size={28} />
          <p className="text-sm text-gray-600 dark:text-dark-400">{error}</p>
          <button onClick={load} className="mt-2 text-sm text-accent-primary hover:underline">Erneut versuchen</button>
        </div>
      ) : visible.length === 0 ? (
        <div className="text-center py-12 bg-white dark:bg-dark-100 rounded-2xl border border-dashed border-gray-200 dark:border-dark-border">
          <MessageSquare className="mx-auto mb-3 text-gray-300" size={36} />
          <p className="font-medium text-gray-900 dark:text-white">
            {search ? 'Keine passenden Tickets' : tab === 'waiting' ? 'Nichts zu tun' : tab === 'done' ? 'Noch keine erledigten Tickets' : 'Keine offenen Tickets'}
          </p>
          <p className="text-sm text-gray-500 dark:text-dark-400 mt-1">
            {tab === 'waiting' && !search ? 'Kein Ticket wartet gerade auf Ihre Rückmeldung.' : 'Sie können jederzeit ein neues Anliegen melden.'}
          </p>
          {contact.canCreateTickets && !search && tab !== 'waiting' && (
            <button onClick={onCreateTicket} className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-accent-primary hover:opacity-90 text-white rounded-xl text-sm font-medium">
              <Plus size={16} /> Neues Ticket
            </button>
          )}
        </div>
      ) : (
        <ul className="bg-white dark:bg-dark-100 rounded-2xl border border-gray-200 dark:border-dark-border divide-y divide-gray-100 dark:divide-dark-border overflow-hidden">
          {visible.map(t => {
            const needsReply = t.status === 'waiting';
            const last = t.lastMessageAt
              ? (t.lastMessageFromCustomer ? 'Ihre Nachricht' : `Antwort von ${t.lastMessageAuthor || 'Support'}`)
              : 'Eingegangen';
            return (
              <li key={t.id}>
                <button
                  onClick={() => onTicketSelect(t)}
                  className={`w-full text-left flex items-center gap-3 px-4 py-3.5 hover:bg-gray-50 dark:hover:bg-dark-200/50 transition-colors ${needsReply ? 'bg-amber-50/60 dark:bg-amber-900/10 border-l-4 border-amber-400' : 'border-l-4 border-transparent'}`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-xs font-mono text-gray-400">{t.ticketNumber}</span>
                      <StatusPill status={t.status} />
                      {t.satisfactionRating ? (
                        <span className="inline-flex items-center gap-0.5 text-xs text-gray-500" title="Ihre Bewertung">
                          <Star size={12} className="fill-amber-400 text-amber-400" /> {t.satisfactionRating}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 font-medium text-gray-900 dark:text-white truncate">{t.title}</p>
                    <p className={`mt-0.5 text-xs truncate ${needsReply ? 'text-amber-700 dark:text-amber-300 font-medium' : 'text-gray-500 dark:text-dark-400'}`}>
                      {needsReply ? 'Bitte antworten Sie, damit wir weitermachen können · ' : ''}{last} · {relative(t.lastMessageAt || t.updatedAt)}
                    </p>
                  </div>
                  {t.assignedToName && (
                    <span className="hidden sm:flex shrink-0 w-8 h-8 rounded-full bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300 items-center justify-center text-xs font-semibold" title={`Ansprechpartner: ${t.assignedToName}`}>
                      {initials(t.assignedToName)}
                    </span>
                  )}
                  <ChevronRight size={18} className="shrink-0 text-gray-300" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
