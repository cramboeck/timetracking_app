import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw, ShieldCheck, ShieldAlert, ShieldX, HelpCircle, Cpu, Package, Search, ChevronDown, ChevronUp,
  AlertTriangle, CheckCircle2, Clock, Power, Bug,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { useToast } from '../../contexts/UIContext';
import { assetsApi, type AssetNinjaInfo, type AssetNinjaPatch } from '../../services/api';

/**
 * NinjaOne-Bereich im Geräte-Detail: Update-Stand, Schwachstellen-Zähler,
 * System & Hardware, installierte Software.
 */

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('de-DE') : '—');
const fmtDateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '—';

export function relativeDays(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return 'heute';
  if (days === 1) return 'gestern';
  if (days < 60) return `vor ${days} Tagen`;
  const months = Math.round(days / 30);
  return `vor ${months} Monaten`;
}

const SEVERITY: Record<string, { label: string; rank: number; cls: string }> = {
  critical: { label: 'Kritisch', rank: 1, cls: 'bg-red-500' },
  important: { label: 'Wichtig', rank: 2, cls: 'bg-orange-500' },
  high: { label: 'Hoch', rank: 2, cls: 'bg-orange-500' },
  moderate: { label: 'Mittel', rank: 3, cls: 'bg-amber-400' },
  medium: { label: 'Mittel', rank: 3, cls: 'bg-amber-400' },
  low: { label: 'Niedrig', rank: 4, cls: 'bg-gray-400' },
  optional: { label: 'Optional', rank: 5, cls: 'bg-gray-300' },
};
const severityInfo = (s: string | null) =>
  SEVERITY[(s || '').toLowerCase()] ?? { label: s || 'Ohne Einstufung', rank: 6, cls: 'bg-gray-300 dark:bg-dark-300' };

const CATEGORY: Record<string, string> = {
  security_updates: 'Sicherheitsupdate', critical_updates: 'Kritisches Update', update_rollups: 'Update-Rollup',
  feature_packs: 'Feature-Update', drivers: 'Treiber', driver: 'Treiber', definition_updates: 'Definitionsupdate',
  updates: 'Update', service_packs: 'Service Pack', tools: 'Tool', upgrades: 'Upgrade',
};
const categoryLabel = (c: string | null) => {
  if (!c) return null;
  return CATEGORY[c.toLowerCase().replace(/[\s-]+/g, '_')] ?? c.replace(/_/g, ' ').toLowerCase().replace(/^\w/, m => m.toUpperCase());
};

const PATCH_STATUS: Record<string, string> = {
  manual: 'Freigabe nötig', approved: 'Freigegeben', pending: 'Ausstehend', rejected: 'Abgelehnt',
  failed: 'Fehlgeschlagen', installed: 'Installiert',
};
const patchStatusLabel = (s: string | null) => (s ? PATCH_STATUS[s.toLowerCase()] ?? s : null);

const HEALTH: Record<string, { label: string; cls: string }> = {
  healthy: { label: 'Gesund', cls: 'text-green-600 dark:text-green-400' },
  needs_attention: { label: 'Braucht Aufmerksamkeit', cls: 'text-amber-600 dark:text-amber-400' },
  unhealthy: { label: 'Kritisch', cls: 'text-red-600 dark:text-red-400' },
  unknown: { label: 'Unbekannt', cls: 'text-gray-500 dark:text-dark-400' },
};

export function vulnBreakdown(h: { critical: number | null; high: number | null; medium: number | null; low: number | null }): string {
  return ([[h.critical, 'krit.'], [h.high, 'hoch'], [h.medium, 'mittel'], [h.low, 'niedrig']] as const)
    .filter(([n]) => (n ?? 0) > 0)
    .map(([n, l]) => `${n} ${l}`)
    .join(' · ');
}

type UpdateState = 'never' | 'failed' | 'important' | 'pending' | 'ok';

export function updateState(p: AssetNinjaInfo['patches']): UpdateState {
  if (!p.lastFetched && p.pending.length + p.failed.length + p.installed.length === 0) return 'never';
  if (p.failed.length > 0) return 'failed';
  if (p.pending.some(x => severityInfo(x.severity).rank <= 2)) return 'important';
  if (p.pending.length > 0) return 'pending';
  return 'ok';
}

