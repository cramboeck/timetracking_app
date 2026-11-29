/**
 * Gemeinsame Bausteine der Portal-Tickets (Liste + Detail): Status-Pillen,
 * Fortschrittsleiste (gleiche Logik wie in den Kunden-Mails) und Zeitangaben.
 */
export const PORTAL_STATUS: Record<string, { label: string; className: string }> = {
  open: { label: 'Eingegangen', className: 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
  in_progress: { label: 'In Bearbeitung', className: 'bg-orange-50 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300' },
  waiting: { label: 'Wartet auf Ihre Rückmeldung', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  resolved: { label: 'Gelöst', className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  closed: { label: 'Abgeschlossen', className: 'bg-gray-100 text-gray-600 dark:bg-dark-200 dark:text-dark-400' },
  archived: { label: 'Archiviert', className: 'bg-gray-100 text-gray-500 dark:bg-dark-200 dark:text-dark-400' },
};

export function statusLabel(status: string | null | undefined): string {
  return (status && PORTAL_STATUS[status]?.label) || status || '';
}

export function StatusPill({ status }: { status: string }) {
  const s = PORTAL_STATUS[status] || PORTAL_STATUS.open;
  return <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${s.className}`}>{s.label}</span>;
}

export const isDone = (status: string) => ['resolved', 'closed', 'archived'].includes(status);

/** Drei Schritte wie in den Mails: Eingegangen → In Bearbeitung/Wartet auf Sie → Gelöst/Abgeschlossen */
export function ProgressSteps({ status }: { status: string }) {
  const stage = isDone(status) ? 2 : status === 'open' ? 0 : 1;
  const done = stage === 2;
  const labels = ['Eingegangen', status === 'waiting' ? 'Wartet auf Sie' : 'In Bearbeitung', status === 'closed' ? 'Abgeschlossen' : 'Gelöst'];
  return (
    <ol className="grid grid-cols-3 gap-2" aria-label="Bearbeitungsstand">
      {labels.map((label, i) => {
        const reached = i <= stage;
        const current = i === stage;
        return (
          <li key={label} aria-current={current ? 'step' : undefined}>
            <div className={`h-1.5 rounded-full ${reached ? (done ? 'bg-emerald-500' : 'bg-accent-primary') : 'bg-gray-200 dark:bg-dark-200'}`} />
            <p className={`mt-1.5 text-xs truncate ${current ? 'font-semibold text-gray-900 dark:text-white' : reached ? 'text-gray-600 dark:text-dark-500' : 'text-gray-400 dark:text-dark-400'}`}>
              {i + 1}. {label}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

export function relative(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'gerade eben';
  if (mins < 60) return `vor ${mins} Min.`;
  const h = Math.round(mins / 60);
  if (h < 24) return `vor ${h} Std.`;
  const days = Math.round(h / 24);
  if (days === 1) return 'gestern';
  if (days < 7) return `vor ${days} Tagen`;
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function initials(name: string | null | undefined): string {
  return (name || '?').trim().split(/\s+/).map(p => p[0] || '').slice(0, 2).join('').toUpperCase() || '?';
}

/** Bewertungsstufen — dieselben wie auf der öffentlichen Feedback-Seite und in der Mail */
export const RATING_OPTIONS: Array<{ value: number; emoji: string; label: string }> = [
  { value: 1, emoji: '😞', label: 'Schlecht' },
  { value: 2, emoji: '🙁', label: 'Mäßig' },
  { value: 3, emoji: '😐', label: 'Okay' },
  { value: 4, emoji: '🙂', label: 'Gut' },
  { value: 5, emoji: '😄', label: 'Sehr gut' },
];
