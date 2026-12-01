import { ninjaTimestamp } from '../utils/ninjaData';
import { query } from '../config/database';
import { syncAssetsFromNinja } from './assetService';
import { v4 as uuidv4 } from 'uuid';

// NinjaRMM API Configuration
// Note: Users can configure their own instance URL in settings
const DEFAULT_NINJARMM_URL = 'https://app.ninjarmm.com';
const TOKEN_URL_PATH = '/oauth/token';
const API_BASE_PATH = '/api/v2';

// Types
export interface NinjaRMMConfig {
  id: string;
  userId: string;
  clientId: string | null;
  clientSecret: string | null;
  instanceUrl: string;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiresAt: Date | null;
  autoSyncDevices: boolean;
  syncIntervalMinutes: number;
  lastSyncAt: Date | null;
}

export interface NinjaRMMOrganization {
  id: number;
  name: string;
  description?: string;
  nodeApprovalMode?: string;
  userdata?: Record<string, unknown>;
}

export interface NinjaRMMDevice {
  id: number;
  parentDeviceId?: number;
  organizationId: number;
  locationId?: number;
  nodeClass: string; // WINDOWS_WORKSTATION, WINDOWS_SERVER, MAC, LINUX_WORKSTATION, etc.
  nodeRoleId?: number;
  rolePolicyId?: number;
  policyId?: number;
  approvalStatus?: string;
  offline: boolean;
  displayName?: string;
  systemName: string;
  dnsName?: string;
  netbiosName?: string;
  created: string;
  lastContact?: string;
  lastUpdate?: string;
  lastBoot?: string; // Last system boot/reboot time
  userData?: Record<string, unknown>;
  tags?: string[];
  // OS Info
  os?: {
    name?: string;
    manufacturer?: string;
    architecture?: string;
    buildNumber?: string;
    installDate?: string;
    lastBootTime?: string;
  };
  // System info
  system?: {
    name?: string;
    manufacturer?: string;
    model?: string;
    biosSerialNumber?: string;
    serialNumber?: string;
    lastBoot?: string;
  };
  // Processor
  processor?: {
    name?: string;
    count?: number;
    cores?: number;
    clockSpeed?: number;
  };
  // Memory in bytes
  memory?: {
    capacity?: number;
  };
  // Storage
  volumes?: Array<{
    name?: string;
    label?: string;
    capacity?: number;
    freeSpace?: number;
  }>;
  // Network
  publicIP?: string;
  nics?: Array<{
    name?: string;
    ipAddress?: string;
    macAddress?: string;
  }>;
  // Antivirus
  antivirus?: {
    productName?: string;
    productState?: string;
    definitionStatus?: string;
  };
  // Last logged in user
  lastLoggedInUser?: string;
  // References
  references?: {
    organization?: {
      name?: string;
    };
    location?: {
      name?: string;
    };
    role?: {
      name?: string;
    };
    policy?: {
      name?: string;
    };
  };
}

export interface NinjaRMMAlert {
  uid: string;
  deviceId: number;
  severity: string; // NONE, MINOR, MODERATE, MAJOR, CRITICAL
  priority: string; // NONE, LOW, MEDIUM, HIGH, CRITICAL
  activityType: string;
  activityTime: string;
  createTime: string;
  updateTime?: string;
  statusCode?: string;
  status?: string;
  message: string;
  sourceType?: string;
  sourceConfigUid?: string;
  sourceName?: string;
  subject?: string;
  data?: Record<string, unknown>;
  device?: NinjaRMMDevice;
}

// Helper to make authenticated NinjaRMM API requests
async function ninjaFetch(
  config: NinjaRMMConfig,
  endpoint: string,
  options: RequestInit = {}
): Promise<any> {
  if (!config.accessToken) {
    throw new Error('Not authenticated with NinjaRMM');
  }

  // Check if token is expired and refresh if needed
  if (config.tokenExpiresAt && new Date() >= config.tokenExpiresAt) {
    if (config.refreshToken) {
      await refreshAccessToken(config.userId);
      // Re-fetch config with new token
      const newConfig = await getConfig(config.userId);
      if (!newConfig?.accessToken) {
        throw new Error('Failed to refresh NinjaRMM token');
      }
      config = newConfig;
    } else {
      throw new Error('NinjaRMM token expired and no refresh token available');
    }
  }

  const baseUrl = config.instanceUrl || DEFAULT_NINJARMM_URL;
  const url = `${baseUrl}${API_BASE_PATH}${endpoint}`;
  console.log(`NinjaRMM API call: ${options.method || 'GET'} ${url}`);

  const response = await fetch(url, {
    ...options,
    headers: {
      'Authorization': `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`NinjaRMM API error: ${response.status} ${response.statusText}`, errorText);

    // Handle 401 - try to refresh token
    if (response.status === 401 && config.refreshToken) {
      await refreshAccessToken(config.userId);
      // Retry the request once
      const newConfig = await getConfig(config.userId);
      if (newConfig?.accessToken) {
        return ninjaFetch(newConfig, endpoint, options);
      }
    }

    throw new Error(`NinjaRMM API error: ${response.status} - ${errorText}`);
  }

  // Handle empty responses
  const text = await response.text();
  if (!text) return null;

  return JSON.parse(text);
}

// ============================================
// Configuration Management
// ============================================

export async function getConfig(userId: string): Promise<NinjaRMMConfig | null> {
  const result = await query(
    'SELECT * FROM ninjarmm_config WHERE user_id = $1',
    [userId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  const row = result.rows[0];
  return {
    id: row.id,
    userId: row.user_id,
    clientId: row.client_id,
    clientSecret: row.client_secret,
    instanceUrl: row.instance_url || DEFAULT_NINJARMM_URL,
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    tokenExpiresAt: row.token_expires_at ? new Date(row.token_expires_at) : null,
    autoSyncDevices: row.auto_sync_devices,
    syncIntervalMinutes: row.sync_interval_minutes,
    lastSyncAt: row.last_sync_at ? new Date(row.last_sync_at) : null,
  };
}

export async function saveConfig(
  userId: string,
  config: Partial<Omit<NinjaRMMConfig, 'id' | 'userId'>>
): Promise<NinjaRMMConfig> {
  const existing = await getConfig(userId);

  if (existing) {
    const updates: string[] = [];
    const values: any[] = [];
    let paramCount = 1;

    if (config.clientId !== undefined) {
      updates.push(`client_id = $${paramCount++}`);
      values.push(config.clientId);
    }
    if (config.clientSecret !== undefined) {
      updates.push(`client_secret = $${paramCount++}`);
      values.push(config.clientSecret);
    }
    if (config.instanceUrl !== undefined) {
      updates.push(`instance_url = $${paramCount++}`);
      values.push(config.instanceUrl);
    }
    if (config.accessToken !== undefined) {
      updates.push(`access_token = $${paramCount++}`);
      values.push(config.accessToken);
    }
    if (config.refreshToken !== undefined) {
      updates.push(`refresh_token = $${paramCount++}`);
      values.push(config.refreshToken);
    }
    if (config.tokenExpiresAt !== undefined) {
      updates.push(`token_expires_at = $${paramCount++}`);
      values.push(config.tokenExpiresAt);
    }
    if (config.autoSyncDevices !== undefined) {
      updates.push(`auto_sync_devices = $${paramCount++}`);
      values.push(config.autoSyncDevices);
    }
    if (config.syncIntervalMinutes !== undefined) {
      updates.push(`sync_interval_minutes = $${paramCount++}`);
      values.push(config.syncIntervalMinutes);
    }
    if (config.lastSyncAt !== undefined) {
      updates.push(`last_sync_at = $${paramCount++}`);
      values.push(config.lastSyncAt);
    }

    updates.push('updated_at = NOW()');
    values.push(userId);

    await query(
      `UPDATE ninjarmm_config SET ${updates.join(', ')} WHERE user_id = $${paramCount}`,
      values
    );

    return (await getConfig(userId))!;
  } else {
    const id = uuidv4();
    await query(
      `INSERT INTO ninjarmm_config (
        id, user_id, client_id, client_secret, instance_url,
        access_token, refresh_token, token_expires_at,
        auto_sync_devices, sync_interval_minutes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        userId,
        config.clientId || null,
        config.clientSecret || null,
        config.instanceUrl || DEFAULT_NINJARMM_URL,
        config.accessToken || null,
        config.refreshToken || null,
        config.tokenExpiresAt || null,
        config.autoSyncDevices ?? false,
        config.syncIntervalMinutes ?? 60,
      ]
    );

    return (await getConfig(userId))!;
  }
}

// ============================================
// OAuth2 Authentication
// ============================================

// Generate OAuth2 authorization URL
export function getAuthorizationUrl(
  clientId: string,
  redirectUri: string,
  instanceUrl: string = DEFAULT_NINJARMM_URL,
  state?: string
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'monitoring management control offline_access',
  });

  if (state) {
    params.append('state', state);
  }

  return `${instanceUrl}/oauth/authorize?${params.toString()}`;
}

