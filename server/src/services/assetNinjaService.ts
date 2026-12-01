import { query } from '../config/database';
import * as ninjaService from './ninjarmmService';
import { extractSystemInfo, obj, parseDeviceData, str, iso, type Json, type AssetNinjaInfo, type AssetNinjaPatch } from '../utils/ninjaData';
export type { AssetNinjaInfo, AssetNinjaPatch } from '../utils/ninjaData';

/**
 * NinjaOne-Daten für das Geräte-Detail (Assets).
 *
 * Gelesen wird über die Organisation des Assets (nicht über den Nutzer, der
 * NinjaOne eingerichtet hat) — so sehen alle Mitglieder denselben Stand.
 * Aktualisiert wird mit der NinjaOne-Verbindung des Nutzers, dem das Gerät
 * gehört (ninjarmm_devices.user_id).
 *
 * Schwachstellen: Die NinjaOne Public API liefert pro Gerät NUR Zähler
 * (/queries/device-health). CVE-Details gibt es dort nicht (siehe CLAUDE.md).
 */

interface DeviceRow {
  id: string;
  user_id: string;
  os_name: string | null;
  manufacturer: string | null;
  model: string | null;
  last_logged_in_user: string | null;
  public_ip: string | null;
  private_ip: string | null;
  device_data: unknown;
  synced_at: Date | null;
  critical_vuln_count: number | null;
  high_vuln_count: number | null;
  medium_vuln_count: number | null;
  low_vuln_count: number | null;
  health_status: string | null;
  health_synced_at: Date | null;
}

async function loadDevice(organizationId: string, assetId: string): Promise<DeviceRow | null> {
  const r = await query(
    `SELECT d.id, d.user_id, d.os_name, d.manufacturer, d.model, d.last_logged_in_user,
            d.public_ip, d.private_ip, d.device_data, d.synced_at,
            d.critical_vuln_count, d.high_vuln_count, d.medium_vuln_count, d.low_vuln_count,
            d.health_status, d.health_synced_at
       FROM assets a
       JOIN ninjarmm_devices d ON d.id = a.ninja_device_ref
      WHERE a.id = $1 AND a.organization_id = $2 AND a.deleted_at IS NULL`,
    [assetId, organizationId]
  );
  return (r.rows[0] as DeviceRow | undefined) ?? null;
}

const SEVERITY_ORDER: Record<string, number> = { critical: 1, important: 2, high: 2, moderate: 3, medium: 3, low: 4, optional: 5 };
const severityRank = (s: string | null) => SEVERITY_ORDER[(s || '').toLowerCase()] ?? 6;

export async function getAssetNinjaInfo(organizationId: string, assetId: string): Promise<AssetNinjaInfo | null> {
  const d = await loadDevice(organizationId, assetId);
  if (!d) return null;

  const data = parseDeviceData(d.device_data);
  const sys = extractSystemInfo(data);

  const patchRows = await query(
    `SELECT id, patch_type, kb_number, name, severity, category, status, install_date, created_at
       FROM ninjarmm_device_os_patches WHERE device_id = $1`,
    [d.id]
  );
  const patches: AssetNinjaInfo['patches'] = { pending: [], failed: [], installed: [], lastFetched: null, lastInstalledAt: null };
  for (const row of patchRows.rows) {
    const created = iso(row.created_at);
    if (created && (!patches.lastFetched || created > patches.lastFetched)) patches.lastFetched = created;
    const state = (['pending', 'failed', 'rejected', 'installed'].includes(row.patch_type) ? row.patch_type : 'pending') as AssetNinjaPatch['state'];
    const p: AssetNinjaPatch = {
      id: row.id,
      kbNumber: row.kb_number,
      name: row.name,
      severity: row.severity,
      category: row.category,
      status: row.status,
      state,
      installedAt: iso(row.install_date),
    };
    if (state === 'installed') {
      patches.installed.push(p);
      if (p.installedAt && (!patches.lastInstalledAt || p.installedAt > patches.lastInstalledAt)) patches.lastInstalledAt = p.installedAt;
    } else if (state === 'failed') {
      patches.failed.push(p);
    } else {
      patches.pending.push(p);
    }
  }
  patches.pending.sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || a.name.localeCompare(b.name));
  patches.failed.sort((a, b) => (b.installedAt || '').localeCompare(a.installedAt || '') || a.name.localeCompare(b.name));
  patches.installed.sort((a, b) => (b.installedAt || '').localeCompare(a.installedAt || '') || a.name.localeCompare(b.name));

  const sw = await query(
    `SELECT id, name, publisher, version, install_date, created_at
       FROM ninjarmm_device_software WHERE device_id = $1 ORDER BY lower(name)`,
    [d.id]
  );
  let swFetched: string | null = null;
  for (const row of sw.rows) {
    const c = iso(row.created_at);
    if (c && (!swFetched || c > swFetched)) swFetched = c;
  }

  return {
    deviceId: d.id,
    system: {
      ...sys,
      osName: sys.osName ?? d.os_name,
      manufacturer: sys.manufacturer ?? d.manufacturer,
      model: sys.model ?? d.model,
      lastLoggedInUser: d.last_logged_in_user ?? str(data.lastLoggedInUser),
      publicIp: d.public_ip ?? str(data.publicIP),
      privateIp: d.private_ip ?? sys.privateIp,
      syncedAt: iso(d.synced_at),
    },
    health: {
      status: d.health_status,
      critical: d.critical_vuln_count,
      high: d.high_vuln_count,
      medium: d.medium_vuln_count,
      low: d.low_vuln_count,
      syncedAt: iso(d.health_synced_at),
    },
    patches,
    software: {
      items: sw.rows.map(r => ({ id: r.id, name: r.name, publisher: r.publisher, version: r.version, installDate: r.install_date })),
      lastFetched: swFetched,
    },
  };
}

