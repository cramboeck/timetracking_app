import { useState, useEffect, forwardRef, useImperativeHandle, useRef, useMemo } from 'react';
import { useQuery, useInfiniteQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import {
  Plus, SlidersHorizontal, AlertCircle, X, Search, Archive, Trash2, Square, CheckSquare, MinusSquare,
  Mail, MailOpen, MessageSquare, StickyNote, Reply, Monitor, Activity, Sparkles, ArrowUpDown,
} from 'lucide-react';
import { Ticket, TicketStatus, TicketPriority, Customer, Project } from '../types';
import { ticketsApi, organizationsApi } from '../services/api';
import type { TicketOrigin, TicketQuickFilter, TicketSort } from '../services/api';
import { Button } from './ui';
import CustomerAvatar from './ui/CustomerAvatar';
import { SkeletonListItem } from './Skeleton';
import { useToast, useConfirm } from '../contexts/UIContext';
import { useAuth } from '../contexts/AuthContext';
import { relativeTime, remainingTime } from '../utils/relativeTime';
import { MonitoringCleanupDialog } from './MonitoringCleanupDialog';

export interface TicketListHandle {
  selectNext: () => void;
  selectPrev: () => void;
  openSelected: () => void;
  focusSearch: () => void;
  getSelectedTicketId: () => string | null;
}

interface TicketListProps {
  customers: Customer[];
  projects: Project[];
  onTicketSelect: (ticket: Ticket) => void;
  onCreateTicket: () => void;
}

// ---------------------------------------------------------------------------
// Darstellung
// ---------------------------------------------------------------------------

export const STATUS_STYLE: Record<TicketStatus, { label: string; dot: string; pill: string }> = {
  open: { label: 'Offen', dot: 'bg-accent-primary', pill: 'bg-accent-primary/10 text-accent-dark dark:text-accent-primary ring-accent-primary/25' },
  in_progress: { label: 'In Bearbeitung', dot: 'bg-sky-500', pill: 'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-900/30 dark:text-sky-300' },
  waiting: { label: 'Wartet', dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-900/30 dark:text-amber-300' },
  resolved: { label: 'Gelöst', dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-900/30 dark:text-emerald-300' },
  closed: { label: 'Geschlossen', dot: 'bg-gray-400', pill: 'bg-gray-100 text-gray-600 ring-gray-500/20 dark:bg-dark-200 dark:text-dark-400' },
  archived: { label: 'Archiviert', dot: 'bg-gray-300', pill: 'bg-gray-50 text-gray-500 ring-gray-400/20 dark:bg-dark-100 dark:text-dark-400' },
};

export const PRIORITY_STYLE: Record<TicketPriority, { label: string; dot: string; text: string }> = {
  critical: { label: 'Kritisch', dot: 'bg-red-500', text: 'text-red-600 dark:text-red-400' },
  high: { label: 'Hoch', dot: 'bg-orange-500', text: 'text-orange-600 dark:text-orange-400' },
  normal: { label: 'Normal', dot: 'bg-gray-400', text: 'text-gray-600 dark:text-dark-400' },
  low: { label: 'Niedrig', dot: 'bg-gray-300 dark:bg-dark-300', text: 'text-gray-500 dark:text-dark-400' },
};

const ACTIVITY_STYLE: Record<string, { label: string; icon: typeof Mail; strong?: boolean }> = {
  customer_reply: { label: 'Kunde hat geantwortet', icon: MessageSquare, strong: true },
  email_in: { label: 'E-Mail eingegangen', icon: MailOpen, strong: true },
  reply: { label: 'Antwort gesendet', icon: Reply },
  email_out: { label: 'E-Mail gesendet', icon: Mail },
  note: { label: 'Interne Notiz', icon: StickyNote },
};

const MONITORING_SOURCES = new Set(['ninja_webhook', 'ninja_alert']);

type QuickChip = 'active' | 'mine' | 'unassigned' | 'critical' | 'sla_risk' | 'customer_replied' | 'waiting' | 'done' | 'all';

const SORT_OPTIONS: { value: TicketSort; label: string }[] = [
  { value: 'updated_desc', label: 'Zuletzt aktiv' },
  { value: 'created_desc', label: 'Neueste zuerst' },
  { value: 'created_asc', label: 'Älteste zuerst' },
  { value: 'priority', label: 'Priorität' },
  { value: 'sla', label: 'SLA-Frist' },
  { value: 'customer', label: 'Kunde' },
  { value: 'status', label: 'Status' },
];

const readLs = (k: string, fallback: string) => { try { return localStorage.getItem(k) || fallback; } catch { return fallback; } };
const writeLs = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const num = (v: unknown) => Number(v || 0);

function initials(name?: string | null) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** SLA-Zelle: nächste offene Frist (Erstreaktion, solange keine erfolgt ist, sonst Lösung). */
function slaInfo(t: Ticket): { label: string; tone: 'red' | 'amber' | 'gray' } | null {
  if (['resolved', 'closed', 'archived'].includes(t.status)) return null;
  if (t.slaResolutionBreached || t.slaResponseBreached) return { label: 'verletzt', tone: 'red' };
  const due = !t.firstResponseAt && t.slaResponseDue ? t.slaResponseDue : t.slaResolutionDue;
  const r = remainingTime(due ?? null);
  if (!r) return null;
  if (r.overdue) return { label: r.label, tone: 'red' };
  return { label: r.label, tone: r.minutes < 240 ? 'amber' : 'gray' };
}

const TONE: Record<string, string> = {
  red: 'text-red-600 dark:text-red-400',
  amber: 'text-amber-600 dark:text-amber-400',
  gray: 'text-gray-500 dark:text-dark-400',
};

// Rasterspalten (Kopf + Zeilen identisch)
const GRID = 'md:grid md:grid-cols-[28px_96px_minmax(0,2.2fr)_minmax(0,1.2fr)_118px_minmax(0,1fr)] lg:grid-cols-[28px_96px_minmax(0,2.2fr)_minmax(0,1.2fr)_118px_90px_minmax(0,0.9fr)_minmax(0,1fr)] xl:grid-cols-[28px_100px_minmax(0,2.4fr)_minmax(0,1.2fr)_118px_90px_minmax(0,0.9fr)_104px_minmax(0,1fr)]';

export const TicketList = forwardRef<TicketListHandle, TicketListProps>(
  ({ customers, onTicketSelect, onCreateTicket }, ref) => {
  const queryClient = useQueryClient();
  const showToast = useToast();
  const confirm = useConfirm();
  const { currentUser } = useAuth();

  // Ansicht
  const [origin, setOriginState] = useState<TicketOrigin | 'all'>(() => readLs('rbf_ticket_origin', 'customer') as TicketOrigin | 'all');
  const setOrigin = (o: TicketOrigin | 'all') => { setOriginState(o); writeLs('rbf_ticket_origin', o); };
  const [chip, setChip] = useState<QuickChip>('active');
  const [sort, setSortState] = useState<TicketSort>(() => readLs('rbf_ticket_sort', 'updated_desc') as TicketSort);
  const setSort = (s: TicketSort) => { setSortState(s); writeLs('rbf_ticket_sort', s); };

  // Weitere Filter
  const [priorityFilter, setPriorityFilter] = useState<TicketPriority | ''>('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [showCleanup, setShowCleanup] = useState(false);

  const [selectedTicketIds, setSelectedTicketIds] = useState<Set<string>>(new Set());

  const orgQuery = useQuery({
    queryKey: ['org', 'current'],
    queryFn: async () => (await organizationsApi.getCurrent()).data,
    staleTime: 5 * 60_000,
  });
  const isOrgAdmin = ['owner', 'admin'].includes(orgQuery.data?.user_role || '');

  const membersQuery = useQuery({
    queryKey: ['organization', 'current', 'members'],
    queryFn: async () => {
      const orgRes = await organizationsApi.getCurrent();
      if (!orgRes.success || !orgRes.data?.id) return [];
      const membersRes = await organizationsApi.getMembers(orgRes.data.id);
      return membersRes.data || [];
    },
    enabled: selectedTicketIds.size > 0 || showFilters,
    staleTime: 5 * 60 * 1000,
  });

  // --- Bulk-Aktionen (unverändert) ---
  const afterBulk = (msg: string) => {
    queryClient.invalidateQueries({ queryKey: ['tickets'] });
    showToast(msg, 'success');
    setSelectedTicketIds(new Set());
  };
  const bulkStatusMutation = useMutation({
    mutationFn: async ({ ticketIds, status }: { ticketIds: string[]; status: TicketStatus }) => ticketsApi.bulkUpdateStatus(ticketIds, status),
    onSuccess: (d) => afterBulk(`${d.count} Tickets aktualisiert`),
    onError: () => showToast('Fehler beim Aktualisieren der Tickets', 'error'),
  });
  const bulkPriorityMutation = useMutation({
    mutationFn: async ({ ticketIds, priority }: { ticketIds: string[]; priority: TicketPriority }) => ticketsApi.bulkUpdatePriority(ticketIds, priority),
    onSuccess: (d) => afterBulk(`${d.count} Tickets aktualisiert`),
    onError: () => showToast('Fehler beim Aktualisieren der Tickets', 'error'),
  });
  const bulkAssignMutation = useMutation({
    mutationFn: async ({ ticketIds, assignedToUserId }: { ticketIds: string[]; assignedToUserId: string | null }) => ticketsApi.bulkAssign(ticketIds, assignedToUserId),
    onSuccess: (d) => afterBulk(`${d.count} Tickets zugewiesen`),
    onError: () => showToast('Fehler beim Zuweisen der Tickets', 'error'),
  });
  const bulkArchiveMutation = useMutation({
    mutationFn: async (ticketIds: string[]) => ticketsApi.bulkArchive(ticketIds),
    onSuccess: (d) => afterBulk(`${d.count} Tickets archiviert`),
    onError: () => showToast('Fehler beim Archivieren der Tickets', 'error'),
  });
  const bulkDeleteMutation = useMutation({
    mutationFn: async (ticketIds: string[]) => ticketsApi.bulkDelete(ticketIds),
    onSuccess: (d) => afterBulk(`${d.count} Tickets gelöscht`),
    onError: () => showToast('Fehler beim Löschen der Tickets', 'error'),
  });
  const isBulkActionPending = bulkStatusMutation.isPending || bulkPriorityMutation.isPending ||
    bulkAssignMutation.isPending || bulkArchiveMutation.isPending || bulkDeleteMutation.isPending;

  const handleBulkArchive = async () => {
    const ok = await confirm({
      title: 'Tickets archivieren',
      message: `${selectedTicketIds.size} Ticket${selectedTicketIds.size > 1 ? 's' : ''} wirklich archivieren?`,
      confirmText: 'Archivieren', variant: 'warning',
    });
    if (ok) bulkArchiveMutation.mutate(Array.from(selectedTicketIds));
  };
  const handleBulkDelete = async () => {
    const ok = await confirm({
      title: 'Tickets löschen',
      message: `${selectedTicketIds.size} Ticket${selectedTicketIds.size > 1 ? 's' : ''} wirklich löschen? Das kann nicht rückgängig gemacht werden.`,
      confirmText: 'Löschen', variant: 'danger',
    });
    if (ok) bulkDeleteMutation.mutate(Array.from(selectedTicketIds));
  };

  // --- Suche (entprellt) ---
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const ticketListContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (searchQuery.length < 2) { setDebouncedSearch(''); return; }
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // --- Filter → API ---
  const filters = useMemo(() => {
    const f: Parameters<typeof ticketsApi.getAll>[0] = { sort };
    if (origin !== 'all') f.origin = origin;
    const quickMap: Partial<Record<QuickChip, TicketQuickFilter>> = { critical: 'critical', sla_risk: 'sla_risk', customer_replied: 'customer_replied' };
    if (quickMap[chip]) f.quick = quickMap[chip];
    if (chip === 'waiting') f.status = 'waiting';
    else if (chip === 'done') f.status = 'resolved';
    else if (chip !== 'all' && !quickMap[chip]) f.status = 'active';
    if (chip === 'mine') f.assignedTo = currentUser?.id;
    if (chip === 'unassigned') f.assignedTo = 'none';
    if (priorityFilter) f.priority = priorityFilter;
    if (customerFilter) f.customerId = customerFilter;
    if (assigneeFilter) f.assignedTo = assigneeFilter === 'me' ? currentUser?.id : assigneeFilter;
    return f;
  }, [origin, chip, sort, priorityFilter, customerFilter, assigneeFilter, currentUser?.id]);

  const ticketsQuery = useInfiniteQuery({
    queryKey: ['tickets', 'list', filters],
    queryFn: async ({ pageParam }) => ticketsApi.getAll({ ...filters, page: pageParam }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.pagination?.hasMore ? last.pagination.page + 1 : undefined),
    placeholderData: keepPreviousData,
  });

  const statsQuery = useQuery({
    queryKey: ['tickets', 'stats', origin],
    queryFn: async () => (await ticketsApi.getStats(origin === 'all' ? undefined : origin)).data ?? null,
  });

  const searchQueryResult = useQuery({
    queryKey: ['tickets', 'search', debouncedSearch, priorityFilter, customerFilter],
    queryFn: async () => (await ticketsApi.search(debouncedSearch, {
      priority: priorityFilter || undefined, customerId: customerFilter || undefined,
    })).data || [],
    enabled: debouncedSearch.length >= 2,
    placeholderData: keepPreviousData,
  });

  const pages = ticketsQuery.data?.pages ?? [];
  const tickets = pages.flatMap(p => p.data || []);
  const total = pages[0]?.pagination?.total ?? tickets.length;
  const stats = statsQuery.data ?? null;
  const loading = ticketsQuery.isLoading;
  const error = ticketsQuery.error ? 'Fehler beim Laden der Tickets' : null;
  const searchResults = debouncedSearch.length >= 2 ? (searchQueryResult.data as Ticket[] | undefined) ?? null : null;
  const isSearching = searchQueryResult.isFetching && debouncedSearch.length >= 2;

  const filteredTickets = (searchResults || tickets).filter(ticket => {
    if (ticket.status === 'archived' && !showArchived) return false;
    if (searchResults && origin !== 'all') {
      const isMon = MONITORING_SOURCES.has(ticket.source || '');
      if (origin === 'monitoring' ? !isMon : isMon) return false;
    }
    return true;
  });

  const getCustomer = (customerId?: string | null) => customers.find(c => c.id === customerId);

  const toggleTicketSelection = (ticketId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedTicketIds(prev => {
      const n = new Set(prev);
      if (n.has(ticketId)) n.delete(ticketId); else n.add(ticketId);
      return n;
    });
  };
  const toggleSelectAll = () => {
    setSelectedTicketIds(selectedTicketIds.size === filteredTickets.length ? new Set() : new Set(filteredTickets.map(t => t.id)));
  };
  const selectAllState: 'none' | 'some' | 'all' =
    selectedTicketIds.size === 0 ? 'none' : selectedTicketIds.size === filteredTickets.length ? 'all' : 'some';

  const advancedActive = !!(priorityFilter || customerFilter || assigneeFilter || showArchived);
  const clearFilters = () => {
    setPriorityFilter(''); setCustomerFilter(''); setAssigneeFilter(''); setSearchQuery(''); setDebouncedSearch(''); setShowArchived(false); setChip('active');
  };

  useImperativeHandle(ref, () => ({
    selectNext: () => setSelectedIndex(prev => {
      const n = Math.min(prev + 1, filteredTickets.length - 1);
      setTimeout(() => ticketListContainerRef.current?.querySelector(`[data-ticket-index="${n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0);
      return n;
    }),
    selectPrev: () => setSelectedIndex(prev => {
      const n = Math.max(prev - 1, 0);
      setTimeout(() => ticketListContainerRef.current?.querySelector(`[data-ticket-index="${n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0);
      return n;
    }),
    openSelected: () => {
      if (selectedIndex >= 0 && selectedIndex < filteredTickets.length) onTicketSelect(filteredTickets[selectedIndex]);
    },
    focusSearch: () => searchInputRef.current?.focus(),
    getSelectedTicketId: () => (selectedIndex >= 0 && selectedIndex < filteredTickets.length ? filteredTickets[selectedIndex].id : null),
  }), [filteredTickets, selectedIndex, onTicketSelect]);

  useEffect(() => {
    setSelectedIndex(-1);
    setSelectedTicketIds(new Set());
  }, [filters, searchResults]);

  // Chips mit Zählern
  const chips: { id: QuickChip; label: string; count?: number; tone?: string }[] = [
    { id: 'active', label: 'Aktiv', count: stats ? num(stats.open_count) + num(stats.in_progress_count) + num(stats.waiting_count) : undefined },
    { id: 'mine', label: 'Meine' },
    { id: 'unassigned', label: 'Nicht zugewiesen', count: stats ? num(stats.unassigned_count) : undefined },
    { id: 'customer_replied', label: 'Kunde hat geantwortet' },
    { id: 'critical', label: 'Kritisch & Hoch', count: stats ? num(stats.critical_count) + num(stats.high_priority_count) : undefined, tone: 'red' },
    { id: 'sla_risk', label: 'SLA gefährdet', count: stats ? num(stats.sla_risk_count) : undefined, tone: 'amber' },
    { id: 'waiting', label: 'Wartet', count: stats ? num(stats.waiting_count) : undefined },
    { id: 'done', label: 'Gelöst' },
    { id: 'all', label: 'Alle' },
  ];

  const originTabs: { id: TicketOrigin | 'all'; label: string; count?: number }[] = [
    { id: 'customer', label: 'Kundenanfragen', count: stats ? num(stats.customer_active) : undefined },
    { id: 'monitoring', label: 'Monitoring', count: stats ? num(stats.monitoring_active) : undefined },
    { id: 'all', label: 'Alle' },
  ];

  const selectCls = 'w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-dark-border bg-gray-50 dark:bg-dark-200 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-4 focus:ring-accent-primary/15 focus:border-accent-primary';

  return (
    <div className="flex flex-col h-full">
      {/* ===== Kopf ===== */}
      <div className="flex-shrink-0 px-4 sm:px-6 pt-4 sm:pt-5 pb-3 border-b border-gray-200 dark:border-dark-border space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">Tickets</h1>
          <div className="order-last sm:order-none w-full sm:w-auto inline-flex p-0.5 rounded-lg bg-gray-100 dark:bg-dark-200" role="tablist" aria-label="Herkunft">
            {originTabs.map(t => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={origin === t.id}
                onClick={() => setOrigin(t.id)}
                className={`flex-1 sm:flex-none justify-center px-2.5 sm:px-3 py-1.5 rounded-md text-sm font-medium inline-flex items-center gap-1.5 transition-colors ${origin === t.id
                  ? 'bg-white dark:bg-dark-100 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-dark-400 hover:text-gray-900 dark:hover:text-white'}`}
              >
                {t.id === 'monitoring' && <Activity size={14} />}
                {t.label}
                {t.count !== undefined && (
                  <span className="tabular-nums text-xs text-gray-500 dark:text-dark-400">{t.count}</span>
                )}
              </button>
            ))}
          </div>
          <div className="flex-1" />
          {origin === 'monitoring' && isOrgAdmin && (
            <Button variant="secondary" size="sm" icon={<Sparkles size={15} />} onClick={() => setShowCleanup(true)}>
              <span className="hidden sm:inline">Aufräumen</span>
            </Button>
          )}
          <Button onClick={onCreateTicket} variant="primary" size="sm" icon={<Plus size={16} />}>
            <span className="hidden sm:inline">Neues Ticket</span>
          </Button>
        </div>

        {/* Schnellfilter */}
        <div className="flex gap-1.5 overflow-x-auto scrollbar-hide -mx-1 px-1" data-no-swipe>
          {chips.map(c => {
            const active = chip === c.id;
            const countTone = c.tone === 'red' && c.count ? 'text-red-600 dark:text-red-400' : c.tone === 'amber' && c.count ? 'text-amber-600 dark:text-amber-400' : '';
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setChip(c.id)}
                aria-pressed={active}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm border transition-colors ${active
                  ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900 dark:border-white'
                  : 'bg-white dark:bg-dark-100 text-gray-700 dark:text-dark-500 border-gray-200 dark:border-dark-border hover:border-gray-300'}`}
              >
                {c.label}
                {c.count !== undefined && c.count > 0 && (
                  <span className={`tabular-nums text-xs ${active ? 'opacity-80' : countTone || 'text-gray-500 dark:text-dark-400'}`}>{c.count}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Suche, Sortierung, Filter */}
        <div className="flex gap-2">
          <div className="flex-1 relative min-w-0">
            {isSearching ? (
              <div className="absolute left-3 top-1/2 -translate-y-1/2">
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-accent-primary" />
              </div>
            ) : (
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={17} />
            )}
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Suchen: Nummer, Betreff, Kommentar, Tag …"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-gray-200 dark:border-dark-border bg-gray-50 dark:bg-dark-200 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:ring-4 focus:ring-accent-primary/15 focus:border-accent-primary"
            />
          </div>
          <label className="relative hidden sm:block">
            <span className="sr-only">Sortierung</span>
            <ArrowUpDown size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as TicketSort)}
              className="h-full pl-8 pr-8 py-2 rounded-xl border border-gray-200 dark:border-dark-border bg-white dark:bg-dark-100 text-sm text-gray-700 dark:text-dark-500 focus:outline-none focus:ring-4 focus:ring-accent-primary/15"
            >
              {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-sm ${advancedActive
              ? 'border-accent-primary bg-accent-primary/10 text-accent-primary'
              : 'border-gray-200 dark:border-dark-border text-gray-700 dark:text-dark-500 bg-white dark:bg-dark-100'}`}
          >
            <SlidersHorizontal size={16} />
            <span className="hidden sm:inline">Filter</span>
          </button>
        </div>

        {showFilters && (
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-dark-100 border border-gray-100 dark:border-dark-border space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block text-xs font-medium text-gray-600 dark:text-dark-400">Priorität
                <select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value as TicketPriority | '')} className={`${selectCls} mt-1`}>
                  <option value="">Alle</option>
                  {(Object.keys(PRIORITY_STYLE) as TicketPriority[]).map(k => <option key={k} value={k}>{PRIORITY_STYLE[k].label}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-gray-600 dark:text-dark-400">Kunde
                <select value={customerFilter} onChange={(e) => setCustomerFilter(e.target.value)} className={`${selectCls} mt-1`}>
                  <option value="">Alle Kunden</option>
                  <option value="none">— Interne Tickets —</option>
                  {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-gray-600 dark:text-dark-400">Bearbeiter
                <select value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} className={`${selectCls} mt-1`}>
                  <option value="">Alle</option>
                  <option value="me">Ich</option>
                  <option value="none">Nicht zugewiesen</option>
                  {(membersQuery.data || []).filter(m => m.user_id !== currentUser?.id).map(m => (
                    <option key={m.user_id} value={m.user_id}>{m.display_name || m.username}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-medium text-gray-600 dark:text-dark-400 sm:hidden">Sortierung
                <select value={sort} onChange={(e) => setSort(e.target.value as TicketSort)} className={`${selectCls} mt-1`}>
                  {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
            </div>
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-dark-500">
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="rounded border-gray-300 dark:border-dark-border" />
                Archivierte anzeigen
              </label>
              {(advancedActive || chip !== 'active' || searchQuery) && (
                <Button onClick={clearFilters} variant="ghost" size="sm">Zurücksetzen</Button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ===== Mehrfachauswahl ===== */}
      {selectedTicketIds.size > 0 && (
        <div className="flex-shrink-0 sticky top-0 z-10 bg-gray-900 text-white dark:bg-dark-200 px-4 sm:px-6 py-2.5">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <button type="button" onClick={() => setSelectedTicketIds(new Set())} className="p-1 rounded hover:bg-white/10" title="Auswahl aufheben">
              <X size={16} />
            </button>
            <span className="text-sm font-medium">{selectedTicketIds.size} ausgewählt</span>
            <div className="h-4 w-px bg-white/20 hidden sm:block" />
            {[
              { ph: 'Status', opts: (Object.keys(STATUS_STYLE) as TicketStatus[]).map(k => [k, STATUS_STYLE[k].label]), on: (v: string) => bulkStatusMutation.mutate({ ticketIds: Array.from(selectedTicketIds), status: v as TicketStatus }) },
              { ph: 'Priorität', opts: (Object.keys(PRIORITY_STYLE) as TicketPriority[]).map(k => [k, PRIORITY_STYLE[k].label]), on: (v: string) => bulkPriorityMutation.mutate({ ticketIds: Array.from(selectedTicketIds), priority: v as TicketPriority }) },
              { ph: 'Zuweisen', opts: [['unassign', 'Zuweisung entfernen'], ...(membersQuery.data || []).map(m => [m.user_id, m.display_name || m.username])], on: (v: string) => bulkAssignMutation.mutate({ ticketIds: Array.from(selectedTicketIds), assignedToUserId: v === 'unassign' ? null : v }) },
            ].map(sel => (
              <select
                key={sel.ph}
                defaultValue=""
                disabled={isBulkActionPending}
                onChange={(e) => { if (e.target.value) sel.on(e.target.value); e.target.value = ''; }}
                className="px-2 py-1 text-sm rounded-lg bg-white/10 border border-white/20 text-white focus:outline-none"
              >
                <option value="" disabled>{sel.ph}</option>
                {sel.opts.map(([v, l]) => <option key={v} value={v} className="text-gray-900">{l}</option>)}
              </select>
            ))}
            <div className="flex-1" />
            <button type="button" onClick={handleBulkArchive} disabled={isBulkActionPending} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-sm hover:bg-white/10">
              <Archive size={15} /><span className="hidden sm:inline">Archivieren</span>
            </button>
            <button type="button" onClick={handleBulkDelete} disabled={isBulkActionPending} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-sm text-red-300 hover:bg-white/10">
              <Trash2 size={15} /><span className="hidden sm:inline">Löschen</span>
            </button>
          </div>
        </div>
      )}

      {/* ===== Liste ===== */}
      <div ref={ticketListContainerRef} className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="p-4 sm:p-6 space-y-2" aria-busy="true" aria-label="Tickets werden geladen">
            {Array.from({ length: 6 }).map((_, i) => <SkeletonListItem key={i} />)}
          </div>
        ) : error ? (
          <div className="text-center text-red-500 py-10">
            <AlertCircle className="mx-auto mb-2" size={28} />
            <p>{error}</p>
            <Button onClick={() => { ticketsQuery.refetch(); statsQuery.refetch(); }} variant="ghost" size="sm" className="mt-2">Erneut versuchen</Button>
          </div>
        ) : filteredTickets.length === 0 ? (
          <div className="text-center text-gray-500 dark:text-dark-400 py-14 px-4">
            <p className="font-medium text-gray-700 dark:text-dark-500">Keine Tickets in dieser Ansicht</p>
            <p className="text-sm mt-1">
              {chip !== 'all' || advancedActive || searchQuery ? 'Filter anpassen oder „Alle“ wählen.' : 'Lege das erste Ticket an.'}
            </p>
          </div>
        ) : (
          <div className="md:px-6 md:pb-6">
            {/* Tabellenkopf (Desktop) */}
            <div className={`hidden ${GRID} items-center gap-3 px-3 py-2 sticky top-0 z-[5] bg-gray-50/95 dark:bg-dark-50/95 backdrop-blur border-b border-gray-200 dark:border-dark-border text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-400`}>
              <button type="button" onClick={toggleSelectAll} className="p-0.5" title={selectAllState === 'all' ? 'Alle abwählen' : 'Alle auswählen'}>
                {selectAllState === 'none' && <Square size={16} className="text-gray-400" />}
                {selectAllState === 'some' && <MinusSquare size={16} className="text-accent-primary" />}
                {selectAllState === 'all' && <CheckSquare size={16} className="text-accent-primary" />}
              </button>
              <span>Nummer</span>
              <span>Betreff</span>
              <span>Kunde</span>
              <span>Status</span>
              <span className="hidden lg:block">Priorität</span>
              <span className="hidden lg:block">Bearbeiter</span>
              <span className="hidden xl:block">SLA</span>
              <span>Letzte Aktivität</span>
            </div>

            <div className="divide-y divide-gray-100 dark:divide-dark-border md:border-x md:border-b md:border-gray-200 md:dark:border-dark-border md:rounded-b-xl bg-white dark:bg-dark-100">
              {filteredTickets.map((ticket, index) => {
                const status = STATUS_STYLE[ticket.status] || STATUS_STYLE.open;
                const prio = PRIORITY_STYLE[ticket.priority] || PRIORITY_STYLE.normal;
                const customer = getCustomer(ticket.customerId);
                const customerName = ticket.customerId ? (ticket.customerName || customer?.name || 'Unbekannt') : 'Intern';
                const act = ticket.lastActivityKind ? ACTIVITY_STYLE[ticket.lastActivityKind] : null;
                const ActIcon = act?.icon;
                const attention = !!act?.strong && !['resolved', 'closed', 'archived'].includes(ticket.status);
                const sla = slaInfo(ticket);
                const isMon = MONITORING_SOURCES.has(ticket.source || '');
                const isKeyboardSelected = index === selectedIndex;
                const isChecked = selectedTicketIds.has(ticket.id);
                const activityAt = ticket.lastActivityAt || ticket.lastAlertAt || ticket.createdAt;

                return (
                  <div
                    key={ticket.id}
                    data-ticket-index={index}
                    role="button"
                    tabIndex={0}
                    onClick={() => onTicketSelect(ticket)}
                    onKeyDown={(e) => { if (e.key === 'Enter') onTicketSelect(ticket); }}
                    className={`group relative cursor-pointer transition-colors ${GRID} md:items-center md:gap-3 px-4 md:px-3 py-3 md:py-2.5 ${
                      isKeyboardSelected ? 'bg-accent-primary/5 ring-2 ring-inset ring-accent-primary/40'
                        : isChecked ? 'bg-accent-primary/5' : 'hover:bg-gray-50 dark:hover:bg-dark-200/60'
                    } ${ticket.status === 'archived' ? 'opacity-60' : ''}`}
                  >
                    {attention && <span className="absolute left-0 top-0 bottom-0 w-0.5 bg-accent-primary" aria-hidden />}

                    {/* Checkbox (Desktop) */}
                    <button type="button" onClick={(e) => toggleTicketSelection(ticket.id, e)} className="hidden md:block p-0.5" aria-label="Auswählen">
                      {isChecked ? <CheckSquare size={16} className="text-accent-primary" /> : <Square size={16} className="text-gray-300 group-hover:text-gray-400" />}
                    </button>

                    {/* Nummer */}
                    <span className="hidden md:block font-mono text-xs text-gray-500 dark:text-dark-400 truncate">{ticket.ticketNumber}</span>

                    {/* Betreff */}
                    <div className="min-w-0">
                      {/* Mobil: Kopfzeile */}
                      <div className="flex md:hidden items-center gap-2 mb-1 text-xs">
                        <span className="font-mono text-gray-500 dark:text-dark-400">{ticket.ticketNumber}</span>
                        <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md ring-1 ring-inset font-medium ${status.pill}`}>{status.label}</span>
                        {ticket.priority !== 'normal' && ticket.priority !== 'low' && (
                          <span className={`inline-flex items-center gap-1 font-medium ${prio.text}`}><span className={`h-1.5 w-1.5 rounded-full ${prio.dot}`} />{prio.label}</span>
                        )}
                        <span className="ml-auto text-gray-400">{relativeTime(activityAt)}</span>
                      </div>
                      <div className={`truncate text-sm ${attention ? 'font-semibold text-gray-900 dark:text-white' : 'font-medium text-gray-800 dark:text-dark-500'}`}>
                        {ticket.title}
                      </div>
                      <div className="flex items-center gap-2 mt-0.5 text-xs text-gray-500 dark:text-dark-400 min-w-0">
                        <span className="md:hidden truncate">{customerName}</span>
                        {ticket.category && <span className="shrink-0 px-1.5 rounded bg-gray-100 dark:bg-dark-200">{ticket.category}</span>}
                        {isMon && <span className="shrink-0 inline-flex items-center gap-1 text-orange-600 dark:text-orange-400"><Activity size={11} />NinjaOne</span>}
                        {(ticket.alertCount ?? 1) > 1 && (
                          <span className="shrink-0 px-1.5 rounded bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300 font-medium tabular-nums" title="So oft ist dieser Alarm aufgetreten">{ticket.alertCount}×</span>
                        )}
                        {ticket.deviceName && <span className="inline-flex items-center gap-1 truncate"><Monitor size={11} />{ticket.deviceName}</span>}
                        {act && (
                          <span className={`md:hidden inline-flex items-center gap-1 truncate ${attention ? 'text-accent-primary font-medium' : ''}`}>
                            {ActIcon && <ActIcon size={11} />}{act.label}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Kunde */}
                    <div className="hidden md:flex items-center gap-2 min-w-0">
                      {ticket.customerId ? (
                        <CustomerAvatar name={customerName} color={ticket.customerColor || customer?.color} logoUrl={ticket.customerLogoUrl || customer?.logoUrl} size="sm" />
                      ) : (
                        <span className="h-6 w-6 shrink-0 rounded-md bg-indigo-50 dark:bg-indigo-900/30 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300 inline-flex items-center justify-center">IT</span>
                      )}
                      <span className="truncate text-sm text-gray-700 dark:text-dark-500">{customerName}</span>
                    </div>

                    {/* Status */}
                    <div className="hidden md:block">
                      <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium ring-1 ring-inset ${status.pill}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />{status.label}
                      </span>
                    </div>

                    {/* Priorität */}
                    <div className={`hidden lg:flex items-center gap-1.5 text-xs font-medium ${prio.text}`}>
                      <span className={`h-2 w-2 rounded-full ${prio.dot}`} />{prio.label}
                    </div>

                    {/* Bearbeiter */}
                    <div className="hidden lg:flex items-center gap-2 min-w-0">
                      {ticket.assigneeName ? (
                        <>
                          <span className="h-6 w-6 shrink-0 rounded-full bg-gray-200 dark:bg-dark-300 text-[10px] font-semibold text-gray-700 dark:text-dark-500 inline-flex items-center justify-center">{initials(ticket.assigneeName)}</span>
                          <span className="truncate text-sm text-gray-700 dark:text-dark-500">{ticket.assigneeName}</span>
                        </>
                      ) : (
                        <span className="text-sm text-gray-400 dark:text-dark-400">—</span>
                      )}
                    </div>

                    {/* SLA */}
                    <div className={`hidden xl:block text-xs font-medium tabular-nums ${sla ? TONE[sla.tone] : 'text-gray-400'}`}>
                      {sla ? sla.label : '—'}
                    </div>

                    {/* Letzte Aktivität */}
                    <div className="hidden md:block min-w-0">
                      <div className={`flex items-center gap-1.5 text-xs truncate ${attention ? 'text-accent-primary font-medium' : 'text-gray-600 dark:text-dark-500'}`}>
                        {ActIcon && <ActIcon size={12} className="shrink-0" />}
                        <span className="truncate">{act ? act.label : (ticket.lastAlertAt ? 'Alarm erneut' : 'Erstellt')}</span>
                      </div>
                      <div className="text-[11px] text-gray-400 dark:text-dark-400 truncate">
                        {relativeTime(activityAt)}{ticket.lastActivityBy ? ` · ${ticket.lastActivityBy}` : ''}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Nachladen */}
            {!searchResults && (
              <div className="flex flex-col items-center gap-2 py-4 text-xs text-gray-500 dark:text-dark-400">
                <span>{tickets.length} von {total} Tickets</span>
                {ticketsQuery.hasNextPage && (
                  <Button variant="secondary" size="sm" onClick={() => ticketsQuery.fetchNextPage()} disabled={ticketsQuery.isFetchingNextPage}>
                    {ticketsQuery.isFetchingNextPage ? 'Lädt…' : 'Weitere laden'}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <MonitoringCleanupDialog isOpen={showCleanup} onClose={() => setShowCleanup(false)} />
    </div>
  );
});

TicketList.displayName = 'TicketList';
