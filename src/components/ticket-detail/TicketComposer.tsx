import { useState, useRef, useEffect, useCallback } from 'react';
import { Send, MessageSquare, ChevronDown, Lock, Users, Mail } from 'lucide-react';
import { Button } from '../ui/Button';
import { MarkdownEditor } from '../MarkdownEditor';
import { Ticket, CannedResponse, Customer, statusConfig, priorityConfig } from './types';
import { ticketsApi } from '../../services/api/tickets';
import { getAbsoluteFileUrl } from '../../utils/fileUrls';

/**
 * Eingabe im Ticket (ServiceNow-Stil): zwei klar getrennte Reiter
 * „Arbeitsnotiz (intern)“ und „Antwort an Kunden“. Der zuletzt benutzte
 * Reiter wird pro Ticket gemerkt; neu geöffnete Tickets starten mit der
 * Arbeitsnotiz — nichts geht versehentlich an den Kunden.
 */
interface Props {
  ticket: Ticket;
  customers: Customer[];
  cannedResponses: CannedResponse[];
  onAddComment: (content: string, isInternal: boolean, notifyCustomer: boolean, replyViaEmail: boolean) => Promise<void>;
  /** Tastenkürzel N/R: Reiter wählen + Eingabe fokussieren (seq ändert sich pro Druck) */
  request?: { mode: 'note' | 'reply'; seq: number } | null;
}

type Mode = 'note' | 'reply';
const modeKey = (id: string) => `rbf_ticket_compose_${id}`;

