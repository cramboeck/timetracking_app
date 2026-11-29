import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Send, AlertCircle, Paperclip, Download, Trash2, XCircle, RotateCcw,
  FileText, Image as ImageIcon, File, Mail, CircleDot, UserCheck, MessageSquareReply, Loader2,
} from 'lucide-react';
import { customerPortalApi, PortalTicket } from '../../services/api';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { getAbsoluteFileUrl } from '../../utils/fileUrls';
import { useToast, useConfirm } from '../../contexts/UIContext';
import { StatusPill, ProgressSteps, isDone, relative, dateTime, initials, statusLabel, RATING_OPTIONS } from './tickets/portalTicketUi';

interface Attachment {
  id: string;
  filename: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
  uploadedByName: string;
  createdAt: string;
}

interface PortalTicketDetailProps {
  ticketId: string;
  onBack: () => void;
}

const PRIORITY: Record<string, string> = { low: 'Niedrig', normal: 'Normal', high: 'Hoch', critical: 'Kritisch' };

type StreamItem =
  | { kind: 'request'; at: string; text: string }
  | { kind: 'message'; at: string; id: string; author: string; fromCustomer: boolean; text: string }
  | { kind: 'mail'; at: string; id: string; author: string; subject: string | null; text: string }
  | { kind: 'event'; at: string; id: string; text: string; icon: 'status' | 'assigned' };

const formatSize = (b: number) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;