const Tile = ({ icon, label, value, sub, tone = 'neutral' }: {
  icon: React.ReactNode; label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'neutral';
}) => {
  const toneCls = {
    ok: 'text-green-600 dark:text-green-400',
    warn: 'text-amber-600 dark:text-amber-400',
    bad: 'text-red-600 dark:text-red-400',
    neutral: 'text-gray-900 dark:text-white',
  }[tone];
  return (
    <div className="rounded-xl bg-gray-50 dark:bg-dark-200 p-3 min-w-0">
      <p className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-dark-400">{icon}{label}</p>
      <p className={`mt-1 text-sm font-semibold ${toneCls}`}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-500 dark:text-dark-400 line-clamp-2">{sub}</p>}
    </div>
  );
};

const Info = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-xs text-gray-500 dark:text-dark-400">{label}</dt>
    <dd className="text-sm text-gray-900 dark:text-white mt-0.5 break-words">{value || <span className="text-gray-400 dark:text-dark-400">—</span>}</dd>
  </div>
);

const PAGE = 10;

function PatchList({ patches, mode }: { patches: AssetNinjaPatch[]; mode: 'pending' | 'failed' | 'installed' }) {
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return patches;
    return patches.filter(p => `${p.kbNumber ?? ''} ${p.name} ${p.category ?? ''}`.toLowerCase().includes(q));
  }, [patches, search]);
  const visible = showAll ? filtered : filtered.slice(0, PAGE);

  if (patches.length === 0) {
    const empty = {
      pending: 'Keine ausstehenden Updates.',
      failed: 'Keine fehlgeschlagenen Installationen.',
      installed: 'Keine installierten Updates übermittelt.',
    }[mode];
    return <p className="py-3 text-sm text-gray-500 dark:text-dark-400">{empty}</p>;
  }

  return (
    <div className="space-y-2">
      {patches.length > 8 && (
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={e => { setSearch(e.target.value); setShowAll(false); }}
            placeholder="KB-Nummer oder Name suchen…"
            className="w-full rounded-xl border border-transparent bg-gray-100 dark:bg-dark-200 pl-9 pr-3 py-2 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:outline-none focus:ring-4 focus:ring-accent-primary/15"
          />
        </div>
      )}
      <ul className="divide-y divide-gray-100 dark:divide-dark-border rounded-xl border border-gray-200 dark:border-dark-border">
        {visible.map(p => {
          const sev = severityInfo(p.severity);
          const cat = categoryLabel(p.category);
          const status = mode === 'pending' ? patchStatusLabel(p.status) : null;
          return (
            <li key={p.id} className="flex items-start gap-2.5 px-3 py-2">
              <span className={`mt-1.5 h-2 w-2 flex-shrink-0 rounded-full ${mode === 'installed' ? 'bg-green-500' : mode === 'failed' ? 'bg-red-500' : sev.cls}`} title={sev.label} />
              <div className="min-w-0 flex-1">
                <p className="text-sm text-gray-900 dark:text-white break-words">
                  {p.kbNumber && <span className="font-mono text-xs font-semibold text-gray-600 dark:text-dark-500 mr-1.5">{p.kbNumber}</span>}
                  {p.name}
                </p>
                <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-gray-500 dark:text-dark-400">
                  {mode !== 'installed' && p.severity && <span>{sev.label}</span>}
                  {cat && <span>{cat}</span>}
                  {status && <span>{status}</span>}
                </p>
              </div>
              {p.installedAt && (
                <span className="flex-shrink-0 text-xs text-gray-500 dark:text-dark-400 whitespace-nowrap">{fmtDate(p.installedAt)}</span>
              )}
            </li>
          );
        })}
      </ul>
      {filtered.length === 0 && <p className="text-sm text-gray-500 dark:text-dark-400">Keine Treffer.</p>}
      {filtered.length > PAGE && (
        <button type="button" onClick={() => setShowAll(v => !v)} className="text-xs font-medium text-accent-primary hover:underline">
          {showAll ? 'Weniger anzeigen' : `Alle ${filtered.length} anzeigen`}
        </button>
      )}
    </div>
  );
}

interface AssetNinjaPanelProps {
  assetId: string;
}

