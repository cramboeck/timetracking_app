import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import path from 'path';
import fs from 'fs';
import { initializeDatabase } from './config/database';
import { startNotificationJobs } from './jobs/notificationJobs';
import { startNinjaJobs } from './jobs/ninjaJobs';
import { startHealthScoreJobs } from './jobs/healthScoreJobs';
import { startSevdeskVoucherSyncJob } from './jobs/sevdeskVoucherSync';
import { startSevdeskCustomerSyncJob } from './jobs/sevdeskCustomerSync';
import { startInfinigateSyncJob } from './jobs/infinigateSync';
import { startContractHoursJob } from './jobs/contractHoursCron';
import { startCoverageReminderJob } from './jobs/coverageReminderCron';
import { startInvoiceInboxJob } from './jobs/invoiceInboxCron';
import { startGeocodeCustomersJob } from './jobs/geocodeCustomersCron';
import { startLicenseExpiryJob } from './jobs/licenseExpiryCron';
import { startWarrantyExpiryJob } from './jobs/warrantyExpiryCron';
import { startApiTokenMaintenanceJob } from './jobs/apiTokenMaintenanceCron';
import { startOrderMailboxJob } from './jobs/orderMailboxCron';
import { startSupportInboxJob } from './jobs/supportInboxCron';
import { startLogoBackfill } from './services/logoService';
import { backfillAssetsFromNinja } from './services/assetService';
import authRoutes from './routes/auth';
import authEntraRoutes from './routes/auth-entra';
import entriesRoutes from './routes/entries';
import projectsRoutes from './routes/projects';
import customersRoutes from './routes/customers';
import activitiesRoutes from './routes/activities';
import userRoutes from './routes/user';
import adminRoutes from './routes/admin';
import passwordResetRoutes from './routes/password-reset';
import companyInfoRoutes from './routes/company-info';
import teamsRoutes from './routes/teams';
import reportApprovalsRoutes from './routes/report-approvals';
import ticketsRoutes from './routes/tickets';
import customerPortalRoutes from './routes/customer-portal';
import knowledgeBaseRoutes from './routes/knowledge-base';
import pushRoutes from './routes/push';
import sevdeskRoutes from './routes/sevdesk';
import infinigateRoutes from './routes/infinigate';
import workSessionsRoutes from './routes/workSessions';
import absenceRequestsRoutes from './routes/absenceRequests';
import ninjarmmRoutes from './routes/ninjarmm';
import featuresRoutes from './routes/features';
import maintenanceRoutes from './routes/maintenance';
import mfaRoutes from './routes/mfa';
import organizationsRoutes from './routes/organizations';
import leadsRoutes from './routes/leads';
import tasksRoutes from './routes/tasks';
import aiRoutes from './routes/ai';
import bookstackRoutes from './routes/bookstack';
import contractsRoutes from './routes/contracts';
import importRoutes from './routes/import';
import socialMediaRoutes from './routes/social-media';
import microsoft365Routes from './routes/microsoft365';
import contactsRoutes from './routes/contacts';
import assetsRoutes from './routes/assets';
import agentRoutes from './routes/agent';
import purchaseOrderRoutes from './routes/purchase-orders';
import callLogRoutes from './routes/call-log';
import assetToolsRoutes, { publicAssetLabelRouter } from './routes/asset-tools';
import publicTicketFeedbackRouter from './routes/public-ticket-feedback';
import interactionsRoutes from './routes/interactions';
import opportunitiesRoutes from './routes/opportunities';
import customerMetricsRoutes from './routes/customer-metrics';
import sseRoutes from './routes/sse';
import { apiLimiter } from './middleware/rateLimiter';
import { auditTrail } from './middleware/auditTrail';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;

// Trust proxy - required when behind nginx reverse proxy
// This enables correct IP detection for rate limiting
app.set('trust proxy', 1);

// Security Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
    }
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  }
}));

// CORS
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true
}));

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Rate limiting
app.use('/api/', apiLimiter);

// Lückenlose Protokollierung: jede schreibende API-Anfrage landet im
// Audit-Log (Details siehe middleware/auditTrail.ts)
app.use('/api/', auditTrail);

// Initialize database (async for PostgreSQL)
initializeDatabase().catch(err => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});

