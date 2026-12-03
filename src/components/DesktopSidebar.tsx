import { useState, useEffect } from 'react';
import { AppVersion } from './ui/AppVersion';
import {
  Clock, CalendarClock,
  Ticket, Monitor, Bell, Wrench, Mail, ShieldAlert,
  BarChart3, Wallet, FileText, FileSignature, FileInput,
  Settings, Briefcase, HeadphonesIcon, ListTodo,
  ChevronLeft, ChevronRight, Shield, Users, Target,
  LayoutDashboard, Building2, Receipt,
  CircleUser, Clock3, Palmtree
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useFeatures } from '../contexts/FeaturesContext';
import { useAuth } from '../contexts/AuthContext';
import { microsoft365Api, agentApi } from '../services/api';
import { Area, SubView, isAreaAllowed, getVisibleSubViews } from './AreaNavigation';
import { accessRole, hasFinanceAccess } from '../utils/orgRoles';

interface DesktopSidebarProps {
  currentArea: Area;
  currentSubView: SubView;
  onAreaChange: (area: Area) => void;
  onSubViewChange: (subView: SubView) => void;
}

const SIDEBAR_COLLAPSED_KEY = 'sidebar_collapsed';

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
      { view: 'customers' as SubView, icon: Users, label: 'Kunden' },
      { view: 'leads' as SubView, icon: Target, label: 'Leads' },
      { view: 'pipeline' as SubView, icon: BarChart3, label: 'Pipeline' },
      { view: 'contracts' as SubView, icon: FileSignature, label: 'Verträge' },
    ],
  },
  finanzen: {
    icon: Receipt,
    label: 'Finanzen',
    subViews: [
      { view: 'invoices' as SubView, icon: FileInput, label: 'Rechnungen' },
      { view: 'billing' as SubView, icon: Wallet, label: 'Abrechnung' },
      { view: 'reports' as SubView, icon: FileText, label: 'Berichte' },
    ],
  },
};

