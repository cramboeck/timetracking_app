import { sanitizeErrorMessage } from '../utils/sanitizeError';
import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { query } from '../config/database';
import * as ninjaService from '../services/ninjarmmService';
import { sendPushToUser } from '../services/pushNotifications';
import { emitSSEEvent } from './sse';
import { computeAlertKey, severityRank } from '../utils/alertKey';
import { logTicketActivity } from './tickets/shared';

const router = express.Router();

// ============================================================================
// Zod validation schemas
// ============================================================================

// instanceUrl nur https und nur echte NinjaOne-Hosts: Der Server fetcht diese
// URL serverseitig (OAuth + Diagnose-Probe) — eine freie URL wäre SSRF auf
// interne Dienste/Metadaten-Endpoints inkl. Antwort-Readback.
const NINJA_HOST_SUFFIXES = ['.ninjarmm.com', '.ninjaone.com'];
const isAllowedNinjaUrl = (value: string): boolean => {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return NINJA_HOST_SUFFIXES.some(s => host.endsWith(s) || host === s.slice(1));
  } catch {
    return false;
  }
};

const configSchema = z.object({
  clientId: z.string().max(200).optional(),
  clientSecret: z.string().max(500).optional(),
  instanceUrl: z.string().url().max(500)
    .refine(isAllowedNinjaUrl, 'instanceUrl muss eine https-URL auf *.ninjarmm.com oder *.ninjaone.com sein')
    .optional().or(z.literal('')),
  autoSyncDevices: z.boolean().optional(),
  syncIntervalMinutes: z.number().int().min(1).max(1440).optional(),
});

const linkCustomerSchema = z.object({
  customerId: z.string().uuid().optional().nullable(),
});

const resolveAlertSchema = z.object({
  ticketId: z.string().uuid().optional(),
  resetInNinja: z.boolean().optional(),
});

// matchField-Werte = validMatchFields im POST-Handler + Matcher-Logik
// (source_name/condition_name/severity fehlten — 3 von 5 UI-Optionen
// wurden abgelehnt). 'source_type'/'all' bleiben für Altbestand erlaubt.
const exclusionRuleSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(1000).optional().nullable(),
  matchType: z.enum(['contains', 'equals', 'starts_with', 'ends_with', 'regex']).optional(),
  matchField: z.enum(['message', 'device_name', 'source_name', 'condition_name', 'severity', 'source_type', 'all']).optional(),
  matchValue: z.string().min(1).max(500),
  isActive: z.boolean().optional(),
});

const testExclusionSchema = z.object({
  matchField: z.enum(['message', 'device_name', 'source_name', 'condition_name', 'severity', 'source_type', 'all']).optional(),
  matchType: z.enum(['contains', 'equals', 'starts_with', 'ends_with', 'regex']).optional(),
});

// Helper function to parse Unix timestamps (handles both seconds and milliseconds)
function parseTimestamp(timestamp: number | string | null | undefined): Date {
  if (!timestamp) return new Date();

  const ts = typeof timestamp === 'string' ? parseFloat(timestamp) : timestamp;
  if (isNaN(ts) || ts <= 0) return new Date();

  // If timestamp is less than 10^12 (before year 2001 in ms, but year 2286 in seconds),
  // it's likely in seconds - convert to milliseconds
  // A timestamp of 1000000000000 ms = Sep 9, 2001
  // A timestamp of 1000000000 seconds = Sep 9, 2001
  if (ts < 10000000000) {
    return new Date(ts * 1000);
  }
  return new Date(ts);
}

// Middleware to check if NinjaRMM feature is enabled
async function requireNinjaFeature(req: AuthRequest, res: Response, next: Function) {
  try {
    const userId = req.user!.id;
    const result = await query(
      "SELECT feature_flags->>'ninja_rmm_enabled' as ninja_enabled FROM users WHERE id = $1",
      [userId]
    );

    const ninjaEnabled = result.rows[0]?.ninja_enabled === 'true';

    if (!ninjaEnabled) {
      return res.status(403).json({
        success: false,
        error: 'NinjaRMM feature is not enabled for your account',
        code: 'FEATURE_NOT_ENABLED',
      });
    }

    next();
  } catch (error) {
    console.error('Feature check error:', error);
    res.status(500).json({ success: false, error: 'Failed to check feature access' });
  }
}

// ============================================
// Configuration
// ============================================