function MailBody({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 600;
  return (
    <div>
      <p className={`text-sm leading-relaxed text-gray-800 dark:text-dark-500 whitespace-pre-wrap [overflow-wrap:anywhere] ${!open && long ? 'max-h-40 overflow-hidden' : ''}`}>{text}</p>
      {long && (
        <button onClick={() => setOpen(o => !o)} className="mt-1 text-xs font-medium text-accent-primary hover:underline">
          {open ? 'Weniger anzeigen' : 'Ganze E-Mail anzeigen'}
        </button>
      )}
    </div>
  );
}

export const PortalTicketDetail = ({ ticketId, onBack }: PortalTicketDetailProps) => {
  const showToast = useToast();
  const confirm = useConfirm();
  const [ticket, setTicket] = useState<PortalTicket | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [rating, setRating] = useState(0);
  const [ratingComment, setRatingComment] = useState('');
  const [ratingSending, setRatingSending] = useState(false);
  const [editRating, setEditRating] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const loadTicket = async () => {
    try {
      setError(null);
      setTicket(await customerPortalApi.getTicket(ticketId));
    } catch {
      setError('Das Ticket konnte nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  };
  const loadAttachments = async () => {
    try { setAttachments(await customerPortalApi.getAttachments(ticketId)); } catch { /* Anhänge sind optional */ }
  };
  useEffect(() => {
    setLoading(true);
    loadTicket();
    loadAttachments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId]);

  const stream = useMemo<StreamItem[]>(() => {
    if (!ticket) return [];
    const items: StreamItem[] = [];
    // Mail-Tickets: die Original-Mail ersetzt „Ihre Anfrage“ (die Beschreibung ist nur ihre bereinigte Kopie)
    const mailIsRequest = ticket.source === 'email' && (ticket.emails || []).length > 0;
    if (ticket.description && !mailIsRequest) items.push({ kind: 'request', at: ticket.createdAt, text: ticket.description });
    for (const c of ticket.comments || []) {
      items.push({ kind: 'message', at: c.createdAt, id: c.id, author: c.authorName, fromCustomer: c.isFromCustomer, text: c.content });
    }
    for (const m of ticket.emails || []) {
      items.push({ kind: 'mail', at: m.createdAt, id: m.id, author: m.fromName || 'E-Mail', subject: m.subject, text: m.body });
    }
    for (const e of ticket.events || []) {
      if (e.type === 'status_changed' && e.newValue) {
        items.push({ kind: 'event', at: e.createdAt, id: e.id, icon: 'status', text: `Status: ${statusLabel(e.newValue)}` });
      } else if (e.type === 'assigned') {
        items.push({ kind: 'event', at: e.createdAt, id: e.id, icon: 'assigned', text: 'Ein Ansprechpartner hat Ihr Ticket übernommen' });
      }
    }
    return items.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  }, [ticket]);

  const send = async () => {
    if (!message.trim() || !ticket) return;
    setSending(true);
    try {
      await customerPortalApi.addComment(ticket.id, message.trim());
      setMessage('');
      await loadTicket();
    } catch {
      showToast('Ihre Nachricht konnte nicht gesendet werden.', 'error');
    } finally {
      setSending(false);
    }
  };

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !ticket) return;
    setUploading(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach(f => fd.append('files', f));
      const result = await customerPortalApi.uploadAttachments(ticket.id, fd);
      setAttachments(prev => [...prev, ...result.attachments]);
      showToast(files.length === 1 ? 'Datei hochgeladen' : `${files.length} Dateien hochgeladen`, 'success');
    } catch {
      showToast('Die Datei konnte nicht hochgeladen werden.', 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeAttachment = async (id: string) => {
    if (!ticket) return;
    const ok = await confirm({ title: 'Anhang löschen?', message: 'Möchten Sie diesen Anhang wirklich löschen?', confirmText: 'Löschen', variant: 'danger' });
    if (!ok) return;
    try {
      await customerPortalApi.deleteAttachment(ticket.id, id);
      setAttachments(prev => prev.filter(a => a.id !== id));
    } catch {
      showToast('Der Anhang konnte nicht gelöscht werden.', 'error');
    }
  };

  const closeTicket = async () => {
    if (!ticket) return;
    const ok = await confirm({ title: 'Ticket schließen?', message: 'Ist Ihr Anliegen erledigt? Sie können das Ticket später jederzeit wieder öffnen.', confirmText: 'Ticket schließen', variant: 'warning' });
    if (!ok) return;
    setActionLoading(true);
    try { await customerPortalApi.closeTicket(ticket.id); await loadTicket(); }
    catch { showToast('Das Ticket konnte nicht geschlossen werden.', 'error'); }
    finally { setActionLoading(false); }
  };

  const reopenTicket = async () => {
    if (!ticket) return;
    const ok = await confirm({ title: 'Ticket wieder öffnen?', message: 'Wir kümmern uns dann erneut um Ihr Anliegen.', confirmText: 'Wieder öffnen', variant: 'warning' });
    if (!ok) return;
    setActionLoading(true);
    try { await customerPortalApi.reopenTicket(ticket.id); await loadTicket(); setTimeout(() => composerRef.current?.focus(), 100); }
    catch { showToast('Das Ticket konnte nicht wieder geöffnet werden.', 'error'); }
    finally { setActionLoading(false); }
  };

  const submitRating = async () => {
    if (!ticket || rating === 0) return;
    setRatingSending(true);
    try {
      await customerPortalApi.rateTicket(ticket.id, rating, ratingComment.trim());
      setEditRating(false);
      await loadTicket();
      showToast('Vielen Dank für Ihr Feedback!', 'success');
    } catch {
      showToast('Ihre Bewertung konnte nicht gespeichert werden.', 'error');
    } finally {
      setRatingSending(false);
    }
  };

  if (loading) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-gray-400" size={28} /></div>;
  }
  if (error || !ticket) {
    return (
      <div className="text-center py-12">
        <AlertCircle className="mx-auto mb-3 text-gray-400" size={40} />
        <p className="font-medium text-gray-900 dark:text-white">{error || 'Ticket nicht gefunden'}</p>
        <button onClick={onBack} className="mt-3 text-sm text-accent-primary hover:underline">Zurück zur Übersicht</button>
      </div>
    );
  }

  const done = isDone(ticket.status);
  const canWrite = ticket.status !== 'closed' && ticket.status !== 'archived';
  const rated = !!ticket.satisfactionRating;
  const showRatingForm = done && (!rated || editRating);

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900 dark:text-dark-400 dark:hover:text-white">
        <ArrowLeft size={16} /> Alle Tickets
      </button>

      {/* Kopf */}
      <div className="bg-white dark:bg-dark-100 rounded-2xl border border-gray-200 dark:border-dark-border p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-mono text-gray-500 dark:text-dark-400">{ticket.ticketNumber}</span>
          <StatusPill status={ticket.status} />
        </div>
        <h1 className="mt-2 text-xl sm:text-2xl font-semibold text-gray-900 dark:text-white break-words">{ticket.title}</h1>
        <div className="mt-5"><ProgressSteps status={ticket.status} /></div>
      </div>

      {ticket.status === 'waiting' && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800 px-4 py-3">
          <MessageSquareReply size={20} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="flex-1 text-sm text-amber-900 dark:text-amber-200">
            <p className="font-semibold">Wir benötigen Ihre Rückmeldung</p>
            <p>Bitte beantworten Sie unsere letzte Nachricht, damit wir weitermachen können.</p>
          </div>
          <button onClick={() => composerRef.current?.focus()} className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-sm font-medium">Antworten</button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <div className="lg:col-span-2 space-y-4 min-w-0">
          {/* Bewertung */}
          {showRatingForm && (
            <div className="bg-white dark:bg-dark-100 rounded-2xl border border-gray-200 dark:border-dark-border p-5">
              <p className="font-semibold text-gray-900 dark:text-white">Wie zufrieden waren Sie mit der Bearbeitung?</p>
              <p className="text-sm text-gray-500 dark:text-dark-400">Ihr Feedback hilft uns, besser zu werden.</p>
              <div className="mt-4 grid grid-cols-5 gap-2" role="radiogroup" aria-label="Bewertung">
                {RATING_OPTIONS.map(o => {
                  const active = rating === o.value;
                  return (
                    <button key={o.value} type="button" role="radio" aria-checked={active} onClick={() => setRating(o.value)}
                      className={`rounded-xl border py-2.5 flex flex-col items-center gap-1 transition-all ${active ? 'border-accent-primary bg-accent-primary/10 ring-2 ring-accent-primary/25' : 'border-gray-200 dark:border-dark-border hover:border-gray-300'}`}>
                      <span className={`text-2xl leading-none ${rating && !active ? 'opacity-40' : ''}`}>{o.emoji}</span>
                      <span className={`text-[11px] ${active ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-600 dark:text-dark-400'}`}>{o.label}</span>
                    </button>
                  );
                })}
              </div>
              {rating > 0 && (
                <>
                  <textarea value={ratingComment} onChange={e => setRatingComment(e.target.value)} rows={2} maxLength={2000}
                    placeholder="Möchten Sie uns noch etwas mitteilen? (optional)"
                    className="mt-3 w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-sm text-gray-900 dark:text-white focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15 resize-none" />
                  <div className="mt-2 flex gap-2">
                    <button onClick={submitRating} disabled={ratingSending} className="px-4 py-2 rounded-xl bg-accent-primary hover:opacity-90 disabled:opacity-50 text-white text-sm font-medium">
                      {ratingSending ? 'Wird gesendet…' : 'Feedback senden'}
                    </button>
                    {editRating && <button onClick={() => setEditRating(false)} className="px-3 py-2 text-sm text-gray-600 dark:text-dark-400">Abbrechen</button>}
                  </div>
                </>
              )}
            </div>
          )}
          {done && rated && !editRating && (
            <div className="flex items-center gap-3 bg-white dark:bg-dark-100 rounded-2xl border border-gray-200 dark:border-dark-border px-5 py-3">
              <span className="text-2xl">{RATING_OPTIONS.find(o => o.value === ticket.satisfactionRating)?.emoji}</span>
              <div className="flex-1 min-w-0 text-sm">
                <p className="font-medium text-gray-900 dark:text-white">Ihre Bewertung: {RATING_OPTIONS.find(o => o.value === ticket.satisfactionRating)?.label}</p>
                {ticket.satisfactionFeedback && <p className="text-gray-500 dark:text-dark-400 truncate">„{ticket.satisfactionFeedback}“</p>}
              </div>
              <button onClick={() => { setRating(ticket.satisfactionRating || 0); setRatingComment(ticket.satisfactionFeedback || ''); setEditRating(true); }} className="text-sm text-accent-primary hover:underline">Ändern</button>
            </div>
          )}

          {/* Verlauf */}
          <section className="bg-white dark:bg-dark-100 rounded-2xl border border-gray-200 dark:border-dark-border p-5 sm:p-6" aria-label="Verlauf">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white mb-4">Verlauf</h2>
            <ol className="relative space-y-5 before:absolute before:left-4 before:top-2 before:bottom-2 before:w-px before:bg-gray-200 dark:before:bg-dark-border">
              {stream.map((it, idx) => {
                if (it.kind === 'event') {
                  const Icon = it.icon === 'assigned' ? UserCheck : CircleDot;
                  return (
                    <li key={`e-${it.id}`} className="relative flex items-center gap-3 pl-0">
                      <span className="relative z-10 w-8 h-8 rounded-full bg-white dark:bg-dark-100 border border-gray-200 dark:border-dark-border flex items-center justify-center text-gray-400"><Icon size={14} /></span>
                      <span className="text-sm text-gray-500 dark:text-dark-400">{it.text}</span>
                      <span className="text-xs text-gray-400" title={dateTime(it.at)}>· {relative(it.at)}</span>
                    </li>
                  );
                }
                const fromCustomer = it.kind === 'request' || it.kind === 'mail' || (it.kind === 'message' && it.fromCustomer);
                const author = it.kind === 'request' ? 'Ihre Anfrage' : it.author;
                return (
                  <li key={`${it.kind}-${'id' in it ? it.id : idx}`} className="relative flex gap-3">
                    <span className={`relative z-10 shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold ${fromCustomer ? 'bg-gray-100 text-gray-600 dark:bg-dark-200 dark:text-dark-500' : 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300'}`}>
                      {it.kind === 'mail' ? <Mail size={14} /> : it.kind === 'request' ? <FileText size={14} /> : initials(author)}
                    </span>
                    <div className={`flex-1 min-w-0 rounded-xl border px-4 py-3 ${fromCustomer ? 'bg-gray-50/70 dark:bg-dark-200/40 border-gray-200 dark:border-dark-border' : 'bg-orange-50/50 dark:bg-orange-900/10 border-orange-200/70 dark:border-orange-900/40'}`}>
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-1">
                        <span className="text-sm font-semibold text-gray-900 dark:text-white">{author}</span>
                        {it.kind === 'mail' && <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">per E-Mail</span>}
                        {!fromCustomer && <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300">Support</span>}
                        <span className="ml-auto text-xs text-gray-400" title={dateTime(it.at)}>{relative(it.at)}</span>
                      </div>
                      {it.kind === 'mail' && it.subject && <p className="text-xs text-gray-500 dark:text-dark-400 mb-1">Betreff: {it.subject}</p>}
                      {it.kind === 'mail'
                        ? <MailBody text={it.text} />
                        : <div className="text-sm leading-relaxed text-gray-800 dark:text-dark-500 [overflow-wrap:anywhere]"><MarkdownRenderer content={it.text} className="text-sm leading-relaxed" /></div>}
                    </div>
                  </li>
                );
              })}
            </ol>

            {/* Antworten */}
            {canWrite ? (
              <div className="mt-6 pt-5 border-t border-gray-100 dark:border-dark-border">
                <label htmlFor="portal-reply" className="text-sm font-medium text-gray-900 dark:text-white">Ihre Nachricht</label>
                <textarea
                  id="portal-reply"
                  ref={composerRef}
                  value={message}
                  onChange={e => setMessage(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }}
                  rows={4}
                  placeholder={ticket.status === 'waiting' ? 'Ihre Rückmeldung an uns …' : 'Nachricht an den Support …'}
                  className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-sm text-gray-900 dark:text-white focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15"
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-sm text-gray-600 dark:text-dark-400 hover:text-accent-primary cursor-pointer">
                    <Paperclip size={16} /> {uploading ? 'Lädt hoch…' : 'Datei anhängen'}
                    <input ref={fileInputRef} type="file" multiple onChange={upload} disabled={uploading} className="hidden"
                      accept="image/jpeg,image/png,image/gif,image/webp,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.zip" />
                  </label>
                  <div className="flex items-center gap-3">
                    <span className="hidden sm:inline text-xs text-gray-400">Strg + Enter zum Senden</span>
                    <button onClick={send} disabled={!message.trim() || sending}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-accent-primary hover:opacity-90 disabled:opacity-50 text-white text-sm font-medium">
                      {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Senden
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-6 pt-5 border-t border-gray-100 dark:border-dark-border flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-gray-500 dark:text-dark-400">Dieses Ticket ist abgeschlossen. Noch etwas offen?</p>
                <button onClick={reopenTicket} disabled={actionLoading} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-dark-border text-sm font-medium text-gray-700 dark:text-dark-500 hover:bg-gray-50">
                  <RotateCcw size={14} /> Wieder öffnen
                </button>
              </div>
            )}
          </section>
        </div>

        {/* Seitenleiste */}
        <aside className="space-y-4">
          <div className="bg-white dark:bg-dark-100 rounded-2xl border border-gray-200 dark:border-dark-border p-5">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Details</h2>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-xs text-gray-500 dark:text-dark-400">Ihr Ansprechpartner</dt>
                <dd className="mt-1 flex items-center gap-2">
                  {ticket.assignedToName ? (
                    <>
                      <span className="w-7 h-7 rounded-full bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300 flex items-center justify-center text-[11px] font-semibold">{initials(ticket.assignedToName)}</span>
                      <span className="font-medium text-gray-900 dark:text-white">{ticket.assignedToName}</span>
                    </>
                  ) : <span className="text-gray-500 dark:text-dark-400">Wird gerade zugewiesen</span>}
                </dd>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><dt className="text-xs text-gray-500 dark:text-dark-400">Priorität</dt><dd className="mt-0.5 text-gray-900 dark:text-white">{PRIORITY[ticket.priority] || ticket.priority}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-dark-400">Erstellt</dt><dd className="mt-0.5 text-gray-900 dark:text-white" title={dateTime(ticket.createdAt)}>{new Date(ticket.createdAt).toLocaleDateString('de-DE')}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-dark-400">Aktualisiert</dt><dd className="mt-0.5 text-gray-900 dark:text-white">{relative(ticket.updatedAt)}</dd></div>
                {ticket.projectName && <div><dt className="text-xs text-gray-500 dark:text-dark-400">Projekt</dt><dd className="mt-0.5 text-gray-900 dark:text-white truncate">{ticket.projectName}</dd></div>}
              </div>
            </dl>
            {!done && ticket.status !== 'archived' && (
              <button onClick={closeTicket} disabled={actionLoading} className="mt-4 w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-dark-border text-sm text-gray-700 dark:text-dark-500 hover:bg-gray-50 dark:hover:bg-dark-200">
                <XCircle size={15} /> Anliegen erledigt – Ticket schließen
              </button>
            )}
            {ticket.status === 'resolved' && (
              <button onClick={reopenTicket} disabled={actionLoading} className="mt-4 w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-dark-border text-sm text-gray-700 dark:text-dark-500 hover:bg-gray-50 dark:hover:bg-dark-200">
                <RotateCcw size={15} /> Problem besteht noch – wieder öffnen
              </button>
            )}
          </div>

          <div className="bg-white dark:bg-dark-100 rounded-2xl border border-gray-200 dark:border-dark-border p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Anhänge {attachments.length > 0 && <span className="text-gray-400 font-normal">({attachments.length})</span>}</h2>
              {canWrite && (
                <button onClick={() => fileInputRef.current?.click()} disabled={uploading} className="text-xs font-medium text-accent-primary hover:underline">+ Hinzufügen</button>
              )}
            </div>
            {attachments.length === 0 ? (
              <p className="text-sm text-gray-400">Keine Anhänge</p>
            ) : (
              <ul className="space-y-1.5">
                {attachments.map(a => {
                  const Icon = a.mimeType?.startsWith('image/') ? ImageIcon : a.mimeType === 'application/pdf' ? FileText : File;
                  return (
                    <li key={a.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-gray-50 dark:hover:bg-dark-200/50">
                      <Icon size={16} className="shrink-0 text-gray-400" />
                      <a href={getAbsoluteFileUrl(a.fileUrl)} target="_blank" rel="noopener noreferrer" className="flex-1 min-w-0">
                        <span className="block text-sm text-gray-900 dark:text-white truncate">{a.filename}</span>
                        <span className="block text-[11px] text-gray-400">{formatSize(a.fileSize)}</span>
                      </a>
                      <a href={getAbsoluteFileUrl(a.fileUrl)} target="_blank" rel="noopener noreferrer" className="p-1 text-gray-400 hover:text-accent-primary" aria-label="Herunterladen"><Download size={14} /></a>
                      {canWrite && <button onClick={() => removeAttachment(a.id)} className="p-1 text-gray-400 hover:text-red-500" aria-label="Löschen"><Trash2 size={14} /></button>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
