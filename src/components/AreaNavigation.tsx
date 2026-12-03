import { useEffect, useRef } from 'react';
import {
  Clock, CalendarClock,
  Ticket, Monitor, Bell, Wrench, Mail, ShieldAlert,
  BarChart3, Wallet, FileText, FileSignature, FileInput, FileOutput,
  Settings, Briefcase, HeadphonesIcon, ListTodo,
  Users, LayoutDashboard, Building2, Receipt, Search,
  CircleUser, Clock3, Palmtree, ShoppingCart, Sparkles
} from 'lucide-react';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { DesktopSidebar } from './DesktopSidebar';
import { useFeatures, type PackageName } from '../contexts/FeaturesContext';
import { useAuth } from '../contexts/AuthContext';
import { accessRole, hasFinanceAccess, isOrgAdminRole } from '../utils/orgRoles';

// Area definitions - New structure for market-ready product
export type Area = 'dashboard' | 'arbeiten' | 'personal' | 'support' | 'crm' | 'finanzen';

// Globale Command Palette öffnen (Cmd+K Event)
const openCommandPalette = () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
};
export type SubView =
  // Dashboard (standalone)
  | 'overview'
  // Arbeiten
  | 'stopwatch' | 'list' | 'calendar' | 'manual' | 'tasks' | 'grid' | 'zeiten'
  // Mein Bereich (persönliche HR-Sicht)
  | 'arbeitszeit' | 'abwesenheit' | 'vorschlaege'
  // Support
  | 'tickets' | 'devices' | 'alerts' | 'vulnerabilities' | 'maintenance' | 'inbox'
  // CRM
  | 'crm-dashboard' | 'customers' | 'leads' | 'pipeline' | 'contracts'
  // Finanzen
  | 'invoices' | 'billing' | 'sales' | 'orders' | 'reports' | 'documents-search'
  // Settings & Admin (special)
  | 'settings' | 'admin' | 'social-media';

interface AreaNavigationProps {
  currentArea: Area;
  currentSubView: SubView;
  onAreaChange: (area: Area) => void;
  onSubViewChange: (subView: SubView) => void;
}

const areaConfig = {
  dashboard: {
    icon: LayoutDashboard,
    label: 'Dashboard',
    subViews: [
      { view: 'overview' as SubView, icon: BarChart3, label: 'Übersicht' },
    ],
  },
  arbeiten: {
    icon: Briefcase,
    label: 'Arbeiten',
    subViews: [
      { view: 'stopwatch' as SubView, icon: Clock, label: 'Timer' },
      { view: 'tasks' as SubView, icon: ListTodo, label: 'Aufgaben' },
      { view: 'zeiten' as SubView, icon: CalendarClock, label: 'Zeiten' },
    ],
  },
  personal: {
    icon: CircleUser,
    label: 'Mein Bereich',
    subViews: [
      { view: 'arbeitszeit' as SubView, icon: Clock3, label: 'Arbeitszeit' },
      { view: 'abwesenheit' as SubView, icon: Palmtree, label: 'Abwesenheit' },
      { view: 'vorschlaege' as SubView, icon: Sparkles, label: 'KI-Vorschläge' },
    ],
  },
  support: {
    icon: HeadphonesIcon,
    label: 'Support',
    subViews: [
      { view: 'tickets' as SubView, icon: Ticket, label: 'Tickets' },
      { view: 'inbox' as SubView, icon: Mail, label: 'E-Mail' },
      { view: 'devices' as SubView, icon: Monitor, label: 'Geräte' },
      { view: 'alerts' as SubView, icon: Bell, label: 'Alerts' },
      { view: 'vulnerabilities' as SubView, icon: ShieldAlert, label: 'Schwachstellen' },
      { view: 'maintenance' as SubView, icon: Wrench, label: 'Wartung' },
    ],
  },
  crm: {
    icon: Building2,
    label: 'CRM',
    subViews: [
      { view: 'crm-dashboard' as SubView, icon: BarChart3, label: 'Dashboard' },
      { view: 'customers' as SubView, icon: Users, label: 'Kunden' },
      // 'leads' bewusst raus (CRM-2 „Verschmelzen", 13.11.): Leads leben
      // jetzt als Eingangsspalte in der Sales-Pipeline, kein eigenes Board
      { view: 'pipeline' as SubView, icon: BarChart3, label: 'Pipeline' },
      { view: 'contracts' as SubView, icon: FileSignature, label: 'Verträge' },
    ],
  },
  finanzen: {
    icon: Receipt,
    label: 'Finanzen',
    // FIN-1 (22.11.): Vorher versteckte die „Abrechnung" eine zweite, URL-lose
    // Tab-Leiste (Ausgangsrechnungen/Angebote/Eingangsbelege/Einstellungen).
    // Jetzt ist jede Ansicht ein echter SubView mit eigener URL; Reihenfolge
    // folgt dem Geldfluss: Ausgang (Abrechnung → Rechnungen) vor Eingang.
    subViews: [
      { view: 'billing' as SubView, icon: Wallet, label: 'Abrechnung' },
      { view: 'sales' as SubView, icon: FileOutput, label: 'Rechnungen & Angebote' },
      { view: 'invoices' as SubView, icon: FileInput, label: 'Rechnungseingang' },
      { view: 'orders' as SubView, icon: ShoppingCart, label: 'Bestellungen' },
      { view: 'reports' as SubView, icon: FileText, label: 'Berichte' },
      { view: 'documents-search' as SubView, icon: Search, label: 'Suche' },
    ],
  },
};

