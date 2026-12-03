import { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { useFeatures } from './contexts/FeaturesContext';
import { AreaNavigation, SubView, isSubViewAllowed, ticketPath, devicePath } from './components/AreaNavigation';
import { OPEN_LABEL_KEY } from './components/assets/LabelLanding';
import { useNavigate } from 'react-router';
import { AttendanceBar } from './components/AttendanceBar';
import { WorkTimeAccount } from './components/WorkTimeAccount';
import { ProposalsInbox } from './components/ProposalsInbox';
import { AbsenceCalendar } from './components/AbsenceCalendar';
import { AbsenceRequests } from './components/AbsenceRequests';
import { SIDEBAR_WIDTH, SIDEBAR_COLLAPSED_WIDTH } from './components/DesktopSidebar';
// Core components loaded eagerly (always visible / needed on first render)
import { Stopwatch } from './components/Stopwatch';
import { ManualEntryModern } from './components/ManualEntryModern';
import { TimeViews } from './components/TimeViews';
import { DashboardOverview } from './components/DashboardOverview';
import { CustomerHub } from './components/CustomerHub';
import { Settings } from './components/Settings';
import { Tickets } from './components/Tickets';
import { Finanzen } from './components/Finanzen';
import { AssetsView } from './components/assets/AssetsView';
import { AlertsView } from './components/AlertsView';
import { VulnerabilitiesDashboard } from './components/VulnerabilitiesDashboard';
import MaintenanceView from './components/MaintenanceView';
import TaskHub from './components/TaskHub';
import Contracts from './components/Contracts';
import SalesPipeline from './components/SalesPipeline';
import Leads from './components/Leads';
import { CRMDashboard } from './components/CRMDashboard';
import { InvoiceInbox } from './components/InvoiceInbox';
import { OrdersHub } from './components/OrdersHub';
import { DocumentsSearch } from './components/DocumentsSearch';
import { SupportInbox } from './components/SupportInbox';
import { SocialMediaProvider } from './features/social-media/context';
import SocialMediaLayout from './features/social-media/SocialMediaLayout';
import AdminPortal from './components/AdminPortal';
import { ReportsPage } from './components/ReportsPage';
import { FloatingActionButton } from './components/FloatingActionButton';
import { GlobalTimerWidget } from './components/GlobalTimerWidget';
import { Auth } from './components/Auth';
import { OfflineBanner } from './components/OfflineBanner';
import { ForgottenTimerBanner } from './components/ForgottenTimerBanner';
import { NotificationPermissionRequest } from './components/NotificationPermissionRequest';
import { WelcomeModal } from './components/WelcomeModal';
import { CookieConsent } from './components/CookieConsent';
import { PrivacyPolicy } from './components/PrivacyPolicy';
import { CommandPalette } from './components/CommandPalette';
import { TimeEntry, TimeEntryUpdate, Customer, Project, Activity, Ticket, Task } from './types';
import { useAuth } from './contexts/AuthContext';
import { useToast, useUndoToast } from './contexts/UIContext';
import { useQueryClient } from '@tanstack/react-query';
import { useSidebarCollapsed } from './hooks/useSidebarCollapsed';
import { useCurrentNavigation } from './hooks/useCurrentNavigation';
import { useUserPreferences } from './hooks/useUserPreferences';
import { useSwipeNavigation } from './hooks/useSwipeNavigation';
import { useOfflineEntrySync } from './hooks/useOfflineEntrySync';
import { useIsDesktop } from './hooks/useMediaQuery';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useSSE } from './hooks/useSSE';
import { haptics } from './utils/haptics';
import { generateUUID } from './utils/uuid';
import { notificationService } from './utils/notifications';
import { toLocalDateString } from './utils/time';
import { addPendingEntry } from './utils/offlineStorage';
import { projectsApi, customersApi, activitiesApi, entriesApi, organizationsApi, assetToolsApi, SESSION_EXPIRED_EVENT } from './services/api';
import { accessRole } from './utils/orgRoles';