// Exchange authorization code for tokens
export async function exchangeCodeForTokens(
  userId: string,
  code: string,
  redirectUri: string
): Promise<{ success: boolean; error?: string }> {
  const config = await getConfig(userId);
  if (!config?.clientId || !config?.clientSecret) {
    return { success: false, error: 'NinjaRMM not configured (missing client credentials)' };
  }

  const tokenUrl = `${config.instanceUrl || DEFAULT_NINJARMM_URL}${TOKEN_URL_PATH}`;

  try {
    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code: code,
        redirect_uri: redirectUri,
      }).toString(),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('NinjaRMM token exchange error:', errorText);
      return { success: false, error: `Token exchange failed: ${response.status}` };
    }

    const data = await response.json() as { access_token: string; refresh_token?: string; expires_in?: number };

    // Calculate token expiration
    const expiresIn = data.expires_in || 3600;
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);

    await saveConfig(userId, {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || null,
      tokenExpiresAt,
    });

    return { success: true };
  } catch (error: any) {
    console.error('NinjaRMM token exchange error:', error);
    return { success: false, error: error.message };
  }
}

// Refresh access token
export async function refreshAccessToken(userId: string): Promise<{ success: boolean; error?: string }> {
  const config = await getConfig(userId);
  if (!config?.clientId || !config?.clientSecret || !config?.refreshToken) {
    return { success: false, error: 'Cannot refresh token (missing credentials or refresh token)' };
  }

  const tokenUrl = `${config.instanceUrl || DEFAULT_NINJARMM_URL}${TOKEN_URL_PATH}`;

  try {
    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: config.refreshToken,
      }).toString(),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('NinjaRMM token refresh error:', errorText);

      // Clear tokens on failure
      await saveConfig(userId, {
        accessToken: null,
        refreshToken: null,
        tokenExpiresAt: null,
      });

      return { success: false, error: `Token refresh failed: ${response.status}` };
    }

    const data = await response.json() as { access_token: string; refresh_token?: string; expires_in?: number };

    const expiresIn = data.expires_in || 3600;
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);

    await saveConfig(userId, {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || config.refreshToken,
      tokenExpiresAt,
    });

    return { success: true };
  } catch (error: any) {
    console.error('NinjaRMM token refresh error:', error);
    return { success: false, error: error.message };
  }
}

// Test connection (get current user info)
export async function testConnection(userId: string): Promise<{
  success: boolean;
  organizationCount?: number;
  deviceCount?: number;
  error?: string
}> {
  const config = await getConfig(userId);
  if (!config) {
    return { success: false, error: 'NinjaRMM not configured' };
  }
  if (!config.accessToken) {
    return { success: false, error: 'Not authenticated with NinjaRMM' };
  }

  try {
    // Get organizations to verify connection
    const orgsResponse = await ninjaFetch(config, '/organizations');
    const organizations = orgsResponse || [];

    // Get device count
    const devicesResponse = await ninjaFetch(config, '/devices');
    const devices = devicesResponse || [];

    return {
      success: true,
      organizationCount: organizations.length,
      deviceCount: devices.length,
    };
  } catch (error: any) {
    console.error('NinjaRMM connection test error:', error);
    return { success: false, error: error.message };
  }
}

// Disconnect (clear tokens)
export async function disconnect(userId: string): Promise<void> {
  await saveConfig(userId, {
    accessToken: null,
    refreshToken: null,
    tokenExpiresAt: null,
  });
}

// ============================================
// Organizations
// ============================================

export async function getOrganizations(userId: string): Promise<NinjaRMMOrganization[]> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  const response = await ninjaFetch(config, '/organizations');
  return response || [];
}

export async function getOrganization(userId: string, orgId: number): Promise<NinjaRMMOrganization | null> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  try {
    return await ninjaFetch(config, `/organization/${orgId}`);
  } catch {
    return null;
  }
}

// ============================================
// Devices
// ============================================

export async function getDevices(
  userId: string,
  options: {
    organizationId?: number;
    nodeClass?: string;
    offline?: boolean;
  } = {}
): Promise<NinjaRMMDevice[]> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  const params = new URLSearchParams();
  if (options.organizationId) params.append('org', options.organizationId.toString());
  if (options.nodeClass) params.append('class', options.nodeClass);
  if (options.offline !== undefined) params.append('offline', options.offline.toString());

  const queryString = params.toString();
  const endpoint = queryString ? `/devices?${queryString}` : '/devices';

  const response = await ninjaFetch(config, endpoint);
  return response || [];
}

// Get devices with detailed hardware info (OS, system, processor, memory)
export async function getDevicesDetailed(
  userId: string,
  options: {
    organizationId?: number;
    nodeClass?: string;
    offline?: boolean;
  } = {}
): Promise<NinjaRMMDevice[]> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  const params = new URLSearchParams();
  if (options.organizationId) params.append('org', options.organizationId.toString());
  if (options.nodeClass) params.append('class', options.nodeClass);
  if (options.offline !== undefined) params.append('offline', options.offline.toString());

  const queryString = params.toString();
  // Use the devices-detailed endpoint which includes OS, system, and hardware info
  const endpoint = queryString ? `/devices-detailed?${queryString}` : '/devices-detailed';

  try {
    const response = await ninjaFetch(config, endpoint);
    return response || [];
  } catch (error: any) {
    // Fall back to regular /devices if /devices-detailed is not available
    console.log('devices-detailed endpoint not available, falling back to /devices');
    return getDevices(userId, options);
  }
}

export async function getDevice(userId: string, deviceId: number): Promise<NinjaRMMDevice | null> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  try {
    return await ninjaFetch(config, `/device/${deviceId}`);
  } catch {
    return null;
  }
}

export async function getDeviceWithDetails(userId: string, deviceId: number): Promise<NinjaRMMDevice | null> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  try {
    console.log(`Fetching device details from NinjaRMM for device ${deviceId}`);

    // Get basic device info
    const device = await ninjaFetch(config, `/device/${deviceId}`);
    if (!device) {
      console.log(`Device ${deviceId} not found in NinjaRMM (basic info)`);
      return null;
    }

    console.log(`Got basic device info for ${deviceId}, fetching additional details...`);

    // Get additional details in parallel
    const [osInfo, systemInfo, processors, memory, disks, networkInterfaces] = await Promise.all([
      ninjaFetch(config, `/device/${deviceId}/os`).catch((e) => { console.log(`OS info fetch failed: ${e.message}`); return null; }),
      ninjaFetch(config, `/device/${deviceId}/system`).catch((e) => { console.log(`System info fetch failed: ${e.message}`); return null; }),
      ninjaFetch(config, `/device/${deviceId}/processors`).catch((e) => { console.log(`Processors fetch failed: ${e.message}`); return []; }),
      ninjaFetch(config, `/device/${deviceId}/os/patches`).catch(() => null).then(() =>
        // Try to get memory from system info or a separate endpoint
        ninjaFetch(config, `/device/${deviceId}/software`).catch(() => null)
      ).catch(() => null),
      ninjaFetch(config, `/device/${deviceId}/disks`).catch((e) => { console.log(`Disks fetch failed: ${e.message}`); return []; }),
      ninjaFetch(config, `/device/${deviceId}/network-interfaces`).catch((e) => { console.log(`Network interfaces fetch failed: ${e.message}`); return []; }),
    ]);

    console.log(`Device ${deviceId} details: os=${JSON.stringify(osInfo)}, system=${JSON.stringify(systemInfo)}, processors=${JSON.stringify(processors)}`);

    // Memory is often in systemInfo for NinjaRMM
    const memoryInfo = systemInfo?.memory || systemInfo?.ram || { capacity: systemInfo?.totalPhysicalMemory };

    return {
      ...device,
      os: osInfo,
      system: systemInfo,
      processor: processors?.[0] || undefined,
      memory: memoryInfo,
      volumes: disks,
      nics: networkInterfaces,
    };
  } catch (err: any) {
    console.error(`Error fetching device ${deviceId} from NinjaRMM:`, err.message);
    return null;
  }
}

// ============================================
// Alerts
// ============================================

export async function getAlerts(
  userId: string,
  options: {
    sourceType?: string;
    severity?: string;
    deviceId?: number;
    since?: string; // ISO date string
  } = {}
): Promise<NinjaRMMAlert[]> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  const params = new URLSearchParams();
  if (options.sourceType) params.append('sourceType', options.sourceType);
  if (options.severity) params.append('severity', options.severity);
  if (options.deviceId) params.append('deviceId', options.deviceId.toString());
  if (options.since) params.append('since', options.since);

  const queryString = params.toString();
  const endpoint = queryString ? `/alerts?${queryString}` : '/alerts';

  const response = await ninjaFetch(config, endpoint);
  return response || [];
}

export async function getAlert(userId: string, alertUid: string): Promise<NinjaRMMAlert | null> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  try {
    return await ninjaFetch(config, `/alert/${alertUid}`);
  } catch {
    return null;
  }
}

// Reset/acknowledge an alert
export async function resetAlert(userId: string, alertUid: string): Promise<boolean> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  try {
    await ninjaFetch(config, `/alert/${alertUid}/reset`, { method: 'POST' });
    return true;
  } catch {
    return false;
  }
}

// ============================================
// Sync Functions - Store in local DB
// ============================================

interface SyncResult {
  synced: number;
  errors: number;
}