export const DesktopSidebar = ({
  currentArea,
  currentSubView,
  onAreaChange,
  onSubViewChange
}: DesktopSidebarProps) => {
  const { hasPackage } = useFeatures();
  const { currentUser } = useAuth();
  // Systemrolle: nur fürs Adminportal. Menü/Rechte richten sich nach der Team-Rolle.
  const isAdmin = currentUser?.role === 'admin';
  const role = accessRole(currentUser);
  const [collapsed, setCollapsed] = useState(() => {
    const saved = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
    return saved === 'true';
  });

  // Save collapsed state to localStorage and notify App
  useEffect(() => {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
    // Dispatch custom event for App.tsx to listen to
    window.dispatchEvent(new Event('sidebar-toggle'));
  }, [collapsed]);

  // Keyboard shortcut to toggle sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === '[' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
          e.preventDefault();
          setCollapsed(prev => !prev);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Areas nach Paket UND Rolle filtern (zentrale Matrix in AreaNavigation)
  const visibleAreas: Area[] = ([
    'dashboard',
    'arbeiten',
    'personal',
    ...(hasPackage('support') ? ['support' as Area] : []),
    ...(hasPackage('business') ? ['crm' as Area, 'finanzen' as Area] : []),
  ] as Area[]).filter(a => isAreaAllowed(a, role));

  // Offene Beleg-Entwürfe als Badge am „Rechnungen"-Eintrag — Entwürfe
  // entstehen per Cron im Hintergrund und sollen sichtbar sein, ohne dass
  // man aktiv in die Inbox schauen muss (analog Anträge-Badge in Berichten)
  const invoiceDraftsQuery = useQuery({
    queryKey: ['invoices', 'draft-count'],
    queryFn: async () => (await microsoft365Api.getProcessedInvoices({ status: 'draft', limit: 1 })).total,
    enabled: hasFinanceAccess(role) && hasPackage('business'),
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });
  const draftCount = invoiceDraftsQuery.data ?? 0;
  // Offene KI-Vorschläge (Vorschlags-Inbox) — für alle Rollen
  const proposalsQuery = useQuery({
    queryKey: ['agent', 'proposals', 'count'],
    queryFn: async () => (await agentApi.pendingCount()).data.pending,
    enabled: hasPackage('agent'),
    refetchInterval: 2 * 60_000,
    staleTime: 30_000,
  });
  const badgeFor = (view: SubView) =>
    view === 'invoices' ? draftCount : view === 'vorschlaege' ? (proposalsQuery.data ?? 0) : 0;

  return (
    <aside
      className={`fixed left-0 top-0 h-full z-40 flex flex-col overflow-hidden
        bg-white dark:bg-dark-50
        border-r border-gray-200 dark:border-dark-border
        transition-all duration-300 ease-in-out
        ${collapsed ? 'w-16' : 'w-56'}
      `}
    >
      {/* Logo / Brand Area */}
      <div className={`h-14 flex items-center border-b border-gray-200 dark:border-dark-border ${collapsed ? 'justify-center px-2' : 'px-4'}`}>
        {collapsed ? (
          <div className="w-8 h-8 rounded-lg bg-accent-primary flex items-center justify-center">
            <span className="text-white font-bold text-sm">R</span>
          </div>
        ) : (
          <span className="text-lg font-bold text-gray-900 dark:text-white">Ramboflow</span>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto overflow-x-hidden scrollbar-hide py-4">
        {visibleAreas.map((area, areaIndex) => {
          const config = areaConfig[area];
          const AreaIcon = config.icon;
          const isAreaActive = currentArea === area;
          const visibleSubViews = getVisibleSubViews(area, role, hasPackage);
          // Bereiche mit genau einem Unterpunkt (z.B. Dashboard -> Uebersicht)
          // als EIN klickbares Item rendern statt Header + redundantem Kind
          const singleSubView = visibleSubViews.length === 1;

          return (
            <div key={area} className={areaIndex > 0 ? 'mt-4 pt-4 border-t border-gray-100 dark:border-dark-border' : ''}>
              {/* Area Header */}
              <button
                onClick={() => onAreaChange(area)}
                className={`w-full flex items-center gap-3 px-3 py-2 mx-1 rounded-lg transition-colors
                  ${collapsed ? 'justify-center' : ''}
                  ${isAreaActive
                    ? 'bg-accent-primary/10 text-accent-primary'
                    : 'text-gray-500 dark:text-dark-400 hover:bg-gray-100 dark:hover:bg-dark-100'}
                `}
                title={collapsed ? config.label : undefined}
              >
                <AreaIcon size={collapsed ? 22 : 18} strokeWidth={isAreaActive ? 2 : 1.5} />
                {!collapsed && (
                  <span className={`text-sm ${isAreaActive ? 'font-semibold' : 'font-medium'}`}>
                    {config.label}
                  </span>
                )}
              </button>

              {/* SubViews */}
              {!singleSubView && (
              <div className={`mt-1 space-y-0.5 ${collapsed ? 'px-1' : 'px-2'}`}>
                {visibleSubViews.map(({ view, icon: Icon, label }) => {
                  const isActive = currentSubView === view;

                  return (
                    <button
                      key={view}
                      onClick={() => {
                        onAreaChange(area);
                        onSubViewChange(view);
                      }}
                      className={`relative w-full flex items-center gap-3 px-3 py-2 rounded-lg transition-all
                        ${collapsed ? 'justify-center' : ''}
                        ${isActive
                          ? 'bg-accent-primary text-white shadow-sm'
                          : 'text-gray-600 dark:text-dark-400 hover:bg-gray-100 dark:hover:bg-dark-100'}
                      `}
                      title={collapsed ? label : undefined}
                    >
                      <Icon size={18} strokeWidth={isActive ? 2 : 1.5} />
                      {!collapsed && (
                        <span className={`text-sm ${isActive ? 'font-medium' : ''}`}>
                          {label}
                        </span>
                      )}
                      {badgeFor(view) > 0 && (
                        <span className={`${collapsed ? 'absolute top-0.5 right-0.5' : 'ml-auto'} min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-bold inline-flex items-center justify-center ${
                          isActive ? 'bg-white text-accent-primary' : 'bg-accent-primary text-white'
                        }`}>
                          {badgeFor(view) > 99 ? '99+' : badgeFor(view)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Bottom Section */}
      <div className="border-t border-gray-200 dark:border-dark-border p-2">
        {/* Admin Portal - only for admins */}
        {isAdmin && (
          <button
            onClick={() => onSubViewChange('admin')}
            className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg transition-colors mb-1
              ${collapsed ? 'justify-center' : ''}
              ${currentSubView === 'admin'
                ? 'bg-accent-primary text-white'
                : 'text-accent-primary dark:text-accent-primary hover:bg-accent-lighter dark:hover:bg-accent-primary/20'}
            `}
            title={collapsed ? 'Admin Portal' : undefined}
          >
            <Shield size={18} />
            {!collapsed && <span className="text-sm">Admin Portal</span>}
          </button>
        )}

        {/* Settings */}
        <button
          onClick={() => onSubViewChange('settings')}
          className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg transition-colors
            ${collapsed ? 'justify-center' : ''}
            ${currentSubView === 'settings'
              ? 'bg-accent-primary text-white'
              : 'text-gray-600 dark:text-dark-400 hover:bg-gray-100 dark:hover:bg-dark-100'}
          `}
          title={collapsed ? 'Einstellungen' : undefined}
        >
          <Settings size={18} />
          {!collapsed && <span className="text-sm">Einstellungen</span>}
        </button>

        {/* Collapse Toggle */}
        <button
          onClick={() => setCollapsed(!collapsed)}
          className={`w-full flex items-center gap-3 px-3 py-2 mt-1 rounded-lg
            text-gray-400 hover:text-gray-600 dark:hover:text-dark-500
            hover:bg-gray-100 dark:hover:bg-dark-100 transition-colors
            ${collapsed ? 'justify-center' : ''}
          `}
          title={collapsed ? 'Sidebar erweitern ([)' : 'Sidebar einklappen ([)'}
        >
          {collapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
          {!collapsed && <span className="text-sm text-gray-400">Einklappen</span>}
        </button>
        <AppVersion compact={collapsed} className={`mt-1 ${collapsed ? 'text-center' : 'px-3'}`} />
      </div>
    </aside>
  );
};

// Export sidebar width for layout calculations
export const SIDEBAR_WIDTH = 224; // 14rem = 56 * 4 = 224px
export const SIDEBAR_COLLAPSED_WIDTH = 64; // 4rem = 16 * 4 = 64px