export interface AssetNinjaRefreshResult {
  patches: boolean;
  software: boolean;
  details: boolean;
  errors: string[];
}

/**
 * Holt Updates, Software und Hardware frisch aus NinjaOne. Jeder Teil ist
 * best effort — ein fehlender Teil verhindert die anderen nicht.
 */
export async function refreshAssetNinja(organizationId: string, assetId: string): Promise<AssetNinjaRefreshResult | null> {
  const d = await loadDevice(organizationId, assetId);
  if (!d) return null;
  const owner = d.user_id;
  const result: AssetNinjaRefreshResult = { patches: false, software: false, details: false, errors: [] };

  const [patchRes, swRes, detailRes] = await Promise.allSettled([
    ninjaService.fetchAndStoreDeviceOSPatches(owner, d.id),
    ninjaService.fetchAndStoreDeviceSoftware(owner, d.id),
    (async () => {
      const idRow = await query('SELECT ninja_id, ninja_device_id FROM ninjarmm_devices WHERE id = $1', [d.id]);
      const ninjaId = Number(idRow.rows[0]?.ninja_id ?? idRow.rows[0]?.ninja_device_id);
      if (!Number.isFinite(ninjaId)) throw new Error('Keine NinjaOne-Geräte-ID');
      const fresh = await ninjaService.getDeviceWithDetails(owner, ninjaId);
      if (!fresh) throw new Error('Gerät nicht in NinjaOne gefunden');
      const existing = parseDeviceData(d.device_data);
      const freshObj = obj(fresh);
      const merged: Json = { ...existing, ...freshObj };
      for (const key of ['os', 'system', 'processor', 'memory', 'volumes', 'nics']) {
        if (freshObj[key] == null || (Array.isArray(freshObj[key]) && (freshObj[key] as unknown[]).length === 0)) {
          if (existing[key] != null) merged[key] = existing[key];
        }
      }
      await query(
        `UPDATE ninjarmm_devices
            SET device_data = $1,
                last_logged_in_user = COALESCE($2, last_logged_in_user),
                public_ip = COALESCE($3, public_ip),
                synced_at = NOW()
          WHERE id = $4`,
        [JSON.stringify(merged), str(freshObj.lastLoggedInUser), str(freshObj.publicIP), d.id]
      );
    })(),
  ]);

  if (patchRes.status === 'fulfilled') result.patches = true; else result.errors.push(`Updates: ${patchRes.reason?.message ?? 'Fehler'}`);
  if (swRes.status === 'fulfilled') result.software = true; else result.errors.push(`Software: ${swRes.reason?.message ?? 'Fehler'}`);
  if (detailRes.status === 'fulfilled') result.details = true; else result.errors.push(`Gerätedaten: ${detailRes.reason?.message ?? 'Fehler'}`);
  return result;
}
