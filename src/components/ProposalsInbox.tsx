import { lazy, Suspense, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Sparkles, Check, X, Pencil, Mail, CalendarDays, MessageSquare, Ticket as TicketIcon, FileText, Link2,
  AlertTriangle, Clock, StickyNote, Bot, Receipt, ListTodo, PhoneCall, TrendingUp, LifeBuoy,
} from 'lucide-react';
import { Button } from './ui/Button';
import CustomerAvatar from './ui/CustomerAvatar';
import { useConfirm, useToast } from '../contexts/UIContext';
import {
  agentApi, NOTE_CATEGORY_LABELS, sevdeskApi,
  type BillingSummaryItem,
  type Proposal, type ProposalSource, type TimeEntryProposalPayload, type NoteCategory,
} from '../services/api';
import type { TimeEntry } from '../types';
import { generateUUID } from '../utils/uuid';

// Rechnungsdialog nur bei Bedarf laden (Finanzen-Code bleibt aus dem Inbox-Bundle)
const InvoiceCreationDialog = lazy(() => import('./InvoiceCreationDialog').then(m => ({ default: m.InvoiceCreationDialog })));

const INVOICE_WARNINGS: Record<string, string> = {
  not_linked: 'Kunde ist noch nicht mit sevDesk verknüpft',
  no_open_hours: 'Keine offenen abrechenbaren Zeiten im Zeitraum',
  already_billed: 'Für diesen Zeitraum gibt es schon eine Rechnung',
};
const CRM_WARNINGS = (w: string) => {
  if (w === 'due_in_past') return 'Fälligkeit liegt in der Vergangenheit';
  if (w === 'no_customer') return 'Ohne Kunde';
  if (w.startsWith('similar_ticket:')) return `Ähnliches offenes Ticket: ${w.split(':')[1]}`;
  return w;
};
const KIND_LABEL: Record<string, string> = {
  call: 'Telefonat', email: 'E-Mail', meeting: 'Termin', note: 'Notiz', visit: 'Vor-Ort-Besuch',
  video_call: 'Videocall', chat: 'Chat', other: 'Kontakt',
};
const PRIO_LABEL: Record<string, string> = { low: 'niedrig', normal: 'normal', high: 'hoch', urgent: 'dringend', critical: 'kritisch' };
const eur = (n: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);
type CrmProposal = Extract<Proposal, { type: 'task' | 'interaction' | 'opportunity' | 'ticket' }>;
const CRM_META: Record<CrmProposal['type'], { label: string; icon: typeof ListTodo }> = {
  task: { label: 'Aufgabe', icon: ListTodo },
  interaction: { label: 'CRM-Eintrag', icon: PhoneCall },
  opportunity: { label: 'Verkaufschance', icon: TrendingUp },
  ticket: { label: 'Neues Ticket', icon: LifeBuoy },
};
const ymdToDate = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtYmd = (ymd: string) => ymd.split('-').reverse().join('.');

/**
 * KI-Vorschläge (Agenten-Programm Phase B): Was der Agent ermittelt hat,
 * landet hier — erst die Übernahme durch den Menschen schreibt wirklich.
 */
interface Props {
  onEntriesCreated?: (entries: TimeEntry[]) => void;
}

const field = 'w-full px-3 py-2 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-gray-900 dark:text-white text-sm focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15';

const INTERNAL_LABELS: Record<string, string> = {
  admin: 'Verwaltung', sales: 'Vertrieb', marketing: 'Marketing', training: 'Weiterbildung',
  meeting: 'Meeting', internal_support: 'Interner Support', travel: 'Reise',
};

const SOURCE_ICON: Record<ProposalSource['kind'], typeof Mail> = {
  email: Mail, calendar: CalendarDays, chat: MessageSquare, ticket: TicketIcon, document: FileText, other: Link2,
};

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const fmtDur = (sec: number) => `${Math.floor(sec / 3600)}:${String(Math.round((sec % 3600) / 60)).padStart(2, '0')} h`;
const relTime = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 60) return `vor ${Math.max(1, m)} min`;
  if (m < 1440) return `vor ${Math.round(m / 60)} h`;
  return `vor ${Math.round(m / 1440)} Tagen`;
};

