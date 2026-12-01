/**
 * Reine Hilfsfunktionen für NinjaOne-Gerätedaten (ohne DB-Zugriff, testbar).
 */

export interface NinjaSystemInfo {
  osName: string | null;
  osBuild: string | null;
  osRelease: string | null;
  osArchitecture: string | null;
  lastBoot: string | null;
  needsReboot: boolean | null;
  manufacturer: string | null;
  model: string | null;
  processor: string | null;
  cores: number | null;
  memoryGb: number | null;
  domain: string | null;
  privateIp: string | null;
  volumes: { name: string; capacityGb: number | null; freeGb: number | null }[];
}

/** Zeitstempel aus NinjaOne: Epoch-Sekunden, Epoch-Millisekunden oder ISO-Text. */
export function ninjaTimestamp(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    const d = new Date(n < 1e12 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export type Json = Record<string, unknown>;

export interface AssetNinjaPatch {
  id: string;
  kbNumber: string | null;
  name: string;
  severity: string | null;
  category: string | null;
  status: string | null;
  state: 'pending' | 'failed' | 'rejected' | 'installed';
  installedAt: string | null;
}

export interface AssetNinjaInfo {
  deviceId: string;
  system: {
    osName: string | null;
    osBuild: string | null;
    osRelease: string | null;
    osArchitecture: string | null;
    lastBoot: string | null;
    needsReboot: boolean | null;
    manufacturer: string | null;
    model: string | null;
    processor: string | null;
    cores: number | null;
    memoryGb: number | null;
    domain: string | null;
    lastLoggedInUser: string | null;
    publicIp: string | null;
    privateIp: string | null;
    volumes: { name: string; capacityGb: number | null; freeGb: number | null }[];
    syncedAt: string | null;
  };
  health: {
    status: string | null;
    critical: number | null;
    high: number | null;
    medium: number | null;
    low: number | null;
    syncedAt: string | null;
  };
  patches: {
    pending: AssetNinjaPatch[];
    failed: AssetNinjaPatch[];
    installed: AssetNinjaPatch[];
    lastFetched: string | null;
    lastInstalledAt: string | null;
  };
  software: {
    items: { id: string; name: string; publisher: string | null; version: string | null; installDate: string | null }[];
    lastFetched: string | null;
  };
}

export const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
export const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);
export const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
export const gb = (bytes: unknown): number | null => {
  const n = num(bytes);
  return n && n > 0 ? Math.round((n / 1024 ** 3) * 10) / 10 : null;
};
export const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function parseDeviceData(raw: unknown): Json {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try { return obj(JSON.parse(raw)); } catch { return {}; }
  }
  return obj(raw);
}

function isPrivateIp(ip: string): boolean {
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

/** Hardware/OS aus device_data (devices-detailed bzw. Einzelabruf). */
export function extractSystemInfo(deviceData: Json): NinjaSystemInfo {
  const os = obj(deviceData.os);
  const system = obj(deviceData.system);
  const processors = Array.isArray(deviceData.processors) ? deviceData.processors : [];
  const processor = obj(deviceData.processor ?? processors[0]);
  const memory = obj(deviceData.memory);

  const privateFromList = (Array.isArray(deviceData.ipAddresses) ? deviceData.ipAddresses : [])
    .map(v => str(v))
    .find((ip): ip is string => !!ip && isPrivateIp(ip)) ?? null;
  let privateFromNics: string | null = null;
  for (const nic of Array.isArray(deviceData.nics) ? deviceData.nics : []) {
    const n = obj(nic);
    const candidates = Array.isArray(n.ipAddress) ? n.ipAddress : [n.ipAddress ?? n.ip ?? n.ipv4 ?? n.address];
    const hit = candidates.map(v => str(v)).find((ip): ip is string => !!ip && isPrivateIp(ip));
    if (hit) { privateFromNics = hit; break; }
  }

  const volumes = (Array.isArray(deviceData.volumes) ? deviceData.volumes : [])
    .map(v => obj(v))
    .filter(v => str(v.name) && num(v.capacity))
    .map(v => ({ name: str(v.label) ? `${str(v.name)} (${str(v.label)})` : str(v.name)!, capacityGb: gb(v.capacity), freeGb: gb(v.freeSpace) }))
    .slice(0, 6);

  const cores = num(processor.numCores ?? processor.cores ?? system.numberOfProcessors);
  const needsReboot = os.needsReboot;

  return {
    osName: str(os.name),
    osBuild: str(os.buildNumber),
    osRelease: str(os.releaseId),
    osArchitecture: str(os.architecture),
    lastBoot: iso(ninjaTimestamp(os.lastBootTime)),
    needsReboot: typeof needsReboot === 'boolean' ? needsReboot : null,
    manufacturer: str(system.manufacturer),
    model: str(system.model),
    processor: str(processor.name),
    cores,
    memoryGb: gb(memory.capacity ?? system.totalPhysicalMemory),
    domain: str(system.domain),
    privateIp: str(deviceData.privateIp) ?? privateFromList ?? privateFromNics,
    volumes,
  };
}

