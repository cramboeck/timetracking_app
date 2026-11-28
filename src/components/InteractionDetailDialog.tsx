import { useState, type ReactNode } from 'react';
import { Copy, Edit2, Mail, RefreshCw, Reply, Trash2, AlertTriangle, Clock } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './ui';
import { interactionsApi, Interaction } from '../services/api';
import { useToast } from '../contexts/UIContext';

/**
 * Detailansicht einer Kunden-Interaktion (v.a. gespeicherte E-Mails):
 * vollständiger Text mit Absätzen und klickbaren Links, Absender/Empfänger,
 * Antworten per Mailprogramm, Kopieren, Bearbeiten, Löschen. Alte, ohne
 * Absätze gespeicherte Mails lassen sich aus dem Postfach neu laden.
 */
interface Props {
  interaction: Interaction | null;
  onClose: () => void;
  onEdit?: (interaction: Interaction) => void;
  onDelete?: (interaction: Interaction) => void;
  onUpdated?: (interaction: Interaction) => void;
}

const TYPE_LABELS: Record<string, string> = {
  call: 'Anruf', email: 'E-Mail', meeting: 'Meeting', note: 'Notiz', demo: 'Demo',
  support: 'Support', followup: 'Follow-up', visit: 'Besuch', video_call: 'Videocall', chat: 'Chat',
};

const URL_RE = /(https?:\/\/[^\s<>()"]+[^\s<>()".,;:!?])/g;

/** Text mit klickbaren Links (React escaped den Rest). */
function renderWithLinks(text: string): ReactNode[] {
  return text.split(URL_RE).map((part, i) =>
    i % 2 === 1 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-accent-primary underline break-all">
        {part}
      </a>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}

/** Frühere Speicherung zog Mails zu einem Block ohne Zeilenumbrüche zusammen. */
export function looksFlattened(i: Interaction): boolean {
  return i.type === 'email' && !!i.external_id && !!i.content && i.content.length > 300 && !i.content.includes('\n');
}

function replyAddress(i: Interaction): string | null {
  if (i.direction === 'outbound') return i.email_to?.split(',')[0]?.trim() || i.contact_email || null;
  return i.email_from || i.contact_email || null;
}

export function InteractionDetailDialog({ interaction, onClose, onEdit, onDelete, onUpdated }: Props) {
  const showToast = useToast();
  const [reloading, setReloading] = useState(false);
  if (!interaction) return null;

  const i = interaction;
  const text = i.content || i.summary || '';
  const reply = i.type === 'email' ? replyAddress(i) : null;
  const contactName = [i.contact_first_name, i.contact_last_name].filter(Boolean).join(' ');
  const when = new Date(i.occurred_at).toLocaleString('de-DE', {
    weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  const handleReply = () => {
    if (!reply) return;
    const subject = i.subject && !/^(aw|re|wg|fw):/i.test(i.subject) ? `AW: ${i.subject}` : (i.subject || '');
    window.location.href = `mailto:${encodeURIComponent(reply)}?subject=${encodeURIComponent(subject)}`;
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Text kopiert', 'success');
    } catch {
      showToast('Kopieren nicht möglich', 'error');
    }
  };

  const handleReload = async () => {
    setReloading(true);
    try {
      await interactionsApi.reloadEmail(i.id);
      const fresh = await interactionsApi.getById(i.id);
      onUpdated?.(fresh);
      showToast('Mailtext aus dem Postfach neu geladen', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Neu laden fehlgeschlagen', 'error');
    } finally {
      setReloading(false);
    }
  };

  const metaRow = (label: string, value: ReactNode) => (
    <div className="flex gap-3 min-w-0">
      <dt className="w-24 flex-shrink-0 text-gray-500 dark:text-dark-400">{label}</dt>
      <dd className="min-w-0 flex-1 text-gray-900 dark:text-white [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );

  const footer = (
    <div className="flex flex-wrap items-center gap-2">
      {onDelete && (
        <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => onDelete(i)} className="text-red-600 dark:text-red-400">
          Löschen
        </Button>
      )}
      <div className="flex-1" />
      <Button variant="secondary" size="sm" icon={<Copy size={14} />} onClick={handleCopy}>Kopieren</Button>
      {onEdit && (
        <Button variant="secondary" size="sm" icon={<Edit2 size={14} />} onClick={() => onEdit(i)}>Bearbeiten</Button>
      )}
      {reply && (
        <Button variant="primary" size="sm" icon={<Reply size={14} />} onClick={handleReply}>Antworten</Button>
      )}
    </div>
  );

  return (
    <Modal isOpen onClose={onClose} title={i.subject || TYPE_LABELS[i.type] || 'Interaktion'} maxWidth="3xl" footer={footer}>
      <div className="space-y-4 text-left">
        <dl className="grid gap-1.5 text-sm">
          {metaRow('Art', (
            <span className="inline-flex items-center gap-1.5">
              {i.type === 'email' && <Mail size={14} className="text-gray-400" />}
              {TYPE_LABELS[i.type] || i.type}
              {i.direction && <span className="text-gray-500 dark:text-dark-400">· {i.direction === 'inbound' ? 'eingehend' : 'ausgehend'}</span>}
            </span>
          ))}
          {metaRow('Datum', when)}
          {i.email_from && metaRow('Von', i.email_from_name ? `${i.email_from_name} <${i.email_from}>` : i.email_from)}
          {i.email_to && metaRow('An', i.email_to)}
          {contactName && metaRow('Kontakt', contactName)}
          {i.duration_minutes ? metaRow('Dauer', `${i.duration_minutes} min`) : null}
          {i.user_name && metaRow('Erfasst von', i.user_name)}
        </dl>

        {i.follow_up_required && !i.follow_up_completed && (
          <div className="flex items-center gap-2 text-sm px-3 py-2 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 text-yellow-800 dark:text-yellow-200">
            <Clock size={14} />
            Wiedervorlage {i.follow_up_date ? `am ${new Date(i.follow_up_date).toLocaleDateString('de-DE')}` : 'offen'}
            {i.follow_up_notes ? ` – ${i.follow_up_notes}` : ''}
          </div>
        )}

        {looksFlattened(i) && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 text-sm px-3 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-200">
            <span className="flex items-start gap-2 flex-1">
              <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" />
              Diese Mail wurde früher ohne Absätze gespeichert.
            </span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} className={reloading ? 'animate-spin' : ''} />}
              onClick={handleReload} disabled={reloading}>
              {reloading ? 'Lädt…' : 'Aus dem Postfach neu laden'}
            </Button>
          </div>
        )}

        {text ? (
          <div className="rounded-xl border border-gray-200 dark:border-dark-border bg-gray-50 dark:bg-dark-50 p-4 text-sm leading-relaxed text-gray-800 dark:text-dark-500 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {renderWithLinks(text)}
          </div>
        ) : (
          <p className="text-sm text-gray-500 dark:text-dark-400">Kein Text hinterlegt.</p>
        )}
      </div>
    </Modal>
  );
}

export default InteractionDetailDialog;