// Routes
// Entra-SSO VOR /api/auth mounten (Route-Shadowing-Disziplin)
app.use('/api/auth/entra', authEntraRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/entries', entriesRoutes);
app.use('/api/projects', projectsRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/activities', activitiesRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/password-reset', passwordResetRoutes);
app.use('/api/company-info', companyInfoRoutes);
app.use('/api/teams', teamsRoutes);
app.use('/api/report-approvals', reportApprovalsRoutes);
app.use('/api/tickets', ticketsRoutes);
app.use('/api/customer-portal', customerPortalRoutes);
app.use('/api/knowledge-base', knowledgeBaseRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/sevdesk', sevdeskRoutes);
app.use('/api/infinigate', infinigateRoutes);
app.use('/api/work-sessions', workSessionsRoutes);
app.use('/api/absence-requests', absenceRequestsRoutes);
app.use('/api/ninjarmm', ninjarmmRoutes);
app.use('/api/features', featuresRoutes);
app.use('/api/maintenance', maintenanceRoutes);
app.use('/api/mfa', mfaRoutes);
app.use('/api/organizations', organizationsRoutes);
app.use('/api/leads', leadsRoutes);
app.use('/api/tasks', tasksRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/bookstack', bookstackRoutes);
app.use('/api/contracts', contractsRoutes);
app.use('/api/import', importRoutes);
app.use('/api/social-media', socialMediaRoutes);
app.use('/api/microsoft365', microsoft365Routes);
app.use('/api/contacts', contactsRoutes);
// asset-tools VOR assets: feste Pfade (/settings, /resolve, /labels, /inventories,
// /import) dürfen nicht von GET /api/assets/:id geschluckt werden
app.use('/api/agent', agentRoutes);
app.use('/api/purchase-orders', purchaseOrderRoutes);
app.use('/api/call-log', callLogRoutes);
app.use('/api/assets', assetToolsRoutes);
app.use('/api/assets', assetsRoutes);
// Öffentlich (ohne Login): Etiketten-QR /l/<token> → nur Asset-ID + Support-Kontakt
app.use('/api/public/asset-label', publicAssetLabelRouter);
// Öffentlich (ohne Login): Kundenbewertung nach Ticket-Abschluss (signierter Link)
app.use('/api/public/ticket-feedback', publicTicketFeedbackRouter);
app.use('/api/interactions', interactionsRoutes);
app.use('/api/opportunities', opportunitiesRoutes);
app.use('/api/customer-metrics', customerMetricsRoutes);
app.use('/api/sse', sseRoutes);

// Static file serving for uploads
const uploadsDir = process.env.UPLOADS_DIR || '/app/uploads';
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
// Nur das tickets-Unterverzeichnis wird unauthentifiziert ausgeliefert
// (<img>-Previews und Portal-Zugriff laden die nicht erratbaren
// UUID-Dateinamen ohne Auth-Header — Capability-URLs). Rechnungs-PDFs unter
// uploads/invoices laufen ausschließlich über den authentifizierten Endpoint
// GET /api/microsoft365/documents/:id/download.
// XSS-Härtung: Nur Bilder/PDF dürfen inline rendern — alles andere (inkl.
// Alt-Dateien mit .html/.svg-Endung) wird als Download erzwungen und
// sandboxed, damit nie fremdes Script auf der App-Origin läuft.
const INLINE_SAFE_UPLOAD_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf']);
app.use('/api/uploads/tickets', express.static(path.join(uploadsDir, 'tickets'), {
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const ext = path.extname(filePath).toLowerCase();
    if (!INLINE_SAFE_UPLOAD_EXTENSIONS.has(ext)) {
      res.setHeader('Content-Disposition', 'attachment');
      res.setHeader('Content-Security-Policy', 'sandbox');
      // SVG/HTML & Co. zusätzlich als Binärdaten deklarieren
      res.setHeader('Content-Type', 'application/octet-stream');
    }
  },
}));

// Kunden-Logos (gecachte Favicons + manuelle Uploads): nur geprüfte
// Raster-Bildformate landen hier (logoService Magic-Byte-Whitelist, kein
// SVG/HTML), UUID-Dateinamen als Capability — inline-Rendering ist sicher.
app.use('/api/uploads/customer-logos', express.static(path.join(uploadsDir, 'customer-logos'), {
  maxAge: '7d',
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Helmet setzt CORP same-origin — im Dev laufen Vite (5173) und API
    // (3989) auf getrennten Origins, das würde <img> blocken (Lehre aus
    // d517845). Logos sind unkritische Favicons → explizit freigeben.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  },
}));

// Health check - Basic liveness probe (is the server running?)
// Available at both /health (direct) and /api/health (via nginx)
const healthHandler = (req: any, res: any) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    environment: process.env.NODE_ENV || 'development',
  });
};
app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