// ============================================================================
// Zentrales Rollen-Gating (Single Source of Truth für die Sichtbarkeit)
// ----------------------------------------------------------------------------
// users.role: 'admin' sieht alles; 'user' (interne Mitarbeiter) sieht nur die
// operativen Bereiche. Paket-Gating (hasPackage) bleibt zusätzlich bestehen —
// sichtbar ist ein Bereich nur, wenn Paket UND Rolle es erlauben.
// Backend-Routen sind separat via requireOrgRole abgesichert; das hier ist
// die UI-Schicht ("nur sehen, was man darf").
// ============================================================================

// Maßgeblich ist die Rolle in der ORGANISATION (owner/admin/finance/member/
// viewer, siehe utils/orgRoles + accessRole) — dieselben Regeln wie im Server.
// Finanzen: owner, admin und Buchhaltung (finance).
const FINANCE_AREAS: Area[] = ['finanzen'];

// Einzelne SubViews nur für Admin/Owner (Bereich selbst sichtbar)
const ADMIN_ONLY_SUBVIEWS: SubView[] = [
  'inbox',          // Firmen-E-Mail-Postfach (Support/Rechnungen)
  'crm-dashboard',  // Umsatz-/Pipeline-Kennzahlen
  'leads',
  'pipeline',
  'contracts',
  'social-media',   // Standalone: Marketing
];

export const isAreaAllowed = (area: Area, role: string | undefined): boolean =>
  !FINANCE_AREAS.includes(area) || hasFinanceAccess(role);

// SubViews, die zusätzlich ein Feature-Paket brauchen (Adminportal → Features)
const PACKAGE_SUBVIEWS: Partial<Record<SubView, PackageName>> = {
  vorschlaege: 'agent', // KI-Vorschläge nur mit Paket „KI-Agent“
};

/**
 * hasPackage weglassen = Paketprüfung überspringen (z.B. solange die
 * Features noch laden) — der Server prüft ohnehin selbst.
 */
export const isSubViewAllowed = (
  subView: SubView,
  role: string | undefined,
  hasPackage?: (p: PackageName) => boolean
): boolean => {
  const pkg = PACKAGE_SUBVIEWS[subView];
  if (pkg && hasPackage && !hasPackage(pkg)) return false;
  if (isOrgAdminRole(role)) return true;
  if (ADMIN_ONLY_SUBVIEWS.includes(subView)) return false;
  const area = getAreaFromSubView(subView);
  return isAreaAllowed(area, role);
};

export const getVisibleSubViews = (area: Area, role: string | undefined, hasPackage?: (p: PackageName) => boolean) =>
  areaConfig[area].subViews.filter(s => isSubViewAllowed(s.view, role, hasPackage));