export const AssetNinjaPanel = ({ assetId }: AssetNinjaPanelProps) => {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'pending' | 'failed' | 'installed'>('pending');
  const [showSoftware, setShowSoftware] = useState(false);
  const [showHardware, setShowHardware] = useState(false);
  const [swSearch, setSwSearch] = useState('');
  const autoRefreshed = useRef(false);

  const { data: info, isLoading, isError } = useQuery({
    queryKey: ['assets', 'ninja', assetId],
    queryFn: async () => (await assetsApi.getNinja(assetId)).data,
    staleTime: 60_000,
    retry: false,
  });

  const refresh = useMutation({
    mutationFn: async (_silent: boolean) => assetsApi.refreshNinja(assetId),
    onSuccess: (res, silent) => {
      queryClient.setQueryData(['assets', 'ninja', assetId], res.data);
      if (res.refresh.errors.length > 0 && !silent) {
        const parts = [!res.refresh.patches && 'Updates', !res.refresh.software && 'Software', !res.refresh.details && 'Gerätedaten'].filter(Boolean);
        showToast(`NinjaOne: ${parts.join(', ')} konnten nicht abgerufen werden`, 'warning');
      }
    },
    onError: (_e, silent) => { if (!silent) showToast('NinjaOne-Daten konnten nicht aktualisiert werden', 'error'); },
  });

  // Noch nie abgerufen → einmal automatisch holen, damit keine leeren Zähler dastehen
  useEffect(() => {
    if (!info || autoRefreshed.current) return;
    if (!info.patches.lastFetched && !info.software.lastFetched) {
      autoRefreshed.current = true;
      refresh.mutate(true);
    }
  }, [info, refresh]);

  const state = info ? updateState(info.patches) : 'never';
  useEffect(() => {
    if (!info) return;
    if (info.patches.failed.length > 0 && info.patches.pending.length === 0) setTab('failed');
    else if (info.patches.pending.length === 0 && info.patches.failed.length === 0) setTab('installed');
  }, [info?.deviceId, info?.patches.lastFetched]); // eslint-disable-line react-hooks/exhaustive-deps

  const software = useMemo(() => {
    const items = info?.software.items ?? [];
    const q = swSearch.trim().toLowerCase();
    return q ? items.filter(s => `${s.name} ${s.publisher ?? ''}`.toLowerCase().includes(q)) : items;
  }, [info?.software.items, swSearch]);

  if (isLoading) {
    return <div className="rounded-xl border border-gray-200 dark:border-dark-border p-4 text-sm text-gray-500 dark:text-dark-400">NinjaOne-Daten werden geladen…</div>;
  }
  if (isError || !info) {
    return <div className="rounded-xl border border-gray-200 dark:border-dark-border p-4 text-sm text-gray-500 dark:text-dark-400">NinjaOne-Daten sind gerade nicht verfügbar.</div>;
  }

  const { patches, health, system } = info;
  const sevCounts = patches.pending.reduce<Record<string, number>>((acc, p) => {
    const l = severityInfo(p.severity).rank <= 2 ? 'important' : 'other';
    acc[l] = (acc[l] ?? 0) + 1;
    return acc;
  }, {});

  const updateTile = {
    never: { value: 'Noch nicht abgerufen', tone: 'neutral' as const, icon: <HelpCircle size={13} /> },
    failed: { value: `${patches.failed.length} fehlgeschlagen`, tone: 'bad' as const, icon: <ShieldX size={13} /> },
    important: { value: `${sevCounts.important ?? 0} wichtige ausstehend`, tone: 'warn' as const, icon: <ShieldAlert size={13} /> },
    pending: { value: `${patches.pending.length} ausstehend`, tone: 'warn' as const, icon: <ShieldAlert size={13} /> },
    ok: { value: 'Aktuell', tone: 'ok' as const, icon: <ShieldCheck size={13} /> },
  }[state];

  const vulnKnown = [health.critical, health.high, health.medium, health.low].some(v => v !== null);
  const vulnTotal = (health.critical ?? 0) + (health.high ?? 0) + (health.medium ?? 0) + (health.low ?? 0);
  const healthInfo = health.status ? HEALTH[health.status.toLowerCase()] ?? { label: health.status, cls: 'text-gray-900 dark:text-white' } : null;

  const busy = refresh.isPending;

  return (
    <div className="rounded-xl border border-gray-200 dark:border-dark-border p-3 sm:p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-gray-900 dark:text-white">NinjaOne</p>
          <p className="text-xs text-gray-500 dark:text-dark-400">
            {busy ? 'Wird aktualisiert…' : patches.lastFetched ? `Updates abgerufen ${fmtDateTime(patches.lastFetched)}` : 'Updates noch nicht abgerufen'}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => refresh.mutate(false)} disabled={busy}
          icon={<RefreshCw size={14} className={busy ? 'animate-spin' : ''} />}>
          Aktualisieren
        </Button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Tile icon={updateTile.icon} label="Updates" value={updateTile.value} tone={updateTile.tone}
          sub={patches.lastInstalledAt ? `Letztes: ${fmtDate(patches.lastInstalledAt)} (${relativeDays(patches.lastInstalledAt)})` : undefined} />
        <Tile icon={<Bug size={13} />} label="Schwachstellen"
          value={!vulnKnown ? 'Keine Daten' : vulnTotal === 0 ? 'Keine bekannt' : `${vulnTotal} offen`}
          tone={!vulnKnown ? 'neutral' : (health.critical ?? 0) + (health.high ?? 0) > 0 ? 'bad' : vulnTotal > 0 ? 'warn' : 'ok'}
          sub={vulnKnown && vulnTotal > 0 ? vulnBreakdown(health) : undefined} />
        <Tile icon={<CheckCircle2 size={13} />} label="Zustand"
          value={healthInfo ? <span className={healthInfo.cls}>{healthInfo.label}</span> : 'Keine Daten'} />
        <Tile icon={<Power size={13} />} label="Letzter Neustart"
          value={system.lastBoot ? fmtDate(system.lastBoot) : '—'}
          tone={system.needsReboot ? 'warn' : 'neutral'}
          sub={system.needsReboot ? 'Neustart ausstehend' : system.lastBoot ? relativeDays(system.lastBoot) : undefined} />
      </div>

      {vulnKnown && vulnTotal > 0 && (
        <p className="flex items-start gap-1.5 text-xs text-gray-500 dark:text-dark-400">
          <AlertTriangle size={13} className="mt-0.5 flex-shrink-0 text-amber-500" />
          NinjaOne gibt über die Schnittstelle nur die Anzahl der Schwachstellen weiter. Welche CVEs betroffen sind, steht im NinjaOne-Portal unter Schwachstellen.
        </p>
      )}

      <div>
        <div className="flex gap-1 overflow-x-auto scrollbar-hide border-b border-gray-200 dark:border-dark-border" data-no-swipe>
          {([
            ['pending', 'Ausstehend', patches.pending.length],
            ['failed', 'Fehlgeschlagen', patches.failed.length],
            ['installed', 'Installiert', patches.installed.length],
          ] as const).map(([key, label, count]) => (
            <button key={key} type="button" onClick={() => setTab(key)}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${tab === key
                ? 'border-accent-primary text-accent-primary'
                : 'border-transparent text-gray-500 dark:text-dark-400 hover:text-gray-700 dark:hover:text-dark-500'}`}>
              {label}
              <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-xs ${key === 'failed' && count > 0
                ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
                : key === 'pending' && count > 0
                  ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
                  : 'bg-gray-100 text-gray-600 dark:bg-dark-200 dark:text-dark-400'}`}>{count}</span>
            </button>
          ))}
        </div>
        <div className="pt-3">
          {state === 'never' && !busy ? (
            <p className="text-sm text-gray-500 dark:text-dark-400">Noch keine Update-Daten. Mit „Aktualisieren“ holst du den Stand aus NinjaOne.</p>
          ) : (
            <PatchList key={tab} patches={patches[tab]} mode={tab} />
          )}
        </div>
      </div>

      <div className="border-t border-gray-100 dark:border-dark-border pt-3">
        <button type="button" onClick={() => setShowHardware(v => !v)}
          className="flex w-full items-center justify-between text-sm font-medium text-gray-900 dark:text-white">
          <span className="flex items-center gap-1.5"><Cpu size={15} className="text-gray-400" /> System & Hardware</span>
          {showHardware ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
        </button>
        {showHardware && (
          <dl className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
            <Info label="Betriebssystem" value={system.osName} />
            <Info label="Version / Build" value={[system.osRelease, system.osBuild && `Build ${system.osBuild}`].filter(Boolean).join(' · ')} />
            <Info label="Architektur" value={system.osArchitecture} />
            <Info label="Prozessor" value={system.processor && `${system.processor}${system.cores ? ` (${system.cores} Kerne)` : ''}`} />
            <Info label="Arbeitsspeicher" value={system.memoryGb && `${system.memoryGb} GB`} />
            <Info label="Hersteller / Modell" value={[system.manufacturer, system.model].filter(Boolean).join(' ')} />
            <Info label="Angemeldeter Nutzer" value={system.lastLoggedInUser} />
            <Info label="Domäne" value={system.domain} />
            <Info label="IP intern / öffentlich" value={[system.privateIp, system.publicIp].filter(Boolean).join(' · ') && (
              <span className="font-mono text-xs">{[system.privateIp, system.publicIp].filter(Boolean).join(' · ')}</span>
            )} />
            {system.volumes.length > 0 && (
              <div className="col-span-2 sm:col-span-3">
                <dt className="text-xs text-gray-500 dark:text-dark-400 mb-1">Laufwerke</dt>
                <dd className="space-y-1.5">
                  {system.volumes.map(v => {
                    const used = v.capacityGb && v.freeGb !== null ? Math.max(0, Math.min(100, Math.round(((v.capacityGb - v.freeGb) / v.capacityGb) * 100))) : null;
                    return (
                      <div key={v.name} className="text-xs">
                        <div className="flex justify-between gap-2 text-gray-700 dark:text-dark-500">
                          <span className="truncate">{v.name}</span>
                          <span className="whitespace-nowrap">{v.freeGb !== null ? `${v.freeGb} GB frei von ${v.capacityGb} GB` : `${v.capacityGb} GB`}</span>
                        </div>
                        {used !== null && (
                          <div className="mt-1 h-1.5 rounded-full bg-gray-100 dark:bg-dark-200">
                            <div className={`h-1.5 rounded-full ${used >= 90 ? 'bg-red-500' : used >= 75 ? 'bg-amber-500' : 'bg-accent-primary'}`} style={{ width: `${used}%` }} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </dd>
              </div>
            )}
            {system.syncedAt && (
              <p className="col-span-2 sm:col-span-3 flex items-center gap-1 text-xs text-gray-400 dark:text-dark-400">
                <Clock size={12} /> Gerätedaten vom {fmtDateTime(system.syncedAt)}
              </p>
            )}
          </dl>
        )}
      </div>

      <div className="border-t border-gray-100 dark:border-dark-border pt-3">
        <button type="button" onClick={() => setShowSoftware(v => !v)}
          className="flex w-full items-center justify-between text-sm font-medium text-gray-900 dark:text-white">
          <span className="flex items-center gap-1.5"><Package size={15} className="text-gray-400" /> Installierte Software
            <span className="text-xs font-normal text-gray-500 dark:text-dark-400">({info.software.items.length})</span>
          </span>
          {showSoftware ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
        </button>
        {showSoftware && (
          <div className="mt-3 space-y-2">
            {info.software.items.length > 8 && (
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input type="search" value={swSearch} onChange={e => setSwSearch(e.target.value)} placeholder="Software suchen…"
                  className="w-full rounded-xl border border-transparent bg-gray-100 dark:bg-dark-200 pl-9 pr-3 py-2 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:outline-none focus:ring-4 focus:ring-accent-primary/15" />
              </div>
            )}
            {info.software.items.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-dark-400">Keine Software übermittelt.</p>
            ) : (
              <ul className="max-h-72 overflow-y-auto divide-y divide-gray-100 dark:divide-dark-border rounded-xl border border-gray-200 dark:border-dark-border">
                {software.map(s => (
                  <li key={s.id} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
                    <div className="min-w-0">
                      <p className="text-sm text-gray-900 dark:text-white truncate">{s.name}</p>
                      {s.publisher && <p className="text-xs text-gray-500 dark:text-dark-400 truncate">{s.publisher}</p>}
                    </div>
                    {s.version && <span className="flex-shrink-0 font-mono text-xs text-gray-500 dark:text-dark-400">{s.version}</span>}
                  </li>
                ))}
                {software.length === 0 && <li className="px-3 py-2 text-sm text-gray-500 dark:text-dark-400">Keine Treffer.</li>}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
