import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Layers, XCircle, Loader2 } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './ui';
import { ticketsApi } from '../services/api';
import { useToast, useConfirm } from '../contexts/UIContext';

/**
 * Monitoring-Ticket-Flut aufräumen (nur Admins). Löscht nichts:
 * Duplikate werden mit dem ältesten Ticket zusammengeführt (geschlossen + verknüpft),
 * oder alle offenen Alarme bestimmter Schweregrade gesammelt geschlossen.
 * Tickets mit Bearbeiter oder Kommentar bleiben standardmäßig unangetastet.
 */
interface Props {
  isOpen: boolean;
  onClose: () => void;
}

const SEVERITY_LABEL: Record<string, string> = {
  CRITICAL: 'Kritisch', MAJOR: 'Hoch', MODERATE: 'Mittel', MINOR: 'Gering', INFO: 'Info', NONE: 'Ohne', UNBEKANNT: 'Unbekannt',
};
const SEVERITY_ORDER = ['INFO', 'NONE', 'MINOR', 'MODERATE', 'MAJOR', 'CRITICAL', 'UNBEKANNT'];

export function MonitoringCleanupDialog({ isOpen, onClose }: Props) {
  const queryClient = useQueryClient();
  const showToast = useToast();
  const confirm = useConfirm();
  const [severities, setSeverities] = useState<Set<string>>(new Set(['INFO']));
  const [includeWorked, setIncludeWorked] = useState(false);

  const preview = useQuery({
    queryKey: ['tickets', 'monitoring-cleanup-preview'],
    queryFn: async () => (await ticketsApi.getMonitoringCleanupPreview()).data,
    enabled: isOpen,
    staleTime: 0,
  });

  const run = useMutation({
    mutationFn: ticketsApi.runMonitoringCleanup,
    onSuccess: (res) => {
      const d = res.data;
      showToast(
        `${d.closed} Ticket${d.closed === 1 ? '' : 's'} geschlossen${d.skippedWorked ? ` · ${d.skippedWorked} in Bearbeitung übersprungen` : ''}`,
        'success'
      );
      queryClient.invalidateQueries({ queryKey: ['tickets'] });
    },
    onError: () => showToast('Bereinigung fehlgeschlagen', 'error'),
  });

  const data = preview.data;
  const sevEntries = data
    ? Object.entries(data.bySeverity).sort((a, b) => SEVERITY_ORDER.indexOf(a[0]) - SEVERITY_ORDER.indexOf(b[0]))
    : [];
  const severityTotal = sevEntries.filter(([k]) => severities.has(k)).reduce((s, [, n]) => s + n, 0);

  const mergeDuplicates = async () => {
    if (!data) return;
    const ok = await confirm({
      title: 'Duplikate zusammenführen',
      message: `${data.duplicateCount} doppelte Alarm-Tickets werden geschlossen und mit dem jeweils ältesten Ticket desselben Geräts verknüpft. Dort zählt ein Zähler die Wiederholungen. Es wird nichts gelöscht.`,
      confirmText: 'Zusammenführen',
      variant: 'warning',
    });
    if (ok) run.mutate({ mode: 'merge_duplicates', includeWorked });
  };

  const closeBySeverity = async () => {
    if (severityTotal === 0) return;
    const labels = [...severities].map(s => SEVERITY_LABEL[s] || s).join(', ');
    const ok = await confirm({
      title: 'Alarme schließen',
      message: `${severityTotal} offene Monitoring-Tickets mit Schweregrad ${labels} werden als „hat sich erledigt“ geschlossen. Es wird nichts gelöscht.`,
      confirmText: 'Schließen',
      variant: 'warning',
    });
    if (ok) run.mutate({ mode: 'close_severity', severities: [...severities], includeWorked });
  };

  const toggleSeverity = (s: string) =>
    setSeverities(prev => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Monitoring-Tickets aufräumen" maxWidth="3xl">
      <div className="space-y-5 text-left">
        {preview.isLoading || !data ? (
          <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-dark-400 py-8 justify-center">
            <Loader2 size={16} className="animate-spin" /> Analysiere offene Alarme…
          </div>
        ) : data.totalOpen === 0 ? (
          <p className="text-sm text-gray-600 dark:text-dark-500 py-6 text-center">Keine offenen Monitoring-Tickets. Alles aufgeräumt.</p>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-3">
              {[
                ['Offene Alarme', data.totalOpen],
                ['Verschiedene Meldungen', data.groupCount],
                ['Davon Duplikate', data.duplicateCount],
              ].map(([label, n]) => (
                <div key={label as string} className="rounded-xl border border-gray-200 dark:border-dark-border px-3 py-2.5">
                  <div className="text-xl font-semibold tabular-nums text-gray-900 dark:text-white">{n}</div>
                  <div className="text-xs text-gray-500 dark:text-dark-400">{label}</div>
                </div>
              ))}
            </div>

            {/* Schritt 1: Duplikate */}
            <section className="rounded-xl border border-gray-200 dark:border-dark-border p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex-1">
                  <h3 className="font-medium text-gray-900 dark:text-white flex items-center gap-2"><Layers size={16} /> Duplikate zusammenführen</h3>
                  <p className="text-sm text-gray-500 dark:text-dark-400 mt-0.5">Gleiche Meldung auf demselben Gerät → ein Ticket mit Zähler.</p>
                </div>
                <Button variant="primary" size="sm" onClick={mergeDuplicates} disabled={run.isPending || data.duplicateCount === 0}>
                  {data.duplicateCount} zusammenführen
                </Button>
              </div>
              {data.groups.some(g => g.count > 1) && (
                <div className="max-h-56 overflow-y-auto rounded-lg border border-gray-100 dark:border-dark-border divide-y divide-gray-100 dark:divide-dark-border">
                  {data.groups.filter(g => g.count > 1).map(g => (
                    <div key={g.key} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <span className="w-10 text-right font-semibold tabular-nums text-gray-900 dark:text-white">{g.count}×</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-gray-800 dark:text-dark-500">{g.label}</div>
                        <div className="truncate text-xs text-gray-500 dark:text-dark-400">
                          {[g.deviceName, g.customerName].filter(Boolean).join(' · ') || '—'}
                        </div>
                      </div>
                      {g.severity && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-dark-200 text-gray-600 dark:text-dark-400">{SEVERITY_LABEL[g.severity] || g.severity}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Schritt 2: Schweregrad */}
            <section className="rounded-xl border border-gray-200 dark:border-dark-border p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex-1">
                  <h3 className="font-medium text-gray-900 dark:text-white flex items-center gap-2"><XCircle size={16} /> Nach Schweregrad schließen</h3>
                  <p className="text-sm text-gray-500 dark:text-dark-400 mt-0.5">Z. B. alle reinen Info-Meldungen, die keine Arbeit erfordern.</p>
                </div>
                <Button variant="secondary" size="sm" onClick={closeBySeverity} disabled={run.isPending || severityTotal === 0}>
                  {severityTotal} schließen
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {sevEntries.map(([sev, n]) => (
                  <button
                    key={sev}
                    type="button"
                    onClick={() => toggleSeverity(sev)}
                    aria-pressed={severities.has(sev)}
                    className={`px-3 py-1.5 rounded-full text-sm border transition-colors ${severities.has(sev)
                      ? 'bg-accent-primary text-white border-accent-primary'
                      : 'border-gray-200 dark:border-dark-border text-gray-700 dark:text-dark-500 hover:border-accent-primary'}`}
                  >
                    {SEVERITY_LABEL[sev] || sev} <span className="tabular-nums opacity-80">{n}</span>
                  </button>
                ))}
              </div>
            </section>

            <label className="flex items-start gap-2 text-sm text-gray-600 dark:text-dark-500">
              <input type="checkbox" className="mt-0.5 rounded border-gray-300" checked={includeWorked} onChange={e => setIncludeWorked(e.target.checked)} />
              Auch Tickets einbeziehen, die schon einen Bearbeiter oder Kommentare haben
            </label>

            <p className="text-xs text-gray-500 dark:text-dark-400">
              Neue Alarme werden ab jetzt automatisch zusammengeführt: Tritt dieselbe Meldung auf demselben Gerät erneut auf,
              zählt das offene Ticket hoch, statt ein neues anzulegen.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}

export default MonitoringCleanupDialog;
