/** Kurze relative Zeitangabe auf Deutsch: „gerade eben“, „vor 5 Min.“, „vor 3 Std.“, „gestern“, „vor 4 T.“, sonst Datum. */
export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = Math.round((now.getTime() - d.getTime()) / 1000);
  if (Number.isNaN(diff)) return '—';
  if (diff < 0) return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
  if (diff < 60) return 'gerade eben';
  if (diff < 3600) return `vor ${Math.floor(diff / 60)} Min.`;
  if (diff < 86400) return `vor ${Math.floor(diff / 3600)} Std.`;
  const days = Math.floor(diff / 86400);
  if (days === 1) return 'gestern';
  if (days < 7) return `vor ${days} T.`;
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: days > 300 ? '2-digit' : undefined });
}

/** Restzeit bis zu einem Termin, kompakt („2 Std.“, „35 Min.“, „3 T.“) oder „überfällig“. */
export function remainingTime(iso: string | null | undefined, now: Date = new Date()): { label: string; overdue: boolean; minutes: number } | null {
  if (!iso) return null;
  const mins = Math.round((new Date(iso).getTime() - now.getTime()) / 60000);
  if (Number.isNaN(mins)) return null;
  if (mins < 0) {
    const m = -mins;
    const label = m < 60 ? `${m} Min.` : m < 1440 ? `${Math.floor(m / 60)} Std.` : `${Math.floor(m / 1440)} T.`;
    return { label: `überfällig ${label}`, overdue: true, minutes: mins };
  }
  const label = mins < 60 ? `${mins} Min.` : mins < 1440 ? `${Math.floor(mins / 60)} Std.` : `${Math.floor(mins / 1440)} T.`;
  return { label, overdue: false, minutes: mins };
}