// Ready check - Full readiness probe (is the server ready to accept requests?)
// Available at both /ready (direct) and /api/ready (via nginx)
const readyHandler = async (req: any, res: any) => {
  const checks: Record<string, { status: string; latency?: number; error?: string }> = {};
  let allHealthy = true;

  // Check database connection
  try {
    const dbStart = Date.now();
    const { pool } = await import('./config/database');
    await pool.query('SELECT 1');
    checks.database = { status: 'ok', latency: Date.now() - dbStart };
  } catch (error: any) {
    checks.database = { status: 'error', error: error.message };
    allHealthy = false;
  }

  // Check disk space for uploads (basic check)
  try {
    const uploadsDir = process.env.UPLOADS_DIR || '/app/uploads';
    fs.accessSync(uploadsDir, fs.constants.W_OK);
    checks.uploads = { status: 'ok' };
  } catch (error: any) {
    checks.uploads = { status: 'error', error: 'Uploads directory not writable' };
    allHealthy = false;
  }

  // Memory usage
  const memUsage = process.memoryUsage();
  checks.memory = {
    status: 'ok',
    latency: Math.round(memUsage.heapUsed / 1024 / 1024), // MB used
  };

  res.status(allHealthy ? 200 : 503).json({
    status: allHealthy ? 'ready' : 'degraded',
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    version: process.env.npm_package_version || '1.0.0',
    checks,
  });
};
app.get('/ready', readyHandler);
app.get('/api/ready', readyHandler);

// Hintergrund-Jobs (Postfächer, sevDesk/Infinigate/NinjaOne-Syncs, Erinnerungs-
// Mails). BACKGROUND_JOBS_ENABLED=false für Probe-Wiederherstellungen: Eine
// zurückgespielte Kopie würde sonst mit den gespeicherten Zugangsdaten die
// ECHTEN Postfächer abrufen/verschieben und Syncs/Mails auslösen.
if (process.env.BACKGROUND_JOBS_ENABLED !== 'false') {
  // Start notification jobs
  startNotificationJobs();

  // Start NinjaRMM auto-sync jobs
  startNinjaJobs();

  // Start Customer Health Score jobs (daily at 2:00 AM)
  startHealthScoreJobs();

  // Start sevDesk-Voucher-Sync (alle 30 Min) - spiegelt eingehende Vouchers
  // in processed_invoices, damit Belege aus dem sevDesk-WebUI auch in der
  // RamboFlow-Inbox/Suche erscheinen.
  startSevdeskVoucherSyncJob();

  // Start sevDesk-Kunden-Auto-Sync (täglich 06:15) - importiert neue sevDesk-
  // Kunden automatisch für User mit aktiviertem Toggle „Kunden automatisch
  // synchronisieren" und benachrichtigt sie per E-Mail.
  startSevdeskCustomerSyncJob();

  // Start Infinigate-Sync (täglich 06:45) - importiert neue Distributor-
  // Rechnungen inkl. Lizenzdaten/Endkunden in invoice_line_items.
  startInfinigateSyncJob();

  // Start Contract Hours Check job (daily at 6:00 AM)
  // Warns when customers approach/exceed their included monthly hours
  startContractHoursJob();
  startCoverageReminderJob();

  // Start Invoice Inbox Cron (every 15 minutes)
  // Polls invoice mailbox, extracts attachments, runs OCR, creates draft entries
  startInvoiceInboxJob();
  startGeocodeCustomersJob();
  startLicenseExpiryJob();
  startWarrantyExpiryJob();
  startApiTokenMaintenanceJob();
  startOrderMailboxJob();
  startSupportInboxJob();
  // Einmaliger Logo-Backfill für Bestandskunden (Boot +3 min, sequenziell)
  startLogoBackfill();
  // NinjaOne-Geräte einmalig als Assets übernehmen (Boot +90 s, idempotent)
  setTimeout(() => { void backfillAssetsFromNinja(); }, 90_000);
} else {
  console.warn('⏸️  Hintergrund-Jobs deaktiviert (BACKGROUND_JOBS_ENABLED=false) — keine Postfach-Abrufe, Syncs oder Erinnerungen');
}

// Start server
app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════╗
║   🚀 RamboFlow Backend Server Started    ║
║                                          ║
║   Port: ${PORT}                             ║
║   Environment: ${process.env.NODE_ENV || 'development'.padEnd(23)}║
║   Email Test Mode: ${(process.env.EMAIL_TEST_MODE === 'true' ? 'Enabled' : 'Disabled').padEnd(17)}║
║                                          ║
║   Health Check: http://localhost:${PORT}/health ║
╚══════════════════════════════════════════╝
  `);
});

export default app;