export function TicketComposer({ ticket, customers, cannedResponses, onAddComment, request }: Props) {
  const [mode, setModeState] = useState<Mode>(() => {
    try { return (localStorage.getItem(modeKey(ticket.id)) as Mode) || 'note'; } catch { return 'note'; }
  });
  const setMode = (m: Mode) => {
    setModeState(m);
    try { localStorage.setItem(modeKey(ticket.id), m); } catch { /* ignore */ }
  };
  const [text, setText] = useState('');
  const [notifyCustomer, setNotifyCustomer] = useState(true);
  const [replyViaEmail, setReplyViaEmail] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showCanned, setShowCanned] = useState(false);
  const cannedRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!request) return;
    setMode(request.mode);
    const el = rootRef.current;
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => el?.querySelector('textarea')?.focus(), 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.seq]);

  useEffect(() => {
    try { setModeState((localStorage.getItem(modeKey(ticket.id)) as Mode) || 'note'); } catch { /* ignore */ }
  }, [ticket.id]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (cannedRef.current && !cannedRef.current.contains(e.target as Node)) setShowCanned(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const handleImagePaste = useCallback(async (file: File): Promise<string> => {
    const formData = new FormData();
    formData.append('files', file, file.name || `screenshot-${Date.now()}.png`);
    const result = await ticketsApi.uploadAttachments(ticket.id, formData);
    if (result.success && result.data.length > 0) return getAbsoluteFileUrl(result.data[0].fileUrl);
    throw new Error('Upload fehlgeschlagen');
  }, [ticket.id]);

  const fillTemplate = (content: string): string => {
    const customer = customers.find(c => c.id === ticket.customerId);
    const now = new Date();
    const created = ticket.createdAt ? new Date(ticket.createdAt) : null;
    const vars: Record<string, string> = {
      '{{customer_name}}': customer?.name || 'Kunde',
      '{{customer_email}}': customer?.email || '',
      '{{ticket_number}}': ticket.ticketNumber || '',
      '{{ticket_title}}': ticket.title || '',
      '{{ticket_description}}': ticket.description || '',
      '{{status}}': statusConfig[ticket.status]?.label || ticket.status,
      '{{priority}}': priorityConfig[ticket.priority]?.label || ticket.priority,
      '{{created_date}}': created ? created.toLocaleDateString('de-DE') : '',
      '{{created_time}}': created ? created.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '',
      '{{current_date}}': now.toLocaleDateString('de-DE'),
      '{{current_time}}': now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
      '{{current_datetime}}': now.toLocaleString('de-DE'),
    };
    let out = content;
    for (const [k, v] of Object.entries(vars)) out = out.split(k).join(v);
    return out;
  };

  const isReply = mode === 'reply';
  const canNotify = !!(ticket.contactId || ticket.emailFrom || ticket.customerId);
  const canReplyInThread = isReply && notifyCustomer && ticket.source === 'email' && !!ticket.emailConversationId;

  const submit = async () => {
    if (!text.trim()) return;
    setSubmitting(true);
    try {
      await onAddComment(text, !isReply, isReply && canNotify && notifyCustomer, canReplyInThread && replyViaEmail);
      setText('');
      setReplyViaEmail(false);
    } finally {
      setSubmitting(false);
    }
  };

  const sendLabel = !isReply
    ? 'Notiz speichern'
    : canNotify && notifyCustomer ? 'Antworten & mailen' : 'Antwort speichern';

  return (
    <div ref={rootRef} className={`rounded-xl border-2 transition-colors ${isReply
      ? 'border-accent-primary/40 bg-white dark:bg-dark-100'
      : 'border-amber-300/70 dark:border-amber-700/60 bg-amber-50/40 dark:bg-amber-900/10'}`}
    >
      {/* Reiter */}
      <div className="flex border-b border-gray-200/80 dark:border-dark-border" role="tablist" aria-label="Art des Eintrags">
        {([
          { id: 'note' as Mode, label: 'Arbeitsnotiz', short: 'Notiz', hint: 'nur intern', icon: Lock },
          { id: 'reply' as Mode, label: 'Antwort an Kunden', short: 'Antwort', hint: 'für Kunde sichtbar', icon: Users },
        ]).map(t => {
          const active = mode === t.id;
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setMode(t.id)}
              className={`flex-1 sm:flex-none flex items-center justify-center sm:justify-start gap-2 px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${active
                ? t.id === 'reply'
                  ? 'border-accent-primary text-accent-dark dark:text-accent-primary'
                  : 'border-amber-500 text-amber-800 dark:text-amber-300'
                : 'border-transparent text-gray-500 dark:text-dark-400 hover:text-gray-800 dark:hover:text-dark-500'}`}
            >
              <Icon size={15} />
              <span className="sm:hidden">{t.short}</span>
              <span className="hidden sm:inline">{t.label}</span>
              <span className={`hidden md:inline text-xs font-normal ${active ? 'opacity-80' : 'opacity-60'}`}>· {t.hint}</span>
              <kbd className="hidden lg:inline ml-1 px-1 rounded border border-current/30 text-[10px] font-mono opacity-50">{t.id === 'note' ? 'N' : 'R'}</kbd>
            </button>
          );
        })}
      </div>

      <div className="p-3 space-y-2">
        <MarkdownEditor
          value={text}
          onChange={setText}
          placeholder={isReply ? 'Antwort an den Kunden …' : 'Interne Arbeitsnotiz – sieht nur dein Team …'}
          rows={3}
          onImagePaste={handleImagePaste}
        />
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-3 flex-wrap text-sm">
            {isReply && canNotify && (
              <label className="flex items-center gap-2 text-gray-700 dark:text-dark-500">
                <input type="checkbox" checked={notifyCustomer} onChange={(e) => setNotifyCustomer(e.target.checked)} className="rounded accent-[#F27024]" />
                <Mail size={14} /> Per E-Mail an Kunden
              </label>
            )}
            {canReplyInThread && (
              <label className="flex items-center gap-2 text-accent-primary">
                <input type="checkbox" checked={replyViaEmail} onChange={(e) => setReplyViaEmail(e.target.checked)} className="rounded" />
                Im E-Mail-Verlauf antworten
              </label>
            )}
            {cannedResponses.length > 0 && (
              <div className="relative" ref={cannedRef}>
                <button
                  type="button"
                  onClick={() => setShowCanned(!showCanned)}
                  className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-gray-600 dark:text-dark-400 hover:bg-gray-100 dark:hover:bg-dark-200 rounded"
                >
                  <MessageSquare size={14} /> Textbausteine <ChevronDown size={12} />
                </button>
                {showCanned && (
                  <div className="absolute left-0 bottom-full mb-1 w-72 bg-white dark:bg-dark-100 rounded-lg shadow-lg border border-gray-200 dark:border-dark-border z-50 max-h-60 overflow-y-auto">
                    {cannedResponses.map(r => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => { setText(prev => prev + (prev ? '\n' : '') + fillTemplate(r.content)); setShowCanned(false); }}
                        className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-dark-200 border-b border-gray-100 dark:border-dark-border last:border-0"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-medium text-gray-900 dark:text-white">{r.title}</span>
                          {r.shortcut && <span className="text-xs text-gray-400 font-mono">/{r.shortcut}</span>}
                        </div>
                        <p className="text-xs text-gray-500 dark:text-dark-400 mt-0.5 line-clamp-2">{r.content}</p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <Button
            onClick={submit}
            disabled={!text.trim() || submitting}
            loading={submitting}
            icon={<Send size={16} />}
            className={!isReply ? '!bg-amber-500 hover:!bg-amber-600 !text-white' : ''}
          >
            {sendLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default TicketComposer;