function App() {
  const { currentUser, isAuthenticated, isLoading, updateDarkMode } = useAuth();
  const showToast = useToast();
  const showUndoToast = useUndoToast();
  const queryClient = useQueryClient();
  const isDesktop = useIsDesktop();
  const { isOnline, wasOffline } = useOnlineStatus();

  // Sidebar collapsed state (driven by DesktopSidebar's localStorage write)
  const sidebarCollapsed = useSidebarCollapsed();

  // URL is the source of truth for navigation. currentArea/currentSubView
  // are *derived* from useLocation, not React state — Pass 4c.
  const {
    currentArea,
    currentSubView,
    navigateToArea,
    navigateToSubView,
    navigateTo,
  } = useCurrentNavigation('arbeiten', 'stopwatch');
  const navigate = useNavigate();
  const { loading: featuresLoading, hasPackage } = useFeatures();

  // Rollen-Guard für Deep-Links: die Navigation blendet unerlaubte Views aus,
  // aber eine direkt eingegebene URL (z.B. /finanzen/billing) muss ebenfalls
  // abgefangen werden — sonst rendert die View und scheitert erst am Backend.
  useEffect(() => {
    if (!currentUser) return;
    // Paketprüfung erst, wenn die Features wirklich geladen sind (sonst
    // fliegt man beim Reload kurz aus /personal/vorschlaege raus)
    if (!isSubViewAllowed(currentSubView, accessRole(currentUser), featuresLoading ? undefined : hasPackage)) {
      navigateTo('dashboard', 'overview');
    }
  }, [currentUser, currentSubView, navigateTo, featuresLoading, hasPackage]);

  const [entries, setEntries] = useState<TimeEntry[]>([]);

  // Background sync for entries saved locally while offline
  const {
    isSyncing,
    syncError,
    pendingCount,
    failedCount,
    refreshCounts: refreshOfflineCounts,
    syncPendingEntries,
    handleRetryFailedEntry,
    handleDiscardFailedEntry,
    handleRetryFailedComment,
    handleDiscardFailedComment,
  } = useOfflineEntrySync({ isOnline, wasOffline, setEntries });

  // Server-Sent Events for real-time updates (alerts, tickets, etc.)
  // Automatically invalidates TanStack Query caches when events arrive
  useSSE({ enabled: isAuthenticated && isOnline });

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  // Tracks the initial Promise.all() data fetch on app boot so child views
  // can show skeletons instead of misleading "no data" empty states while
  // customers/projects/entries are still in flight.
  const [isInitialDataLoading, setIsInitialDataLoading] = useState(true);
  const [runningEntry, setRunningEntry] = useState<TimeEntry | null>(null);
  const [prefilledEntry, setPrefilledEntry] = useState<{ projectId: string; activityId?: string; description: string; ticketId?: string; taskId?: string; entryScope?: 'internal' } | null>(null);
  const [showNotificationRequest, setShowNotificationRequest] = useState(false);
  const [showWelcomeModal, setShowWelcomeModal] = useState(false);
  const [showPrivacyPolicy, setShowPrivacyPolicy] = useState(false);
  const [initialCustomerId, setInitialCustomerId] = useState<string | null>(null);
  // Track entry IDs that are being created to prevent duplicates
  const pendingEntryIdsRef = useRef<Set<string>>(new Set());

  // Cross-area navigation helpers: jump from a Task → its Ticket or Customer.
  const handleOpenTicket = useCallback((ticketId: string) => {
    navigate(ticketPath(ticketId));
  }, [navigate]);

  // QR-Etikett nach einem SSO-Login: LabelLanding hat das Etikett geparkt,
  // der Entra-Rücksprung landet aber auf "/" — hier das Gerät öffnen.
  useEffect(() => {
    if (!isAuthenticated) return;
    let raw: string | null = null;
    try { raw = sessionStorage.getItem(OPEN_LABEL_KEY); } catch { /* ignore */ }
    if (!raw) return;
    try { sessionStorage.removeItem(OPEN_LABEL_KEY); } catch { /* ignore */ }
    const [ts, token] = raw.split('|');
    if (!token || Date.now() - Number(ts) > 15 * 60_000) return;
    assetToolsApi.byLabel(token)
      .then(r => navigate(devicePath(r.data.id)))
      .catch(() => { /* fremdes/unbekanntes Etikett — normale Startseite */ });
  }, [isAuthenticated, navigate]);

  // Timer aus Ticket ODER Aufgabe: belegt die Stoppuhr vor (sie legt den
  // Eintrag ueber den normalen App-Weg an — GlobalTimerWidget, Auto-Stop und
  // Offline-Queue greifen). Ohne Kunde = INTERNE Zeit, nie versehentlich
  // abrechenbare Projektzeit; ohne Projekt das erste aktive Projekt DES
  // Kunden (nie ein fremdes), sonst waehlt der Nutzer selbst.
  const startTimerFor = useCallback((src: {
    customerId?: string | null;
    projectId?: string | null;
    description: string;
    ticketId?: string | null;
    taskId?: string | null;
  }) => {
    if (!src.customerId && !src.projectId) {
      setPrefilledEntry({
        projectId: '',
        description: src.description,
        ticketId: src.ticketId || undefined,
        taskId: src.taskId || undefined,
        entryScope: 'internal',
      });
    } else {
      let projectId = src.projectId || '';
      if (!projectId && src.customerId) {
        projectId = projects.find(p => p.customerId === src.customerId && p.isActive)?.id || '';
      }
      setPrefilledEntry({
        projectId,
        description: src.description,
        ticketId: src.ticketId || undefined,
        taskId: src.taskId || undefined,
      });
    }
    navigateTo('arbeiten', 'stopwatch');
  }, [projects, navigateTo]);

  const handleOpenCustomer = useCallback((customerId: string) => {
    setInitialCustomerId(customerId);
    navigateTo('crm', 'customers');
  }, [navigateTo]);

  // Load + persist server-side user preferences (last-used area/subView)
  useUserPreferences({
    currentUser,
    isAuthenticated,
    currentArea,
    currentSubView,
    navigateTo,
  });

  // Load all data from API on mount
  useEffect(() => {
    const loadData = async () => {
      if (!currentUser) return;

      console.log('📦 [DATA] Loading data for user:', currentUser.username);

      // Einträge anwenden + Running-Timer-Recovery (aus dem alten Promise.all-Block)
      const applyEntries = (entriesData: TimeEntry[]) => {
        setEntries(entriesData);

        // Find any running entry
        const running = entriesData.find(e => e.isRunning);
        if (running) {
          setRunningEntry(running);
        } else {
          // TIMER SAFETY: Check localStorage for backup of running timer
          // This helps recover if the server lost track of the running state
          const RUNNING_TIMER_KEY = 'running_timer_backup';
          try {
            const backupStr = localStorage.getItem(RUNNING_TIMER_KEY);
            if (backupStr) {
              const backup = JSON.parse(backupStr);
              const backupAge = Date.now() - new Date(backup.savedAt).getTime();
              const maxBackupAge = 24 * 60 * 60 * 1000; // 24 hours

              if (backupAge < maxBackupAge && backup.entry?.isRunning) {
                console.log('🔄 [TIMER] Found backup timer in localStorage, recovering...');
                // Check if this entry exists in the loaded entries
                const existingEntry = entriesData.find(e => e.id === backup.entry.id);
                if (existingEntry && !existingEntry.endTime) {
                  // Entry exists but server doesn't know it's running - resume it
                  const recoveredEntry = { ...existingEntry, isRunning: true };
                  setRunningEntry(recoveredEntry);
                  // Update server
                  entriesApi.update(recoveredEntry.id, recoveredEntry).catch(err => {
                    console.error('❌ [TIMER] Failed to sync recovered timer:', err);
                  });
                  console.log('✅ [TIMER] Timer recovered from backup');
                } else {
                  // Entry doesn't exist or was already completed - clear backup
                  localStorage.removeItem(RUNNING_TIMER_KEY);
                }
              } else {
                // Backup too old - clear it
                localStorage.removeItem(RUNNING_TIMER_KEY);
              }
            }
          } catch (err) {
            console.error('❌ [TIMER] Failed to recover timer from backup:', err);
          }
        }
      };

      // Jede Ressource unabhängig laden. Vorher Promise.all: EIN
      // fehlgeschlagener Request (429/Timeout) verwarf ALLE Ergebnisse
      // still -> App lief mit leeren Stammdaten, überall "Unbekanntes
      // Projekt" bis zum manuellen Reload. Jetzt: allSettled, 2 stille
      // Retries mit Backoff, danach Warn-Toast + erneuter Versuch beim
      // nächsten Fenster-Fokus.
      const tasks: [string, () => Promise<void>][] = [
        ['Projekte', async () => setProjects(((await projectsApi.getAll()).data) || [])],
        ['Kunden', async () => setCustomers(((await customersApi.getAll()).data) || [])],
        ['Tätigkeiten', async () => setActivities(((await activitiesApi.getAll()).data) || [])],
        ['Zeiteinträge', async () => applyEntries(((await entriesApi.getAll()).data) || [])],
      ];

      const attempt = async (list: typeof tasks): Promise<typeof tasks> => {
        const results = await Promise.allSettled(list.map(([, fn]) => fn()));
        results.forEach((r, i) => {
          if (r.status === 'rejected') {
            console.error(`❌ [DATA] ${list[i][0]} laden fehlgeschlagen:`, r.reason);
          }
        });
        return list.filter((_, i) => results[i].status === 'rejected');
      };

      let failed = await attempt(tasks);
      // Skeletons nicht an die Retries koppeln — erste Runde ist durch
      setIsInitialDataLoading(false);

      for (const delayMs of [2000, 5000]) {
        if (failed.length === 0) break;
        await new Promise(resolve => setTimeout(resolve, delayMs));
        failed = await attempt(failed);
      }

      if (failed.length > 0) {
        const labels = failed.map(([label]) => label).join(', ');
        showToast(
          `${labels} konnten nicht geladen werden — neuer Versuch beim nächsten Fenster-Wechsel.`,
          'warning',
          8000
        );
        const retryOnFocus = () => {
          window.removeEventListener('focus', retryOnFocus);
          void loadData();
        };
        window.addEventListener('focus', retryOnFocus);
      } else {
        console.log('✅ [DATA] All data loaded successfully');
      }
    };

    loadData();
  }, [currentUser]);

  // Refresh entries (used after import)
  const refreshEntries = async () => {
    try {
      console.log('🔄 [DATA] Refreshing time entries...');
      const response = await entriesApi.getAll();
      setEntries(response.data || []);
      console.log('✅ [DATA] Time entries refreshed:', response.data?.length || 0, 'entries');
    } catch (error) {
      console.error('❌ [DATA] Error refreshing entries:', error);
    }
  };

  // Andere Bereiche (z.B. Anrufliste übernehmen) legen Zeiteinträge serverseitig an
  useEffect(() => {
    const onImported = () => { void refreshEntries(); };
    window.addEventListener('rbf-entries-imported', onImported);
    return () => window.removeEventListener('rbf-entries-imported', onImported);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Handle pending organization invitation after login
  useEffect(() => {
    const handlePendingInvitation = async () => {
      if (!currentUser || !isAuthenticated) return;

      const pendingInvitation = localStorage.getItem('pending_invitation');
      if (!pendingInvitation) return;

      console.log('📨 [INVITATION] Found pending invitation, accepting...');

      try {
        const response = await organizationsApi.acceptInvitation(pendingInvitation);
        if (response.success) {
          console.log('✅ [INVITATION] Successfully joined organization:', response.message);
          showToast(`Erfolgreich beigetreten: ${response.message}`, 'success');
          // Reload the page to refresh data with new organization context
          window.location.reload();
        }
      } catch (error: any) {
        console.error('❌ [INVITATION] Failed to accept invitation:', error);
        showToast(`Fehler beim Beitreten: ${error.message || 'Unbekannter Fehler'}`, 'error');
      } finally {
        // Always remove the pending invitation
        localStorage.removeItem('pending_invitation');
      }
    };

    handlePendingInvitation();
  }, [currentUser, isAuthenticated]);

  // Show welcome modal for new users
  useEffect(() => {
    if (!currentUser || !isAuthenticated) return;

    // Check if user has seen welcome message
    const hasSeenWelcome = localStorage.getItem(`welcome_shown_${currentUser.id}`);

    if (!hasSeenWelcome) {
      // Erst-Eindruck entzerren: Der Wizard wartet, bis der Cookie-Banner
      // beantwortet ist — vorher stapelten sich beide Overlays uebereinander.
      const showWhenCookieDecided = () => {
        if (localStorage.getItem('cookieConsent')) {
          setShowWelcomeModal(true);
          return true;
        }
        return false;
      };
      if (!showWhenCookieDecided()) {
        const poll = setInterval(() => {
          if (showWhenCookieDecided()) clearInterval(poll);
        }, 800);
        return () => clearInterval(poll);
      }
    } else {
      // Benachrichtigungs-Prompt NICHT sofort in die erste Sitzung quetschen:
      // fruehestens ab der Folgesitzung und erst nach 30 s Nutzung — der
      // Browser-Permission-Dialog direkt nach dem Login wirkt aufdringlich
      // und wird reflexhaft weggeklickt.
      const timer = setTimeout(() => {
        setShowNotificationRequest(true);
      }, 30_000);

      return () => clearTimeout(timer);
    }
  }, [currentUser, isAuthenticated]);

  // Handle privacy policy navigation via hash
  useEffect(() => {
    const handleHashChange = () => {
      if (window.location.hash === '#datenschutz') {
        setShowPrivacyPolicy(true);
        // Remove hash from URL
        window.history.replaceState(null, '', window.location.pathname);
      }
    };

    // Check hash on mount
    handleHashChange();

    // Listen for hash changes
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Sichtbares Feedback wenn die Session unfreiwillig stirbt. AuthContext
  // killt den User-State (→ Auth-Screen rendert), aber ohne Toast wäre der
  // Sprung auf den Login-Screen unkommentiert. UIProvider rendert Toast oberhalb
  // der Routes, das überlebt das Auth/App-Switching.
  useEffect(() => {
    const handleSessionExpired = () => {
      showToast(
        'Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.',
        'warning',
        6000
      );
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, [showToast]);

  // ?ticket=<id>-Deep-Links (Mails) hebt useCurrentNavigation direkt auf
  // /support/tickets/<id> — die URL ist die einzige Wahrheit.

  // Listen for navigation events from components (e.g., SupportInbox navigating to Settings)
  useEffect(() => {
    const handleNavigateToView = (event: Event) => {
      const customEvent = event as CustomEvent<{ subView: SubView; params?: Record<string, string> }>;
      const { subView, params } = customEvent.detail;
      console.log('📬 [NAV] Navigating to view:', subView, params);

      // Navigate to the requested view
      handleSubViewChange(subView);

      // Store params for the target component if needed
      if (params) {
        sessionStorage.setItem('navigation_params', JSON.stringify(params));
      }
    };

    window.addEventListener('navigate-to-view', handleNavigateToView);
    return () => window.removeEventListener('navigate-to-view', handleNavigateToView);
  }, []);

  // Listen for navigation messages from Service Worker (push notification clicks)
  useEffect(() => {
    if (!isAuthenticated || !('serviceWorker' in navigator)) return;

    const handleMessage = (event: MessageEvent) => {
      console.log('📬 [SW Message] Received:', event.data);

      if (event.data?.type === 'NAVIGATE_TO') {
        const url = event.data.url;
        console.log('📬 [SW Message] Navigating to:', url);

        // Ticket-URLs: /support/tickets/{id} (neu) oder /tickets/{id} (alt)
        const m = typeof url === 'string' ? url.match(/^\/(?:support\/)?tickets\/([^/?#]+)/) : null;
        if (m) {
          navigate(ticketPath(decodeURIComponent(m[1])));
        } else if (typeof url === 'string' && /^\/[a-z]/.test(url) && !url.startsWith('/portal')) {
          navigate(url); // andere App-Pfade (z.B. /support/alerts)
        }
      }
    };

    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleMessage);
  }, [isAuthenticated]);

  // Wizard schliessen — der Benachrichtigungs-Prompt kommt bewusst NICHT
  // direkt danach (Modal-Kette), sondern erst in einer spaeteren Sitzung
  const handleWelcomeClose = () => {
    setShowWelcomeModal(false);
  };

  // Browser Notifications - Check conditions periodically
  useEffect(() => {
    if (!currentUser || !isAuthenticated) return;

    // Check if notifications are supported
    if (!notificationService.isSupported()) {
      return;
    }

    // Function to check all notification conditions
    const checkNotifications = () => {
      const now = new Date();

      // 1. Month-end notification (3 days before)
      if (notificationService.shouldShowMonthEndNotification()) {
        const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
        const daysRemaining = daysInMonth - now.getDate();

        if (notificationService.canShowNotification('month-end', 24)) {
          notificationService.showMonthEndNotification(daysRemaining);
          notificationService.setLastNotificationTime('month-end');
        }
      }

      // 2. Daily reminder (if no entries today)
      const today = toLocalDateString(now);
      const hasEntriesToday = entries.some(e => {
        const entryDate = toLocalDateString(new Date(e.startTime));
        return entryDate === today && !e.isRunning;
      });

      if (notificationService.shouldShowDailyReminder(hasEntriesToday)) {
        if (notificationService.canShowNotification('daily-reminder', 24)) {
          notificationService.showDailyReminder();
          notificationService.setLastNotificationTime('daily-reminder');
        }
      }

      // 3. Quality check (entries without descriptions)
      const entriesWithoutDescription = entries.filter(
        e => !e.isRunning && (!e.description || e.description.trim() === '')
      ).length;

      if (notificationService.shouldShowQualityCheck(entriesWithoutDescription)) {
        if (notificationService.canShowNotification('quality-check', 168)) { // Once per week
          notificationService.showQualityCheckNotification(entriesWithoutDescription);
          notificationService.setLastNotificationTime('quality-check');
        }
      }

      // 4. Weekly report (Friday 16:00-18:00)
      if (notificationService.shouldShowWeeklyReport()) {
        // Calculate total hours this week
        const weekStart = new Date(now);
        weekStart.setDate(now.getDate() - now.getDay() + 1); // Monday
        weekStart.setHours(0, 0, 0, 0);

        const weekEntries = entries.filter(e => {
          const entryDate = new Date(e.startTime);
          return entryDate >= weekStart && !e.isRunning;
        });

        const totalHours = weekEntries.reduce((sum, e) => sum + (e.duration / 3600), 0);

        if (notificationService.canShowNotification('weekly-report', 168)) { // Once per week
          notificationService.showWeeklyReportNotification(totalHours);
          notificationService.setLastNotificationTime('weekly-report');
        }
      }
    };

    // Check immediately on mount
    checkNotifications();

    // Check every hour
    const interval = setInterval(checkNotifications, 60 * 60 * 1000);

    return () => clearInterval(interval);
  }, [currentUser, isAuthenticated, entries]);

  // Time Entry handlers (API-based)
  const handleSaveEntry = async (entry: TimeEntry): Promise<boolean> => {
    // If this entry was running (has same ID as runningEntry), it's an update
    const isUpdatingRunningEntry = runningEntry && entry.id === runningEntry.id;
    const existsInState = entries.find(e => e.id === entry.id);
    const action = (isUpdatingRunningEntry || existsInState) ? 'update' : 'create';

    // Check if we're offline - save locally and return success
    if (!navigator.onLine) {
      console.log('📴 [ENTRY] Offline - saving entry locally:', entry.id);

      // Save to local storage for later sync
      addPendingEntry(entry, action);
      refreshOfflineCounts();

      // Clear running entry if stopping
      if (isUpdatingRunningEntry && !entry.isRunning) {
        setRunningEntry(null);
      }

      // Add to local entries state so user sees it
      if (action === 'update') {
        setEntries(prev => prev.map(e => e.id === entry.id ? entry : e));
      } else {
        setEntries(prev => [...prev.filter(e => e.id !== entry.id), entry]);
      }

      return true; // Return success - entry is saved locally
    }

    try {
      console.log('💾 [ENTRY] Saving entry:', entry.id);
      console.log('💾 [ENTRY] Entry isRunning:', entry.isRunning);
      console.log('💾 [ENTRY] Current runningEntry:', runningEntry?.id);

      // Clear running entry optimistically only if stopping a timer
      if (isUpdatingRunningEntry && !entry.isRunning) {
        setRunningEntry(null);
      }

      if (action === 'update') {
        // Update existing entry
        console.log('💾 [ENTRY] Updating existing entry');
        const response = await entriesApi.update(entry.id, entry);
        console.log('✅ [ENTRY] Entry updated:', response);
        setEntries(prev => prev.map(e => e.id === entry.id ? response.data : e));
      } else {
        // Create new entry with clientId for idempotency
        console.log('💾 [ENTRY] Creating new entry');
        const response = await entriesApi.create({ ...entry, clientId: entry.id });
        console.log('✅ [ENTRY] Entry created:', response);
        setEntries(prev => [...prev.filter(e => e.id !== entry.id), response.data]);
      }

      return true; // Success
    } catch (error: any) {
      console.error('❌ [ENTRY] Failed to save entry:', error);

      // JEDER Fehlschlag (Netzwerk, abgelaufene Sitzung, Serverfehler) parkt
      // den Eintrag in der lokalen Queue — der Offline-Sync schiebt ihn nach
      // Re-Login/Reconnect idempotent nach (clientId). Vorher gingen
      // Eintraege bei abgelaufener Sitzung kommentarlos verloren.
      addPendingEntry(entry, action);
      refreshOfflineCounts();

      // Still update local state so the user keeps seeing the entry
      if (action === 'update') {
        setEntries(prev => prev.map(e => e.id === entry.id ? entry : e));
      } else {
        setEntries(prev => [...prev.filter(e => e.id !== entry.id), entry]);
      }

      showToast(
        'Speichern fehlgeschlagen — Eintrag lokal gesichert und wird automatisch nachsynchronisiert.',
        'warning',
        6000
      );
      return true; // Entry is safe in the local queue
    }
  };

  const handleUpdateRunning = async (entry: TimeEntry) => {
    try {
      // IMPORTANT: Only process updates for running entries
      // This prevents stale debounced updates from overwriting stopped entries
      if (!entry.isRunning) {
        console.log('⚠️ [ENTRY] Ignoring update for non-running entry:', entry.id);
        return;
      }

      console.log('⏱️ [ENTRY] Updating running entry:', entry.id);
      setRunningEntry(entry);

      // Check if entry exists in state or is currently being created
      const existsInState = entries.find(e => e.id === entry.id);
      const isBeingCreated = pendingEntryIdsRef.current.has(entry.id);

      if (existsInState) {
        // Update existing entry
        const response = await entriesApi.update(entry.id, entry);
        console.log('✅ [ENTRY] Running entry updated:', response);
        setEntries(prev => prev.map(e => e.id === entry.id ? response.data : e));
      } else if (!isBeingCreated) {
        // Create new entry (only if not already being created)
        pendingEntryIdsRef.current.add(entry.id);
        try {
          const response = await entriesApi.create({ ...entry, clientId: entry.id });
          console.log('✅ [ENTRY] Running entry created:', response);
          setEntries(prev => [...prev.filter(e => e.id !== entry.id), response.data]);
        } finally {
          pendingEntryIdsRef.current.delete(entry.id);
        }
      } else {
        console.log('⏳ [ENTRY] Entry is being created, skipping duplicate:', entry.id);
      }
    } catch (error) {
      console.error('❌ [ENTRY] Failed to update running entry:', error);

      // Save to pending storage for later sync (prevents data loss) —
      // bei JEDEM Fehler, nicht nur bei Netzwerkfehlern
      addPendingEntry(entry, 'update');
      refreshOfflineCounts();
    }
  };

  // TIMER SAFETY: Warn user before closing page with running timer
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (runningEntry) {
        const message = 'Du hast einen laufenden Timer! Wenn du die Seite verlässt, könnte Zeit verloren gehen.';
        e.preventDefault();
        e.returnValue = message;
        return message;
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [runningEntry]);

  // TIMER SAFETY: Recalculate elapsed time when tab becomes visible again
  // This prevents time drift if the tab was in background
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && runningEntry) {
        console.log('👁️ [TIMER] Tab became visible, syncing timer state...');
        // The Stopwatch component will recalculate elapsed time from startTime
        // We just need to ensure the entry is fresh
        setRunningEntry(prev => prev ? { ...prev } : null);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [runningEntry]);

  // TIMER SAFETY: Periodic heartbeat — save running timer to backend every
  // N minutes (configurable per user, default 5). Ensures the server has
  // the latest state even if the client crashes.
  useEffect(() => {
    if (!runningEntry || !isOnline) return;

    const intervalMinutes = currentUser?.heartbeatIntervalMinutes ?? 5;
    const intervalMs = intervalMinutes * 60 * 1000;

    const heartbeatInterval = setInterval(async () => {
      if (runningEntry && runningEntry.isRunning) {
        try {
          console.log(`💓 [TIMER] Heartbeat (every ${intervalMinutes}min): saving running timer state...`);
          await entriesApi.update(runningEntry.id, {
            ...runningEntry,
            duration: Math.floor((Date.now() - new Date(runningEntry.startTime).getTime()) / 1000),
          });
          console.log('💓 [TIMER] Heartbeat successful');
        } catch (error) {
          console.error('💔 [TIMER] Heartbeat failed:', error);
          // If heartbeat fails, save to local storage as backup
          addPendingEntry(runningEntry, 'update');
        }
      }
    }, intervalMs);

    return () => clearInterval(heartbeatInterval);
  }, [runningEntry, isOnline, currentUser?.heartbeatIntervalMinutes]);

  // TIMER SAFETY: Save running timer to localStorage as backup
  useEffect(() => {
    const RUNNING_TIMER_KEY = 'running_timer_backup';

    if (runningEntry) {
      // Save backup to localStorage
      localStorage.setItem(RUNNING_TIMER_KEY, JSON.stringify({
        entry: runningEntry,
        savedAt: new Date().toISOString(),
      }));
      console.log('💾 [TIMER] Saved backup to localStorage');
    } else {
      // Clear backup when timer stops
      localStorage.removeItem(RUNNING_TIMER_KEY);
    }
  }, [runningEntry]);

  const handleDeleteEntry = async (id: string, entry?: TimeEntry) => {
    // Kopie VOR dem Löschen sichern, damit „Rückgängig" den Eintrag
    // wiederherstellen kann (Undo-Toast statt Bestätigungsdialog).
    // Paginierte Listen liefern den Eintrag mit, da er nicht zwingend
    // im globalen entries-State liegt.
    const deletedEntry = entry ?? entries.find(e => e.id === id);
    try {
      console.log('🗑️ [ENTRY] Deleting entry:', id);
      await entriesApi.delete(id);
      console.log('✅ [ENTRY] Entry deleted');
      setEntries(prev => prev.filter(e => e.id !== id));

      if (deletedEntry && !deletedEntry.isRunning) {
        showUndoToast('Eintrag gelöscht', async () => {
          try {
            // Wiederherstellen = Neuanlage mit denselben Daten (neue ID);
            // nur Felder senden, die das Create-Schema kennt
            const payload: Parameters<typeof entriesApi.create>[0] = {
              startTime: deletedEntry.startTime,
              duration: deletedEntry.duration || 0,
              isRunning: false,
              isBillable: deletedEntry.isBillable ?? true,
              entryScope: deletedEntry.entryScope || 'customer_project',
              clientId: generateUUID(),
            } as Parameters<typeof entriesApi.create>[0];
            if (deletedEntry.endTime) payload.endTime = deletedEntry.endTime;
            if (deletedEntry.projectId) payload.projectId = deletedEntry.projectId;
            if (deletedEntry.activityId) payload.activityId = deletedEntry.activityId;
            if (deletedEntry.ticketId) payload.ticketId = deletedEntry.ticketId;
            if (deletedEntry.description) payload.description = deletedEntry.description;
            if (deletedEntry.internalCategory) payload.internalCategory = deletedEntry.internalCategory;
            if (deletedEntry.customerVisibility) payload.customerVisibility = deletedEntry.customerVisibility;

            const response = await entriesApi.create(payload);
            setEntries(prev => [...prev, response.data]);
            queryClient.invalidateQueries({ queryKey: ['entries'] });
            showToast('Eintrag wiederhergestellt');
          } catch (error: any) {
            console.error('❌ [ENTRY] Failed to restore entry:', error);
            showToast(`Wiederherstellen fehlgeschlagen: ${error?.message || 'Unbekannter Fehler'}`, 'error', 8000);
          }
        });
      }
    } catch (error: any) {
      console.error('❌ [ENTRY] Failed to delete entry:', error);
      showToast(`Eintrag konnte nicht gelöscht werden: ${error?.message || 'Unbekannter Fehler'}`, 'error', 8000);
    }
  };

  const handleEditEntry = async (id: string, updates: TimeEntryUpdate) => {
    try {
      console.log('✏️ [ENTRY] Editing entry:', id);
      const response = await entriesApi.update(id, updates);
      console.log('✅ [ENTRY] Entry edited:', response);
      setEntries(prev => prev.map(e => e.id === id ? response.data : e));
    } catch (error: any) {
      console.error('❌ [ENTRY] Failed to edit entry:', error);
      // Fehler SICHTBAR machen und weiterwerfen, damit der Edit-Dialog offen
      // bleibt — vorher schloss er sich kommentarlos und die Änderung war
      // stillschweigend weg (Symptom: "kann Zeiten nicht mehr ändern")
      showToast(`Änderung konnte nicht gespeichert werden: ${error?.message || 'Unbekannter Fehler'}`, 'error', 8000);
      throw error;
    }
  };

  const handleBulkUpdateEntries = async (entryIds: string[], updates: { projectId?: string; description?: string; activityId?: string }) => {
    try {
      console.log('📦 [ENTRY] Bulk updating entries:', entryIds.length);
      await entriesApi.bulkUpdate(entryIds, updates);
      console.log('✅ [ENTRY] Bulk update complete');
      // Reload entries to get updated data
      const response = await entriesApi.getAll();
      setEntries(response.data);
    } catch (error) {
      console.error('❌ [ENTRY] Failed to bulk update entries:', error);
      throw error;
    }
  };

  // Customer handlers (API-based)
  const handleAddCustomer = async (customer: Customer) => {
    try {
      console.log('➕ [CUSTOMER] Adding customer:', customer.name);
      const response = await customersApi.create(customer);
      console.log('✅ [CUSTOMER] Customer created:', response);
      setCustomers(prev => [...prev, response.data]);
    } catch (error) {
      console.error('❌ [CUSTOMER] Failed to add customer:', error);
    }
  };

  const handleUpdateCustomer = async (id: string, updates: Partial<Customer>) => {
    try {
      console.log('✏️ [CUSTOMER] Updating customer:', id);
      const response = await customersApi.update(id, updates);
      console.log('✅ [CUSTOMER] Customer updated:', response);
      setCustomers(prev => prev.map(c => c.id === id ? response.data : c));
    } catch (error) {
      console.error('❌ [CUSTOMER] Failed to update customer:', error);
    }
  };

  const handleDeleteCustomer = async (id: string) => {
    try {
      console.log('🗑️ [CUSTOMER] Deleting customer:', id);
      await customersApi.delete(id);
      console.log('✅ [CUSTOMER] Customer deleted');
      setCustomers(prev => prev.filter(c => c.id !== id));
    } catch (error) {
      console.error('❌ [CUSTOMER] Failed to delete customer:', error);
    }
  };

  // Project handlers (API-based)
  const handleAddProject = async (project: Project) => {
    try {
      console.log('➕ [PROJECT] Adding project:', project.name);

      // Call API to create project
      const response = await projectsApi.create(project);
      console.log('✅ [PROJECT] Project created:', response);

      // Update local state with API response
      setProjects(prev => [...prev, response.data]);
      console.log('✅ [PROJECT] Local state updated');
    } catch (error) {
      console.error('❌ [PROJECT] Failed to add project:', error);
      showToast('Projekt anlegen fehlgeschlagen', 'error');
    }
  };

  const handleUpdateProject = async (id: string, updates: Partial<Project>) => {
    try {
      console.log('✏️ [PROJECT] Updating project:', id, updates);

      // Call API to update project
      const response = await projectsApi.update(id, updates);
      console.log('✅ [PROJECT] Project updated:', response);

      // Update local state with API response
      setProjects(prev => prev.map(p => p.id === id ? response.data : p));
      console.log('✅ [PROJECT] Local state updated');
    } catch (error) {
      console.error('❌ [PROJECT] Failed to update project:', error);
      showToast('Projekt speichern fehlgeschlagen', 'error');
    }
  };

  const handleDeleteProject = async (id: string) => {
    try {
      console.log('🗑️ [PROJECT] Deleting project:', id);

      // Call API to delete project
      await projectsApi.delete(id);
      console.log('✅ [PROJECT] Project deleted');

      // Update local state
      setProjects(prev => prev.filter(p => p.id !== id));
      console.log('✅ [PROJECT] Local state updated');
    } catch (error) {
      console.error('❌ [PROJECT] Failed to delete project:', error);
      showToast('Projekt löschen fehlgeschlagen', 'error');
    }
  };

  // Activity handlers (API-based)
  const handleAddActivity = async (activity: Activity) => {
    try {
      console.log('➕ [ACTIVITY] Adding activity:', activity.name);
      const response = await activitiesApi.create(activity);
      console.log('✅ [ACTIVITY] Activity created:', response);
      setActivities(prev => [...prev, response.data]);
    } catch (error) {
      console.error('❌ [ACTIVITY] Failed to add activity:', error);
    }
  };

  const handleUpdateActivity = async (id: string, updates: Partial<Activity>) => {
    try {
      console.log('✏️ [ACTIVITY] Updating activity:', id);
      const response = await activitiesApi.update(id, updates);
      console.log('✅ [ACTIVITY] Activity updated:', response);
      setActivities(prev => prev.map(a => a.id === id ? response.data : a));
    } catch (error) {
      console.error('❌ [ACTIVITY] Failed to update activity:', error);
    }
  };

  const handleDeleteActivity = async (id: string) => {
    try {
      console.log('🗑️ [ACTIVITY] Deleting activity:', id);
      await activitiesApi.delete(id);
      console.log('✅ [ACTIVITY] Activity deleted');
      setActivities(prev => prev.filter(a => a.id !== id));
    } catch (error) {
      console.error('❌ [ACTIVITY] Failed to delete activity:', error);
    }
  };

  // Repeat Entry handler — starts a new running timer immediately with the
  // same project/activity/description. A previously running timer is
  // automatically closed server-side (see PR #54 overlap-prevention).
  const handleRepeatEntry = async (entry: TimeEntry) => {
    if (!currentUser) return;

    // Switch to the stopwatch view first so the user sees the new timer
    // already counting when the view renders.
    navigateTo('arbeiten', 'stopwatch');

    const now = new Date().toISOString();
    const newEntry: TimeEntry = {
      id: generateUUID(),
      userId: currentUser.id,
      startTime: now,
      duration: 0,
      projectId: entry.projectId,
      activityId: entry.activityId,
      ticketId: entry.ticketId,
      description: entry.description || '',
      isRunning: true,
      isBillable: entry.isBillable ?? true,
      createdAt: now,
      entryScope: entry.entryScope || 'customer_project',
      internalCategory: entry.internalCategory,
      customerVisibility: entry.customerVisibility || 'hidden',
    };

    await handleUpdateRunning(newEntry);
  };

  // Area change handler — navigateToArea picks the area's default subView
  const handleAreaChange = navigateToArea;

  // SubView change handler — navigateToSubView infers the area from the subView
  const handleSubViewChange = navigateToSubView;

  // Dark Mode handler
  const handleToggleDarkMode = () => {
    const newMode = !(currentUser?.darkMode ?? false);
    updateDarkMode(newMode);
  };

  // Mobile swipe gestures: bottom 30% → area switch, top 30% → subView switch
  const swipeHandlers = useSwipeNavigation({
    currentArea,
    currentSubView,
    onAreaChange: handleAreaChange,
    onSubViewChange: handleSubViewChange,
    role: accessRole(currentUser),
  });

  // FAB handlers
  const handleFABStartTimer = () => {
    navigateTo('arbeiten', 'stopwatch');
  };

  const handleFABStopTimer = async () => {
    if (runningEntry) {
      haptics.heavy();
      const stoppedEntry = {
        ...runningEntry,
        isRunning: false,
        endTime: new Date().toISOString(),
        duration: Math.floor((Date.now() - new Date(runningEntry.startTime).getTime()) / 1000),
      };
      await handleSaveEntry(stoppedEntry);
      setRunningEntry(null);
    }
  };

  // Loading state
  if (isLoading) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-50 dark:bg-dark-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-accent-primary mx-auto mb-4"></div>
          <p className="text-gray-600 dark:text-dark-400">Lädt...</p>
        </div>
      </div>
    );
  }

  // Not authenticated - show Auth screen
  if (!isAuthenticated) {
    return <Auth />;
  }

  // Authenticated - show main app
  return (
    <div className="h-screen flex flex-col bg-gray-50 dark:bg-dark-50 overflow-x-hidden">
      {/* Offline Banner */}
      <OfflineBanner
        isOnline={isOnline}
        wasOffline={wasOffline}
        pendingCount={pendingCount}
        failedCount={failedCount}
        isSyncing={isSyncing}
        syncError={syncError}
        onRetryFailed={handleRetryFailedEntry}
        onDiscardFailed={handleDiscardFailedEntry}
        onRetryFailedComment={handleRetryFailedComment}
        onDiscardFailedComment={handleDiscardFailedComment}
        onRetryAll={syncPendingEntries}
      />

      {/* Forgotten-timer warning (>8h running) */}
      <ForgottenTimerBanner
        runningEntry={runningEntry}
        onGoToTimer={() => navigateTo('arbeiten', 'stopwatch')}
        onStopTimer={handleFABStopTimer}
      />

      {/* Global Command Palette (Cmd+K / Ctrl+K) — inkl. globaler Suche */}
      <CommandPalette
        onNavigate={handleSubViewChange}
        customers={customers}
        projects={projects}
        onOpenTicket={handleOpenTicket}
        onOpenCustomer={handleOpenCustomer}
      />

      {/* Top Navigation Header */}
      <AreaNavigation
        currentArea={currentArea}
        currentSubView={currentSubView}
        onAreaChange={handleAreaChange}
        onSubViewChange={handleSubViewChange}
      />

      <main
        className={`flex-1 overflow-y-auto transition-all duration-300 ${
          isDesktop
            ? `pt-0 pb-0`  // No padding on desktop - sidebar handles navigation
            : 'pt-12 pb-16'  // Mobile: top nav + bottom nav padding
        }`}
        style={isDesktop ? {
          marginLeft: sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH,
        } : undefined}
        {...(isDesktop ? {} : swipeHandlers)}  // Only enable swipe on mobile
      >
        {/* Suspense catches lazy-loaded modules while they are being fetched */}
        <Suspense fallback={
          <div className="flex items-center justify-center h-full">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent-primary" />
          </div>
        }>
        {/* Arbeitszeit-Stempelleiste: im ganzen Bereich "Arbeiten" sichtbar */}
        {currentArea === 'arbeiten' && (
          <div className="px-3 sm:px-6 pt-3">
            <AttendanceBar />
          </div>
        )}
        {currentSubView === 'stopwatch' && (
          <Stopwatch
            onSave={handleSaveEntry}
            runningEntry={runningEntry}
            onUpdateRunning={handleUpdateRunning}
            projects={projects}
            customers={customers}
            activities={activities}
            entries={entries}
            onOpenManualEntry={() => navigateToSubView('manual')}
            prefilledEntry={prefilledEntry}
            onPrefilledEntryUsed={() => setPrefilledEntry(null)}
          />
        )}
        {currentSubView === 'manual' && (
          <ManualEntryModern
            onSave={handleSaveEntry}
            projects={projects}
            customers={customers}
            activities={activities}
          />
        )}
        {/* Mein Bereich */}
        {currentSubView === 'arbeitszeit' && (
          <WorkTimeAccount entries={entries} />
        )}
        {currentSubView === 'vorschlaege' && (
          <ProposalsInbox onEntriesCreated={(created) => setEntries(prev => [...created, ...prev.filter(e => !created.some(c => c.id === e.id))])} />
        )}
        {currentSubView === 'abwesenheit' && (
          <div className="p-3 sm:p-6">
            <AbsenceRequests />
            <AbsenceCalendar entries={entries} />
          </div>
        )}

        {(currentSubView === 'zeiten' || currentSubView === 'grid' || currentSubView === 'list' || currentSubView === 'calendar') && (
          <TimeViews
            entries={entries}
            projects={projects}
            customers={customers}
            activities={activities}
            onCreateEntry={handleSaveEntry}
            onEditEntry={handleEditEntry}
            onDeleteEntry={handleDeleteEntry}
            onRepeatEntry={handleRepeatEntry}
            onBulkUpdate={handleBulkUpdateEntries}
            onCalendarCreate={async (entry) => {
              try {
                const response = await entriesApi.create(entry);
                setEntries(prev => [...prev, response.data]);
              } catch (error) {
                console.error('Failed to create entry:', error);
              }
            }}
          />
        )}
        {currentSubView === 'tasks' && (
          <TaskHub
            runningTimerTaskId={runningEntry?.taskId ?? null}
            onStartTimer={(task: Task) => startTimerFor({
              customerId: task.customerId,
              projectId: task.projectId,
              description: task.ticketNumber ? `${task.ticketNumber}: ${task.title}` : task.title,
              ticketId: task.ticketId,
              taskId: task.id,
            })}
            onOpenRunningTimer={() => navigateTo('arbeiten', 'stopwatch')}
            onOpenTicket={handleOpenTicket}
            onOpenCustomer={handleOpenCustomer}
          />
        )}
        {currentSubView === 'overview' && (
          <DashboardOverview
            entries={entries}
            projects={projects}
            customers={customers}
            runningEntry={runningEntry}
            isLoading={isInitialDataLoading}
            onNavigate={(area, subView) => navigateTo(area, subView)}
            onStartTimer={() => navigateTo('arbeiten', 'stopwatch')}
          />
        )}
        {currentSubView === 'customers' && (
          <CustomerHub
            customers={customers}
            projects={projects}
            entries={entries}
            isInitialDataLoading={isInitialDataLoading}
            initialCustomerId={initialCustomerId ?? undefined}
            onUpdateCustomer={handleUpdateCustomer}
            onNavigateToTicket={(ticketId) => handleOpenTicket(ticketId)}
            onNavigateToTask={(_taskId) => {
              navigateTo('arbeiten', 'tasks');
            }}
            onStartTimer={(_customerId, projectId, description) => {
              if (projectId) {
                setPrefilledEntry({
                  projectId,
                  description: description || '',
                });
              }
              navigateTo('arbeiten', 'stopwatch');
            }}
            onAddManualEntry={(_customerId, projectId) => {
              if (projectId) {
                setPrefilledEntry({
                  projectId,
                  description: '',
                });
              }
              navigateTo('arbeiten', 'manual');
            }}
          />
        )}
        {currentSubView === 'tickets' && (
          <Tickets
            customers={customers}
            projects={projects}
            onStartTimer={(ticket: Ticket) => startTimerFor({
              customerId: ticket.customerId,
              projectId: ticket.projectId,
              description: `${ticket.ticketNumber}: ${ticket.title}`,
              ticketId: ticket.id,
            })}
          />
        )}
        {currentSubView === 'devices' && (
          <AssetsView />
        )}
        {currentSubView === 'alerts' && (
          <AlertsView />
        )}
        {currentSubView === 'vulnerabilities' && (
          <VulnerabilitiesDashboard
            onNavigateToTicket={() => {
              navigateToSubView('tickets');
            }}
          />
        )}
        {currentSubView === 'maintenance' && (
          <MaintenanceView />
        )}
        {currentSubView === 'inbox' && (
          <SupportInbox />
        )}
        {currentSubView === 'invoices' && (
          <InvoiceInbox />
        )}
        {currentSubView === 'documents-search' && (
          <DocumentsSearch />
        )}
        {currentSubView === 'billing' && (
          <Finanzen view="billing" onOpenCustomer={handleOpenCustomer} />
        )}
        {currentSubView === 'sales' && (
          <Finanzen view="sales" onOpenCustomer={handleOpenCustomer} />
        )}
        {currentSubView === 'orders' && (
          <OrdersHub />
        )}
        {currentSubView === 'crm-dashboard' && (
          <CRMDashboard
            customers={customers}
            projects={projects}
            onNavigateToCustomer={(_customerId) => {
              navigateToSubView('customers');
            }}
            onNavigateToOpportunity={(_opportunityId) => {
              navigateToSubView('pipeline');
            }}
          />
        )}
        {currentSubView === 'pipeline' && (
          <SalesPipeline />
        )}
        {currentSubView === 'leads' && (
          <Leads />
        )}
        {currentSubView === 'contracts' && (
          <Contracts />
        )}
        {currentSubView === 'social-media' && (
          <SocialMediaProvider customers={customers}>
            <SocialMediaLayout />
          </SocialMediaProvider>
        )}
        {currentSubView === 'reports' && (
          <ReportsPage
            entries={entries}
            projects={projects}
            customers={customers}
            activities={activities}
          />
        )}
        {currentSubView === 'settings' && (
          <Settings
            customers={customers}
            projects={projects}
            activities={activities}
            entries={entries}
            darkMode={currentUser?.darkMode ?? false}
            onToggleDarkMode={handleToggleDarkMode}
            onAddCustomer={handleAddCustomer}
            onUpdateCustomer={handleUpdateCustomer}
            onDeleteCustomer={handleDeleteCustomer}
            onAddProject={handleAddProject}
            onUpdateProject={handleUpdateProject}
            onDeleteProject={handleDeleteProject}
            onAddActivity={handleAddActivity}
            onUpdateActivity={handleUpdateActivity}
            onDeleteActivity={handleDeleteActivity}
            onRefreshEntries={refreshEntries}
          />
        )}
        {currentSubView === 'admin' && (
          <AdminPortal />
        )}
        </Suspense>
      </main>

      {/* Global timer widget (mobile only) — sits above the bottom nav,
          visible on every view except the stopwatch itself while a timer
          is running. Hides the FAB by virtue of FAB's isTimerRunning guard. */}
      {!isDesktop && (
        <GlobalTimerWidget
          runningEntry={runningEntry}
          projects={projects}
          customers={customers}
          activities={activities}
          currentSubView={currentSubView}
          onGoToTimer={() => navigateTo('arbeiten', 'stopwatch')}
          onStopTimer={handleFABStopTimer}
        />
      )}

      {/* Floating Action Button - only on mobile */}
      {!isDesktop && (
        <FloatingActionButton
          isTimerRunning={!!runningEntry}
          onStartTimer={handleFABStartTimer}
          onStopTimer={handleFABStopTimer}
          currentView={currentSubView}
        />
      )}

      {/* Welcome Modal for new users */}
      {showWelcomeModal && (
        <WelcomeModal isOpen={showWelcomeModal} onClose={handleWelcomeClose} />
      )}

      {/* Notification Permission Request */}
      {showNotificationRequest && (
        <NotificationPermissionRequest onClose={() => setShowNotificationRequest(false)} />
      )}

      {/* Cookie Consent Banner */}
      <CookieConsent />

      {/* Privacy Policy Modal */}
      {showPrivacyPolicy && (
        <PrivacyPolicy onClose={() => setShowPrivacyPolicy(false)} />
      )}
    </div>
  );
}

export default App;