export const AreaNavigation = ({
  currentArea,
  currentSubView,
  onAreaChange,
  onSubViewChange
}: AreaNavigationProps) => {
  const isDesktop = useIsDesktop();
  const { hasPackage } = useFeatures();
  const { currentUser } = useAuth();
  const role = accessRole(currentUser);

  // Areas nach Paket UND Rolle filtern — dashboard/arbeiten immer sichtbar
  const visibleAreas: Area[] = ([
    'dashboard',
    'arbeiten',
    'personal',
    ...(hasPackage('support') ? ['support' as Area] : []),
    ...(hasPackage('business') ? ['crm' as Area, 'finanzen' as Area] : []),
  ] as Area[]).filter(a => isAreaAllowed(a, role));

  const currentAreaConfig = areaConfig[currentArea];
  const visibleSubViews = getVisibleSubViews(currentArea, role, hasPackage);

  // Aktiven Tab in der (scrollbaren) SubView-Leiste sichtbar halten — sonst
  // steht z.B. „Zeiten" halb abgeschnitten am rechten Rand (iPhone)
  const activeTabRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [currentSubView, currentArea]);

  // Desktop: Show sidebar instead of mobile navigation
  if (isDesktop) {
    return (
      <DesktopSidebar
        currentArea={currentArea}
        currentSubView={currentSubView}
        onAreaChange={onAreaChange}
        onSubViewChange={onSubViewChange}
      />
    );
  }

  // Mobile: Show original navigation
  return (
    <>
      {/* Sub-Navigation (Top) - iOS Glassmorphism */}
      {/* data-no-swipe: Berührungen auf den Nav-Leisten sind Taps/Scrolls,
          keine Bereichs-Wischgesten (Prod-Feedback 13.11.) */}
      <div data-no-swipe className="fixed top-0 left-0 right-0 z-30
        bg-white/70 dark:bg-dark-50/70
        backdrop-blur-xl
        border-b border-white/20 dark:border-dark-border/50
        shadow-sm
      ">
        <div className="flex items-center h-12 px-2">
          {/* Area Icon Only */}
          <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-accent-primary/10 mr-2">
            <currentAreaConfig.icon size={20} className="text-accent-primary" />
          </div>

          {/* Sub-View Tabs — nur der aktive Tab trägt sein Label, inaktive
              sind Icon-only: so passen auch 3+ Tabs neben Suche/Settings auf
              schmale Screens, ohne dass Labels abgeschnitten werden */}
          <div className="flex gap-1 flex-1 overflow-x-auto scrollbar-hide">
            {visibleSubViews.map(({ view, icon: Icon, label }) => {
              const isActive = currentSubView === view;
              return (
                <button
                  key={view}
                  ref={isActive ? activeTabRef : undefined}
                  onClick={() => onSubViewChange(view)}
                  aria-label={label}
                  title={label}
                  className={`flex items-center gap-1.5 py-1.5 rounded-xl text-sm whitespace-nowrap transition-all duration-200 ${
                    isActive
                      ? 'px-3 bg-accent-primary/20 text-accent-primary font-semibold shadow-sm'
                      : 'px-2.5 text-gray-600 dark:text-dark-400 hover:bg-white/50 dark:hover:bg-dark-100/50 active:scale-95'
                  }`}
                >
                  <Icon size={16} />
                  {isActive && <span>{label}</span>}
                </button>
              );
            })}
          </div>

          {/* Suche-Button (öffnet Command Palette) */}
          <button
            onClick={openCommandPalette}
            aria-label="Suche öffnen (Cmd+K)"
            className="p-2 rounded-xl text-gray-600 dark:text-dark-400 hover:bg-white/50 dark:hover:bg-dark-100/50 active:scale-95 transition-all duration-200"
          >
            <Search size={20} />
          </button>

          {/* Settings Button */}
          <button
            onClick={() => onSubViewChange('settings')}
            className={`p-2 rounded-xl transition-all duration-200 ${
              currentSubView === 'settings'
                ? 'bg-accent-primary/20 text-accent-primary shadow-sm'
                : 'text-gray-600 dark:text-dark-400 hover:bg-white/50 dark:hover:bg-dark-100/50 active:scale-95'
            }`}
          >
            <Settings size={20} />
          </button>
        </div>
      </div>

      {/* Bottom Navigation - iOS Glassmorphism with clear active state */}
      <nav data-no-swipe className="fixed bottom-0 left-0 right-0 z-40 safe-area-bottom
        bg-white/70 dark:bg-dark-50/70
        backdrop-blur-xl
        border-t border-white/20 dark:border-dark-border/50
      ">
        {/* flex-1 + min-w-0 statt fester px-4-Breiten: mit 6 Bereichen lief
            die Leiste sonst rechts aus dem Viewport (Finanzen unerreichbar) */}
        <div className="flex items-center h-16 px-1">
          {visibleAreas.map((area) => {
            const config = areaConfig[area];
            const Icon = config.icon;
            const isActive = currentArea === area;

            return (
              <button
                key={area}
                onClick={() => onAreaChange(area)}
                className={`relative flex flex-col items-center justify-center flex-1 min-w-0 px-1 py-1 rounded-2xl touch-manipulation transition-all duration-200 active:scale-95 ${
                  isActive
                    ? 'text-accent-primary bg-accent-primary/15'
                    : 'text-gray-500 dark:text-dark-400'
                }`}
              >
                <Icon size={22} strokeWidth={isActive ? 2.5 : 1.5} />
                <span className={`text-[10px] mt-0.5 max-w-full truncate ${
                  isActive ? 'font-bold' : 'font-medium'
                }`}>
                  {config.label}
                </span>
                {/* Active indicator dot */}
                {isActive && (
                  <div className="absolute -bottom-0.5 w-1 h-1 rounded-full bg-accent-primary" />
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
};

// Helper to get area from subView
export const getAreaFromSubView = (subView: SubView): Area => {
  if (['overview'].includes(subView)) return 'dashboard';
  if (['stopwatch', 'list', 'calendar', 'manual', 'tasks', 'grid', 'zeiten'].includes(subView)) return 'arbeiten';
  if (['arbeitszeit', 'abwesenheit', 'vorschlaege'].includes(subView)) return 'personal';
  if (['tickets', 'devices', 'alerts', 'vulnerabilities', 'maintenance', 'inbox'].includes(subView)) return 'support';
  if (['crm-dashboard', 'customers', 'leads', 'pipeline', 'contracts'].includes(subView)) return 'crm';
  if (['invoices', 'billing', 'sales', 'orders', 'reports', 'documents-search'].includes(subView)) return 'finanzen';
  return 'dashboard'; // Default to dashboard
};

// Helper to get default subView for area
export const getDefaultSubView = (area: Area): SubView => {
  switch (area) {
    case 'dashboard': return 'overview';
    case 'arbeiten': return 'stopwatch';
    case 'personal': return 'arbeitszeit';
    case 'support': return 'tickets';
    case 'crm': return 'crm-dashboard';
    case 'finanzen': return 'billing';
    default: return 'overview';
  }
};

// ─── URL routing helpers ─────────────────────────────────────────────────────
// Standalone subViews live at their own path (no area prefix), regular ones
// live under /:area/:subView. This way bookmarks and Browser-Back work the
// way users expect.

const STANDALONE_SUBVIEWS: SubView[] = ['settings', 'social-media'];

const ALL_SUBVIEWS: SubView[] = [
  'overview',
  'stopwatch', 'list', 'calendar', 'manual', 'tasks', 'grid', 'zeiten',
  'arbeitszeit', 'abwesenheit', 'vorschlaege',
  'tickets', 'devices', 'alerts', 'vulnerabilities', 'maintenance', 'inbox',
  'crm-dashboard', 'customers', 'leads', 'pipeline', 'contracts',
  'invoices', 'billing', 'sales', 'orders', 'reports', 'documents-search',
  'settings', 'admin', 'social-media',
];

const ALL_AREAS: Area[] = ['dashboard', 'arbeiten', 'personal', 'support', 'crm', 'finanzen'];

const isSubView = (s: string): s is SubView => (ALL_SUBVIEWS as string[]).includes(s);
const isArea = (s: string): s is Area => (ALL_AREAS as string[]).includes(s);

/**
 * Parse `/`, `/<subView>` (standalone), or `/<area>/<subView>` into
 * { area, subView }. Returns null for unknown paths so callers can fall back.
 */
export const pathToAreaSubView = (pathname: string): { area: Area; subView: SubView } | null => {
  const parts = pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);

  if (parts.length === 0) return null;

  // Standalone single-segment paths: /settings, /social-media
  if (parts.length === 1 && isSubView(parts[0]) && STANDALONE_SUBVIEWS.includes(parts[0])) {
    return { area: getAreaFromSubView(parts[0]), subView: parts[0] };
  }

  // /:area or /:area/:subView
  if (isArea(parts[0])) {
    const area = parts[0];
    const subView = parts[1] && isSubView(parts[1]) && getAreaFromSubView(parts[1]) === area
      ? parts[1]
      : getDefaultSubView(area);
    return { area, subView };
  }

  return null;
};

/**
 * Build the canonical URL path for an (area, subView) pair.
 * Standalone subViews skip the area prefix.
 */
/** Kanonische Adresse eines geöffneten Tickets (Deep-Link, Lesezeichen). */
export const ticketPath = (ticketId: string): string =>
  `/support/tickets/${encodeURIComponent(ticketId)}`;

/** Ticket-ID aus /support/tickets/<id> (sonst null). */
export const ticketIdFromPath = (pathname: string): string | null => {
  const m = pathname.match(/^\/support\/tickets\/([^/?#]+)\/?$/);
  return m ? decodeURIComponent(m[1]) : null;
};

/** Kanonische Adresse eines geöffneten Geräts (QR-Etikett, Lesezeichen). */
export const devicePath = (assetId: string): string =>
  `/support/devices/${encodeURIComponent(assetId)}`;

/** Geräte-ID aus /support/devices/<id> (sonst null). */
export const deviceIdFromPath = (pathname: string): string | null => {
  const m = pathname.match(/^\/support\/devices\/([^/?#]+)\/?$/);
  return m ? decodeURIComponent(m[1]) : null;
};

export const areaSubViewToPath = (area: Area, subView: SubView): string => {
  if (STANDALONE_SUBVIEWS.includes(subView)) {
    return `/${subView}`;
  }
  return `/${area}/${subView}`;
};