/** HH:MM eines ISO-Zeitpunkts auf demselben lokalen Tag ersetzen. */
const withTime = (iso: string, hhmm: string) => {
  const d = new Date(iso);
  const [h, m] = hhmm.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

const Sources = ({ p }: { p: Proposal }) => (
  <>
    {p.reason && <p className="text-xs text-gray-600 dark:text-dark-400 mt-1.5"><span className="font-medium">Begründung:</span> {p.reason}</p>}
    {p.sources.length > 0 && (
      <div className="flex flex-wrap gap-1.5 mt-1.5">
        {p.sources.map((s, i) => {
          const Icon = SOURCE_ICON[s.kind] ?? Link2;
          return (
            <span key={i} title={s.ref || s.label}
              className="inline-flex max-w-full items-center gap-1 rounded-md bg-gray-100 dark:bg-dark-200 px-1.5 py-0.5 text-xs text-gray-700 dark:text-dark-500">
              <Icon size={12} className="flex-shrink-0" /><span className="truncate">{s.label}</span>{s.date ? <span className="text-gray-400">· {s.date}</span> : null}
            </span>
          );
        })}
      </div>
    )}
  </>
);

const Meta = ({ p }: { p: Proposal }) => (
  <p className="text-[11px] text-gray-400 dark:text-dark-400 mt-2 flex items-center gap-1">
    <Bot size={11} /> {p.tokenName ? `Zugang „${p.tokenName}“` : 'Agent'} · {relTime(p.createdAt)}
  </p>
);

export const ProposalsInbox = ({ onEntriesCreated }: Props) => {
  const showToast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  // Rechnungs-Vorschlag: geöffneter normaler Rechnungsdialog
  const [invoiceFor, setInvoiceFor] = useState<{ p: Extract<Proposal, { type: 'invoice' }>; item: BillingSummaryItem } | null>(null);

  const { data: proposals = [], isLoading } = useQuery({
    queryKey: ['agent', 'proposals', tab],
    queryFn: async () => (await agentApi.proposals(tab)).data ?? [],
    refetchInterval: tab === 'pending' ? 60_000 : false,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['agent', 'proposals'] });
  };

  const times = useMemo(() => proposals.filter((p): p is Extract<Proposal, { type: 'time_entry' }> => p.type === 'time_entry'), [proposals]);
  const comments = useMemo(() => proposals.filter((p): p is Extract<Proposal, { type: 'ticket_comment' }> => p.type === 'ticket_comment'), [proposals]);
  const notes = useMemo(() => proposals.filter((p): p is Extract<Proposal, { type: 'customer_note' }> => p.type === 'customer_note'), [proposals]);
  const invoices = useMemo(() => proposals.filter((p): p is Extract<Proposal, { type: 'invoice' }> => p.type === 'invoice'), [proposals]);
  const crm = useMemo(() => proposals.filter((p): p is CrmProposal => ['task', 'interaction', 'opportunity', 'ticket'].includes(p.type)), [proposals]);

  // Rechnungs-Vorschlag „übernehmen“ = normalen Rechnungsdialog mit echten Zahlen öffnen
  const openInvoice = async (p: Extract<Proposal, { type: 'invoice' }>) => {
    setBusy(true);
    try {
      const res = await sevdeskApi.getBillingSummary(p.payload.periodStart, p.payload.periodEnd);
      const item = (res.data ?? []).find(i => i.customerId === p.payload.customerId);
      if (!item) { showToast('Für diesen Kunden gibt es im Zeitraum keine offenen abrechenbaren Zeiten.', 'warning'); return; }
      if (!item.sevdeskCustomerId) { showToast('Der Kunde ist noch nicht mit sevDesk verknüpft (Finanzen → Abrechnung).', 'warning'); return; }
      setInvoiceFor({ p, item });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      showToast(/403|admin|berecht/i.test(msg) ? 'Rechnungen darf nur ein Admin oder Owner erstellen.' : 'Abrechnungsdaten konnten nicht geladen werden', 'error');
    } finally {
      setBusy(false);
    }
  };
  const totalSec = times.reduce((s, p) => s + (p.payload.duration ?? 0), 0);

  const approveTime = async (p: Extract<Proposal, { type: 'time_entry' }>, payload: TimeEntryProposalPayload) => {
    const r = await agentApi.approveTimeEntry(p.id, payload, generateUUID());
    return r.data;
  };

  const reject = useMutation({
    mutationFn: async ({ id, note }: { id: string; note?: string }) => agentApi.reject(id, note),
    onSuccess: () => { refresh(); showToast('Vorschlag abgelehnt', 'info'); },
    onError: () => showToast('Ablehnen fehlgeschlagen', 'error'),
  });

  const finishEntries = (created: TimeEntry[]) => {
    if (created.length > 0) {
      onEntriesCreated?.(created);
      queryClient.invalidateQueries({ queryKey: ['entries'] });
    }
    refresh();
  };

  const approveOne = async (p: Proposal) => {
    setBusy(true);
    try {
      if (p.type === 'time_entry') {
        const payload = editing === p.id ? {
          ...p.payload,
          startTime: withTime(p.payload.startTime, String(draft.from)),
          endTime: withTime(p.payload.startTime, String(draft.to)),
          description: String(draft.description),
          isBillable: Boolean(draft.isBillable),
        } : p.payload;
        payload.duration = Math.round((new Date(payload.endTime).getTime() - new Date(payload.startTime).getTime()) / 1000);
        if (payload.duration <= 0) { showToast('Ende muss nach dem Beginn liegen', 'warning'); return; }
        const entry = await approveTime(p, payload);
        finishEntries([entry]);
        showToast('Zeiteintrag übernommen', 'success');
      } else if (p.type === 'ticket_comment') {
        const content = editing === p.id ? String(draft.content) : p.payload.content;
        const isInternal = editing === p.id ? Boolean(draft.isInternal) : p.payload.isInternal;
        if (!isInternal) {
          const ok = await confirm({
            title: 'An den Kunden senden?',
            message: 'Der Kommentar wird für den Kunden sichtbar und er bekommt eine E-Mail.',
            confirmText: 'Senden', variant: 'warning',
          });
          if (!ok) return;
        }
        await agentApi.approveComment(p.id, { ...p.payload, content, isInternal });
        queryClient.invalidateQueries({ queryKey: ['ticket', p.payload.ticketId] });
        refresh();
        showToast('Kommentar übernommen', 'success');
      } else if (p.type === 'task') {
        const e = editing === p.id;
        await agentApi.approveTask(p.id, {
          ...p.payload,
          title: e ? String(draft.title) : p.payload.title,
          description: e ? String(draft.text) || undefined : p.payload.description,
          dueDate: e ? String(draft.date) || undefined : p.payload.dueDate,
        });
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        refresh();
        showToast('Aufgabe angelegt', 'success');
      } else if (p.type === 'interaction') {
        const e = editing === p.id;
        await agentApi.approveInteraction(p.id, {
          ...p.payload,
          subject: e ? String(draft.title) : p.payload.subject,
          content: e ? String(draft.text) || undefined : p.payload.content,
          followUpDate: e ? String(draft.date) || undefined : p.payload.followUpDate,
        });
        queryClient.invalidateQueries({ queryKey: ['interactions'] });
        queryClient.invalidateQueries({ queryKey: ['crm'] });
        refresh();
        showToast('Im CRM-Verlauf gespeichert', 'success');
      } else if (p.type === 'opportunity') {
        const e = editing === p.id;
        const value = e && String(draft.value).trim() !== '' ? Number(String(draft.value).replace(',', '.')) : p.payload.value;
        if (value !== undefined && (!Number.isFinite(value) || value < 0)) { showToast('Wert ungültig', 'warning'); return; }
        await agentApi.approveOpportunity(p.id, {
          ...p.payload,
          name: e ? String(draft.title) : p.payload.name,
          description: e ? String(draft.text) || undefined : p.payload.description,
          expectedCloseDate: e ? String(draft.date) || undefined : p.payload.expectedCloseDate,
          value,
        });
        queryClient.invalidateQueries({ queryKey: ['crm'] });
        queryClient.invalidateQueries({ queryKey: ['opportunities'] });
        refresh();
        showToast('Verkaufschance angelegt', 'success');
      } else if (p.type === 'ticket') {
        const e = editing === p.id;
        const res = await agentApi.approveTicket(p.id, {
          ...p.payload,
          title: e ? String(draft.title) : p.payload.title,
          description: e ? String(draft.text) || undefined : p.payload.description,
          priority: e ? (draft.priority as typeof p.payload.priority) : p.payload.priority,
        });
        queryClient.invalidateQueries({ queryKey: ['tickets'] });
        refresh();
        showToast(`Ticket ${res.data?.ticketNumber ?? ''} angelegt`.replace('  ', ' '), 'success');
      } else if (p.type === 'invoice') {
        // Rechnungen nie direkt: immer über den normalen Rechnungsdialog
        await openInvoice(p);
        return;
      } else {
        await agentApi.approveNote(p.id, editing === p.id
          ? { content: String(draft.content), category: draft.category as NoteCategory }
          : {});
        queryClient.invalidateQueries({ queryKey: ['customer-notes', p.customerId] });
        refresh();
        showToast('Absprache gespeichert', 'success');
      }
      setEditing(null);
      setSelected(prev => { const n = new Set(prev); n.delete(p.id); return n; });
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Übernahme fehlgeschlagen', 'error');
      refresh();
    } finally {
      setBusy(false);
    }
  };

  const approveSelected = async () => {
    const list = times.filter(t => selected.has(t.id));
    if (list.length === 0) return;
    setBusy(true);
    const created: TimeEntry[] = [];
    let failed = 0;
    for (const p of list) {
      try { created.push(await approveTime(p, p.payload)); } catch { failed++; }
    }
    setSelected(new Set());
    finishEntries(created);
    setBusy(false);
    showToast(failed === 0 ? `${created.length} Zeiteinträge übernommen` : `${created.length} übernommen, ${failed} fehlgeschlagen`, failed ? 'warning' : 'success');
  };

  const askReject = async (p: Proposal) => {
    const ok = await confirm({ title: 'Vorschlag ablehnen?', message: p.title, confirmText: 'Ablehnen', variant: 'danger' });
    if (ok) reject.mutate({ id: p.id });
  };

  const startEdit = (p: Proposal) => {
    setEditing(p.id);
    if (p.type === 'time_entry') {
      setDraft({ from: fmtTime(p.payload.startTime), to: fmtTime(p.payload.endTime), description: p.payload.description, isBillable: p.payload.isBillable });
    } else if (p.type === 'ticket_comment') {
      setDraft({ content: p.payload.content, isInternal: p.payload.isInternal });
    } else if (p.type === 'customer_note') {
      setDraft({ content: p.payload.content, category: p.payload.category });
    } else if (p.type === 'task') {
      setDraft({ title: p.payload.title, text: p.payload.description ?? '', date: p.payload.dueDate ?? '' });
    } else if (p.type === 'interaction') {
      setDraft({ title: p.payload.subject, text: p.payload.content ?? '', date: p.payload.followUpDate ?? '' });
    } else if (p.type === 'opportunity') {
      setDraft({ title: p.payload.name, text: p.payload.description ?? '', date: p.payload.expectedCloseDate ?? '', value: p.payload.value !== undefined ? String(p.payload.value) : '' });
    } else if (p.type === 'ticket') {
      setDraft({ title: p.payload.title, text: p.payload.description ?? '', priority: p.payload.priority });
    }
  };

  const Actions = ({ p }: { p: Proposal }) => (
    <div className="flex flex-wrap gap-2 mt-3">
      <Button size="sm" variant="primary" onClick={() => approveOne(p)} disabled={busy} icon={<Check size={14} />}>Übernehmen</Button>
      {editing !== p.id
        ? <Button size="sm" variant="secondary" onClick={() => startEdit(p)} disabled={busy} icon={<Pencil size={14} />}>Bearbeiten</Button>
        : <Button size="sm" variant="ghost" onClick={() => setEditing(null)} disabled={busy}>Abbrechen</Button>}
      <Button size="sm" variant="ghost" onClick={() => askReject(p)} disabled={busy} icon={<X size={14} />} className="text-red-600 dark:text-red-400">Ablehnen</Button>
    </div>
  );

  const Customer = ({ p, fallback }: { p: Proposal; fallback: string }) => (
    <span className="inline-flex items-center gap-1.5 min-w-0">
      {p.customerName && <CustomerAvatar name={p.customerName} color={p.customerColor} logoUrl={p.customerLogoUrl} size="sm" />}
      <span className="truncate">{p.customerName ? `${p.customerName}${p.projectName ? ` · ${p.projectName}` : ''}` : fallback}</span>
    </span>
  );

  const card = 'rounded-xl border border-gray-200 dark:border-dark-border bg-white dark:bg-dark-100 p-3 sm:p-4';

  return (
    <div className="p-3 sm:p-6 max-w-4xl mx-auto space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Sparkles size={22} className="text-purple-500" /> KI-Vorschläge
          </h1>
          <p className="text-sm text-gray-500 dark:text-dark-400 mt-1">
            Was der Agent gefunden hat. Erst wenn du übernimmst, wird gebucht oder geschrieben.
          </p>
        </div>
        <div className="inline-flex rounded-lg bg-gray-100 dark:bg-dark-200 p-0.5 text-sm">
          {(['pending', 'history'] as const).map(t => (
            <button key={t} type="button" onClick={() => { setTab(t); setSelected(new Set()); setEditing(null); }}
              className={`px-3 py-1 rounded-md ${tab === t ? 'bg-white dark:bg-dark-100 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-dark-400'}`}>
              {t === 'pending' ? 'Offen' : 'Verlauf'}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="py-12 flex justify-center"><div className="animate-spin rounded-full h-6 w-6 border-b-2 border-accent-primary" /></div>
      ) : proposals.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-300 dark:border-dark-border p-8 text-center">
          <p className="font-medium text-gray-900 dark:text-white">{tab === 'pending' ? 'Keine offenen Vorschläge' : 'Noch nichts entschieden'}</p>
          <p className="text-sm text-gray-500 dark:text-dark-400 mt-1">
            Bitte z.B. Claude: „Prüfe meinen Oktober auf Erfassungslücken und schlag mir Einträge vor.“
          </p>
        </div>
      ) : tab === 'history' ? (
        <ul className="divide-y divide-gray-100 dark:divide-dark-border rounded-xl border border-gray-200 dark:border-dark-border bg-white dark:bg-dark-100">
          {proposals.map(p => (
            <li key={p.id} className="flex items-start gap-3 px-3 py-2.5">
              <span className={`mt-0.5 text-xs rounded-full px-2 py-0.5 flex-shrink-0 ${
                p.status === 'approved' ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400'
                  : p.status === 'rejected' ? 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400'
                  : 'bg-gray-100 dark:bg-dark-200 text-gray-500 dark:text-dark-400'}`}>
                {p.status === 'approved' ? 'übernommen' : p.status === 'rejected' ? 'abgelehnt' : 'abgelaufen'}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-gray-900 dark:text-white truncate">{p.title}</p>
                <p className="text-xs text-gray-500 dark:text-dark-400">
                  {p.decidedAt ? `${new Date(p.decidedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}${p.decidedByName ? ` · ${p.decidedByName}` : ''}` : `angelegt ${relTime(p.createdAt)}`}
                  {p.decisionNote ? ` · „${p.decisionNote}“` : ''}
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <>
          {times.length > 0 && (
            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                  <Clock size={16} /> Zeiteinträge <span className="text-sm font-normal text-gray-500 dark:text-dark-400">({times.length} · {fmtDur(totalSec)})</span>
                </h2>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-dark-400 cursor-pointer">
                    <input type="checkbox" aria-label="Alle Zeiteinträge auswählen"
                      className="rounded border-gray-300 dark:border-dark-border text-accent-primary focus:ring-accent-primary"
                      checked={times.length > 0 && times.every(t => selected.has(t.id))}
                      onChange={e => setSelected(e.target.checked ? new Set(times.map(t => t.id)) : new Set())} />
                    Alle
                  </label>
                  <Button size="sm" variant="primary" onClick={approveSelected} disabled={busy || selected.size === 0} icon={<Check size={14} />}>
                    {selected.size > 0 ? `${selected.size} übernehmen` : 'Ausgewählte übernehmen'}
                  </Button>
                </div>
              </div>
              {times.map(p => (
                <div key={p.id} className={`${card} ${selected.has(p.id) ? 'border-accent-primary' : ''}`}>
                  <div className="flex items-start gap-3">
                    <input type="checkbox" aria-label={`${p.title} auswählen`} checked={selected.has(p.id)}
                      onChange={() => setSelected(prev => { const n = new Set(prev); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })}
                      className="mt-1 rounded border-gray-300 dark:border-dark-border text-accent-primary focus:ring-accent-primary" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                        <span className="font-semibold text-gray-900 dark:text-white">{fmtDay(p.payload.startTime)}</span>
                        <span className="text-gray-600 dark:text-dark-400">{fmtTime(p.payload.startTime)}–{fmtTime(p.payload.endTime)}</span>
                        <span className="font-mono text-xs rounded bg-gray-100 dark:bg-dark-200 px-1.5 py-0.5 text-gray-700 dark:text-dark-500">{fmtDur(p.payload.duration)}</span>
                        {!p.payload.isBillable && <span className="text-xs text-gray-500 dark:text-dark-400">nicht abrechenbar</span>}
                      </div>
                      <p className="text-sm text-gray-700 dark:text-dark-500 mt-1 min-w-0">
                        <Customer p={p} fallback={p.payload.entryScope === 'internal' ? `Intern · ${INTERNAL_LABELS[p.payload.internalCategory ?? ''] ?? p.payload.internalCategory ?? ''}` : 'Abwesenheit'} />
                        {p.ticketNumber && <span className="text-gray-500 dark:text-dark-400"> · {p.ticketNumber}</span>}
                      </p>
                      {editing === p.id ? (
                        <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <input type="time" className={field} value={String(draft.from)} onChange={e => setDraft(d => ({ ...d, from: e.target.value }))} aria-label="Von" />
                          <input type="time" className={field} value={String(draft.to)} onChange={e => setDraft(d => ({ ...d, to: e.target.value }))} aria-label="Bis" />
                          <label className="col-span-2 flex items-center gap-2 text-sm text-gray-700 dark:text-dark-500">
                            <input type="checkbox" checked={Boolean(draft.isBillable)} onChange={e => setDraft(d => ({ ...d, isBillable: e.target.checked }))}
                              className="rounded border-gray-300 dark:border-dark-border text-accent-primary focus:ring-accent-primary" /> abrechenbar
                          </label>
                          <textarea className={`${field} col-span-2 sm:col-span-4`} rows={2} maxLength={1000} value={String(draft.description)}
                            onChange={e => setDraft(d => ({ ...d, description: e.target.value }))} aria-label="Beschreibung" />
                        </div>
                      ) : (
                        <p className="text-sm text-gray-900 dark:text-white mt-1">{p.payload.description}</p>
                      )}
                      {p.payload.warnings?.includes('overlap') && (
                        <p className="mt-1.5 inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                          <AlertTriangle size={12} /> Überschneidet sich mit einem bestehenden Eintrag
                        </p>
                      )}
                      <Sources p={p} />
                      <Actions p={p} />
                      <Meta p={p} />
                    </div>
                  </div>
                </div>
              ))}
            </section>
          )}

          {comments.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2"><MessageSquare size={16} /> Ticket-Notizen ({comments.length})</h2>
              {comments.map(p => (
                <div key={p.id} className={card}>
                  <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                    {p.ticketNumber} · {p.ticketTitle}
                    <span className={`ml-2 text-xs rounded-full px-2 py-0.5 ${p.payload.isInternal ? 'bg-yellow-50 dark:bg-yellow-900/20 text-yellow-700 dark:text-yellow-400' : 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400'}`}>
                      {p.payload.isInternal ? 'intern' : 'an Kunden'}
                    </span>
                  </p>
                  {editing === p.id ? (
                    <div className="mt-2 space-y-2">
                      <textarea className={field} rows={4} maxLength={10000} value={String(draft.content)} onChange={e => setDraft(d => ({ ...d, content: e.target.value }))} aria-label="Kommentar" />
                      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-dark-500">
                        <input type="checkbox" checked={Boolean(draft.isInternal)} onChange={e => setDraft(d => ({ ...d, isInternal: e.target.checked }))}
                          className="rounded border-gray-300 dark:border-dark-border text-accent-primary focus:ring-accent-primary" /> nur intern (Kunde sieht nichts)
                      </label>
                    </div>
                  ) : (
                    <p className="mt-1.5 text-sm text-gray-900 dark:text-white whitespace-pre-wrap">{p.payload.content}</p>
                  )}
                  <Sources p={p} />
                  <Actions p={p} />
                  <Meta p={p} />
                </div>
              ))}
            </section>
          )}

          {crm.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2"><ListTodo size={16} /> Aufgaben, Tickets & CRM ({crm.length})</h2>
              {crm.map(p => {
                const meta = CRM_META[p.type];
                const Icon = meta.icon;
                const isEditing = editing === p.id;
                const headline = p.type === 'interaction' ? p.payload.subject : p.type === 'opportunity' ? p.payload.name : p.payload.title;
                const body = p.type === 'interaction' ? p.payload.content : p.payload.description;
                const facts: string[] = [];
                if (p.type === 'task') {
                  facts.push(`Priorität ${PRIO_LABEL[p.payload.priority] ?? p.payload.priority}`);
                  if (p.payload.dueDate) facts.push(`fällig ${fmtYmd(p.payload.dueDate)}`);
                  if (p.payload.estimatedMinutes) facts.push(`ca. ${p.payload.estimatedMinutes} min`);
                  if (p.ticketNumber) facts.push(p.ticketNumber);
                } else if (p.type === 'interaction') {
                  facts.push(KIND_LABEL[p.payload.kind] ?? p.payload.kind);
                  if (p.payload.occurredAt) facts.push(new Date(p.payload.occurredAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }));
                  if (p.payload.durationMinutes) facts.push(`${p.payload.durationMinutes} min`);
                  if (p.payload.followUpDate) facts.push(`Wiedervorlage ${fmtYmd(p.payload.followUpDate)}`);
                } else if (p.type === 'opportunity') {
                  if (p.payload.value !== undefined) facts.push(eur(p.payload.value));
                  if (p.payload.expectedCloseDate) facts.push(`Abschluss ${fmtYmd(p.payload.expectedCloseDate)}`);
                  if (p.payload.nextStep) facts.push(`Nächster Schritt: ${p.payload.nextStep}`);
                } else {
                  facts.push(`Priorität ${PRIO_LABEL[p.payload.priority] ?? p.payload.priority}`);
                  if (p.payload.category) facts.push(p.payload.category);
                  if (!p.payload.customerId) facts.push('internes Ticket');
                }
                return (
                  <div key={p.id} className={card} data-testid={`crm-proposal-${p.type}`}>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="inline-flex items-center gap-1 rounded-md bg-purple-50 dark:bg-purple-900/20 px-1.5 py-0.5 text-xs font-medium text-purple-700 dark:text-purple-300">
                        <Icon size={12} /> {meta.label}
                      </span>
                      {p.customerName && <span className="text-gray-700 dark:text-dark-500 min-w-0"><Customer p={p} fallback="" /></span>}
                    </div>
                    {isEditing ? (
                      <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input className={`${field} sm:col-span-2`} value={String(draft.title)} maxLength={p.type === 'interaction' ? 255 : 500}
                          onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} aria-label="Titel" />
                        <textarea className={`${field} sm:col-span-2`} rows={3} value={String(draft.text)}
                          onChange={e => setDraft(d => ({ ...d, text: e.target.value }))} aria-label="Beschreibung" placeholder="Beschreibung (optional)" />
                        {p.type !== 'ticket' && (
                          <label className="text-xs text-gray-600 dark:text-dark-400">
                            {p.type === 'task' ? 'Fällig am' : p.type === 'interaction' ? 'Wiedervorlage am' : 'Abschluss erwartet'}
                            <input type="date" className={`${field} mt-1`} value={String(draft.date)} onChange={e => setDraft(d => ({ ...d, date: e.target.value }))} />
                          </label>
                        )}
                        {p.type === 'opportunity' && (
                          <label className="text-xs text-gray-600 dark:text-dark-400">
                            Wert (€ netto)
                            <input inputMode="decimal" className={`${field} mt-1`} value={String(draft.value)} onChange={e => setDraft(d => ({ ...d, value: e.target.value }))} />
                          </label>
                        )}
                        {p.type === 'ticket' && (
                          <label className="text-xs text-gray-600 dark:text-dark-400">
                            Priorität
                            <select className={`${field} mt-1`} value={String(draft.priority)} onChange={e => setDraft(d => ({ ...d, priority: e.target.value }))}>
                              {(['low', 'normal', 'high', 'critical'] as const).map(v => <option key={v} value={v}>{PRIO_LABEL[v]}</option>)}
                            </select>
                          </label>
                        )}
                      </div>
                    ) : (
                      <>
                        <p className="mt-1.5 text-sm font-medium text-gray-900 dark:text-white break-words">{headline}</p>
                        {body && <p className="mt-1 text-sm text-gray-700 dark:text-dark-500 whitespace-pre-wrap break-words">{body}</p>}
                        {facts.length > 0 && <p className="mt-1 text-xs text-gray-500 dark:text-dark-400">{facts.join(' · ')}</p>}
                      </>
                    )}
                    {(p.payload.warnings ?? []).map(w => (
                      <p key={w} className="mt-1.5 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                        <AlertTriangle size={12} /> {CRM_WARNINGS(w)}
                      </p>
                    ))}
                    <Sources p={p} />
                    <Actions p={p} />
                    <Meta p={p} />
                  </div>
                );
              })}
            </section>
          )}

          {invoices.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2"><Receipt size={16} /> Rechnungen ({invoices.length})</h2>
              {invoices.map(p => (
                <div key={p.id} className={card} data-testid="invoice-proposal">
                  <p className="text-sm text-gray-700 dark:text-dark-500 flex items-center gap-2 min-w-0">
                    <Customer p={p} fallback="Kunde" />
                  </p>
                  <p className="text-sm text-gray-900 dark:text-white mt-1">
                    Leistungszeitraum {fmtYmd(p.payload.periodStart)} – {fmtYmd(p.payload.periodEnd)}
                  </p>
                  {p.payload.note && <p className="mt-1.5 text-sm text-gray-700 dark:text-dark-500 whitespace-pre-wrap">{p.payload.note}</p>}
                  {(p.payload.warnings ?? []).map(w => (
                    <p key={w} className="mt-1.5 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                      <AlertTriangle size={12} /> {INVOICE_WARNINGS[w] ?? w}
                    </p>
                  ))}
                  <Sources p={p} />
                  <div className="flex flex-wrap gap-2 mt-3">
                    <Button size="sm" variant="primary" onClick={() => openInvoice(p)} disabled={busy} icon={<Receipt size={14} />}>Rechnung vorbereiten</Button>
                    <Button size="sm" variant="ghost" onClick={() => askReject(p)} disabled={busy} icon={<X size={14} />} className="text-red-600 dark:text-red-400">Ablehnen</Button>
                  </div>
                  <p className="text-[11px] text-gray-500 dark:text-dark-400 mt-2">Öffnet den normalen Rechnungsdialog mit den echten Zeiten — angelegt wird erst, wenn du dort auf „Rechnung erstellen“ tippst.</p>
                  <Meta p={p} />
                </div>
              ))}
            </section>
          )}

          {notes.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2"><StickyNote size={16} /> Absprachen für das Kundengedächtnis ({notes.length})</h2>
              {notes.map(p => (
                <div key={p.id} className={card}>
                  <p className="text-sm text-gray-700 dark:text-dark-500 flex items-center gap-2 min-w-0">
                    <Customer p={p} fallback="Kunde" />
                    <span className="text-xs rounded-md bg-gray-100 dark:bg-dark-200 px-1.5 py-0.5">{NOTE_CATEGORY_LABELS[p.payload.category]}</span>
                  </p>
                  {editing === p.id ? (
                    <div className="mt-2 space-y-2">
                      <select className={field} value={String(draft.category)} onChange={e => setDraft(d => ({ ...d, category: e.target.value }))} aria-label="Kategorie">
                        {(Object.keys(NOTE_CATEGORY_LABELS) as NoteCategory[]).map(c => <option key={c} value={c}>{NOTE_CATEGORY_LABELS[c]}</option>)}
                      </select>
                      <textarea className={field} rows={3} maxLength={2000} value={String(draft.content)} onChange={e => setDraft(d => ({ ...d, content: e.target.value }))} aria-label="Absprache" />
                    </div>
                  ) : (
                    <p className="mt-1.5 text-sm text-gray-900 dark:text-white whitespace-pre-wrap">{p.payload.content}</p>
                  )}
                  <Sources p={p} />
                  <Actions p={p} />
                  <Meta p={p} />
                </div>
              ))}
            </section>
          )}
        </>
      )}

      {invoiceFor && (
        <Suspense fallback={null}>
          <InvoiceCreationDialog
            isOpen
            onClose={() => setInvoiceFor(null)}
            customer={invoiceFor.item}
            periodStart={ymdToDate(invoiceFor.p.payload.periodStart)}
            periodEnd={ymdToDate(invoiceFor.p.payload.periodEnd)}
            initialTexts={{ header: invoiceFor.p.payload.header, headText: invoiceFor.p.payload.headText }}
            onSuccess={async (invoiceNumber) => {
              const id = invoiceFor.p.id;
              setInvoiceFor(null);
              try { await agentApi.approveInvoice(id, invoiceNumber); } catch { /* Rechnung existiert — Vorschlag notfalls ablehnen */ }
              queryClient.invalidateQueries({ queryKey: ['sevdesk'] });
              refresh();
              showToast(`Rechnung ${invoiceNumber} als Entwurf angelegt`, 'success');
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

export default ProposalsInbox;
