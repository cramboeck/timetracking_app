import { Building2, UserCircle2, Timer, Activity, Monitor, CalendarClock, Mail, Globe, Smartphone, Pencil, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { Ticket } from './types';
import { relativeTime, remainingTime } from '../../utils/relativeTime';

/**
 * Eckdaten-Leiste im Ticket-Kopf: das Wichtigste auf einen Blick, ohne in die
 * Seitenleiste zu schauen (Kunde, Bearbeiter, SLA, Quelle, Gerät, Alter).
 */
const SOURCE: Record<string, { label: string; icon: typeof Mail }> = {
  email: { label: 'E-Mail', icon: Mail },
  portal: { label: 'Kundenportal', icon: Smartphone },
  ninja_alert: { label: 'NinjaOne', icon: Activity },
  ninja_webhook: { label: 'NinjaOne', icon: Activity },
  manual: { label: 'Manuell', icon: Pencil },
};

function Fact({ icon: Icon, label, children, tone }: { icon: typeof Mail; label: string; children: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wide text-gray-400 dark:text-dark-400 mb-0.5">{label}</div>
      <div className={`flex items-center gap-1.5 text-sm font-medium truncate ${tone || 'text-gray-800 dark:text-dark-500'}`}>
        <Icon size={14} className="shrink-0 opacity-70" />
        <span className="truncate">{children}</span>
      </div>
    </div>
  );
}

export function TicketFacts({ ticket }: { ticket: Ticket }) {
  const closed = ['resolved', 'closed', 'archived'].includes(ticket.status);
  let sla: { text: string; tone: string } | null = null;
  if (!closed) {
    if (ticket.slaResolutionBreached || ticket.slaResponseBreached || ticket.slaFirstResponseBreached) {
      sla = { text: 'verletzt', tone: 'text-red-600 dark:text-red-400' };
    } else {
      const due = !ticket.firstResponseAt
        ? (ticket.slaResponseDue || ticket.firstResponseDueAt || ticket.slaResolutionDue || ticket.resolutionDueAt)
        : (ticket.slaResolutionDue || ticket.resolutionDueAt);
      const r = remainingTime(due ?? null);
      if (r) {
        sla = {
          text: r.overdue ? r.label : `noch ${r.label}`,
          tone: r.overdue ? 'text-red-600 dark:text-red-400' : r.minutes < 240 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-800 dark:text-dark-500',
        };
      }
    }
  }
  const src = SOURCE[ticket.source || 'manual'] || SOURCE.manual;
  const rating = ticket.satisfactionRating ?? null;
  const rated = rating != null && rating > 0;

  return (
    <div className={`mt-3 grid grid-cols-2 sm:grid-cols-3 ${rated ? 'lg:grid-cols-7' : 'lg:grid-cols-6'} gap-x-5 gap-y-3 rounded-xl border border-gray-200 dark:border-dark-border bg-gray-50/70 dark:bg-dark-100 px-4 py-3`}>
      <Fact icon={Building2} label="Kunde">{ticket.customerId ? (ticket.customerName || 'Kunde') : 'Intern'}</Fact>
      <Fact icon={UserCircle2} label="Bearbeiter" tone={ticket.assigneeName ? undefined : 'text-gray-400 dark:text-dark-400'}>
        {ticket.assigneeName || 'Nicht zugewiesen'}
      </Fact>
      <Fact icon={Timer} label="SLA" tone={sla?.tone || 'text-gray-400 dark:text-dark-400'}>{sla?.text || (closed ? 'erledigt' : 'keine Frist')}</Fact>
      <Fact icon={src.icon} label="Quelle">
        {src.label}{(ticket.alertCount ?? 1) > 1 ? ` · ${ticket.alertCount}× aufgetreten` : ''}
      </Fact>
      {ticket.deviceName
        ? <Fact icon={Monitor} label="Gerät">{ticket.deviceName}</Fact>
        : <Fact icon={Globe} label="Bereich">{ticket.category || '—'}</Fact>}
      {rated && (
        <Fact icon={Star} label="Bewertung" tone={rating! >= 4 ? 'text-emerald-600 dark:text-emerald-400' : rating! <= 2 ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}>
          <span title={ticket.satisfactionFeedback || undefined}>{'★'.repeat(rating!)}{'☆'.repeat(5 - rating!)}</span>
        </Fact>
      )}
      <Fact icon={CalendarClock} label="Erstellt">
        <span title={new Date(ticket.createdAt).toLocaleString('de-DE')}>{relativeTime(ticket.createdAt)}</span>
      </Fact>
    </div>
  );
}

export default TicketFacts;