// GET /api/ninjarmm/config - Get NinjaRMM configuration
// GET /api/ninjarmm/diagnose - Public-API-Endpoints mit gespeichertem Token
// durchproben (analog E-Mail-Diagnose). Zeigt auch, welche Vulnerability-
// Endpoints laut Spec fehlen (Beleg der CVE-Limitierung).
router.get('/diagnose', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const results = await ninjaService.runDiagnostics(req.user!.id);
    res.json({ success: true, data: results });
  } catch (error: any) {
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/sync-health - device-health Zähler manuell syncen
router.post('/sync-health', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const result = await ninjaService.syncDeviceHealthCounts(req.user!.id);
    res.json({ success: !result.error, data: result, error: result.error });
  } catch (error: any) {
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/device-health-summary - Geräte mit Vulnerability-Zählern (aus DB)
router.get('/device-health-summary', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const result = await query(
      `SELECT d.id, d.system_name, d.dns_name, d.os_name, d.offline,
              d.critical_vuln_count, d.high_vuln_count, d.medium_vuln_count, d.low_vuln_count,
              d.health_status, d.health_synced_at,
              o.name AS organization_name
       FROM ninjarmm_devices d
       LEFT JOIN ninjarmm_organizations o ON o.id = d.organization_id
       WHERE d.user_id = $1
         AND (COALESCE(d.critical_vuln_count,0) + COALESCE(d.high_vuln_count,0)
            + COALESCE(d.medium_vuln_count,0) + COALESCE(d.low_vuln_count,0)) > 0
       ORDER BY COALESCE(d.critical_vuln_count,0) DESC, COALESCE(d.high_vuln_count,0) DESC
       LIMIT 500`,
      [req.user!.id]
    );
    res.json({
      success: true,
      data: result.rows.map((r: any) => ({
        id: r.id,
        systemName: r.system_name,
        dnsName: r.dns_name,
        osName: r.os_name,
        offline: r.offline,
        organizationName: r.organization_name,
        critical: r.critical_vuln_count ?? 0,
        high: r.high_vuln_count ?? 0,
        medium: r.medium_vuln_count ?? 0,
        low: r.low_vuln_count ?? 0,
        healthStatus: r.health_status,
        syncedAt: r.health_synced_at,
      })),
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

router.get('/config', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const config = await ninjaService.getConfig(userId);

    res.json({
      success: true,
      data: config ? {
        instanceUrl: config.instanceUrl,
        clientId: config.clientId ? '••••••••' : null,
        hasClientId: !!config.clientId,
        hasClientSecret: !!config.clientSecret,
        isConnected: !!config.accessToken,
        tokenExpiresAt: config.tokenExpiresAt,
        autoSyncDevices: config.autoSyncDevices,
        syncIntervalMinutes: config.syncIntervalMinutes,
        lastSyncAt: config.lastSyncAt,
      } : null,
    });
  } catch (error: any) {
    console.error('Get NinjaRMM config error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// PUT /api/ninjarmm/config - Save NinjaRMM configuration
router.put('/config', authenticateToken, requireNinjaFeature, validate(configSchema), async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { clientId, clientSecret, instanceUrl, autoSyncDevices, syncIntervalMinutes } = req.body;

    const config = await ninjaService.saveConfig(userId, {
      clientId,
      clientSecret,
      instanceUrl,
      autoSyncDevices,
      syncIntervalMinutes,
    });

    res.json({
      success: true,
      data: {
        instanceUrl: config.instanceUrl,
        hasClientId: !!config.clientId,
        hasClientSecret: !!config.clientSecret,
        isConnected: !!config.accessToken,
        autoSyncDevices: config.autoSyncDevices,
        syncIntervalMinutes: config.syncIntervalMinutes,
      },
    });
  } catch (error: any) {
    console.error('Save NinjaRMM config error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// OAuth2 Authentication
// ============================================

// GET /api/ninjarmm/auth-url - Get OAuth2 authorization URL
router.get('/auth-url', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const config = await ninjaService.getConfig(userId);

    if (!config?.clientId) {
      return res.status(400).json({
        success: false,
        error: 'NinjaRMM client ID not configured',
      });
    }

    // Build redirect URI based on request
    const protocol = req.headers['x-forwarded-proto'] || req.protocol;
    const host = req.headers['x-forwarded-host'] || req.get('host');
    const redirectUri = `${protocol}://${host}/api/ninjarmm/callback`;

    // Generate state for CSRF protection
    const state = Buffer.from(JSON.stringify({ userId, timestamp: Date.now() })).toString('base64');

    const authUrl = ninjaService.getAuthorizationUrl(
      config.clientId,
      redirectUri,
      config.instanceUrl,
      state
    );

    res.json({
      success: true,
      data: { authUrl, redirectUri },
    });
  } catch (error: any) {
    console.error('Get auth URL error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/callback - OAuth2 callback handler
router.get('/callback', async (req: express.Request, res: Response) => {
  try {
    const { code, state, error: oauthError } = req.query;

    if (oauthError) {
      console.error('OAuth error:', oauthError);
      return res.redirect('/settings?ninja_error=' + encodeURIComponent(String(oauthError)));
    }

    if (!code || !state) {
      return res.redirect('/settings?ninja_error=missing_params');
    }

    // Decode state
    let stateData: { userId: string; timestamp: number };
    try {
      stateData = JSON.parse(Buffer.from(String(state), 'base64').toString());
    } catch {
      return res.redirect('/settings?ninja_error=invalid_state');
    }

    // Check state is not too old (5 minutes)
    if (Date.now() - stateData.timestamp > 5 * 60 * 1000) {
      return res.redirect('/settings?ninja_error=expired_state');
    }

    // Build redirect URI
    const protocol = req.headers['x-forwarded-proto'] || req.protocol;
    const host = req.headers['x-forwarded-host'] || req.get('host');
    const redirectUri = `${protocol}://${host}/api/ninjarmm/callback`;

    // Exchange code for tokens
    const result = await ninjaService.exchangeCodeForTokens(
      stateData.userId,
      String(code),
      redirectUri
    );

    if (!result.success) {
      return res.redirect('/settings?ninja_error=' + encodeURIComponent(result.error || 'unknown'));
    }

    // Redirect back to settings with success
    res.redirect('/settings?ninja_connected=true');
  } catch (error: any) {
    console.error('OAuth callback error:', error);
    res.redirect('/settings?ninja_error=' + encodeURIComponent(error.message));
  }
});

// POST /api/ninjarmm/disconnect - Disconnect from NinjaRMM
router.post('/disconnect', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    await ninjaService.disconnect(userId);

    res.json({ success: true });
  } catch (error: any) {
    console.error('Disconnect error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/test - Test NinjaRMM connection
router.get('/test', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const result = await ninjaService.testConnection(userId);

    res.json({
      success: result.success,
      data: result.success ? {
        organizationCount: result.organizationCount,
        deviceCount: result.deviceCount,
      } : undefined,
      error: result.error,
    });
  } catch (error: any) {
    console.error('Test connection error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Sync Operations
// ============================================

// POST /api/ninjarmm/sync - Sync all data from NinjaRMM
router.post('/sync', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const result = await ninjaService.syncAll(userId);

    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Sync error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/sync-status - Get sync status
router.get('/sync-status', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const status = await ninjaService.getSyncStatus(userId);

    res.json({
      success: true,
      data: status,
    });
  } catch (error: any) {
    console.error('Get sync status error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Organizations
// ============================================

// GET /api/ninjarmm/organizations - Get synced organizations
router.get('/organizations', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const organizations = await ninjaService.getLocalOrganizations(userId);

    res.json({
      success: true,
      data: organizations,
    });
  } catch (error: any) {
    console.error('Get organizations error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// PUT /api/ninjarmm/organizations/:id/link - Link organization to customer
router.put('/organizations/:id/link', authenticateToken, requireNinjaFeature, validate(linkCustomerSchema), async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;
    const { customerId } = req.body;

    if (customerId) {
      await ninjaService.linkOrganizationToCustomer(userId, id, customerId);
    } else {
      await ninjaService.unlinkOrganizationFromCustomer(userId, id);
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error('Link organization error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Devices
// ============================================

// GET /api/ninjarmm/devices - Get synced devices
router.get('/devices', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { organizationId, customerId, nodeClass, offline, search, limit, offset } = req.query;

    const devices = await ninjaService.getLocalDevices(userId, {
      organizationId: organizationId as string,
      customerId: customerId as string,
      nodeClass: nodeClass as string,
      offline: offline === 'true' ? true : offline === 'false' ? false : undefined,
      search: search as string,
      limit: limit ? parseInt(limit as string) : undefined,
      offset: offset ? parseInt(offset as string) : undefined,
    });

    res.json({
      success: true,
      data: devices,
    });
  } catch (error: any) {
    console.error('Get devices error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/devices/:id - Get cached device by local ID
router.get('/devices/:id', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const result = await query(
      `SELECT d.id, d.ninja_id, d.system_name, d.display_name, d.node_class, d.os_name,
              d.last_contact AS last_contact_time, d.offline, d.last_logged_in_user, d.private_ip, d.public_ip,
              NULL::text AS processor_name,
              NULL::int AS processor_cores, NULL::numeric AS memory_gb, d.synced_at,
              o.name as organization_name, c.name as customer_name
       FROM ninjarmm_devices d
       LEFT JOIN ninjarmm_organizations o ON d.organization_id = o.id
       LEFT JOIN customers c ON o.customer_id = c.id
       WHERE d.id = $1 AND d.user_id = $2`,
      [id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    const row = result.rows[0];
    res.json({
      success: true,
      data: {
        id: row.id,
        ninjaId: row.ninja_id,
        systemName: row.system_name,
        displayName: row.display_name,
        nodeClass: row.node_class,
        osName: row.os_name,
        lastContactTime: row.last_contact_time,
        offline: row.offline,
        lastLoggedInUser: row.last_logged_in_user,
        privateIp: row.private_ip,
        publicIp: row.public_ip,
        processorName: row.processor_name,
        processorCores: row.processor_cores,
        memoryGb: row.memory_gb,
        syncedAt: row.synced_at,
        organizationName: row.organization_name,
        customerName: row.customer_name,
      },
    });
  } catch (error: any) {
    console.error('Get device error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/devices/:id/details - Get device details (live from NinjaRMM)
router.get('/devices/:id/details', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    // Get ninja_id from local device
    const result = await query(
      'SELECT ninja_id FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
      [id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    const ninjaId = result.rows[0].ninja_id;
    const device = await ninjaService.getDeviceWithDetails(userId, ninjaId);

    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found in NinjaRMM' });
    }

    res.json({
      success: true,
      data: device,
    });
  } catch (error: any) {
    console.error('Get device details error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/devices/:id/refresh - Fetch and save device details from NinjaRMM
router.post('/devices/:id/refresh', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    // Get existing device data including device_data JSON
    const result = await query(
      'SELECT ninja_id, ninja_device_id, device_data, os_name, manufacturer, model, serial_number FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
      [id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    const existingRow = result.rows[0];

    // Parse existing device_data to preserve it
    let existingDeviceData: any = {};
    try {
      existingDeviceData = typeof existingRow.device_data === 'string'
        ? JSON.parse(existingRow.device_data)
        : (existingRow.device_data || {});
    } catch (e) {
      console.log('Failed to parse existing device_data:', e);
    }

    // Try ninja_id first, fall back to ninja_device_id parsed as integer
    let ninjaId = existingRow.ninja_id;
    if (!ninjaId && existingRow.ninja_device_id) {
      ninjaId = parseInt(existingRow.ninja_device_id, 10);
    }

    if (!ninjaId || isNaN(ninjaId)) {
      return res.status(400).json({ success: false, error: 'Keine gültige NinjaRMM Device ID vorhanden' });
    }

    console.log(`Refreshing device details for ninja_id: ${ninjaId}`);
    const device = await ninjaService.getDeviceWithDetails(userId, ninjaId);

    if (!device) {
      return res.status(404).json({ success: false, error: 'Gerät nicht in NinjaRMM gefunden - möglicherweise gelöscht?' });
    }

    // Merge new data with existing data - only update if new value exists
    const mergedDeviceData = {
      ...existingDeviceData,
      ...device,
      // Preserve existing detailed info if new API didn't return it
      os: device.os || existingDeviceData.os,
      system: device.system || existingDeviceData.system,
      processor: device.processor || existingDeviceData.processor,
      memory: device.memory || existingDeviceData.memory,
      volumes: device.volumes || existingDeviceData.volumes,
      nics: device.nics || existingDeviceData.nics,
    };

    // Update local device - only update columns if we have new values, else keep existing
    await query(
      `UPDATE ninjarmm_devices SET
        os_name = COALESCE($1, os_name),
        manufacturer = COALESCE($2, manufacturer),
        model = COALESCE($3, model),
        serial_number = COALESCE($4, serial_number),
        last_logged_in_user = COALESCE($5, last_logged_in_user),
        public_ip = COALESCE($6, public_ip),
        device_data = $7,
        synced_at = NOW()
      WHERE id = $8 AND user_id = $9`,
      [
        device.os?.name || null,
        device.system?.manufacturer || null,
        device.system?.model || null,
        device.system?.serialNumber || null,
        device.lastLoggedInUser || null,
        device.publicIP || null,
        JSON.stringify(mergedDeviceData),
        id,
        userId,
      ]
    );

    // Fetch and return updated local device with device_data
    const updatedResult = await query(
      `SELECT
        d.id, d.ninja_id, d.system_name, d.display_name, d.node_class,
        d.offline, d.last_contact, d.public_ip, d.os_name,
        d.manufacturer, d.model, d.serial_number, d.last_logged_in_user, d.synced_at,
        d.device_data,
        o.name as organization_name, c.name as customer_name
      FROM ninjarmm_devices d
      JOIN ninjarmm_organizations o ON d.organization_id = o.id
      LEFT JOIN customers c ON o.customer_id = c.id
      WHERE d.id = $1 AND d.user_id = $2`,
      [id, userId]
    );

    if (updatedResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Device not found after update' });
    }

    const row = updatedResult.rows[0];

    // Parse device_data for additional details
    let deviceData: any = {};
    try {
      deviceData = typeof row.device_data === 'string' ? JSON.parse(row.device_data) : (row.device_data || {});
    } catch (e) {
      console.error('Failed to parse device_data:', e);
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

    // Extract private IP - check multiple possible locations in NinjaRMM data
    let privateIp: string | null = null;

    // First check if there's a direct privateIp/internalIp field on the device
    const directIp = deviceData.privateIp || deviceData.internalIp || deviceData.localIp || deviceData.ipAddress;
    if (typeof directIp === 'string' && directIp) {
      privateIp = directIp;
    }

    // If not found, search through NICs
    if (!privateIp && nicsInfo && Array.isArray(nicsInfo)) {
      for (const nic of nicsInfo) {
        if (!nic) continue;

        // Handle various NinjaRMM NIC data structures
        let ip: any = nic.ipAddress || nic.ip || nic.ipv4 || nic.address || '';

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
          privateIp = ip;
          break;
        }
      }
    }

    // Debug: Log the structure if no private IP found
    if (!privateIp && nicsInfo && nicsInfo.length > 0) {
      console.log('[DEBUG] NICs data structure for device:', row.system_name, JSON.stringify(nicsInfo[0], null, 2));
    }

    res.json({
      success: true,
      data: {
        id: row.id,
        ninjaId: row.ninja_id,
        organizationName: row.organization_name,
        customerName: row.customer_name,
        systemName: row.system_name,
        displayName: row.display_name,
        nodeClass: row.node_class,
        offline: row.offline,
        lastContact: row.last_contact ? new Date(row.last_contact).toISOString() : null,
        publicIp: row.public_ip,
        privateIp,
        osName: row.os_name,
        osVersion: osVersion,
        osBuild: osInfo.buildNumber || null,
        osArchitecture: osInfo.architecture || null,
        manufacturer: row.manufacturer || systemInfo.manufacturer,
        model: row.model || systemInfo.model,
        serialNumber: row.serial_number || systemInfo.serialNumber || systemInfo.biosSerialNumber,
        lastLoggedInUser: row.last_logged_in_user,
        processorName: processorInfo.name || null,
        processorCores: processorInfo.cores || null,
        memoryGb: memoryInfo.capacity ? Math.round(memoryInfo.capacity / (1024 * 1024 * 1024)) : null,
        syncedAt: new Date(row.synced_at).toISOString(),
      },
    });
  } catch (error: any) {
    console.error('Refresh device details error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Software Inventory
// ============================================

// GET /api/ninjarmm/devices/:id/software - Get cached software for a device
router.get('/devices/:id/software', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const { software, lastFetched } = await ninjaService.getDeviceSoftware(userId, id);

    res.json({
      success: true,
      data: {
        software,
        lastFetched,
        count: software.length,
      },
    });
  } catch (error: any) {
    console.error('Get device software error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/devices/:id/software/refresh - Fetch fresh software from NinjaRMM
router.post('/devices/:id/software/refresh', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const software = await ninjaService.fetchAndStoreDeviceSoftware(userId, id);

    res.json({
      success: true,
      data: {
        software,
        lastFetched: new Date(),
        count: software.length,
      },
    });
  } catch (error: any) {
    console.error('Refresh device software error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// OS Patches (Windows Updates)
// ============================================

// GET /api/ninjarmm/devices/:id/os-patches - Get cached OS patches
router.get('/devices/:id/os-patches', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const { installed, pending, lastFetched } = await ninjaService.getDeviceOSPatches(userId, id);

    res.json({
      success: true,
      data: {
        installed,
        pending,
        lastFetched,
        installedCount: installed.length,
        pendingCount: pending.length,
      },
    });
  } catch (error: any) {
    console.error('Get device OS patches error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/devices/:id/os-patches/refresh - Fetch fresh OS patches from NinjaRMM
router.post('/devices/:id/os-patches/refresh', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const { installed, pending } = await ninjaService.fetchAndStoreDeviceOSPatches(userId, id);

    res.json({
      success: true,
      data: {
        installed,
        pending,
        lastFetched: new Date(),
        installedCount: installed.length,
        pendingCount: pending.length,
      },
    });
  } catch (error: any) {
    console.error('Refresh device OS patches error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Alerts
// ============================================

// GET /api/ninjarmm/alerts - Get synced alerts
router.get('/alerts', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { deviceId, customerId, severity, resolved, ticketId, limit } = req.query;

    const alerts = await ninjaService.getLocalAlerts(userId, {
      deviceId: deviceId as string,
      customerId: customerId as string,
      severity: severity as string,
      resolved: resolved === 'true' ? true : resolved === 'false' ? false : undefined,
      ticketId: ticketId as string,
      limit: limit ? parseInt(limit as string) : undefined,
    });

    res.json({
      success: true,
      data: alerts,
    });
  } catch (error: any) {
    console.error('Get alerts error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/alerts/:id/resolve - Mark alert as resolved
router.post('/alerts/:id/resolve', authenticateToken, requireNinjaFeature, validate(resolveAlertSchema), async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;
    const { ticketId, resetInNinja } = req.body;

    await ninjaService.markAlertResolved(userId, id, ticketId);

    // Optionally reset the alert in NinjaRMM
    if (resetInNinja) {
      const result = await query(
        'SELECT ninja_uid FROM ninjarmm_alerts WHERE id = $1 AND user_id = $2',
        [id, userId]
      );
      if (result.rows.length > 0) {
        await ninjaService.resetAlert(userId, result.rows[0].ninja_uid);
      }
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error('Resolve alert error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/alerts/:id/create-ticket - Create ticket from alert
router.post('/alerts/:id/create-ticket', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    // Get alert details
    const alertResult = await query(
      `SELECT a.*, d.system_name, d.display_name, o.customer_id
       FROM ninjarmm_alerts a
       LEFT JOIN ninjarmm_devices d ON a.device_id = d.id
       LEFT JOIN ninjarmm_organizations o ON d.organization_id = o.id
       WHERE a.id = $1 AND a.user_id = $2`,
      [id, userId]
    );

    if (alertResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Alert not found' });
    }

    const alert = alertResult.rows[0];
    const deviceName = alert.display_name || alert.system_name || 'Unbekanntes Gerät';
    const severity = alert.severity || 'INFO';
    const priority = alert.priority || 'NORMAL';

    // Get organization_id for this user (ticket_sequences verwendet organization_id, nicht user_id)
    const orgIdResult = await query(
      `SELECT o.id FROM organizations o
       JOIN organization_members om ON o.id = om.organization_id
       WHERE om.user_id = $1 ORDER BY om.role = 'owner' DESC LIMIT 1`,
      [userId]
    );
    const organizationId = orgIdResult.rows[0]?.id;
    if (!organizationId) {
      throw new Error(`Keine Organisation für User ${userId} gefunden`);
    }

    // Get or create ticket sequence (organisation-basiert)
    await query(
      'INSERT INTO ticket_sequences (organization_id, last_number) VALUES ($1, 0) ON CONFLICT (organization_id) DO NOTHING',
      [organizationId]
    );

    // Increment and get next ticket number
    const seqResult = await query(
      'UPDATE ticket_sequences SET last_number = last_number + 1 WHERE organization_id = $1 RETURNING last_number',
      [organizationId]
    );
    const ticketNumber = `TKT-${String(seqResult.rows[0].last_number).padStart(6, '0')}`;

    // Create ticket
    const ticketId = uuidv4();
    await query(
      `INSERT INTO tickets (
        id, ticket_number, user_id, organization_id, customer_id, device_id, title, description,
        priority, status, source, ninja_alert_id, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        ticketId,
        ticketNumber,
        userId,
        organizationId,
        alert.customer_id,
        alert.device_id,
        `[${severity}] ${alert.message.substring(0, 100)}`,
        `Alert from NinjaRMM:\n\nGerät: ${deviceName}\nSeverity: ${severity}\nPriorität: ${priority}\nQuelle: ${alert.source_name || 'N/A'}\n\nNachricht:\n${alert.message}`,
        severity === 'CRITICAL' ? 'critical' : severity === 'MAJOR' ? 'high' : 'normal',
        'open',
        'ninja_alert',
        alert.ninja_uid,
      ]
    );

    // Mark alert as resolved with ticket reference
    await ninjaService.markAlertResolved(userId, id, ticketId);

    res.json({
      success: true,
      data: { ticketId },
    });
  } catch (error: any) {
    console.error('Create ticket from alert error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Webhook Endpoints (Public - No Auth Required)
// ============================================

// Helper function to check if an alert matches any exclusion rules
async function checkAlertExclusions(
  userId: string,
  alertData: {
    message: string;
    deviceName: string;
    severity: string;
    sourceName: string;
    conditionName: string;
  }
): Promise<{ id: string; name: string } | null> {
  try {
    // Get all active exclusions for this user
    const result = await query(
      `SELECT id, name, match_type, match_field, match_value
       FROM ninjarmm_alert_exclusions
       WHERE user_id = $1 AND is_active = TRUE`,
      [userId]
    );

    for (const exclusion of result.rows) {
      // Get the field value to check
      let fieldValue = '';
      switch (exclusion.match_field) {
        case 'message':
          fieldValue = alertData.message || '';
          break;
        case 'device_name':
          fieldValue = alertData.deviceName || '';
          break;
        case 'severity':
          fieldValue = alertData.severity || '';
          break;
        case 'source_name':
          fieldValue = alertData.sourceName || '';
          break;
        case 'condition_name':
          fieldValue = alertData.conditionName || '';
          break;
      }

      // Check if the value matches based on match_type
      let matches = false;
      const matchValue = exclusion.match_value || '';

      switch (exclusion.match_type) {
        case 'contains':
          matches = fieldValue.toLowerCase().includes(matchValue.toLowerCase());
          break;
        case 'equals':
          matches = fieldValue.toLowerCase() === matchValue.toLowerCase();
          break;
        case 'starts_with':
          matches = fieldValue.toLowerCase().startsWith(matchValue.toLowerCase());
          break;
        case 'ends_with':
          matches = fieldValue.toLowerCase().endsWith(matchValue.toLowerCase());
          break;
        case 'regex':
          try {
            const regex = new RegExp(matchValue, 'i');
            matches = regex.test(fieldValue);
          } catch (e) {
            console.error(`Invalid regex in exclusion ${exclusion.id}: ${matchValue}`);
          }
          break;
      }

      if (matches) {
        return { id: exclusion.id, name: exclusion.name };
      }
    }

    return null;
  } catch (error) {
    console.error('Error checking alert exclusions:', error);
    return null; // On error, don't exclude the alert
  }
}

// POST /api/ninjarmm/webhook/:userId - Receive NinjaRMM webhook events
// This endpoint is called by NinjaRMM when alerts are triggered/reset
router.post('/webhook/:userId', async (req: any, res: Response) => {
  const startTime = Date.now();
  const { userId } = req.params;
  const webhookSecret = req.headers['x-webhook-secret'] || req.query.secret;

  let webhookEventId: string | null = null;

  try {
    // Validate user exists and get webhook config
    const configResult = await query(
      `SELECT nc.*, u.id as user_exists
       FROM ninjarmm_config nc
       JOIN users u ON nc.user_id = u.id
       WHERE nc.user_id = $1`,
      [userId]
    );

    if (configResult.rows.length === 0) {
      console.warn(`Webhook received for unknown/unconfigured user: ${userId}`);
      return res.status(404).json({ error: 'User not found or NinjaRMM not configured' });
    }

    const config = configResult.rows[0];

    // Check if webhook is enabled
    if (!config.webhook_enabled) {
      console.warn(`Webhook received but not enabled for user: ${userId}`);
      return res.status(403).json({ error: 'Webhook not enabled' });
    }

    // Validate webhook secret — PFLICHT: Der Endpoint ist öffentlich erreichbar;
    // ohne konfiguriertes Secret könnte jeder Fake-Alerts posten (Auto-Tickets,
    // Push/Mail an Bearbeiter). Fail closed statt "kein Secret = keine Prüfung".
    if (!config.webhook_secret) {
      console.warn(`Webhook received but no secret configured for user: ${userId}`);
      return res.status(403).json({ error: 'Webhook secret not configured' });
    }
    if (webhookSecret !== config.webhook_secret) {
      console.warn(`Invalid webhook secret for user: ${userId}`);
      return res.status(401).json({ error: 'Invalid webhook secret' });
    }

    // Parse the webhook payload
    const payload = req.body;
    console.log('📥 NinjaRMM Webhook received:');
    console.log('   Raw payload:', JSON.stringify(payload, null, 2));
    console.log('   Config - auto_create_tickets:', config.webhook_auto_create_tickets);
    console.log('   Config - min_severity:', config.webhook_min_severity);

    // Extract alert information from NinjaRMM webhook payload
    // NinjaRMM sends different event types with different structures:
    // - CONDITION / CONDITION_TRIGGERED / CONDITION_CLEARED - monitoring conditions
    // - ACTIONSET - automated actions/scripts
    // - ALERT / ALERT_RESET - standard alerts
    const eventType = payload.activityType || payload.eventType || payload.type || 'UNKNOWN';
    const ninjaAlertId = payload.id?.toString() || payload.alertId?.toString() || payload.uid || payload.activityId?.toString();

    // Extended device ID extraction - NinjaRMM uses various field names
    const ninjaDeviceId = payload.deviceId?.toString()
      || payload.device?.id?.toString()
      || payload.nodeId?.toString()
      || payload.node?.id?.toString()
      || payload.targetNodeId?.toString()
      || payload.device_id?.toString()
      || payload.affected_entity?.id?.toString()
      || payload.sourceDeviceId?.toString()
      || payload.data?.deviceId?.toString()
      || payload.data?.nodeId?.toString();

    console.log('   Extracted ninjaDeviceId:', ninjaDeviceId);
    console.log('   Available device fields:', {
      deviceId: payload.deviceId,
      'device.id': payload.device?.id,
      nodeId: payload.nodeId,
      'node.id': payload.node?.id,
      targetNodeId: payload.targetNodeId,
      sourceDeviceId: payload.sourceDeviceId,
      'data.deviceId': payload.data?.deviceId,
    });

    // NinjaRMM severity mapping - they use different field names
    let severity = payload.severity || payload.priority || 'INFO';
    // Map NinjaRMM severity strings
    if (payload.conditionSeverity) severity = payload.conditionSeverity;
    if (payload.alertSeverity) severity = payload.alertSeverity;

    // Extract message from various NinjaRMM payload formats
    let message = '';
    if (payload.message) message = payload.message;
    else if (payload.subject) message = payload.subject;
    else if (payload.description) message = payload.description;
    else if (payload.conditionName) message = payload.conditionName;
    else if (payload.name) message = payload.name;
    else if (payload.activityDescription) message = payload.activityDescription;
    else if (payload.statusText) message = payload.statusText;
    else if (payload.data?.message) message = payload.data.message;
    else if (payload.data?.name) message = payload.data.name;
    // For CONDITION events, build a descriptive message
    if (!message && eventType.includes('CONDITION')) {
      message = payload.conditionDisplayName || payload.conditionName || payload.condition?.name || `Monitoring Condition ${eventType}`;
    }
    // For ACTIONSET events
    if (!message && eventType === 'ACTIONSET') {
      message = payload.actionsetName || payload.actionName || payload.scriptName || 'Script/Action ausgeführt';
    }

    // Extended device name extraction from payload
    let deviceName = payload.deviceName
      || payload.device?.systemName
      || payload.device?.displayName
      || payload.device?.name
      || payload.nodeName
      || payload.node?.name
      || payload.node?.systemName
      || payload.systemName
      || payload.displayName
      || payload.targetNodeName
      || payload.affected_entity?.name
      || payload.data?.deviceName
      || payload.data?.nodeName
      || '';

    // If no device name in payload but we have a device ID, look it up in our synced devices
    if (!deviceName && ninjaDeviceId) {
      const deviceLookup = await query(
        `SELECT system_name, display_name
         FROM ninjarmm_devices
         WHERE user_id = $1 AND (ninja_device_id = $2 OR ninja_id::TEXT = $2)`,
        [userId, ninjaDeviceId]
      );
      if (deviceLookup.rows.length > 0) {
        deviceName = deviceLookup.rows[0].display_name || deviceLookup.rows[0].system_name || '';
        console.log('   Device name from DB lookup:', deviceName);
      }
    }

    console.log('   Extracted deviceName:', deviceName);

    const orgId = payload.organizationId?.toString()
      || payload.device?.organizationId?.toString()
      || payload.orgId?.toString()
      || payload.org?.id?.toString()
      || payload.organization?.id?.toString();

    // Log the webhook event with extracted message and device name
    webhookEventId = uuidv4();
    await query(
      `INSERT INTO ninjarmm_webhook_events
       (id, user_id, event_type, ninja_alert_id, ninja_device_id, severity, message, device_name, status, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'received', $9, NOW())`,
      [webhookEventId, userId, eventType, ninjaAlertId, ninjaDeviceId, severity, message, deviceName, JSON.stringify(payload)]
    );

    // Handle different event types
    // NinjaRMM sends various CONDITION_* types for alerts
    // Also handles plain "CONDITION" events which are common in Windows Event Log alerts
    const isAlertEvent = eventType === 'CONDITION'
      || (eventType.startsWith('CONDITION_') && !eventType.includes('CLEARED') && !eventType.includes('RESET'))
      || eventType === 'CONDITION_TRIGGERED'
      || eventType === 'ALERT' || eventType === 'alert';
    const isResetEvent = eventType === 'ALERT_RESET' || eventType === 'CONDITION_CLEARED'
      || eventType === 'CONDITION_RESET'
      || eventType === 'reset' || eventType.includes('RESET');

    // Check if this alert matches any exclusion rules
    if (isAlertEvent) {
      const exclusionMatch = await checkAlertExclusions(userId, {
        message,
        deviceName,
        severity,
        sourceName: payload.sourceName || payload.activitySourceName || '',
        conditionName: payload.conditionName || payload.data?.message?.params?.conditionName || '',
      });

      if (exclusionMatch) {
        console.log(`   Alert excluded by rule: ${exclusionMatch.name}`);
        await query(
          `UPDATE ninjarmm_webhook_events SET status = 'ignored', processing_time_ms = $1 WHERE id = $2`,
          [Date.now() - startTime, webhookEventId]
        );
        // Update exclusion hit count
        await query(
          `UPDATE ninjarmm_alert_exclusions SET hit_count = hit_count + 1, last_hit_at = NOW() WHERE id = $1`,
          [exclusionMatch.id]
        );
        return res.json({ success: true, eventId: webhookEventId, excluded: true, excludedBy: exclusionMatch.name });
      }
    }

    if (isAlertEvent) {
      // New alert - create or update alert record
      await handleNewAlert(userId, config, {
        ninjaAlertId,
        ninjaDeviceId,
        severity,
        message,
        deviceName,
        orgId,
        payload,
        webhookEventId,
      });
    } else if (isResetEvent) {
      // Alert resolved - mark as resolved and optionally close ticket
      await handleAlertReset(userId, config, {
        ninjaAlertId,
        ninjaDeviceId,
        webhookEventId,
      });
    } else {
      // Unknown event type - just log it
      await query(
        `UPDATE ninjarmm_webhook_events SET status = 'ignored', processing_time_ms = $1 WHERE id = $2`,
        [Date.now() - startTime, webhookEventId]
      );
    }

    res.json({ success: true, eventId: webhookEventId });
  } catch (error: any) {
    console.error('Webhook processing error:', error);

    // Update webhook event with error
    if (webhookEventId) {
      await query(
        `UPDATE ninjarmm_webhook_events
         SET status = 'failed', error_message = $1, processing_time_ms = $2
         WHERE id = $3`,
        [error.message, Date.now() - startTime, webhookEventId]
      ).catch(e => console.error('Failed to update webhook event:', e));
    }

    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

// Helper function to handle new alert from webhook
async function handleNewAlert(
  userId: string,
  config: any,
  data: {
    ninjaAlertId: string;
    ninjaDeviceId: string;
    severity: string;
    message: string;
    deviceName: string;
    orgId: string;
    payload: any;
    webhookEventId: string;
  }
) {
  const startTime = Date.now();
  const { ninjaAlertId, ninjaDeviceId, severity, message, deviceName, orgId, payload, webhookEventId } = data;

  // Find device in our database
  let deviceId: string | null = null;
  let customerId: string | null = null;

  console.log('   handleNewAlert - ninjaDeviceId:', ninjaDeviceId);
  console.log('   handleNewAlert - deviceName:', deviceName);

  if (ninjaDeviceId) {
    const deviceResult = await query(
      `SELECT d.id, o.customer_id
       FROM ninjarmm_devices d
       LEFT JOIN ninjarmm_organizations o ON d.organization_id = o.id
       WHERE d.user_id = $1 AND (d.ninja_device_id = $2 OR d.ninja_id::TEXT = $2)`,
      [userId, ninjaDeviceId]
    );
    console.log('   Device lookup result:', deviceResult.rows.length, 'rows');
    if (deviceResult.rows.length > 0) {
      deviceId = deviceResult.rows[0].id;
      customerId = deviceResult.rows[0].customer_id;
      console.log('   Found device:', deviceId, 'customer:', customerId);
    }
  }

  // Create or update alert record
  const alertId = uuidv4();
  const result = await query(
    `INSERT INTO ninjarmm_alerts
     (id, user_id, ninja_alert_id, ninja_uid, ninja_device_id, device_id, severity, priority, message, source_type, source_name, alert_data, activity_time, status, created_at, synced_at)
     VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'new', NOW(), NOW())
     ON CONFLICT (user_id, ninja_uid) WHERE ninja_uid IS NOT NULL
     DO UPDATE SET
       severity = EXCLUDED.severity,
       priority = EXCLUDED.priority,
       message = EXCLUDED.message,
       alert_data = EXCLUDED.alert_data,
       activity_time = EXCLUDED.activity_time,
       status = CASE WHEN ninjarmm_alerts.status = 'resolved' THEN 'new' ELSE ninjarmm_alerts.status END,
       resolved = FALSE,
       resolved_at = NULL,
       synced_at = NOW()
     RETURNING id, (xmax = 0) as is_new`,
    [
      alertId,
      userId,
      ninjaAlertId,
      ninjaDeviceId,
      deviceId,
      severity,
      payload.priority || 'NORMAL',
      message,
      payload.sourceType || payload.activitySourceType || 'webhook',
      payload.sourceName || payload.activitySourceName || deviceName,
      JSON.stringify(payload),
      parseTimestamp(payload.activityTime),
    ]
  );

  const finalAlertId = result.rows[0]?.id || alertId;
  const isNew = result.rows[0]?.is_new;

  // Check if we should auto-create a ticket
  let ticketId: string | null = null;
  console.log('   Auto-create tickets enabled:', config.webhook_auto_create_tickets);
  console.log('   Is new alert:', isNew);
  if (config.webhook_auto_create_tickets && isNew) {
    // Check severity threshold
    // Unbekannter Schweregrad legt NIE ein Ticket an (vorher zählte er als 0 und
    // rutschte bei Mindest-Schwere INFO/leer durch → Ticket-Flut).
    const alertSeverityLevel = severityRank(severity);
    const minSeverityLevel = severityRank(config.webhook_min_severity) ?? 3; // Standard MAJOR
    console.log('   Alert severity level:', alertSeverityLevel, '(', severity, ')');
    console.log('   Min severity level:', minSeverityLevel, '(', config.webhook_min_severity, ')');
    const shouldCreate = alertSeverityLevel !== null && alertSeverityLevel >= minSeverityLevel;
    console.log('   Should create ticket:', shouldCreate);

    if (shouldCreate) {
      ticketId = await createTicketFromWebhook(userId, {
        alertId: finalAlertId,
        ninjaAlertId,
        severity,
        message,
        deviceName,
        deviceId,
        customerId,
        payload,
      });

      // Link ticket to alert
      if (ticketId) {
        await query(
          `UPDATE ninjarmm_alerts SET ticket_id = $1, status = 'ticket_created' WHERE id = $2`,
          [ticketId, finalAlertId]
        );
      }
    }
  }

  // Update webhook event
  await query(
    `UPDATE ninjarmm_webhook_events
     SET status = 'processed', alert_id = $1, ticket_id = $2, processing_time_ms = $3
     WHERE id = $4`,
    [finalAlertId, ticketId, Date.now() - startTime, webhookEventId]
  );

  // Send push notification for CRITICAL and MAJOR alerts
  const upperSeverity = severity.toUpperCase();
  if (isNew && (upperSeverity === 'CRITICAL' || upperSeverity === 'MAJOR')) {
    try {
      const title = upperSeverity === 'CRITICAL'
        ? '🚨 KRITISCHER Alert!'
        : '⚠️ Wichtiger Alert';

      const body = deviceName
        ? `${deviceName}: ${message.substring(0, 100)}`
        : message.substring(0, 150);

      // Get ticket URL if created
      const ticketUrl = ticketId ? `/support/tickets/${ticketId}` : '/support/alerts';

      await sendPushToUser(userId, {
        title,
        body,
        icon: '/favicon.svg',
        badge: '/favicon.svg',
        tag: `ninja-alert-${finalAlertId}`,
        data: { url: ticketUrl },
      });
      console.log(`📢 Push notification sent for ${upperSeverity} alert to user ${userId}`);
    } catch (pushError) {
      console.error('Failed to send push notification for alert:', pushError);
    }
  }

  // Emit SSE event for real-time update
  if (isNew) {
    try {
      // Get organization ID for the user
      const orgResult = await query(
        `SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`,
        [userId]
      );
      const organizationId = orgResult.rows[0]?.organization_id;

      if (organizationId) {
        emitSSEEvent({
          type: 'ninja_alert',
          data: {
            alertId: finalAlertId,
            severity,
            message,
            deviceName,
            ticketId,
            action: 'created',
          },
          organizationId,
        });
      }
    } catch (sseError) {
      console.error('Failed to emit SSE event for alert:', sseError);
    }
  }
}

// Helper function to handle alert reset from webhook
async function handleAlertReset(
  userId: string,
  config: any,
  data: {
    ninjaAlertId: string;
    ninjaDeviceId: string;
    webhookEventId: string;
  }
) {
  const startTime = Date.now();
  const { ninjaAlertId, ninjaDeviceId, webhookEventId } = data;

  // Find and update the alert
  const alertResult = await query(
    `UPDATE ninjarmm_alerts
     SET resolved = TRUE, resolved_at = NOW(), status = 'resolved'
     WHERE user_id = $1 AND (ninja_uid = $2 OR ninja_alert_id = $2)
     RETURNING id, ticket_id`,
    [userId, ninjaAlertId]
  );

  let ticketId: string | null = null;
  if (alertResult.rows.length > 0) {
    const alert = alertResult.rows[0];
    ticketId = alert.ticket_id;

    // Auto-resolve ticket if enabled
    if (config.webhook_auto_resolve_tickets && ticketId) {
      await query(
        `UPDATE tickets
         SET status = 'resolved', resolved_at = NOW(),
             internal_notes = COALESCE(internal_notes, '') || E'\n\n[Auto-resolved via NinjaRMM webhook at ' || NOW() || ']'
         WHERE id = $1 AND status NOT IN ('closed', 'resolved')`,
        [ticketId]
      );
    }
  }

  // Update webhook event
  await query(
    `UPDATE ninjarmm_webhook_events
     SET status = 'processed', alert_id = $1, ticket_id = $2, processing_time_ms = $3
     WHERE id = $4`,
    [alertResult.rows[0]?.id, ticketId, Date.now() - startTime, webhookEventId]
  );

  // Emit SSE event for resolved alert
  if (alertResult.rows.length > 0) {
    try {
      const orgResult = await query(
        `SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`,
        [userId]
      );
      const organizationId = orgResult.rows[0]?.organization_id;

      if (organizationId) {
        emitSSEEvent({
          type: 'ninja_alert',
          data: {
            alertId: alertResult.rows[0].id,
            ticketId,
            action: 'resolved',
          },
          organizationId,
        });
      }
    } catch (sseError) {
      console.error('Failed to emit SSE event for resolved alert:', sseError);
    }
  }
}

// Helper function to create ticket from webhook alert
async function createTicketFromWebhook(
  userId: string,
  data: {
    alertId: string;
    ninjaAlertId: string;
    severity: string;
    message: string;
    deviceName: string;
    deviceId: string | null;
    customerId: string | null;
    payload: any;
  }
): Promise<string | null> {
  try {
    const { alertId, ninjaAlertId, severity, message, deviceName, deviceId, customerId, payload } = data;

    // Get organization_id for this user (ticket_sequences verwendet organization_id, nicht user_id)
    const orgIdResult = await query(
      `SELECT o.id FROM organizations o
       JOIN organization_members om ON o.id = om.organization_id
       WHERE om.user_id = $1 ORDER BY om.role = 'owner' DESC LIMIT 1`,
      [userId]
    );
    const organizationId = orgIdResult.rows[0]?.id;
    if (!organizationId) {
      throw new Error(`Keine Organisation für User ${userId} gefunden`);
    }

    // Gleicher Alarm auf demselben Gerät + noch offenes Ticket → kein neues
    // Ticket, sondern am bestehenden hochzählen (Monitoring-Flut vermeiden)
    const alertKey = computeAlertKey(deviceId || deviceName, message);
    const existing = await query(
      `SELECT id, alert_count FROM tickets
        WHERE organization_id = $1 AND alert_key = $2
          AND status NOT IN ('resolved', 'closed', 'archived')
        ORDER BY created_at ASC LIMIT 1`,
      [organizationId, alertKey]
    );
    if (existing.rows.length > 0) {
      const ex = existing.rows[0];
      await query(
        `UPDATE tickets SET alert_count = COALESCE(alert_count, 1) + 1, last_alert_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [ex.id]
      );
      await logTicketActivity(ex.id, null, null, 'alert_repeated', String(ex.alert_count || 1), String((ex.alert_count || 1) + 1), {
        severity, message: message.substring(0, 300), ninjaAlertId,
      });
      console.log(`🔁 NinjaOne-Alarm erneut aufgetreten → bestehendes Ticket ${ex.id} (${(ex.alert_count || 1) + 1}×)`);
      return ex.id;
    }

    // Get or create ticket sequence (organisation-basiert)
    await query(
      'INSERT INTO ticket_sequences (organization_id, last_number) VALUES ($1, 0) ON CONFLICT (organization_id) DO NOTHING',
      [organizationId]
    );

    // Increment and get next ticket number
    const seqResult = await query(
      'UPDATE ticket_sequences SET last_number = last_number + 1 WHERE organization_id = $1 RETURNING last_number',
      [organizationId]
    );
    const ticketNumber = `TKT-${String(seqResult.rows[0].last_number).padStart(6, '0')}`;

    // Determine priority based on severity
    let priority = 'normal';
    if (severity.toUpperCase() === 'CRITICAL') priority = 'critical';
    else if (severity.toUpperCase() === 'MAJOR') priority = 'high';
    else if (severity.toUpperCase() === 'MINOR' || severity.toUpperCase() === 'INFO') priority = 'low';

    // Create ticket
    const ticketId = uuidv4();
    await query(
      `INSERT INTO tickets (
        id, ticket_number, user_id, organization_id, customer_id, device_id, title, description,
        priority, status, source, ninja_alert_id, alert_key, alert_count, last_alert_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 1, NOW(), NOW())`,
      [
        ticketId,
        ticketNumber,
        userId,
        organizationId,
        customerId,
        deviceId,
        `[${severity}] ${message.substring(0, 100)}`,
        `🚨 Alert von NinjaRMM (Webhook)\n\n**Gerät:** ${deviceName || 'Unbekannt'}\n**Severity:** ${severity}\n**Quelle:** ${payload.sourceName || payload.activitySourceName || 'N/A'}\n\n**Nachricht:**\n${message}\n\n---\n_Automatisch erstellt via Webhook_`,
        priority,
        'open',
        'ninja_webhook',
        ninjaAlertId,
        alertKey,
      ]
    );

    console.log(`📝 Auto-created ticket ${ticketNumber} from NinjaRMM webhook alert`);
    return ticketId;
  } catch (error) {
    console.error('Failed to create ticket from webhook:', error);
    return null;
  }
}

// GET /api/ninjarmm/webhook-config - Get webhook configuration
router.get('/webhook-config', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;

    const result = await query(
      `SELECT webhook_secret, webhook_enabled, webhook_auto_create_tickets,
              webhook_min_severity, webhook_auto_resolve_tickets
       FROM ninjarmm_config WHERE user_id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.json({
        success: true,
        data: {
          webhookUrl: `${process.env.BACKEND_URL || ''}/api/ninjarmm/webhook/${userId}`,
          webhookEnabled: false,
          webhookSecret: null,
          hasSecret: false,
          autoCreateTickets: false,
          minSeverity: 'MAJOR',
          autoResolveTickets: true,
        },
      });
    }

    const config = result.rows[0];
    // Build webhook URL with secret as query parameter (since NinjaRMM doesn't support custom headers)
    let webhookUrl = `${process.env.BACKEND_URL || ''}/api/ninjarmm/webhook/${userId}`;
    if (config.webhook_secret) {
      webhookUrl += `?secret=${encodeURIComponent(config.webhook_secret)}`;
    }

    res.json({
      success: true,
      data: {
        webhookUrl,
        webhookEnabled: config.webhook_enabled || false,
        webhookSecret: null, // Don't expose secret in response, it's in the URL
        hasSecret: !!config.webhook_secret,
        autoCreateTickets: config.webhook_auto_create_tickets || false,
        minSeverity: config.webhook_min_severity || 'MAJOR',
        autoResolveTickets: config.webhook_auto_resolve_tickets !== false,
      },
    });
  } catch (error: any) {
    console.error('Get webhook config error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// PUT /api/ninjarmm/webhook-config - Update webhook configuration
router.put('/webhook-config', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const {
      webhookEnabled,
      webhookSecret,
      autoCreateTickets,
      minSeverity,
      autoResolveTickets
    } = req.body;

    // Ensure config exists
    await query(
      `INSERT INTO ninjarmm_config (id, user_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
      [uuidv4(), userId]
    );

    // Secret-Pflicht: Aktivieren ohne Secret (oder Secret leeren bei aktivem
    // Webhook) ablehnen — der Webhook-Endpoint ist öffentlich erreichbar
    const currentResult = await query(
      `SELECT webhook_enabled, webhook_secret FROM ninjarmm_config WHERE user_id = $1`,
      [userId]
    );
    const current = currentResult.rows[0] || {};
    const effectiveEnabled = webhookEnabled !== undefined ? webhookEnabled : current.webhook_enabled;
    const effectiveSecret = webhookSecret !== undefined ? (webhookSecret || null) : current.webhook_secret;
    if (effectiveEnabled && !effectiveSecret) {
      return res.status(400).json({
        success: false,
        error: 'Webhook-Secret ist erforderlich, solange der Webhook aktiviert ist',
      });
    }

    // Build update query
    const updates: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    if (webhookEnabled !== undefined) {
      updates.push(`webhook_enabled = $${paramIndex++}`);
      values.push(webhookEnabled);
    }
    if (webhookSecret !== undefined) {
      updates.push(`webhook_secret = $${paramIndex++}`);
      values.push(webhookSecret || null);
    }
    if (autoCreateTickets !== undefined) {
      updates.push(`webhook_auto_create_tickets = $${paramIndex++}`);
      values.push(autoCreateTickets);
    }
    if (minSeverity !== undefined) {
      updates.push(`webhook_min_severity = $${paramIndex++}`);
      values.push(minSeverity);
    }
    if (autoResolveTickets !== undefined) {
      updates.push(`webhook_auto_resolve_tickets = $${paramIndex++}`);
      values.push(autoResolveTickets);
    }

    if (updates.length > 0) {
      updates.push(`updated_at = NOW()`);
      values.push(userId);

      await query(
        `UPDATE ninjarmm_config SET ${updates.join(', ')} WHERE user_id = $${paramIndex}`,
        values
      );
    }

    res.json({ success: true, message: 'Webhook-Konfiguration gespeichert' });
  } catch (error: any) {
    console.error('Update webhook config error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/webhook-config/generate-secret - Generate new webhook secret
router.post('/webhook-config/generate-secret', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;

    // Generate a secure random secret
    const crypto = require('crypto');
    const newSecret = crypto.randomBytes(32).toString('hex');

    // Ensure config exists and update secret
    await query(
      `INSERT INTO ninjarmm_config (id, user_id, webhook_secret, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE SET webhook_secret = $3, updated_at = NOW()`,
      [uuidv4(), userId, newSecret]
    );

    // Return the new secret and the updated webhook URL
    const webhookUrl = `${process.env.BACKEND_URL || ''}/api/ninjarmm/webhook/${userId}?secret=${encodeURIComponent(newSecret)}`;

    res.json({
      success: true,
      data: {
        secret: newSecret,
        webhookUrl,
      },
      message: 'Neues Webhook-Secret generiert'
    });
  } catch (error: any) {
    console.error('Generate webhook secret error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/webhook-events - Get webhook event logs
router.get('/webhook-events', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { limit = 50, status } = req.query;

    let whereClause = 'WHERE user_id = $1';
    const params: any[] = [userId];

    if (status) {
      params.push(status);
      whereClause += ` AND status = $${params.length}`;
    }

    const result = await query(
      `SELECT id, event_type, ninja_alert_id, ninja_device_id, severity, message, device_name, status,
              error_message, alert_id, ticket_id, processing_time_ms, created_at
       FROM ninjarmm_webhook_events
       ${whereClause}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1}`,
      [...params, parseInt(limit as string)]
    );

    // Map snake_case to camelCase for frontend
    const events = result.rows.map(row => ({
      id: row.id,
      eventType: row.event_type,
      ninjaAlertId: row.ninja_alert_id,
      ninjaDeviceId: row.ninja_device_id,
      severity: row.severity,
      message: row.message,
      deviceName: row.device_name,
      status: row.status,
      errorMessage: row.error_message,
      alertId: row.alert_id,
      ticketId: row.ticket_id,
      processingTimeMs: row.processing_time_ms,
      createdAt: row.created_at,
    }));

    res.json({
      success: true,
      data: events,
    });
  } catch (error: any) {
    console.error('Get webhook events error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/webhook-events/:id/payload - Get raw payload of a webhook event
router.get('/webhook-events/:id/payload', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const result = await query(
      `SELECT id, event_type, payload, created_at
       FROM ninjarmm_webhook_events
       WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Webhook event not found' });
    }

    const event = result.rows[0];

    // Parse payload if it's a string
    let payload = event.payload;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (e) {
        // Keep as string if not valid JSON
      }
    }

    res.json({
      success: true,
      data: {
        id: event.id,
        eventType: event.event_type,
        payload,
        createdAt: event.created_at,
      },
    });
  } catch (error: any) {
    console.error('Get webhook payload error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/webhook-events/backfill-device-names - Backfill device names for existing webhook events
router.post('/webhook-events/backfill-device-names', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    let updatedCount = 0;
    let processedCount = 0;

    // Get all webhook events with missing device_name but have ninja_device_id
    const eventsResult = await query(
      `SELECT id, ninja_device_id, payload
       FROM ninjarmm_webhook_events
       WHERE user_id = $1 AND (device_name IS NULL OR device_name = '')
       ORDER BY created_at DESC
       LIMIT 500`,
      [userId]
    );

    for (const event of eventsResult.rows) {
      processedCount++;
      let deviceName: string | null = null;

      // First, try to get device name from our synced devices table
      if (event.ninja_device_id) {
        const deviceResult = await query(
          `SELECT system_name, display_name
           FROM ninjarmm_devices
           WHERE user_id = $1 AND (ninja_device_id = $2 OR ninja_id::TEXT = $2)`,
          [userId, event.ninja_device_id]
        );

        if (deviceResult.rows.length > 0) {
          deviceName = deviceResult.rows[0].display_name || deviceResult.rows[0].system_name;
        }
      }

      // If still no device name, try to extract from payload
      if (!deviceName && event.payload) {
        let payload: any = {};
        try {
          payload = typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload;
        } catch (e) {
          // ignore parse error
        }

        // Try various field names NinjaRMM uses
        deviceName = payload.deviceName
          || payload.device?.systemName
          || payload.device?.displayName
          || payload.device?.name
          || payload.nodeName
          || payload.node?.name
          || payload.node?.systemName
          || payload.systemName
          || payload.displayName
          || payload.targetNodeName
          || payload.affected_entity?.name
          || payload.data?.deviceName
          || payload.data?.nodeName
          || null;
      }

      // Update the event if we found a device name
      if (deviceName) {
        await query(
          `UPDATE ninjarmm_webhook_events SET device_name = $1 WHERE id = $2`,
          [deviceName, event.id]
        );
        updatedCount++;
      }
    }

    res.json({
      success: true,
      data: {
        processedCount,
        updatedCount,
      },
      message: `${updatedCount} von ${processedCount} Events aktualisiert`,
    });
  } catch (error: any) {
    console.error('Backfill device names error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Alert Exclusions (Ignore Rules)
// ============================================

// GET /api/ninjarmm/exclusions - Get all alert exclusions
router.get('/exclusions', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;

    const result = await query(
      `SELECT id, name, description, match_type, match_field, match_value,
              is_active, hit_count, last_hit_at, created_at, updated_at
       FROM ninjarmm_alert_exclusions
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId]
    );

    const exclusions = result.rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      matchType: row.match_type,
      matchField: row.match_field,
      matchValue: row.match_value,
      isActive: row.is_active,
      hitCount: row.hit_count,
      lastHitAt: row.last_hit_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    res.json({
      success: true,
      data: exclusions,
    });
  } catch (error: any) {
    console.error('Get exclusions error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/exclusions - Create new exclusion
router.post('/exclusions', authenticateToken, requireNinjaFeature, validate(exclusionRuleSchema), async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { name, description, matchType, matchField, matchValue, isActive } = req.body;
    // Validation handled by Zod

    // Validate matchField
    const validMatchFields = ['message', 'source_name', 'condition_name', 'device_name', 'severity'];
    if (matchField && !validMatchFields.includes(matchField)) {
      return res.status(400).json({
        success: false,
        error: 'Ungültiges Match-Feld',
      });
    }

    // Validate regex if matchType is regex
    if (matchType === 'regex') {
      try {
        new RegExp(matchValue);
      } catch (e) {
        return res.status(400).json({
          success: false,
          error: 'Ungültiger regulärer Ausdruck',
        });
      }
    }

    const exclusionId = uuidv4();
    await query(
      `INSERT INTO ninjarmm_alert_exclusions
       (id, user_id, name, description, match_type, match_field, match_value, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        exclusionId,
        userId,
        name,
        description || null,
        matchType || 'contains',
        matchField || 'message',
        matchValue,
        isActive !== false,
      ]
    );

    res.json({
      success: true,
      data: { id: exclusionId },
      message: 'Ausnahme erstellt',
    });
  } catch (error: any) {
    console.error('Create exclusion error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// PUT /api/ninjarmm/exclusions/:id - Update exclusion
// .partial(): der Aktiv/Inaktiv-Toggle sendet nur { isActive } — mit dem
// vollen Schema (name/matchValue Pflicht) war der Schalter dauerhaft kaputt.
router.put('/exclusions/:id', authenticateToken, requireNinjaFeature, validate(exclusionRuleSchema.partial()), async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;
    const { name, description, matchType, matchField, matchValue, isActive } = req.body;

    // Check if exclusion exists and belongs to user
    const existing = await query(
      'SELECT id FROM ninjarmm_alert_exclusions WHERE id = $1 AND user_id = $2',
      [id, userId]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Ausnahme nicht gefunden',
      });
    }

    // Validate regex if matchType is regex
    if (matchType === 'regex' && matchValue) {
      try {
        new RegExp(matchValue);
      } catch (e) {
        return res.status(400).json({
          success: false,
          error: 'Ungültiger regulärer Ausdruck',
        });
      }
    }

    // Build update query dynamically
    const updates: string[] = ['updated_at = NOW()'];
    const values: any[] = [];
    let paramIndex = 1;

    if (name !== undefined) {
      updates.push(`name = $${paramIndex++}`);
      values.push(name);
    }
    if (description !== undefined) {
      updates.push(`description = $${paramIndex++}`);
      values.push(description || null);
    }
    if (matchType !== undefined) {
      updates.push(`match_type = $${paramIndex++}`);
      values.push(matchType);
    }
    if (matchField !== undefined) {
      updates.push(`match_field = $${paramIndex++}`);
      values.push(matchField);
    }
    if (matchValue !== undefined) {
      updates.push(`match_value = $${paramIndex++}`);
      values.push(matchValue);
    }
    if (isActive !== undefined) {
      updates.push(`is_active = $${paramIndex++}`);
      values.push(isActive);
    }

    values.push(id, userId);

    await query(
      `UPDATE ninjarmm_alert_exclusions
       SET ${updates.join(', ')}
       WHERE id = $${paramIndex++} AND user_id = $${paramIndex}`,
      values
    );

    res.json({
      success: true,
      message: 'Ausnahme aktualisiert',
    });
  } catch (error: any) {
    console.error('Update exclusion error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// DELETE /api/ninjarmm/exclusions/:id - Delete exclusion
router.delete('/exclusions/:id', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const result = await query(
      'DELETE FROM ninjarmm_alert_exclusions WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Ausnahme nicht gefunden',
      });
    }

    res.json({
      success: true,
      message: 'Ausnahme gelöscht',
    });
  } catch (error: any) {
    console.error('Delete exclusion error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/exclusions/from-event/:eventId - Create exclusion from webhook event
router.post('/exclusions/from-event/:eventId', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { eventId } = req.params;
    const { matchField = 'message', matchType = 'contains' } = req.body;

    // Get the webhook event
    const eventResult = await query(
      `SELECT message, device_name, severity, payload
       FROM ninjarmm_webhook_events
       WHERE id = $1 AND user_id = $2`,
      [eventId, userId]
    );

    if (eventResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Webhook-Event nicht gefunden',
      });
    }

    const event = eventResult.rows[0];
    let payload: any = {};
    try {
      payload = typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload;
    } catch (e) {
      // ignore parse error
    }

    // Determine match value based on field
    let matchValue = '';
    let name = '';
    switch (matchField) {
      case 'message':
        matchValue = event.message || '';
        name = `Ignoriere: ${matchValue.substring(0, 50)}...`;
        break;
      case 'source_name':
        matchValue = payload.sourceName || payload.activitySourceName || '';
        name = `Ignoriere Quelle: ${matchValue}`;
        break;
      case 'condition_name':
        matchValue = payload.conditionName || payload.data?.message?.params?.conditionName || '';
        name = `Ignoriere Bedingung: ${matchValue}`;
        break;
      case 'device_name':
        matchValue = event.device_name || '';
        name = `Ignoriere Gerät: ${matchValue}`;
        break;
      case 'severity':
        matchValue = event.severity || '';
        name = `Ignoriere Severity: ${matchValue}`;
        break;
    }

    if (!matchValue) {
      return res.status(400).json({
        success: false,
        error: `Kein Wert für Feld "${matchField}" im Event gefunden`,
      });
    }

    const exclusionId = uuidv4();
    await query(
      `INSERT INTO ninjarmm_alert_exclusions
       (id, user_id, name, description, match_type, match_field, match_value, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)`,
      [
        exclusionId,
        userId,
        name,
        `Automatisch erstellt aus Webhook-Event ${eventId.substring(0, 8)}`,
        matchType,
        matchField,
        matchValue,
      ]
    );

    res.json({
      success: true,
      data: { id: exclusionId, name, matchValue },
      message: 'Ausnahme aus Event erstellt',
    });
  } catch (error: any) {
    console.error('Create exclusion from event error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// IP History
// ============================================

// GET /api/ninjarmm/devices/:id/ip-history - Get IP change history for a device
router.get('/devices/:id/ip-history', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;
    const { ipType } = req.query; // 'private' | 'public' | undefined (both)

    // Verify device belongs to user
    const deviceResult = await query(
      'SELECT id, system_name FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
      [id, userId]
    );

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    let historyQuery = `
      SELECT id, ip_type, old_ip, new_ip, changed_at
      FROM ninjarmm_device_ip_history
      WHERE device_id = $1
    `;
    const params: any[] = [id];

    if (ipType === 'private' || ipType === 'public') {
      historyQuery += ' AND ip_type = $2';
      params.push(ipType);
    }

    historyQuery += ' ORDER BY changed_at DESC LIMIT 50';

    const historyResult = await query(historyQuery, params);

    res.json({
      success: true,
      data: {
        deviceId: id,
        deviceName: deviceResult.rows[0].system_name,
        history: historyResult.rows.map(row => ({
          id: row.id,
          ipType: row.ip_type,
          oldIp: row.old_ip,
          newIp: row.new_ip,
          changedAt: row.changed_at,
        })),
      },
    });
  } catch (error: any) {
    console.error('Get IP history error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// ============================================
// Vulnerabilities
// ============================================

const vulnerabilityStatusSchema = z.object({
  status: z.enum(['open', 'patched', 'ignored', 'false_positive']),
  reason: z.string().max(500).optional(),
});

const vulnerabilityTicketSchema = z.object({
  ticketId: z.string().uuid().optional(),
});

// GET /api/ninjarmm/vulnerabilities - Get all vulnerabilities
router.get('/vulnerabilities', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const {
      status,
      severity,
      deviceId,
      organizationId,
      cveId,
      page = '1',
      limit = '50',
    } = req.query;

    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit as string) || 50));
    const offset = (pageNum - 1) * limitNum;

    const result = await ninjaService.getLocalVulnerabilities(userId, {
      status: status as string,
      severity: severity as string,
      deviceId: deviceId as string,
      organizationId: organizationId as string,
      cveId: cveId as string,
      limit: limitNum,
      offset,
    });

    res.json({
      success: true,
      data: result.vulnerabilities,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total: result.total,
        totalPages: Math.ceil(result.total / limitNum),
      },
    });
  } catch (error: any) {
    console.error('Get vulnerabilities error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/vulnerabilities/summary - Get vulnerability summary/stats
router.get('/vulnerabilities/summary', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const summary = await ninjaService.getVulnerabilitySummary(userId);
    res.json({ success: true, data: summary });
  } catch (error: any) {
    console.error('Get vulnerability summary error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/vulnerabilities/sync - Sync vulnerabilities from NinjaRMM
router.post('/vulnerabilities/sync', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const result = await ninjaService.syncVulnerabilities(userId);
    // Surface WHY a sync returned 0: a missing/wrong endpoint (no working path + fetch
    // errors) is very different from "all devices genuinely have 0 CVEs".
    let message = `Synced ${result.synced} devices, found ${result.newVulnerabilities} new vulnerabilities`;
    if (!result.workingEndpoint && result.fetchErrors.length > 0) {
      message += ` — WARNUNG: kein funktionierender Vulnerability-Endpoint gefunden (${result.fetchErrors.join(' | ')})`;
    } else if (result.workingEndpoint) {
      message += ` (Endpoint: ${result.workingEndpoint})`;
    }
    res.json({
      success: true,
      data: result,
      message,
    });
  } catch (error: any) {
    console.error('Sync vulnerabilities error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// PATCH /api/ninjarmm/vulnerabilities/:id/status - Update vulnerability status
router.patch('/vulnerabilities/:id/status', authenticateToken, requireNinjaFeature, validate(vulnerabilityStatusSchema), async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;
    const { status, reason } = req.body;

    await ninjaService.updateVulnerabilityStatus(userId, id, status, reason);
    res.json({ success: true, message: 'Vulnerability status updated' });
  } catch (error: any) {
    console.error('Update vulnerability status error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// POST /api/ninjarmm/vulnerabilities/:id/ticket - Create or link ticket for vulnerability
router.post('/vulnerabilities/:id/ticket', authenticateToken, requireNinjaFeature, validate(vulnerabilityTicketSchema), async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;
    let { ticketId } = req.body;

    // Get vulnerability details
    const vulnResult = await query(
      `SELECT v.*, d.display_name as device_name, d.system_name, o.customer_id
       FROM ninjarmm_vulnerabilities v
       LEFT JOIN ninjarmm_devices d ON v.device_id = d.id
       LEFT JOIN ninjarmm_organizations o ON d.organization_id = o.id
       WHERE v.id = $1 AND v.user_id = $2`,
      [id, userId]
    );

    if (vulnResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Vulnerability not found' });
    }

    const vuln = vulnResult.rows[0];

    // If no ticketId provided, create a new ticket
    if (!ticketId) {
      // Get organization_id for this user
      const orgIdResult = await query(
        `SELECT o.id FROM organizations o
         JOIN organization_members om ON o.id = om.organization_id
         WHERE om.user_id = $1 ORDER BY om.role = 'owner' DESC LIMIT 1`,
        [userId]
      );
      const organizationId = orgIdResult.rows[0]?.id;
      if (!organizationId) {
        throw new Error(`Keine Organisation für User ${userId} gefunden`);
      }

      // Get or create ticket sequence
      await query(
        'INSERT INTO ticket_sequences (organization_id, last_number) VALUES ($1, 0) ON CONFLICT (organization_id) DO NOTHING',
        [organizationId]
      );

      // Increment and get next ticket number
      const seqResult = await query(
        'UPDATE ticket_sequences SET last_number = last_number + 1 WHERE organization_id = $1 RETURNING last_number',
        [organizationId]
      );
      const ticketNumber = `TKT-${String(seqResult.rows[0].last_number).padStart(6, '0')}`;

      // Create ticket
      ticketId = uuidv4();
      const deviceName = vuln.device_name || vuln.system_name || 'Unbekanntes Gerät';
      const severityLabel = vuln.severity === 'CRITICAL' ? 'Kritisch' : vuln.severity === 'HIGH' ? 'Hoch' : vuln.severity === 'MEDIUM' ? 'Mittel' : 'Niedrig';

      await query(
        `INSERT INTO tickets (
          id, ticket_number, user_id, organization_id, customer_id, device_id, title, description,
          priority, status, source, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
        [
          ticketId,
          ticketNumber,
          userId,
          organizationId,
          vuln.customer_id,
          vuln.device_id,
          `[${severityLabel}] ${vuln.cve_id}: ${vuln.software_name || 'Schwachstelle'}`,
          `Schwachstelle aus NinjaRMM:\n\nCVE: ${vuln.cve_id}\nSchweregrad: ${severityLabel}\nCVSS Score: ${vuln.cvss_score || 'N/A'}\nGerät: ${deviceName}\nSoftware: ${vuln.software_name || 'N/A'} ${vuln.software_version || ''}\n\nBeschreibung:\n${vuln.cve_description || 'Keine Beschreibung verfügbar'}`,
          vuln.severity === 'CRITICAL' ? 'critical' : vuln.severity === 'HIGH' ? 'high' : 'normal',
          'open',
          'ninja_alert',
        ]
      );
    }

    await ninjaService.linkVulnerabilityToTicket(userId, id, ticketId);
    res.json({ success: true, data: { ticketId }, message: 'Ticket erstellt und verknüpft' });
  } catch (error: any) {
    console.error('Create/link vulnerability ticket error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

// GET /api/ninjarmm/devices/:id/vulnerabilities - Get vulnerabilities for a specific device
router.get('/devices/:id/vulnerabilities', authenticateToken, requireNinjaFeature, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;
    const { status, severity } = req.query;

    // Verify device belongs to user
    const deviceResult = await query(
      'SELECT id FROM ninjarmm_devices WHERE id = $1 AND user_id = $2',
      [id, userId]
    );

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    const result = await ninjaService.getLocalVulnerabilities(userId, {
      deviceId: id,
      status: status as string,
      severity: severity as string,
      limit: 100,
    });

    res.json({ success: true, data: result.vulnerabilities });
  } catch (error: any) {
    console.error('Get device vulnerabilities error:', error);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(error) });
  }
});

export default router;