// Sync organizations to local database
export async function syncOrganizations(userId: string): Promise<SyncResult> {
  let synced = 0;
  let errors = 0;

  try {
    const orgs = await getOrganizations(userId);
    console.log(`Syncing ${orgs.length} organizations for user ${userId}`);

    for (const org of orgs) {
      try {
        // Note: UNIQUE constraint is on (user_id, ninja_org_id) where ninja_org_id is TEXT
        await query(
          `INSERT INTO ninjarmm_organizations (
            id, user_id, ninja_org_id, ninja_id, name, description, userdata, synced_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
          ON CONFLICT (user_id, ninja_org_id)
          DO UPDATE SET
            ninja_id = EXCLUDED.ninja_id,
            name = EXCLUDED.name,
            description = EXCLUDED.description,
            userdata = EXCLUDED.userdata,
            synced_at = NOW()`,
          [
            `${userId}_${org.id}`,
            userId,
            String(org.id),  // ninja_org_id is TEXT
            org.id,          // ninja_id is INTEGER
            org.name,
            org.description || null,
            JSON.stringify(org.userdata || {}),
          ]
        );
        synced++;
      } catch (err) {
        console.error(`Error syncing organization ${org.id}:`, err);
        errors++;
      }
    }
  } catch (err) {
    console.error('Error fetching organizations for sync:', err);
    errors++;
  }

  console.log(`Organizations sync complete: ${synced} synced, ${errors} errors`);
  return { synced, errors };
}

// Sync devices to local database
// Helper to convert Unix timestamp or ISO string to Date
function parseNinjaTimestamp(value: string | number | null | undefined): Date | null {
  if (!value) return null;
  // If it's a number or looks like a Unix timestamp (all digits)
  if (typeof value === 'number' || /^\d+$/.test(String(value))) {
    const timestamp = typeof value === 'number' ? value : parseInt(value);
    // Unix timestamps from NinjaRMM are in seconds, not milliseconds
    return new Date(timestamp * 1000);
  }
  // Otherwise try to parse as ISO string
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

// Helper function to extract private IP from device data
function extractPrivateIp(device: NinjaRMMDevice): string | null {
  const deviceName = device.systemName || device.displayName || `Device-${device.id}`;

  // First check if there's a direct privateIp field on the device
  const directIp = (device as any).privateIp || (device as any).internalIp || (device as any).localIp || (device as any).ipAddress;
  if (typeof directIp === 'string' && directIp) {
    // Verify it's a private IP
    if (directIp.startsWith('10.') || directIp.startsWith('192.168.') ||
        (directIp.startsWith('172.') && parseInt(directIp.split('.')[1]) >= 16 && parseInt(directIp.split('.')[1]) <= 31)) {
      console.log(`[IP-Extract] ${deviceName}: Found direct private IP: ${directIp}`);
      return directIp;
    }
  }

  // Search through NICs
  const nics = device.nics || [];

  // Debug: Log the NICs structure for first few devices
  if (nics.length > 0) {
    console.log(`[IP-Extract] ${deviceName}: Found ${nics.length} NICs`);
  } else {
    console.log(`[IP-Extract] ${deviceName}: No NICs found in device data`);
  }

  if (Array.isArray(nics)) {
    for (const nic of nics) {
      if (!nic) continue;

      // Handle various NinjaRMM NIC data structures
      let ip: any = nic.ipAddress || (nic as any).ip || (nic as any).ipv4 || (nic as any).address || '';

      // Debug: Show what we're getting from the NIC
      if (nics.indexOf(nic) === 0) {
        console.log(`[IP-Extract] ${deviceName}: First NIC data:`, JSON.stringify(nic).substring(0, 200));
      }

      // If ip is an array, take the first element
      if (Array.isArray(ip)) {
        ip = ip[0] || '';
      }

      // Ensure ip is a string
      if (typeof ip !== 'string' || !ip) {
        continue;
      }

      // Skip loopback and link-local addresses
      if (ip.startsWith('127.') || ip.startsWith('169.254.') || ip.startsWith('::') || ip === '0.0.0.0') {
        continue;
      }

      // Check if it's a private IP range (10.x.x.x, 172.16-31.x.x, 192.168.x.x)
      if (ip.startsWith('10.') || ip.startsWith('192.168.') ||
          (ip.startsWith('172.') && parseInt(ip.split('.')[1]) >= 16 && parseInt(ip.split('.')[1]) <= 31)) {
        console.log(`[IP-Extract] ${deviceName}: Found private IP in NICs: ${ip}`);
        return ip;
      }
    }
  }

  console.log(`[IP-Extract] ${deviceName}: No private IP found`);
  return null;
}

export async function syncDevices(userId: string): Promise<SyncResult> {
  let synced = 0;
  let errors = 0;

  try {
    const config = await getConfig(userId);
    if (!config) throw new Error('NinjaRMM not configured');

    // Use getDevicesDetailed to get full hardware info (OS, system, processor, memory)
    const devices = await getDevicesDetailed(userId);
    console.log(`Syncing ${devices.length} devices with detailed info for user ${userId}`);

    for (const device of devices) {
      try {
        const lastContact = parseNinjaTimestamp(device.lastContact);

        // The bulk /devices-detailed endpoint might not include NICs data
        // Fetch network interfaces separately if needed
        let deviceWithNics = device;
        if (!device.nics || device.nics.length === 0) {
          try {
            const nics = await ninjaFetch(config, `/device/${device.id}/network-interfaces`);
            if (nics && Array.isArray(nics)) {
              deviceWithNics = { ...device, nics };
              console.log(`[Sync] ${device.systemName}: Fetched ${nics.length} NICs separately`);
            }
          } catch (nicErr) {
            // Network interface fetch failed - not critical, continue without
            console.log(`[Sync] ${device.systemName}: Could not fetch NICs: ${(nicErr as Error).message}`);
          }
        }

        const privateIp = extractPrivateIp(deviceWithNics);

        // Get current device to check for IP changes (for history tracking)
        const existingDevice = await query(
          'SELECT private_ip, public_ip FROM ninjarmm_devices WHERE user_id = $1 AND ninja_device_id = $2',
          [userId, String(device.id)]
        );

        // Track IP changes in history
        if (existingDevice.rows.length > 0) {
          const oldPrivateIp = existingDevice.rows[0].private_ip;
          const oldPublicIp = existingDevice.rows[0].public_ip;

          if (privateIp && oldPrivateIp && privateIp !== oldPrivateIp) {
            await query(
              `INSERT INTO ninjarmm_device_ip_history (id, device_id, ip_type, old_ip, new_ip)
               VALUES ($1, $2, 'private', $3, $4)`,
              [uuidv4(), `${userId}_${device.id}`, oldPrivateIp, privateIp]
            );
            console.log(`📝 IP change logged for ${device.systemName}: ${oldPrivateIp} → ${privateIp}`);
          }

          if (device.publicIP && oldPublicIp && device.publicIP !== oldPublicIp) {
            await query(
              `INSERT INTO ninjarmm_device_ip_history (id, device_id, ip_type, old_ip, new_ip)
               VALUES ($1, $2, 'public', $3, $4)`,
              [uuidv4(), `${userId}_${device.id}`, oldPublicIp, device.publicIP]
            );
          }
        }

        // Note: UNIQUE constraint is on (user_id, ninja_device_id) where ninja_device_id is TEXT
        // Organization lookup uses ninja_org_id (TEXT) to match the organization
        await query(
          `INSERT INTO ninjarmm_devices (
            id, user_id, ninja_device_id, ninja_id, organization_id, ninja_org_id,
            system_name, display_name, dns_name, node_class,
            offline, last_contact, public_ip, private_ip, os_name,
            manufacturer, model, serial_number, last_logged_in_user, device_data, synced_at
          ) VALUES (
            $1, $2, $3, $4,
            (SELECT id FROM ninjarmm_organizations WHERE user_id = $2 AND ninja_org_id = $5),
            $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW()
          )
          ON CONFLICT (user_id, ninja_device_id)
          DO UPDATE SET
            ninja_id = EXCLUDED.ninja_id,
            organization_id = EXCLUDED.organization_id,
            system_name = EXCLUDED.system_name,
            display_name = EXCLUDED.display_name,
            dns_name = EXCLUDED.dns_name,
            node_class = EXCLUDED.node_class,
            offline = EXCLUDED.offline,
            last_contact = EXCLUDED.last_contact,
            public_ip = EXCLUDED.public_ip,
            private_ip = EXCLUDED.private_ip,
            os_name = EXCLUDED.os_name,
            manufacturer = EXCLUDED.manufacturer,
            model = EXCLUDED.model,
            serial_number = EXCLUDED.serial_number,
            last_logged_in_user = EXCLUDED.last_logged_in_user,
            device_data = EXCLUDED.device_data,
            synced_at = NOW()`,
          [
            `${userId}_${device.id}`,
            userId,
            String(device.id),      // ninja_device_id is TEXT
            device.id,              // ninja_id is INTEGER
            String(device.organizationId),  // ninja_org_id for lookup is TEXT
            device.systemName,
            device.displayName || null,
            device.dnsName || null,
            device.nodeClass,
            device.offline,
            lastContact,
            device.publicIP || null,
            privateIp,              // Now saving private IP
            device.os?.name || null,
            device.system?.manufacturer || null,
            device.system?.model || null,
            device.system?.serialNumber || null,
            device.lastLoggedInUser || null,
            JSON.stringify(deviceWithNics),  // Save device with NICs included
          ]
        );
        synced++;
        console.log(`[Sync] ${device.systemName}: Saved with privateIp=${privateIp || 'null'}`);
      } catch (err) {
        console.error(`Error syncing device ${device.id}:`, err);
        errors++;
      }
    }
  } catch (err) {
    console.error('Error fetching devices for sync:', err);
    errors++;
  }

  console.log(`Devices sync complete: ${synced} synced, ${errors} errors`);

  // Geraete als Assets fuehren (AS-1) — non-fatal, der Ninja-Cache bleibt Quelle
  if (synced > 0) {
    try {
      await syncAssetsFromNinja(userId);
    } catch (err) {
      console.error('Asset-Abgleich nach Ninja-Sync (non-fatal):', err);
    }
  }
  return { synced, errors };
}

// Sync alerts to local database
export async function syncAlerts(userId: string): Promise<SyncResult> {
  let synced = 0;
  let errors = 0;

  try {
    const alerts = await getAlerts(userId);
    console.log(`Syncing ${alerts.length} alerts for user ${userId}`);

    for (const alert of alerts) {
      try {
        const activityTime = parseNinjaTimestamp(alert.activityTime);
        const createTime = parseNinjaTimestamp(alert.createTime);

        // Note: UNIQUE constraint is on (user_id, ninja_alert_id) where ninja_alert_id is TEXT
        // Device lookup uses ninja_device_id (TEXT) to match the device
        await query(
          `INSERT INTO ninjarmm_alerts (
            id, user_id, ninja_alert_id, ninja_uid, device_id, ninja_device_id,
            severity, priority, message, source_type, source_name,
            activity_time, created_at, alert_data, synced_at
          ) VALUES (
            $1, $2, $3, $4,
            (SELECT id FROM ninjarmm_devices WHERE user_id = $2 AND ninja_device_id = $5),
            $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW()
          )
          ON CONFLICT (user_id, ninja_alert_id)
          DO UPDATE SET
            ninja_uid = EXCLUDED.ninja_uid,
            severity = EXCLUDED.severity,
            priority = EXCLUDED.priority,
            message = EXCLUDED.message,
            alert_data = EXCLUDED.alert_data,
            synced_at = NOW()`,
          [
            `${userId}_${alert.uid}`,
            userId,
            alert.uid,          // ninja_alert_id is TEXT
            alert.uid,          // ninja_uid is also TEXT (same value)
            String(alert.deviceId),  // ninja_device_id for lookup is TEXT
            alert.severity,
            alert.priority,
            alert.message,
            alert.sourceType || null,
            alert.sourceName || null,
            activityTime,
            createTime,
            JSON.stringify(alert),
          ]
        );
        synced++;
      } catch (err) {
        console.error(`Error syncing alert ${alert.uid}:`, err);
        errors++;
      }
    }
  } catch (err) {
    console.error('Error fetching alerts for sync:', err);
    errors++;
  }

  console.log(`Alerts sync complete: ${synced} synced, ${errors} errors`);
  return { synced, errors };
}

// Full sync
export async function syncAll(userId: string): Promise<{
  organizations: SyncResult;
  devices: SyncResult;
  alerts: SyncResult;
}> {
  // Sync in order: orgs first (devices reference them), then devices (alerts reference them)
  const organizations = await syncOrganizations(userId);
  const devices = await syncDevices(userId);
  const alerts = await syncAlerts(userId);

  // Vulnerability-Aggregatzähler aus device-health mitziehen (non-fatal —
  // die Zähler sind die einzige per Public API lesbare Vulnerability-Info)
  try {
    await syncDeviceHealthCounts(userId);
  } catch (err: any) {
    console.error('device-health sync (non-fatal):', err.message);
  }

  // Update last sync time
  await saveConfig(userId, { lastSyncAt: new Date() });

  return { organizations, devices, alerts };
}

// ============================================
// Local Database Queries
// ============================================

// Get synced organizations from local DB
export async function getLocalOrganizations(userId: string): Promise<Array<{
  id: string;
  ninjaId: number;
  name: string;
  description: string | null;
  customerId: string | null;
  customerName: string | null;
  deviceCount: number;
  syncedAt: Date;
}>> {
  const result = await query(
    `SELECT
      o.id, o.ninja_id, o.name, o.description, o.customer_id,
      c.name as customer_name, o.synced_at,
      COUNT(d.id) as device_count
    FROM ninjarmm_organizations o
    LEFT JOIN customers c ON o.customer_id = c.id
    LEFT JOIN ninjarmm_devices d ON d.organization_id = o.id
    WHERE o.user_id = $1
    GROUP BY o.id, o.ninja_id, o.name, o.description, o.customer_id, c.name, o.synced_at
    ORDER BY o.name`,
    [userId]
  );

  return result.rows.map(row => ({
    id: row.id,
    ninjaId: row.ninja_id,
    name: row.name,
    description: row.description,
    customerId: row.customer_id,
    customerName: row.customer_name,
    deviceCount: parseInt(row.device_count) || 0,
    syncedAt: new Date(row.synced_at),
  }));
}

// Get synced devices from local DB
export async function getLocalDevices(
  userId: string,
  options: {
    organizationId?: string;
    customerId?: string;
    nodeClass?: string;
    offline?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<Array<{
  id: string;
  ninjaId: number;
  organizationName: string;
  customerName: string | null;
  systemName: string;
  displayName: string | null;
  nodeClass: string;
  offline: boolean;
  lastContact: Date | null;
  publicIp: string | null;
  osName: string | null;
  osVersion: string | null;
  osBuild: string | null;
  osArchitecture: string | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  lastLoggedInUser: string | null;
  processorName: string | null;
  processorCores: number | null;
  memoryGb: number | null;
  privateIp: string | null;
  syncedAt: Date;
}>> {
  let sql = `
    SELECT
      d.id, d.ninja_id, d.system_name, d.display_name, d.node_class,
      d.offline, d.last_contact, d.public_ip, d.private_ip, d.os_name,
      d.manufacturer, d.model, d.serial_number, d.last_logged_in_user, d.synced_at,
      d.device_data,
      o.name as organization_name, c.name as customer_name
    FROM ninjarmm_devices d
    JOIN ninjarmm_organizations o ON d.organization_id = o.id
    LEFT JOIN customers c ON o.customer_id = c.id
    WHERE d.user_id = $1
  `;

  const params: any[] = [userId];
  let paramCount = 2;

  if (options.organizationId) {
    sql += ` AND d.organization_id = $${paramCount++}`;
    params.push(options.organizationId);
  }

  if (options.customerId) {
    sql += ` AND o.customer_id = $${paramCount++}`;
    params.push(options.customerId);
  }

  if (options.nodeClass) {
    sql += ` AND d.node_class = $${paramCount++}`;
    params.push(options.nodeClass);
  }

  if (options.offline !== undefined) {
    sql += ` AND d.offline = $${paramCount++}`;
    params.push(options.offline);
  }

  if (options.search) {
    sql += ` AND (d.system_name ILIKE $${paramCount} OR d.display_name ILIKE $${paramCount} OR d.serial_number ILIKE $${paramCount})`;
    params.push(`%${options.search}%`);
    paramCount++;
  }

  sql += ` ORDER BY d.offline ASC, d.system_name ASC`;

  if (options.limit) {
    sql += ` LIMIT $${paramCount++}`;
    params.push(options.limit);
  }

  if (options.offset) {
    sql += ` OFFSET $${paramCount++}`;
    params.push(options.offset);
  }

  const result = await query(sql, params);

  return result.rows.map(row => {
    // Parse device_data JSON for additional fields
    let deviceData: any = {};
    try {
      deviceData = typeof row.device_data === 'string' ? JSON.parse(row.device_data) : (row.device_data || {});
    } catch (e) {
      // Ignore parse errors
    }

    const osInfo = deviceData.os || {};
    const systemInfo = deviceData.system || {};
    const processorInfo = deviceData.processor || (deviceData.processors?.[0]) || {};
    const memoryInfo = deviceData.memory || {};
    const nicsInfo = deviceData.nics || [];

    // Build full OS version string
    let osVersion = osInfo.name || row.os_name || '';
    if (osInfo.buildNumber) {
      osVersion = `${osVersion} (Build ${osInfo.buildNumber})`;
    }

    // Use private_ip from database (saved during sync)
    // If not in DB, fall back to extracting from device_data for backwards compatibility
    let privateIp: string | null = row.private_ip;

    if (!privateIp) {
      // Fallback: extract from device_data for devices synced before private_ip was saved
      const directIp = deviceData.privateIp || deviceData.internalIp || deviceData.localIp || deviceData.ipAddress;
      if (typeof directIp === 'string' && directIp) {
        privateIp = directIp;
      }

      if (!privateIp && nicsInfo && Array.isArray(nicsInfo)) {
        for (const nic of nicsInfo) {
          if (!nic) continue;
          let ip: any = nic.ipAddress || nic.ip || nic.ipv4 || nic.address || '';
          if (Array.isArray(ip)) ip = ip[0] || '';
          if (typeof ip !== 'string' || !ip) continue;
          if (ip.startsWith('127.') || ip.startsWith('169.254.') || ip.startsWith('::') || ip === '0.0.0.0') continue;
          if (ip.startsWith('10.') || ip.startsWith('192.168.') ||
              (ip.startsWith('172.') && parseInt(ip.split('.')[1]) >= 16 && parseInt(ip.split('.')[1]) <= 31)) {
            privateIp = ip;
            break;
          }
        }
      }
    }

    return {
      id: row.id,
      ninjaId: row.ninja_id,
      organizationName: row.organization_name,
      customerName: row.customer_name,
      systemName: row.system_name,
      displayName: row.display_name,
      nodeClass: row.node_class,
      offline: row.offline,
      lastContact: row.last_contact ? new Date(row.last_contact) : null,
      publicIp: row.public_ip,
      privateIp,
      osName: row.os_name,
      osVersion: osVersion || null,
      osBuild: osInfo.buildNumber || null,
      osArchitecture: osInfo.architecture || null,
      manufacturer: row.manufacturer || systemInfo.manufacturer || null,
      model: row.model || systemInfo.model || null,
      serialNumber: row.serial_number || systemInfo.serialNumber || systemInfo.biosSerialNumber || null,
      lastLoggedInUser: row.last_logged_in_user,
      processorName: processorInfo.name || null,
      processorCores: processorInfo.cores || null,
      memoryGb: memoryInfo.capacity ? Math.round(memoryInfo.capacity / (1024 * 1024 * 1024)) : null,
      syncedAt: new Date(row.synced_at),
    };
  });
}

// ============================================
// Software Inventory
// ============================================

/** NinjaOne liefert Listen je nach Endpunkt direkt oder als { results: [...] }. */
function asNinjaList(data: unknown): any[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object' && Array.isArray((data as { results?: unknown }).results)) {
    return (data as { results: any[] }).results;
  }
  return [];
}

/** Feldnamen der ersten Antwortzeile protokollieren (nur Schlüssel, keine Werte). */
const loggedNinjaShapes = new Set<string>();
function logNinjaShape(kind: string, list: any[]): void {
  if (loggedNinjaShapes.has(kind) || list.length === 0 || typeof list[0] !== 'object') return;
  loggedNinjaShapes.add(kind);
  console.log(`[NinjaOne] Felder ${kind}: ${Object.keys(list[0]).sort().join(', ')}`);
}

export interface DeviceSoftware {
  id: string;
  deviceId: string;
  name: string;
  publisher: string | null;
  version: string | null;
  installDate: string | null;
  sizeBytes: number | null;
}

// Fetch software from NinjaRMM API and store in database
export async function fetchAndStoreDeviceSoftware(
  userId: string,
  deviceId: string
): Promise<DeviceSoftware[]> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  // Get the ninja device ID from our database
  const deviceResult = await query(
    'SELECT ninja_id FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
    [deviceId, userId]
  );

  if (deviceResult.rows.length === 0) {
    throw new Error('Device not found');
  }

  const ninjaDeviceId = deviceResult.rows[0].ninja_id;

  // Fetch software from NinjaRMM API
  console.log(`[Software] Fetching software for device ${deviceId} (ninja_id: ${ninjaDeviceId})`);
  let softwareList: any[] = [];

  try {
    softwareList = asNinjaList(await ninjaFetch(config, `/device/${ninjaDeviceId}/software`));
    logNinjaShape('software', softwareList);
    console.log(`[Software] Found ${softwareList.length} software entries`);
  } catch (err) {
    console.error(`[Software] Failed to fetch software: ${(err as Error).message}`);
    throw new Error('Could not fetch software from NinjaRMM');
  }

  // Delete old software entries for this device
  await query('DELETE FROM ninjarmm_device_software WHERE device_id = $1', [deviceId]);

  // Insert new software entries
  const result: DeviceSoftware[] = [];

  for (const sw of softwareList) {
    const id = uuidv4();
    const name = sw.name || sw.displayName || 'Unknown';
    const publisher = sw.publisher || sw.vendor || null;
    const version = sw.version || sw.displayVersion || null;
    const installDateRaw = sw.installDate ?? sw.installedOn ?? null;
    const installDate = typeof installDateRaw === 'number'
      ? (ninjaTimestamp(installDateRaw)?.toISOString().slice(0, 10) ?? null)
      : (installDateRaw || null);
    const sizeBytes = sw.size ? Number(sw.size) : (sw.estimatedSize ? Number(sw.estimatedSize) * 1024 : null);

    try {
      await query(
        `INSERT INTO ninjarmm_device_software (id, device_id, name, publisher, version, install_date, size_bytes, ninja_software_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (device_id, name, version) DO UPDATE SET
           publisher = EXCLUDED.publisher,
           install_date = EXCLUDED.install_date,
           size_bytes = EXCLUDED.size_bytes`,
        [id, deviceId, name, publisher, version, installDate, sizeBytes, sw.id || null]
      );

      result.push({
        id,
        deviceId,
        name,
        publisher,
        version,
        installDate,
        sizeBytes,
      });
    } catch (err) {
      console.error(`[Software] Failed to insert software "${name}":`, err);
    }
  }

  console.log(`[Software] Stored ${result.length} software entries for device ${deviceId}`);
  return result;
}

// Get cached software from database
export async function getDeviceSoftware(
  userId: string,
  deviceId: string
): Promise<{ software: DeviceSoftware[]; lastFetched: Date | null }> {
  // Verify device belongs to user
  const deviceResult = await query(
    'SELECT id FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
    [deviceId, userId]
  );

  if (deviceResult.rows.length === 0) {
    throw new Error('Device not found');
  }

  const result = await query(
    `SELECT id, device_id, name, publisher, version, install_date, size_bytes, created_at
     FROM ninjarmm_device_software
     WHERE device_id = $1
     ORDER BY name ASC`,
    [deviceId]
  );

  const software = result.rows.map(row => ({
    id: row.id,
    deviceId: row.device_id,
    name: row.name,
    publisher: row.publisher,
    version: row.version,
    installDate: row.install_date,
    sizeBytes: row.size_bytes ? parseInt(row.size_bytes) : null,
  }));

  // Get the most recent fetch time
  const lastFetched = result.rows.length > 0 ? new Date(result.rows[0].created_at) : null;

  return { software, lastFetched };
}

// ============================================
// OS Patches (Windows Updates)
// ============================================

export interface DeviceOSPatch {
  id: string;
  deviceId: string;
  patchType: 'installed' | 'pending' | 'failed' | 'rejected';
  kbNumber: string | null;
  name: string;
  description: string | null;
  severity: string | null;
  category: string | null;
  installDate: Date | null;
  installedOn: string | null;
  sizeBytes: number | null;
  status: string | null;
}

// Fetch OS patches from NinjaRMM API and store in database
export async function fetchAndStoreDeviceOSPatches(
  userId: string,
  deviceId: string
): Promise<{ installed: DeviceOSPatch[]; pending: DeviceOSPatch[] }> {
  const config = await getConfig(userId);
  if (!config) throw new Error('NinjaRMM not configured');

  // Get the ninja device ID from our database
  const deviceResult = await query(
    'SELECT ninja_id FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
    [deviceId, userId]
  );

  if (deviceResult.rows.length === 0) {
    throw new Error('Device not found');
  }

  const ninjaDeviceId = deviceResult.rows[0].ninja_id;

  console.log(`[OS Patches] Fetching patches for device ${deviceId} (ninja_id: ${ninjaDeviceId})`);

  // Fetch installed and pending patches in parallel
  // Note: /device/{id}/os-patch-installs returns installed patches
  //       /device/{id}/os-patches returns pending/failed/rejected patches
  const [installedPatches, pendingPatches] = await Promise.all([
    ninjaFetch(config, `/device/${ninjaDeviceId}/os-patch-installs`).catch((err) => {
      console.log(`[OS Patches] Could not fetch installed patches from os-patch-installs: ${err.message}`);
      // Try alternative endpoint names
      return ninjaFetch(config, `/device/${ninjaDeviceId}/os-patches/installed`).catch(() => {
        console.log(`[OS Patches] Could not fetch installed patches from alternative endpoint`);
        return [];
      });
    }),
    ninjaFetch(config, `/device/${ninjaDeviceId}/os-patches`).catch((err) => {
      console.log(`[OS Patches] Could not fetch pending patches: ${err.message}`);
      return [];
    }),
  ]);

  // Delete old patch entries for this device
  await query('DELETE FROM ninjarmm_device_os_patches WHERE device_id = $1', [deviceId]);

  const result = {
    installed: [] as DeviceOSPatch[],
    pending: [] as DeviceOSPatch[],
  };

  // Process installed patches
  const installedList = asNinjaList(installedPatches);
  logNinjaShape('os-patch-installs', installedList);
  console.log(`[OS Patches] Found ${installedList.length} installed patches`);

  for (const patch of installedList) {
    const id = uuidv4();
    const name = patch.name || patch.title || 'Unknown Update';
    const kbNumber = patch.kbNumber || patch.kb || extractKBNumber(name) || null;
    const description = patch.description || patch.details || null;
    const severity = patch.severity || patch.criticality || null;
    const category = patch.category || patch.type || patch.classification || null;
    const installedAt = ninjaTimestamp(patch.installedAt ?? patch.installedOn ?? patch.installDate ?? patch.timestamp);
    const installDate = installedAt ? installedAt.toISOString() : null;
    const sizeBytes = patch.size || patch.sizeInBytes || null;
    // os-patch-installs enthält auch gescheiterte Installationen (status FAILED)
    const installType: 'installed' | 'failed' = String(patch.status || '').toLowerCase().includes('fail') ? 'failed' : 'installed';

    try {
      await query(
        `INSERT INTO ninjarmm_device_os_patches
         (id, device_id, patch_type, kb_number, name, description, severity, category, install_date, installed_on, size_bytes, status, ninja_patch_id)
         VALUES ($1, $2, $13, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (device_id, patch_type, name, kb_number) DO UPDATE SET
           description = EXCLUDED.description,
           severity = EXCLUDED.severity,
           category = EXCLUDED.category,
           install_date = EXCLUDED.install_date`,
        [id, deviceId, kbNumber, name, description, severity, category,
         installedAt, installDate, sizeBytes,
         patch.status || 'installed', patch.id != null ? String(patch.id) : null, installType]
      );

      (installType === 'failed' ? result.pending : result.installed).push({
        id,
        deviceId,
        patchType: installType,
        kbNumber,
        name,
        description,
        severity,
        category,
        installDate: installedAt,
        installedOn: installDate,
        sizeBytes,
        status: patch.status || 'installed',
      });
    } catch (err) {
      console.error(`[OS Patches] Failed to insert installed patch "${name}":`, err);
    }
  }

  // Process pending patches
  const pendingList = asNinjaList(pendingPatches);
  logNinjaShape('os-patches', pendingList);
  console.log(`[OS Patches] Found ${pendingList.length} pending patches`);

  for (const patch of pendingList) {
    const id = uuidv4();
    const name = patch.name || patch.title || 'Unknown Update';
    const kbNumber = patch.kbNumber || patch.kb || extractKBNumber(name) || null;
    const description = patch.description || patch.details || null;
    const severity = patch.severity || patch.criticality || null;
    const category = patch.category || patch.type || patch.classification || null;
    const sizeBytes = patch.size || patch.sizeInBytes || null;
    const status = String(patch.status || 'pending');

    // Determine patch type based on status
    let patchType: 'pending' | 'failed' | 'rejected' = 'pending';
    if (status.toLowerCase().includes('fail')) {
      patchType = 'failed';
    } else if (status.toLowerCase().includes('reject')) {
      patchType = 'rejected';
    }

    try {
      await query(
        `INSERT INTO ninjarmm_device_os_patches
         (id, device_id, patch_type, kb_number, name, description, severity, category, size_bytes, status, ninja_patch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (device_id, patch_type, name, kb_number) DO UPDATE SET
           description = EXCLUDED.description,
           severity = EXCLUDED.severity,
           category = EXCLUDED.category,
           status = EXCLUDED.status`,
        [id, deviceId, patchType, kbNumber, name, description, severity, category,
         sizeBytes, status, patch.id != null ? String(patch.id) : null]
      );

      result.pending.push({
        id,
        deviceId,
        patchType,
        kbNumber,
        name,
        description,
        severity,
        category,
        installDate: null,
        installedOn: null,
        sizeBytes,
        status,
      });
    } catch (err) {
      console.error(`[OS Patches] Failed to insert pending patch "${name}":`, err);
    }
  }

  console.log(`[OS Patches] Stored ${result.installed.length} installed, ${result.pending.length} pending patches for device ${deviceId}`);
  return result;
}

// Helper function to extract KB number from patch name
function extractKBNumber(name: string): string | null {
  const match = name.match(/KB\d+/i);
  return match ? match[0].toUpperCase() : null;
}

// Get cached OS patches from database
export async function getDeviceOSPatches(
  userId: string,
  deviceId: string
): Promise<{ installed: DeviceOSPatch[]; pending: DeviceOSPatch[]; lastFetched: Date | null }> {
  // Verify device belongs to user
  const deviceResult = await query(
    'SELECT id FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
    [deviceId, userId]
  );

  if (deviceResult.rows.length === 0) {
    throw new Error('Device not found');
  }

  const result = await query(
    `SELECT id, device_id, patch_type, kb_number, name, description, severity, category,
            install_date, installed_on, size_bytes, status, created_at
     FROM ninjarmm_device_os_patches
     WHERE device_id = $1
     ORDER BY
       CASE patch_type
         WHEN 'pending' THEN 1
         WHEN 'failed' THEN 2
         WHEN 'rejected' THEN 3
         ELSE 4
       END,
       CASE severity
         WHEN 'Critical' THEN 1
         WHEN 'Important' THEN 2
         WHEN 'Moderate' THEN 3
         ELSE 4
       END,
       name ASC`,
    [deviceId]
  );

  const installed: DeviceOSPatch[] = [];
  const pending: DeviceOSPatch[] = [];
  let lastFetched: Date | null = null;

  for (const row of result.rows) {
    if (!lastFetched) {
      lastFetched = new Date(row.created_at);
    }

    const patch: DeviceOSPatch = {
      id: row.id,
      deviceId: row.device_id,
      patchType: row.patch_type,
      kbNumber: row.kb_number,
      name: row.name,
      description: row.description,
      severity: row.severity,
      category: row.category,
      installDate: row.install_date ? new Date(row.install_date) : null,
      installedOn: row.installed_on,
      sizeBytes: row.size_bytes ? parseInt(row.size_bytes) : null,
      status: row.status,
    };

    if (row.patch_type === 'installed') {
      installed.push(patch);
    } else {
      pending.push(patch);
    }
  }

  return { installed, pending, lastFetched };
}

// Get synced alerts from local DB
export async function getLocalAlerts(
  userId: string,
  options: {
    deviceId?: string;
    customerId?: string;
    severity?: string;
    resolved?: boolean;
    ticketId?: string;
    limit?: number;
  } = {}
): Promise<Array<{
  id: string;
  ninjaUid: string;
  deviceName: string | null;
  organizationName: string | null;
  customerName: string | null;
  severity: string;
  priority: string;
  message: string;
  sourceType: string | null;
  sourceName: string | null;
  activityTime: Date;
  createdAt: Date;
  resolved: boolean;
  resolvedAt: Date | null;
  ticketId: string | null;
}>> {
  let sql = `
    SELECT
      a.id, a.ninja_uid, a.severity, a.priority, a.message,
      a.source_type, a.source_name, a.activity_time, a.created_at,
      a.resolved, a.resolved_at, a.ticket_id,
      d.system_name as device_name, o.name as organization_name, c.name as customer_name
    FROM ninjarmm_alerts a
    LEFT JOIN ninjarmm_devices d ON a.device_id = d.id
    LEFT JOIN ninjarmm_organizations o ON d.organization_id = o.id
    LEFT JOIN customers c ON o.customer_id = c.id
    WHERE a.user_id = $1
  `;

  const params: any[] = [userId];
  let paramCount = 2;

  if (options.deviceId) {
    sql += ` AND a.device_id = $${paramCount++}`;
    params.push(options.deviceId);
  }

  if (options.customerId) {
    sql += ` AND o.customer_id = $${paramCount++}`;
    params.push(options.customerId);
  }

  if (options.severity) {
    sql += ` AND a.severity = $${paramCount++}`;
    params.push(options.severity);
  }

  if (options.resolved !== undefined) {
    sql += ` AND a.resolved = $${paramCount++}`;
    params.push(options.resolved);
  }

  if (options.ticketId) {
    sql += ` AND a.ticket_id = $${paramCount++}`;
    params.push(options.ticketId);
  }

  sql += ` ORDER BY a.activity_time DESC`;

  if (options.limit) {
    sql += ` LIMIT $${paramCount++}`;
    params.push(options.limit);
  }

  const result = await query(sql, params);

  return result.rows.map(row => ({
    id: row.id,
    ninjaUid: row.ninja_uid,
    deviceName: row.device_name,
    organizationName: row.organization_name,
    customerName: row.customer_name,
    severity: row.severity,
    priority: row.priority,
    message: row.message,
    sourceType: row.source_type,
    sourceName: row.source_name,
    activityTime: new Date(row.activity_time),
    createdAt: new Date(row.created_at),
    resolved: row.resolved,
    resolvedAt: row.resolved_at ? new Date(row.resolved_at) : null,
    ticketId: row.ticket_id,
  }));
}

// ============================================
// Customer Linking
// ============================================

// Link a NinjaRMM organization to a customer
export async function linkOrganizationToCustomer(
  userId: string,
  organizationId: string,
  customerId: string
): Promise<void> {
  // First, clear any existing organization link for this customer
  await query(
    `UPDATE customers
     SET ninjarmm_organization_id = NULL
     WHERE ninjarmm_organization_id = $1 AND user_id = $2`,
    [organizationId, userId]
  );

  // Update organization's customer reference
  await query(
    `UPDATE ninjarmm_organizations
     SET customer_id = $1
     WHERE id = $2 AND user_id = $3`,
    [customerId, organizationId, userId]
  );

  // Also update customer's organization reference (for customer portal)
  await query(
    `UPDATE customers
     SET ninjarmm_organization_id = $1
     WHERE id = $2 AND user_id = $3`,
    [organizationId, customerId, userId]
  );
}

// Unlink organization from customer
export async function unlinkOrganizationFromCustomer(
  userId: string,
  organizationId: string
): Promise<void> {
  // Get the customer ID first
  const result = await query(
    `SELECT customer_id FROM ninjarmm_organizations WHERE id = $1 AND user_id = $2`,
    [organizationId, userId]
  );

  const customerId = result.rows[0]?.customer_id;

  // Update organization
  await query(
    `UPDATE ninjarmm_organizations
     SET customer_id = NULL
     WHERE id = $1 AND user_id = $2`,
    [organizationId, userId]
  );

  // Also clear customer's organization reference
  if (customerId) {
    await query(
      `UPDATE customers
       SET ninjarmm_organization_id = NULL
       WHERE id = $1 AND user_id = $2`,
      [customerId, userId]
    );
  }
}

// ============================================
// Alert to Ticket Conversion
// ============================================

// Mark alert as resolved
export async function markAlertResolved(
  userId: string,
  alertId: string,
  ticketId?: string
): Promise<void> {
  await query(
    `UPDATE ninjarmm_alerts
     SET resolved = true, resolved_at = NOW(), ticket_id = $1
     WHERE id = $2 AND user_id = $3`,
    [ticketId || null, alertId, userId]
  );
}

// ============================================
// Vulnerabilities
// ============================================

export interface NinjaRMMVulnerability {
  id: string;
  cveId: string;
  cveDescription: string | null;
  cvePublishedDate: string | null;
  severity: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  cvssScore: number | null;
  cvssVector: string | null;
  softwareName: string | null;
  softwareVendor: string | null;
  softwareVersion: string | null;
  status: 'open' | 'patched' | 'ignored' | 'false_positive';
  firstSeenAt: string;
  lastSeenAt: string;
  patchedAt: string | null;
  deviceId: string;
  deviceName: string | null;
  organizationName: string | null;
  ticketId: string | null;
}

export interface VulnerabilitySummary {
  total: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  open: number;
  patched: number;
  affectedDevices: number;
}

// Candidate public-API v2 endpoints for native CVE/vulnerability data.
// NinjaOne's web UI reads these from the internal /swb/s4/vulnerability-mgmt/* API
// (session-auth, org-scoped) which is NOT reachable via our OAuth2 token. The public
// API surface is uncertain, so we probe known/plausible paths and report which (if any)
// actually responds. Order matters: first non-404 wins.
const VULN_ENDPOINT_CANDIDATES = (deviceId: number): string[] => [
  `/device/${deviceId}/software/cves`,
  `/device/${deviceId}/cves`,
  `/device/${deviceId}/vulnerabilities`,
];

// Fetch vulnerabilities from NinjaRMM API for a device.
// Returns the data plus a diagnostic so the sync can distinguish "endpoint not found"
// (wrong/missing public-API path) from "endpoint OK but device has 0 CVEs".
export async function fetchDeviceVulnerabilities(
  userId: string,
  deviceId: number
): Promise<{ data: any[]; endpoint?: string; error?: string }> {
  const config = await getConfig(userId);
  if (!config) {
    throw new Error('NinjaRMM not configured');
  }

  let lastError = '';
  for (const endpoint of VULN_ENDPOINT_CANDIDATES(deviceId)) {
    try {
      const data = await ninjaFetch(config, endpoint);
      // Endpoint responded — this is the working path.
      console.log(`[Vuln] device ${deviceId}: endpoint ${endpoint} OK, ${Array.isArray(data) ? data.length : 0} item(s)`);
      return { data: Array.isArray(data) ? data : (data ? [data] : []), endpoint };
    } catch (error: any) {
      lastError = error.message || String(error);
      const is404 = /\b404\b/.test(lastError);
      console.error(`[Vuln] device ${deviceId}: endpoint ${endpoint} failed${is404 ? ' (404)' : ''}: ${lastError}`);
      // On 404 keep probing the next candidate; on other errors stop (e.g. 401/403/500).
      if (!is404) break;
    }
  }
  return { data: [], error: lastError };
}

// Sync vulnerabilities for all devices
export async function syncVulnerabilities(userId: string): Promise<{
  synced: number;
  errors: number;
  newVulnerabilities: number;
  workingEndpoint: string | null;
  fetchErrors: string[];
}> {
  const config = await getConfig(userId);
  if (!config) {
    throw new Error('NinjaRMM not configured');
  }

  // Get organization_id for the user
  const orgResult = await query(
    'SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1',
    [userId]
  );
  const organizationId = orgResult.rows[0]?.organization_id || null;

  // Get all devices
  const devicesResult = await query(
    'SELECT id, ninja_id, display_name FROM ninjarmm_devices WHERE user_id = $1',
    [userId]
  );

  let synced = 0;
  let errors = 0;
  let newVulnerabilities = 0;
  let workingEndpoint: string | null = null;
  const fetchErrors = new Set<string>();

  for (const device of devicesResult.rows) {
    try {
      const { data: vulnerabilities, endpoint, error } = await fetchDeviceVulnerabilities(userId, device.ninja_id);
      if (endpoint) workingEndpoint = endpoint;
      if (error) fetchErrors.add(error);

      for (const vuln of vulnerabilities) {
        // Map severity from CVSS score
        let severity: string = 'NONE';
        const cvssScore = vuln.cvssScore || vuln.cvss?.baseScore || 0;
        if (cvssScore >= 9.0) severity = 'CRITICAL';
        else if (cvssScore >= 7.0) severity = 'HIGH';
        else if (cvssScore >= 4.0) severity = 'MEDIUM';
        else if (cvssScore > 0) severity = 'LOW';

        // Upsert vulnerability
        const result = await query(`
          INSERT INTO ninjarmm_vulnerabilities (
            user_id, organization_id, device_id, cve_id, cve_description,
            cve_published_date, severity, cvss_score, cvss_vector,
            software_name, software_vendor, software_version,
            ninja_vulnerability_id, last_seen_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
          ON CONFLICT (device_id, cve_id) DO UPDATE SET
            cve_description = EXCLUDED.cve_description,
            severity = EXCLUDED.severity,
            cvss_score = EXCLUDED.cvss_score,
            cvss_vector = EXCLUDED.cvss_vector,
            software_name = EXCLUDED.software_name,
            software_version = EXCLUDED.software_version,
            last_seen_at = NOW(),
            updated_at = NOW()
          RETURNING (xmax = 0) AS is_new
        `, [
          userId,
          organizationId,
          device.id,
          vuln.cveId || vuln.cve?.id || 'UNKNOWN',
          vuln.cveDescription || vuln.cve?.description || null,
          vuln.cvePublishedDate || vuln.cve?.publishedDate || null,
          severity,
          cvssScore || null,
          vuln.cvssVector || vuln.cvss?.vector || null,
          vuln.softwareName || vuln.product?.name || null,
          vuln.softwareVendor || vuln.product?.vendor || null,
          vuln.softwareVersion || vuln.product?.version || null,
          vuln.id || null,
        ]);

        if (result.rows[0]?.is_new) {
          newVulnerabilities++;
        }
      }
      synced++;
    } catch (error: any) {
      console.error(`Error syncing vulnerabilities for device ${device.id}:`, error.message);
      errors++;
    }
  }

  if (!workingEndpoint && fetchErrors.size > 0) {
    console.error(`[Vuln] No working vulnerability endpoint found across ${synced} device(s). Errors: ${[...fetchErrors].join(' | ')}`);
  }

  return { synced, errors, newVulnerabilities, workingEndpoint, fetchErrors: [...fetchErrors] };
}

// Get vulnerabilities from local database
export async function getLocalVulnerabilities(
  userId: string,
  options: {
    status?: string;
    severity?: string;
    deviceId?: string;
    organizationId?: string;
    cveId?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{ vulnerabilities: NinjaRMMVulnerability[]; total: number }> {
  const conditions: string[] = ['v.user_id = $1'];
  const params: any[] = [userId];
  let paramCount = 2;

  if (options.status) {
    conditions.push(`v.status = $${paramCount++}`);
    params.push(options.status);
  }
  if (options.severity) {
    conditions.push(`v.severity = $${paramCount++}`);
    params.push(options.severity);
  }
  if (options.deviceId) {
    conditions.push(`v.device_id = $${paramCount++}`);
    params.push(options.deviceId);
  }
  if (options.organizationId) {
    conditions.push(`v.organization_id = $${paramCount++}`);
    params.push(options.organizationId);
  }
  if (options.cveId) {
    conditions.push(`v.cve_id ILIKE $${paramCount++}`);
    params.push(`%${options.cveId}%`);
  }

  const whereClause = conditions.join(' AND ');
  const limit = Math.min(options.limit || 50, 200);
  const offset = options.offset || 0;

  // Get total count
  const countResult = await query(
    `SELECT COUNT(*) FROM ninjarmm_vulnerabilities v WHERE ${whereClause}`,
    params
  );
  const total = parseInt(countResult.rows[0]?.count) || 0;

  // Get vulnerabilities with device info
  const result = await query(`
    SELECT
      v.id, v.cve_id, v.cve_description, v.cve_published_date,
      v.severity, v.cvss_score, v.cvss_vector,
      v.software_name, v.software_vendor, v.software_version,
      v.status, v.first_seen_at, v.last_seen_at, v.patched_at,
      v.device_id, v.ticket_id,
      d.display_name AS device_name,
      o.name AS organization_name
    FROM ninjarmm_vulnerabilities v
    LEFT JOIN ninjarmm_devices d ON d.id = v.device_id
    LEFT JOIN ninjarmm_organizations o ON o.id = d.organization_id
    WHERE ${whereClause}
    ORDER BY
      CASE v.severity
        WHEN 'CRITICAL' THEN 1
        WHEN 'HIGH' THEN 2
        WHEN 'MEDIUM' THEN 3
        WHEN 'LOW' THEN 4
        ELSE 5
      END,
      v.cvss_score DESC NULLS LAST,
      v.last_seen_at DESC
    LIMIT $${paramCount++} OFFSET $${paramCount}
  `, [...params, limit, offset]);

  return {
    vulnerabilities: result.rows.map(row => ({
      id: row.id,
      cveId: row.cve_id,
      cveDescription: row.cve_description,
      cvePublishedDate: row.cve_published_date,
      severity: row.severity,
      cvssScore: row.cvss_score ? parseFloat(row.cvss_score) : null,
      cvssVector: row.cvss_vector,
      softwareName: row.software_name,
      softwareVendor: row.software_vendor,
      softwareVersion: row.software_version,
      status: row.status,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      patchedAt: row.patched_at,
      deviceId: row.device_id,
      deviceName: row.device_name,
      organizationName: row.organization_name,
      ticketId: row.ticket_id,
    })),
    total,
  };
}

// Get vulnerability summary/statistics
export async function getVulnerabilitySummary(userId: string): Promise<VulnerabilitySummary> {
  const result = await query(`
    SELECT
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE severity = 'CRITICAL') AS critical,
      COUNT(*) FILTER (WHERE severity = 'HIGH') AS high,
      COUNT(*) FILTER (WHERE severity = 'MEDIUM') AS medium,
      COUNT(*) FILTER (WHERE severity = 'LOW') AS low,
      COUNT(*) FILTER (WHERE status = 'open') AS open,
      COUNT(*) FILTER (WHERE status = 'patched') AS patched,
      COUNT(DISTINCT device_id) AS affected_devices
    FROM ninjarmm_vulnerabilities
    WHERE user_id = $1
  `, [userId]);

  const row = result.rows[0];
  return {
    total: parseInt(row?.total) || 0,
    critical: parseInt(row?.critical) || 0,
    high: parseInt(row?.high) || 0,
    medium: parseInt(row?.medium) || 0,
    low: parseInt(row?.low) || 0,
    open: parseInt(row?.open) || 0,
    patched: parseInt(row?.patched) || 0,
    affectedDevices: parseInt(row?.affected_devices) || 0,
  };
}

// Update vulnerability status
export async function updateVulnerabilityStatus(
  userId: string,
  vulnerabilityId: string,
  status: 'open' | 'patched' | 'ignored' | 'false_positive',
  reason?: string
): Promise<void> {
  const updates: string[] = ['status = $1', 'updated_at = NOW()'];
  const params: any[] = [status];
  let paramCount = 2;

  if (status === 'patched') {
    updates.push(`patched_at = NOW()`);
  } else if (status === 'ignored' || status === 'false_positive') {
    updates.push(`ignored_at = NOW()`);
    if (reason) {
      updates.push(`ignored_reason = $${paramCount++}`);
      params.push(reason);
    }
  }

  params.push(vulnerabilityId, userId);

  await query(`
    UPDATE ninjarmm_vulnerabilities
    SET ${updates.join(', ')}
    WHERE id = $${paramCount++} AND user_id = $${paramCount}
  `, params);
}

// Link vulnerability to ticket
export async function linkVulnerabilityToTicket(
  userId: string,
  vulnerabilityId: string,
  ticketId: string
): Promise<void> {
  await query(`
    UPDATE ninjarmm_vulnerabilities
    SET ticket_id = $1, updated_at = NOW()
    WHERE id = $2 AND user_id = $3
  `, [ticketId, vulnerabilityId, userId]);
}

// Get sync status
export async function getSyncStatus(userId: string): Promise<{
  lastSync: Date | null;
  organizationCount: number;
  deviceCount: number;
  alertCount: number;
  unresolvedAlertCount: number;
  vulnerabilityCount: number;
  criticalVulnerabilityCount: number;
}> {
  const config = await getConfig(userId);

  const countsResult = await query(
    `SELECT
      (SELECT COUNT(*) FROM ninjarmm_organizations WHERE user_id = $1) as org_count,
      (SELECT COUNT(*) FROM ninjarmm_devices WHERE user_id = $1) as device_count,
      (SELECT COUNT(*) FROM ninjarmm_alerts WHERE user_id = $1) as alert_count,
      (SELECT COUNT(*) FROM ninjarmm_alerts WHERE user_id = $1 AND resolved = false) as unresolved_count,
      (SELECT COUNT(*) FROM ninjarmm_vulnerabilities WHERE user_id = $1 AND status = 'open') as vuln_count,
      (SELECT COUNT(*) FROM ninjarmm_vulnerabilities WHERE user_id = $1 AND status = 'open' AND severity IN ('CRITICAL', 'HIGH')) as critical_vuln_count`,
    [userId]
  );

  const row = countsResult.rows[0];

  return {
    lastSync: config?.lastSyncAt || null,
    organizationCount: parseInt(row?.org_count) || 0,
    deviceCount: parseInt(row?.device_count) || 0,
    alertCount: parseInt(row?.alert_count) || 0,
    unresolvedAlertCount: parseInt(row?.unresolved_count) || 0,
    vulnerabilityCount: parseInt(row?.vuln_count) || 0,
    criticalVulnerabilityCount: parseInt(row?.critical_vuln_count) || 0,
  };
}

// ============================================
// Diagnose & device-health Aggregatzähler
// ============================================

export interface DiagnosticResult {
  endpoint: string;
  label: string;
  ok: boolean;
  detail: string;
}

/**
 * Probiert die wichtigsten Public-API-Endpoints mit dem gespeicherten
 * OAuth-Token durch (analog zur E-Mail-Diagnose). Zeigt pro Endpoint, ob er
 * erreichbar ist und was er liefert — inklusive der Vulnerability-Kandidaten,
 * die laut offizieller Spec 404 liefern MÜSSEN (Beleg der API-Limitierung).
 */
export async function runDiagnostics(userId: string): Promise<DiagnosticResult[]> {
  const config = await getConfig(userId);
  if (!config?.accessToken) {
    return [{ endpoint: '-', label: 'Konfiguration', ok: false, detail: 'NinjaRMM ist nicht verbunden (kein OAuth-Token)' }];
  }

  const probes: Array<{ endpoint: string; label: string; describe: (data: any) => string }> = [
    { endpoint: '/organizations?pageSize=1', label: 'Organisationen', describe: (d) => `${Array.isArray(d) ? d.length : 0}+ Organisation(en) lesbar` },
    { endpoint: '/devices?pageSize=1', label: 'Geräte', describe: (d) => `${Array.isArray(d) ? d.length : 0}+ Gerät(e) lesbar` },
    { endpoint: '/alerts?pageSize=1', label: 'Alerts', describe: (d) => `${Array.isArray(d) ? d.length : 0}+ Alert(s) lesbar` },
    {
      endpoint: '/queries/device-health?pageSize=5',
      label: 'Device-Health (Vulnerability-Zähler)',
      describe: (d) => {
        const results = d?.results || [];
        const withCounts = results.filter((r: any) =>
          r.criticalVulnerabilityCount != null || r.highVulnerabilityCount != null
        ).length;
        return `${results.length} Gerät(e) geliefert, ${withCounts} mit Vulnerability-Zählern`;
      },
    },
    { endpoint: '/queries/antivirus-status?pageSize=1', label: 'Antivirus-Status', describe: () => 'lesbar' },
    { endpoint: '/queries/os-patches?pageSize=1', label: 'OS-Patches', describe: () => 'lesbar' },
    // Erwartete 404s — dokumentieren die API-Limitierung für CVE-Details
    { endpoint: '/vulnerability/scan-groups', label: 'Vulnerability Scan-Groups (nur CSV-Import)', describe: (d) => `${Array.isArray(d) ? d.length : 0} Scan-Group(s)` },
  ];

  const results: DiagnosticResult[] = [];
  for (const probe of probes) {
    try {
      const data = await ninjaFetch(config, probe.endpoint);
      results.push({ endpoint: probe.endpoint, label: probe.label, ok: true, detail: probe.describe(data) });
    } catch (error: any) {
      results.push({
        endpoint: probe.endpoint,
        label: probe.label,
        ok: false,
        detail: (error.message || 'Fehler').slice(0, 200),
      });
    }
  }
  return results;
}

export interface HealthSyncResult {
  devicesUpdated: number;
  devicesWithVulns: number;
  error?: string;
}

/**
 * Synct die Vulnerability-Aggregatzähler pro Gerät aus /queries/device-health
 * in ninjarmm_devices. Das ist die EINZIGE per Public API lesbare
 * Vulnerability-Information (CVE-Details: nur im NinjaOne-Portal).
 */
export async function syncDeviceHealthCounts(userId: string): Promise<HealthSyncResult> {
  const config = await getConfig(userId);
  if (!config?.accessToken) {
    return { devicesUpdated: 0, devicesWithVulns: 0, error: 'Nicht verbunden' };
  }

  let updated = 0;
  let withVulns = 0;
  let cursor: string | null = null;
  let pages = 0;

  try {
    do {
      const path = `/queries/device-health?pageSize=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const data: any = await ninjaFetch(config, path);
      const results: any[] = data?.results || [];

      for (const r of results) {
        const deviceId = r.deviceId ?? r.id;
        if (deviceId == null) continue;

        const critical = r.criticalVulnerabilityCount ?? null;
        const high = r.highVulnerabilityCount ?? null;
        const medium = r.mediumVulnerabilityCount ?? null;
        const low = r.lowVulnerabilityCount ?? null;
        const health = r.healthStatus ?? r.health ?? null;

        const res = await query(
          `UPDATE ninjarmm_devices
           SET critical_vuln_count = $1, high_vuln_count = $2,
               medium_vuln_count = $3, low_vuln_count = $4,
               health_status = $5, health_synced_at = NOW()
           WHERE user_id = $6 AND ninja_device_id = $7`,
          [critical, high, medium, low, health, userId, String(deviceId)]
        );
        if ((res.rowCount ?? 0) > 0) {
          updated++;
          if ((critical || 0) + (high || 0) + (medium || 0) + (low || 0) > 0) withVulns++;
        }
      }

      cursor = data?.cursor?.name || data?.cursor || null;
      pages++;
    } while (cursor && pages < 50);

    console.log(`NinjaRMM device-health sync (user ${userId}): ${updated} Geräte aktualisiert, ${withVulns} mit Schwachstellen`);
    return { devicesUpdated: updated, devicesWithVulns: withVulns };
  } catch (error: any) {
    console.error(`NinjaRMM device-health sync fehlgeschlagen: ${error.message}`);
    return { devicesUpdated: updated, devicesWithVulns: withVulns, error: error.message };
  }
}
