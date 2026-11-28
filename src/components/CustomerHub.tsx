/**
 * CustomerHub - 360° Customer View
 *
 * Central hub for all customer-related information across all modules:
 * - Overview with health score and key metrics
 * - Contacts management
 * - Interaction timeline
 * - Tickets
 * - Tasks
 * - Contracts
 * - Time entries
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  MonitorSmartphone,
  Building2,
  Users,
  Mail,
  Phone,
  MapPin,
  Clock,
  Ticket,
  FileSignature,
  MessageSquare,
  Calendar,
  ChevronRight,
  ChevronLeft,
  Plus,
  Search,
  TrendingUp,
  TrendingDown,
  CheckCircle2,
  XCircle,
  Activity,
  Heart,
  DollarSign,
  RefreshCw,
  Edit2,
  ListTodo,
  UserPlus,
  PhoneCall,
  Timer,
  Briefcase,
  AlertTriangle,
  Award,
  Inbox,
  X,
  Package,
  Globe,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { Customer, Project, TimeEntry, Ticket as TicketType, Task } from '../types';
import { CustomerEditDialog } from './CustomerEditDialog';
import { useQuery } from '@tanstack/react-query';
import {
  contactsApi,
  interactionsApi,
  ticketsApi,
  tasksApi,
  contractsApi,
  customersApi,
  CRMContact,
  Interaction,
  Contract,
} from '../services/api';
import { Button, IconButton } from './ui/Button';
import CustomerAvatar from './ui/CustomerAvatar';
import { StatWidget } from './ui/StatWidget';
import { SkeletonListItem } from './Skeleton';
import { PersonalInbox } from './PersonalInbox';
import { InteractionsTimeline } from './InteractionsTimeline';
import { CallLogImportDialog } from './CallLogImportDialog';
import { OverflowTabs } from './ui/OverflowTabs';
import { CustomerContacts } from './CustomerContacts';
import { CreateTicketDialog } from './CreateTicketDialog';
import { useToast } from '../contexts/UIContext';
import TaskModal from './TaskModal';
import { CustomerLicenses } from './CustomerLicenses';
import { AssetsView } from './assets/AssetsView';
import { CustomerNotesCard } from './CustomerNotesCard';
import { InteractionDetailDialog } from './InteractionDetailDialog';
import { ContactEditDialog } from './ContactEditDialog';

// ============================================
// Types
// ============================================

interface CustomerHubProps {
  customers: Customer[];
  projects: Project[];
  entries: TimeEntry[];
  onSelectCustomer?: (customerId: string) => void;
  onCreateCustomer?: () => void;
  onNavigateToTicket?: (ticketId: string) => void;
  onNavigateToTask?: (taskId: string) => void;
  onStartTimer?: (customerId: string, projectId?: string, description?: string) => void;
  onAddManualEntry?: (customerId: string, projectId?: string) => void;
  onUpdateCustomer?: (customerId: string, updates: Partial<Customer>) => void;
  initialCustomerId?: string;
  // True while App.tsx is still fetching customers/projects/entries on
  // boot. Renamed from `isLoading` to avoid colliding with the local
  // detail-fetch `isLoading` state below.
  isInitialDataLoading?: boolean;
}

type TabType = 'overview' | 'contacts' | 'interactions' | 'tickets' | 'tasks' | 'contracts' | 'entries' | 'licenses' | 'devices';

interface CustomerHealthScore {
  score: number; // 0-100
  trend: 'up' | 'down' | 'stable';
  factors: {
    label: string;
    impact: 'positive' | 'negative' | 'neutral';
  }[];
}

interface UnifiedTimelineItem {
  id: string;
  type: 'interaction' | 'ticket' | 'task' | 'entry' | 'contract';
  subType?: string;
  title: string;
  description?: string;
  timestamp: string;
  icon: React.ElementType;
  color: string;
  metadata?: Record<string, unknown>;
}

// ============================================
// Helper Functions
// ============================================

const formatDate = (dateStr: string) => {
  return new Date(dateStr).toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
};

const formatDuration = (seconds: number) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
};

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('de-DE', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
};

const getRelativeTime = (dateStr: string) => {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'Gerade eben';
  if (diffMins < 60) return `vor ${diffMins} Min.`;
  if (diffHours < 24) return `vor ${diffHours} Std.`;
  if (diffDays < 7) return `vor ${diffDays} Tagen`;
  return formatDate(dateStr);
};

// ============================================
// Sub-Components
// ============================================

interface HealthBadgeProps {
  score: number;
  trend: 'up' | 'down' | 'stable';
  showDetails?: boolean;
  factors?: CustomerHealthScore['factors'];
}

const HealthBadge: React.FC<HealthBadgeProps> = ({ score, trend, factors }) => {
  const [showTooltip, setShowTooltip] = useState(false);

  const getColor = () => {
    if (score >= 80) return 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400';
    if (score >= 60) return 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400';
    if (score >= 40) return 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400';
    return 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';
  };

  const TrendIcon = trend === 'up' ? TrendingUp : trend === 'down' ? TrendingDown : Activity;
  const trendColor = trend === 'up' ? 'text-green-500' : trend === 'down' ? 'text-red-500' : 'text-gray-400';

  return (
    <div className="relative">
      <button
        onMouseEnter={() => setShowTooltip(true)}
        onMouseLeave={() => setShowTooltip(false)}
        className={`flex items-center gap-2 px-3 py-1.5 rounded-full ${getColor()}`}
      >
        <Heart size={16} />
        <span className="font-semibold">{score}</span>
        <TrendIcon size={14} className={trendColor} />
      </button>

      {showTooltip && factors && (
        <div className="absolute top-full right-0 mt-2 w-64 bg-white dark:bg-dark-100 rounded-lg shadow-xl border border-gray-200 dark:border-dark-border p-3 z-50">
          <h4 className="font-semibold text-gray-900 dark:text-white mb-2">Health Score Details</h4>
          <div className="space-y-2">
            {factors.map((factor, i) => (
              <div key={i} className="flex items-center justify-between text-sm">
                <span className="text-gray-600 dark:text-dark-400">{factor.label}</span>
                <div className={`w-2 h-2 rounded-full flex-shrink-0 ${
                  factor.impact === 'positive' ? 'bg-green-500' :
                  factor.impact === 'negative' ? 'bg-red-500' :
                  'bg-gray-400'
                }`} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

interface QuickActionsProps {
  customerId: string;
  onEditCustomer: () => void;
  onAddContact: () => void;
  onAddInteraction: () => void;
  onCreateTicket: () => void;
  onCreateTask: () => void;
  onStartTimer: () => void;
  onAddManualEntry: () => void;
}

const QuickActions: React.FC<QuickActionsProps> = ({
  onEditCustomer,
  onAddContact,
  onAddInteraction,
  onCreateTicket,
  onCreateTask,
  onStartTimer,
  onAddManualEntry,
}) => {
  const [isOpen, setIsOpen] = useState(false);

  const actions = [
    { icon: Edit2, label: 'Kunde bearbeiten', onClick: onEditCustomer, color: 'text-gray-600 dark:text-dark-400' },
    { icon: UserPlus, label: 'Kontakt hinzufügen', onClick: onAddContact, color: 'text-accent-primary' },
    { icon: PhoneCall, label: 'Interaktion erfassen', onClick: onAddInteraction, color: 'text-green-600' },
    { icon: Ticket, label: 'Ticket erstellen', onClick: onCreateTicket, color: 'text-orange-600' },
    { icon: ListTodo, label: 'Aufgabe erstellen', onClick: onCreateTask, color: 'text-accent-primary' },
    { icon: Timer, label: 'Timer starten', onClick: onStartTimer, color: 'text-indigo-600' },
    { icon: Clock, label: 'Zeit manuell erfassen', onClick: onAddManualEntry, color: 'text-teal-600' },
  ];

  return (
    <div className="relative">
      <Button
        onClick={() => setIsOpen(!isOpen)}
        variant="primary"
        icon={<Plus size={18} />}
      >
        Aktion
      </Button>

      {isOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setIsOpen(false)} />
          <div className="absolute right-0 mt-2 w-56 bg-white dark:bg-dark-100 rounded-lg shadow-xl border border-gray-200 dark:border-dark-border py-2 z-50">
            {actions.map((action, i) => (
              <button
                key={i}
                onClick={() => {
                  action.onClick();
                  setIsOpen(false);
                }}
                className="w-full flex items-center gap-3 px-4 py-2 text-left hover:bg-gray-50 dark:hover:bg-dark-200 transition-colors"
              >
                <action.icon size={18} className={action.color} />
                <span className="text-gray-700 dark:text-dark-500">{action.label}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
};

// ============================================
// Tab Components
// ============================================

interface OverviewTabProps {
  customer: Customer;
  projects: Project[];
  healthScore: CustomerHealthScore;
  stats: {
    totalHours: number;
    unbilledHours: number;
    openTickets: number;
    totalTickets: number;
    activeTasks: number;
    activeContracts: number;
    monthlyRevenue: number;
  };
  timeline: UnifiedTimelineItem[];
  contacts: CRMContact[];
  onTimelineItemClick: (item: UnifiedTimelineItem) => void;
  onEditCustomer: () => void;
}

const OverviewTab: React.FC<OverviewTabProps> = ({
  customer,
  projects,
  healthScore,
  stats,
  timeline,
  contacts,
  onTimelineItemClick,
  onEditCustomer,
}) => {
  const customerProjects = projects.filter(p => p.customerId === customer.id);
  const activeProjects = customerProjects.filter(p => p.isActive);
  const primaryContact = contacts.find(c => c.is_primary) ?? contacts[0];
  const [timelineFilter, setTimelineFilter] = useState<'all' | UnifiedTimelineItem['type']>('all');
  const filteredTimeline = timelineFilter === 'all'
    ? timeline
    : timeline.filter(item => item.type === timelineFilter);
  const structuredAddress = [
    customer.addressStreet,
    [customer.addressZip, customer.addressCity].filter(Boolean).join(' '),
  ].filter(v => v && String(v).trim()).join(', ');
  const displayAddress = structuredAddress || customer.address;

  return (
    <div className="space-y-6">
      {/* Key Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatWidget
          label="Gesamtstunden"
          value={`${stats.totalHours}h`}
          icon={Clock}
          color="blue"
          size="sm"
        />
        <StatWidget
          label="Abrechenbar"
          value={`${stats.unbilledHours}h`}
          icon={DollarSign}
          color={stats.unbilledHours > 0 ? 'orange' : 'green'}
          size="sm"
        />
        <StatWidget
          label="Offene Tickets"
          value={stats.openTickets}
          icon={Ticket}
          color={stats.openTickets > 0 ? 'red' : 'green'}
          size="sm"
        />
        <StatWidget
          label="Aktive Aufgaben"
          value={stats.activeTasks}
          icon={ListTodo}
          color={stats.activeTasks > 0 ? 'purple' : 'gray'}
          size="sm"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Health Score Details */}
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-4">
          <h3 className="font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
            <Heart size={18} className="text-red-500" />
            Kundengesundheit
          </h3>
          <div className="flex items-center justify-center mb-4">
            <div className={`w-24 h-24 rounded-full flex items-center justify-center text-3xl font-bold ${
              healthScore.score >= 80 ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
              healthScore.score >= 60 ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400' :
              healthScore.score >= 40 ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400' :
              'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
            }`}>
              {healthScore.score}
            </div>
          </div>
          <div className="space-y-2">
            {healthScore.factors.map((factor, i) => (
              <div key={i} className="flex items-center justify-between text-sm">
                <span className="text-gray-600 dark:text-dark-400">{factor.label}</span>
                <div className={`w-2 h-2 rounded-full ${
                  factor.impact === 'positive' ? 'bg-green-500' :
                  factor.impact === 'negative' ? 'bg-red-500' :
                  'bg-gray-400'
                }`} />
              </div>
            ))}
          </div>
        </div>

        {/* Projects Overview */}
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-4">
          <h3 className="font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
            <Briefcase size={18} className="text-indigo-500" />
            Projekte ({activeProjects.length}/{customerProjects.length})
          </h3>
          <div className="space-y-2 max-h-48 overflow-y-auto">
            {customerProjects.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-dark-400 text-center py-4">
                Keine Projekte
              </p>
            ) : (
              customerProjects.slice(0, 5).map(project => (
                <div key={project.id} className="flex items-center justify-between p-2 rounded-lg hover:bg-gray-50 dark:hover:bg-dark-200/50">
                  <div className="flex items-center gap-2">
                    <div className={`w-2 h-2 rounded-full ${project.isActive ? 'bg-green-500' : 'bg-gray-400'}`} />
                    <span className="text-sm text-gray-900 dark:text-white">{project.name}</span>
                  </div>
                  {project.hourlyRate && (
                    <span className="text-xs text-gray-500 dark:text-dark-400">
                      {project.hourlyRate}€/h
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Contact Info */}
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-4">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Building2 size={18} className="text-accent-primary" />
              Kontaktdaten
            </h3>
            <button
              type="button"
              onClick={onEditCustomer}
              className="p-1.5 rounded-lg text-gray-400 dark:text-dark-400 hover:text-accent-primary hover:bg-gray-50 dark:hover:bg-dark-200 transition-colors"
              title="Kunde bearbeiten"
            >
              <Edit2 size={16} />
            </button>
          </div>
          <div className="space-y-3 text-sm">
            {customer.email && (
              <a href={`mailto:${customer.email}`} className="flex items-center gap-2 text-gray-600 dark:text-dark-400 hover:text-accent-primary dark:hover:text-accent-primary">
                <Mail size={16} className="flex-shrink-0" />
                <span className="truncate">{customer.email}</span>
              </a>
            )}
            {customer.phone && (
              <a href={`tel:${customer.phone.replace(/[^+\d]/g, '')}`} className="flex items-center gap-2 text-gray-600 dark:text-dark-400 hover:text-accent-primary dark:hover:text-accent-primary">
                <Phone size={16} className="flex-shrink-0" />
                {customer.phone}
              </a>
            )}
            {customer.website && (
              <a
                href={customer.website.startsWith('http') ? customer.website : `https://${customer.website}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 text-gray-600 dark:text-dark-400 hover:text-accent-primary dark:hover:text-accent-primary"
              >
                <Globe size={16} className="flex-shrink-0" />
                <span className="truncate">{customer.website.replace(/^https?:\/\//, '')}</span>
              </a>
            )}
            {displayAddress && (
              <div className="flex items-start gap-2 text-gray-600 dark:text-dark-400">
                <MapPin size={16} className="mt-0.5 flex-shrink-0" />
                <span className="whitespace-pre-line">{displayAddress}</span>
              </div>
            )}
            {primaryContact && (
              <div className="pt-3 mt-1 border-t border-gray-100 dark:border-dark-border">
                <p className="text-xs text-gray-400 dark:text-dark-400 mb-1.5">Hauptkontakt</p>
                <div className="flex items-center gap-2 text-gray-900 dark:text-white font-medium">
                  <Users size={16} className="flex-shrink-0 text-gray-400 dark:text-dark-400" />
                  {[primaryContact.first_name, primaryContact.last_name].filter(Boolean).join(' ')}
                </div>
                {primaryContact.email && (
                  <a href={`mailto:${primaryContact.email}`} className="block mt-1 ml-6 text-gray-600 dark:text-dark-400 hover:text-accent-primary truncate">
                    {primaryContact.email}
                  </a>
                )}
                {primaryContact.phone && (
                  <a href={`tel:${String(primaryContact.phone).replace(/[^+\d]/g, '')}`} className="block mt-0.5 ml-6 text-gray-600 dark:text-dark-400 hover:text-accent-primary">
                    {primaryContact.phone}
                  </a>
                )}
              </div>
            )}
            {!customer.email && !customer.phone && !customer.website && !displayAddress && !primaryContact && (
              <button
                type="button"
                onClick={onEditCustomer}
                className="text-gray-500 dark:text-dark-400 hover:text-accent-primary text-left"
              >
                Noch keine Kontaktdaten — jetzt ergänzen
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Kundengedächtnis: Absprachen für Mensch und KI-Agent */}
      <CustomerNotesCard customerId={customer.id} />

      {/* Unified Timeline */}
      <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border">
        <div className="p-4 border-b border-gray-200 dark:border-dark-border flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Activity size={18} className="text-accent-primary" />
            Letzte Aktivitäten
          </h3>
          <div className="flex gap-1 overflow-x-auto">
            {([
              ['all', 'Alle'],
              ['entry', 'Zeiten'],
              ['ticket', 'Tickets'],
              ['interaction', 'Interaktionen'],
              ['task', 'Aufgaben'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setTimelineFilter(value)}
                className={`whitespace-nowrap px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                  timelineFilter === value
                    ? 'bg-accent-primary text-white'
                    : 'bg-gray-100 dark:bg-dark-200 text-gray-600 dark:text-dark-400 hover:bg-gray-200 dark:hover:bg-dark-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="divide-y divide-gray-100 dark:divide-dark-border max-h-96 overflow-y-auto">
          {filteredTimeline.length === 0 ? (
            <div className="p-8 text-center text-gray-500 dark:text-dark-400">
              <Activity size={32} className="mx-auto mb-2 opacity-50" />
              <p>Keine Aktivitäten</p>
            </div>
          ) : (
            filteredTimeline.slice(0, 10).map((item) => (
              <button
                key={`${item.type}-${item.id}`}
                onClick={() => onTimelineItemClick(item)}
                className="w-full p-3 flex items-start gap-3 hover:bg-gray-50 dark:hover:bg-dark-200/50 transition-colors text-left"
              >
                <div className={`p-2 rounded-lg ${item.color}`}>
                  <item.icon size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                    {item.title}
                  </p>
                  {item.description && (
                    <p className="text-xs text-gray-500 dark:text-dark-400 truncate">
                      {item.description}
                    </p>
                  )}
                  <p className="text-xs text-gray-400 dark:text-dark-400 mt-1">
                    {getRelativeTime(item.timestamp)}
                  </p>
                </div>
                <ChevronRight size={16} className="text-gray-400 mt-1" />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

interface ContactsTabProps {
  contacts: CRMContact[];
  onAddContact: () => void;
  onManagePortal: () => void;
  onEditContact: (contact: CRMContact) => void;
  onEnablePortalAccess: (contact: CRMContact) => void;
}

const ContactsTab: React.FC<ContactsTabProps> = ({
  contacts,
  onAddContact,
  onManagePortal,
  onEditContact,
  onEnablePortalAccess,
}) => {
  const getRoleLabel = (role: string) => {
    switch (role) {
      case 'decision_maker': return 'Entscheider';
      case 'technical': return 'Technisch';
      case 'billing': return 'Buchhaltung';
      default: return 'Kontakt';
    }
  };

  const getRoleColor = (role: string) => {
    switch (role) {
      case 'decision_maker': return 'bg-accent-lighter text-accent-dark dark:bg-accent-primary/20 dark:text-accent-primary';
      case 'technical': return 'bg-accent-lighter text-accent-dark dark:bg-accent-primary/30 dark:text-accent-primary';
      case 'billing': return 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400';
      default: return 'bg-gray-100 text-gray-700 dark:bg-dark-200 dark:text-dark-400';
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h3 className="font-semibold text-gray-900 dark:text-white">
          {contacts.length} Ansprechpartner
        </h3>
        <div className="flex flex-wrap gap-2">
          <Button onClick={onManagePortal} variant="secondary" size="sm">
            Portal-Zugänge
          </Button>
          <Button onClick={onAddContact} variant="primary" size="sm" icon={<Plus size={16} />}>
            Kontakt hinzufügen
          </Button>
        </div>
      </div>

      {contacts.length === 0 ? (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-8 text-center">
          <Users size={48} className="mx-auto mb-3 text-gray-400" />
          <p className="text-gray-500 dark:text-dark-400">Keine Ansprechpartner vorhanden</p>
          <Button onClick={onAddContact} variant="ghost" className="mt-3" icon={<Plus size={16} />}>
            Ersten Kontakt hinzufügen
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {contacts.map(contact => (
            <div
              key={contact.id}
              className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-4"
            >
              <div className="flex items-start justify-between mb-3">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-gradient-to-br from-accent-primary to-accent-primary flex items-center justify-center text-white font-bold text-lg">
                    {(contact.first_name?.[0] || '') + (contact.last_name?.[0] || '')}
                  </div>
                  <div>
                    <p className="font-medium text-gray-900 dark:text-white">
                      {contact.first_name} {contact.last_name}
                      {contact.is_primary && (
                        <Award size={14} className="inline ml-1 text-yellow-500" />
                      )}
                    </p>
                    {contact.job_title && (
                      <p className="text-sm text-gray-500 dark:text-dark-400">{contact.job_title}</p>
                    )}
                  </div>
                </div>
                <IconButton
                  icon={<Edit2 size={16} />}
                  onClick={() => onEditContact(contact)}
                  tooltip="Bearbeiten"
                />
              </div>

              <div className="flex flex-wrap gap-2 mb-3">
                <span className={`text-xs px-2 py-0.5 rounded-full ${getRoleColor(contact.role)}`}>
                  {getRoleLabel(contact.role)}
                </span>
                {contact.has_portal_access ? (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400">
                    Portal aktiv
                  </span>
                ) : (
                  <button
                    onClick={() => onEnablePortalAccess(contact)}
                    className="text-xs px-2 py-0.5 rounded-full bg-accent-lighter text-accent-dark dark:bg-accent-primary/30 dark:text-accent-primary hover:bg-accent-lighter dark:hover:bg-accent-primary/50 transition-colors"
                  >
                    + Portal aktivieren
                  </button>
                )}
              </div>

              <div className="space-y-1 text-sm">
                {contact.email && (
                  <a href={`mailto:${contact.email}`} className="flex items-center gap-2 text-gray-600 dark:text-dark-400 hover:text-accent-primary">
                    <Mail size={14} />
                    {contact.email}
                  </a>
                )}
                {contact.phone && (
                  <a href={`tel:${contact.phone}`} className="flex items-center gap-2 text-gray-600 dark:text-dark-400 hover:text-accent-primary">
                    <Phone size={14} />
                    {contact.phone}
                  </a>
                )}
                {contact.mobile && (
                  <a href={`tel:${contact.mobile}`} className="flex items-center gap-2 text-gray-600 dark:text-dark-400 hover:text-accent-primary">
                    <Phone size={14} />
                    {contact.mobile} (Mobil)
                  </a>
                )}
              </div>

              {contact.recent_interactions && contact.recent_interactions.length > 0 && (
                <div className="mt-3 pt-3 border-t border-gray-100 dark:border-dark-border">
                  <p className="text-xs text-gray-500 dark:text-dark-400 mb-1">Letzte Interaktion:</p>
                  <p className="text-sm text-gray-700 dark:text-dark-500">
                    {contact.recent_interactions[0].subject || contact.recent_interactions[0].type}
                    <span className="text-gray-400 ml-2">
                      {getRelativeTime(contact.recent_interactions[0].occurred_at)}
                    </span>
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

interface TicketsTabProps {
  tickets: TicketType[];
  onCreateTicket: () => void;
  onTicketClick: (ticket: TicketType) => void;
}

const TicketsTab: React.FC<TicketsTabProps> = ({ tickets, onCreateTicket, onTicketClick }) => {
  const [filter, setFilter] = useState<'all' | 'open' | 'resolved'>('all');

  const filteredTickets = tickets.filter(t => {
    if (filter === 'open') return t.status !== 'resolved' && t.status !== 'closed';
    if (filter === 'resolved') return t.status === 'resolved' || t.status === 'closed';
    return true;
  });

  const statusColors: Record<string, string> = {
    open: 'bg-blue-500',
    in_progress: 'bg-yellow-500',
    waiting: 'bg-purple-500',
    resolved: 'bg-green-500',
    closed: 'bg-gray-500',
  };

  const statusLabels: Record<string, string> = {
    open: 'Offen',
    in_progress: 'In Bearbeitung',
    waiting: 'Wartend',
    resolved: 'Gelöst',
    closed: 'Geschlossen',
  };

  const priorityColors: Record<string, string> = {
    critical: 'text-red-600 dark:text-red-400',
    high: 'text-orange-600 dark:text-orange-400',
    normal: 'text-accent-primary dark:text-accent-primary',
    low: 'text-gray-600 dark:text-dark-400',
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex gap-2">
          {(['all', 'open', 'resolved'] as const).map(f => (
            <Button
              key={f}
              onClick={() => setFilter(f)}
              variant={filter === f ? 'primary' : 'ghost'}
              size="sm"
            >
              {f === 'all' ? 'Alle' : f === 'open' ? 'Offen' : 'Gelöst'}
              {f === 'open' && ` (${tickets.filter(t => t.status !== 'resolved' && t.status !== 'closed').length})`}
            </Button>
          ))}
        </div>
        <Button onClick={onCreateTicket} variant="primary" size="sm" icon={<Plus size={16} />}>
          Ticket erstellen
        </Button>
      </div>

      {filteredTickets.length === 0 ? (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-8 text-center">
          <CheckCircle2 size={48} className="mx-auto mb-3 text-green-500" />
          <p className="text-gray-500 dark:text-dark-400">
            {filter === 'open' ? 'Keine offenen Tickets' : 'Keine Tickets vorhanden'}
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border divide-y divide-gray-100 dark:divide-dark-border">
          {filteredTickets.map(ticket => (
            <button
              key={ticket.id}
              onClick={() => onTicketClick(ticket)}
              className="w-full p-4 flex items-center gap-4 hover:bg-gray-50 dark:hover:bg-dark-200/50 transition-colors text-left"
            >
              <div className={`w-3 h-3 rounded-full ${statusColors[ticket.status]}`} />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-mono text-gray-500 dark:text-dark-400">
                    {ticket.ticketNumber}
                  </span>
                  <span className={`text-xs ${priorityColors[ticket.priority]}`}>
                    {ticket.priority === 'critical' && <AlertTriangle size={12} className="inline mr-1" />}
                    {ticket.priority.charAt(0).toUpperCase() + ticket.priority.slice(1)}
                  </span>
                </div>
                <p className="font-medium text-gray-900 dark:text-white truncate">
                  {ticket.title}
                </p>
                <p className="text-xs text-gray-500 dark:text-dark-400 mt-1">
                  {statusLabels[ticket.status]} • {formatDate(ticket.createdAt)}
                </p>
              </div>
              <ChevronRight size={16} className="text-gray-400" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

interface TasksTabProps {
  tasks: Task[];
  onCreateTask: () => void;
  onTaskClick: (task: Task) => void;
  onOpenTicket?: (ticketId: string) => void;
}

const TasksTab: React.FC<TasksTabProps> = ({ tasks, onCreateTask, onTaskClick, onOpenTicket }) => {
  const [filter, setFilter] = useState<'all' | 'active' | 'completed'>('active');

  const filteredTasks = tasks.filter(t => {
    if (filter === 'active') return t.status !== 'completed' && t.status !== 'cancelled';
    if (filter === 'completed') return t.status === 'completed';
    return true;
  });

  const statusIcons: Record<string, React.ElementType> = {
    pending: Clock,
    in_progress: RefreshCw,
    completed: CheckCircle2,
    cancelled: XCircle,
  };

  const statusColors: Record<string, string> = {
    pending: 'text-gray-500',
    in_progress: 'text-accent-primary',
    completed: 'text-green-500',
    cancelled: 'text-gray-400',
  };

  const isOverdue = (task: Task) => {
    if (!task.dueDate || task.status === 'completed' || task.status === 'cancelled') return false;
    return new Date(task.dueDate) < new Date();
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex gap-2">
          {(['active', 'completed', 'all'] as const).map(f => (
            <Button
              key={f}
              onClick={() => setFilter(f)}
              variant={filter === f ? 'primary' : 'ghost'}
              size="sm"
            >
              {f === 'all' ? 'Alle' : f === 'active' ? 'Aktiv' : 'Erledigt'}
              {f === 'active' && ` (${tasks.filter(t => t.status !== 'completed' && t.status !== 'cancelled').length})`}
            </Button>
          ))}
        </div>
        <Button onClick={onCreateTask} variant="primary" size="sm" icon={<Plus size={16} />}>
          Aufgabe erstellen
        </Button>
      </div>

      {filteredTasks.length === 0 ? (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-8 text-center">
          <CheckCircle2 size={48} className="mx-auto mb-3 text-green-500" />
          <p className="text-gray-500 dark:text-dark-400">
            {filter === 'active' ? 'Keine aktiven Aufgaben' : 'Keine Aufgaben vorhanden'}
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border divide-y divide-gray-100 dark:divide-dark-border">
          {filteredTasks.map(task => {
            const StatusIcon = statusIcons[task.status];
            const overdue = isOverdue(task);
            const isTicketSource = task.taskSource === 'ticket';

            return (
              <div
                key={task.id}
                className="w-full p-4 flex items-center gap-4 hover:bg-gray-50 dark:hover:bg-dark-200/50 transition-colors text-left"
              >
                <StatusIcon size={20} className={statusColors[task.status]} />
                <button
                  onClick={() => isTicketSource ? (task.ticketId && onOpenTicket?.(task.ticketId)) : onTaskClick(task)}
                  className="flex-1 min-w-0 text-left"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className={`font-medium ${
                      task.status === 'completed' ? 'text-gray-500 line-through' : 'text-gray-900 dark:text-white'
                    } truncate`}>
                      {task.title}
                    </p>
                    {isTicketSource && task.ticketNumber && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full bg-accent-primary/10 dark:bg-accent-primary/20 text-accent-primary">
                        Ticket {task.ticketNumber}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    {task.dueDate && (
                      <span className={`text-xs flex items-center gap-1 ${
                        overdue ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-dark-400'
                      }`}>
                        <Calendar size={12} />
                        {formatDate(task.dueDate)}
                        {overdue && ' (überfällig)'}
                      </span>
                    )}
                    {task.assignedToName && (
                      <span className="text-xs text-gray-500 dark:text-dark-400">
                        • {task.assignedToName}
                      </span>
                    )}
                  </div>
                </button>
                <ChevronRight size={16} className="text-gray-400" />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

// ============================================
// Contracts Tab
// ============================================

interface ContractsTabProps {
  contracts: Contract[];
  onContractClick?: (contract: Contract) => void;
}

const ContractsTab: React.FC<ContractsTabProps> = ({ contracts, onContractClick }) => {
  const [filter, setFilter] = useState<'all' | 'active' | 'expiring'>('all');

  const filteredContracts = contracts.filter(c => {
    if (filter === 'active') return c.status === 'active';
    if (filter === 'expiring') {
      if (c.status !== 'active' || !c.endDate) return false;
      const daysUntilExpiry = Math.ceil((new Date(c.endDate).getTime() - Date.now()) / 86400000);
      return daysUntilExpiry <= 90 && daysUntilExpiry > 0;
    }
    return true;
  });

  const activeContracts = contracts.filter(c => c.status === 'active');
  const expiringCount = contracts.filter(c => {
    if (c.status !== 'active' || !c.endDate) return false;
    const daysUntilExpiry = Math.ceil((new Date(c.endDate).getTime() - Date.now()) / 86400000);
    return daysUntilExpiry <= 90 && daysUntilExpiry > 0;
  }).length;

  const monthlyRevenue = activeContracts.reduce((sum, c) => {
    if (c.billingCycle !== 'monthly' || !c.basePrice) return sum;
    return sum + c.basePrice;
  }, 0);

  const statusColors: Record<string, string> = {
    draft: 'bg-gray-100 text-gray-700 dark:bg-dark-200 dark:text-dark-500',
    active: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
    paused: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400',
    expiring: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
    expired: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
    cancelled: 'bg-gray-100 text-gray-700 dark:bg-dark-200 dark:text-dark-500',
    terminated: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  };

  const statusLabels: Record<string, string> = {
    draft: 'Entwurf',
    active: 'Aktiv',
    paused: 'Pausiert',
    expiring: 'Läuft aus',
    expired: 'Abgelaufen',
    cancelled: 'Gekündigt',
    terminated: 'Beendet',
  };

  const typeLabels: Record<string, string> = {
    service: 'Service',
    support: 'Support',
    maintenance: 'Wartung',
    project: 'Projekt',
    subscription: 'Abonnement',
    framework: 'Rahmenvertrag',
    other: 'Sonstiges',
  };

  const getDaysUntilExpiry = (endDate: string) => {
    return Math.ceil((new Date(endDate).getTime() - Date.now()) / 86400000);
  };

  return (
    <div className="space-y-4">
      {/* Stats */}
      <div className="grid grid-cols-3 gap-4">
        <div className="bg-white dark:bg-dark-100 rounded-lg border border-gray-200 dark:border-dark-border p-4">
          <p className="text-sm text-gray-500 dark:text-dark-400">Aktive Verträge</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-white">{activeContracts.length}</p>
        </div>
        <div className="bg-white dark:bg-dark-100 rounded-lg border border-gray-200 dark:border-dark-border p-4">
          <p className="text-sm text-gray-500 dark:text-dark-400">Monatlicher Wert</p>
          <p className="text-2xl font-bold text-green-600 dark:text-green-400">{formatCurrency(monthlyRevenue)}</p>
        </div>
        <div className="bg-white dark:bg-dark-100 rounded-lg border border-gray-200 dark:border-dark-border p-4">
          <p className="text-sm text-gray-500 dark:text-dark-400">Laufen bald aus</p>
          <p className={`text-2xl font-bold ${expiringCount > 0 ? 'text-orange-600 dark:text-orange-400' : 'text-gray-900 dark:text-white'}`}>
            {expiringCount}
          </p>
        </div>
      </div>

      {/* Filter */}
      <div className="flex gap-2">
        {(['all', 'active', 'expiring'] as const).map(f => (
          <Button
            key={f}
            onClick={() => setFilter(f)}
            variant={filter === f ? 'primary' : 'ghost'}
            size="sm"
          >
            {f === 'all' ? 'Alle' : f === 'active' ? 'Aktiv' : 'Läuft aus'}
            {f === 'expiring' && expiringCount > 0 && ` (${expiringCount})`}
          </Button>
        ))}
      </div>

      {/* Contract List */}
      {filteredContracts.length === 0 ? (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-8 text-center">
          <FileSignature size={48} className="mx-auto mb-3 text-gray-400" />
          <p className="text-gray-500 dark:text-dark-400">
            {filter === 'expiring' ? 'Keine auslaufenden Verträge' : 'Keine Verträge vorhanden'}
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border divide-y divide-gray-100 dark:divide-dark-border">
          {filteredContracts.map(contract => {
            const daysUntilExpiry = contract.endDate ? getDaysUntilExpiry(contract.endDate) : null;
            const isExpiringSoon = daysUntilExpiry !== null && daysUntilExpiry <= 90 && daysUntilExpiry > 0;

            return (
              <button
                key={contract.id}
                onClick={() => onContractClick?.(contract)}
                className="w-full p-4 flex items-start gap-4 hover:bg-gray-50 dark:hover:bg-dark-200/50 transition-colors text-left"
              >
                <div className="p-2 rounded-lg bg-indigo-100 dark:bg-indigo-900/30">
                  <FileSignature size={20} className="text-indigo-600 dark:text-indigo-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-mono text-gray-500 dark:text-dark-400">
                      {contract.contractNumber}
                    </span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${statusColors[contract.status]}`}>
                      {statusLabels[contract.status]}
                    </span>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 dark:bg-dark-200 dark:text-dark-400">
                      {typeLabels[contract.contractType]}
                    </span>
                  </div>
                  <p className="font-medium text-gray-900 dark:text-white truncate">
                    {contract.name}
                  </p>
                  <div className="flex items-center gap-4 mt-2 text-xs text-gray-500 dark:text-dark-400">
                    <span className="flex items-center gap-1">
                      <Calendar size={12} />
                      {formatDate(contract.startDate)}
                      {contract.endDate && !contract.isIndefinite && ` - ${formatDate(contract.endDate)}`}
                      {contract.isIndefinite && ' - Unbefristet'}
                    </span>
                    {contract.billingCycle === 'monthly' && contract.basePrice ? (
                      <span className="flex items-center gap-1 text-green-600 dark:text-green-400">
                        <DollarSign size={12} />
                        {formatCurrency(contract.basePrice)}/Monat
                      </span>
                    ) : null}
                  </div>
                  {isExpiringSoon && (
                    <div className="mt-2 flex items-center gap-1 text-xs text-orange-600 dark:text-orange-400">
                      <AlertTriangle size={12} />
                      Läuft in {daysUntilExpiry} Tagen aus
                    </div>
                  )}
                </div>
                <ChevronRight size={16} className="text-gray-400 mt-2" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

// ============================================
// Time Entries Tab
// ============================================

interface TimeEntriesTabProps {
  entries: TimeEntry[];
  projects: Project[];
  onStartTimer: () => void;
  onAddManualEntry: () => void;
}

const TimeEntriesTab: React.FC<TimeEntriesTabProps> = ({ entries, projects, onStartTimer, onAddManualEntry }) => {
  const getProjectName = (projectId?: string) => {
    return projects.find(p => p.id === projectId)?.name || 'Unbekannt';
  };

  const totalSeconds = entries.reduce((sum, e) => {
    if (e.duration && e.duration > 0) return sum + e.duration;
    if (e.startTime && e.endTime) {
      const start = new Date(e.startTime);
      const end = new Date(e.endTime);
      if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
        return sum + (end.getTime() - start.getTime()) / 1000;
      }
    }
    return sum;
  }, 0);

  const billableSeconds = entries.filter(e => e.isBillable).reduce((sum, e) => {
    if (e.duration && e.duration > 0) return sum + e.duration;
    if (e.startTime && e.endTime) {
      const start = new Date(e.startTime);
      const end = new Date(e.endTime);
      if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
        return sum + (end.getTime() - start.getTime()) / 1000;
      }
    }
    return sum;
  }, 0);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex gap-4">
          <div className="text-sm">
            <span className="text-gray-500 dark:text-dark-400">Gesamt:</span>
            <span className="ml-2 font-semibold text-gray-900 dark:text-white">
              {formatDuration(totalSeconds)}
            </span>
          </div>
          <div className="text-sm">
            <span className="text-gray-500 dark:text-dark-400">Abrechenbar:</span>
            <span className="ml-2 font-semibold text-orange-600 dark:text-orange-400">
              {formatDuration(billableSeconds)}
            </span>
          </div>
        </div>
        <div className="flex gap-2">
          <Button onClick={onAddManualEntry} variant="secondary" size="sm" icon={<Clock size={16} />}>
            Manuell erfassen
          </Button>
          <Button onClick={onStartTimer} variant="primary" size="sm" icon={<Timer size={16} />}>
            Timer starten
          </Button>
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border p-8 text-center">
          <Clock size={48} className="mx-auto mb-3 text-gray-400" />
          <p className="text-gray-500 dark:text-dark-400">Keine Zeiteinträge vorhanden</p>
        </div>
      ) : (
        <div className="bg-white dark:bg-dark-100 rounded-xl border border-gray-200 dark:border-dark-border divide-y divide-gray-100 dark:divide-dark-border">
          {entries.slice(0, 20).map(entry => {
            const duration = entry.duration ||
              (entry.startTime && entry.endTime
                ? (new Date(entry.endTime).getTime() - new Date(entry.startTime).getTime()) / 1000
                : 0);

            return (
              <div key={entry.id} className="p-4 flex items-center gap-4">
                <div className={`w-2 h-2 rounded-full ${entry.isBillable ? 'bg-orange-500' : 'bg-gray-400'}`} />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-gray-900 dark:text-white truncate">
                    {entry.description || getProjectName(entry.projectId)}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-dark-400">
                    {formatDate(entry.startTime)} • {getProjectName(entry.projectId)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono font-medium text-gray-900 dark:text-white">
                    {formatDuration(duration)}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-dark-400">
                    {entry.isBillable ? 'Abrechenbar' : 'Intern'}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

// ============================================
// Main Component
// ============================================

export const CustomerHub: React.FC<CustomerHubProps> = ({
  customers,
  projects,
  entries,
  onSelectCustomer,
  onCreateCustomer,
  onNavigateToTicket,
  onNavigateToTask,
  onStartTimer,
  onAddManualEntry,
  onUpdateCustomer,
  initialCustomerId,
  isInitialDataLoading = false,
}) => {
  const showToast = useToast();
  const [searchQuery, setSearchQuery] = useState('');
  const [showCallImport, setShowCallImport] = useState(false);
  // Desktop: Kundenliste neben einem geöffneten Kunden auf eine Avatar-Leiste einklappen
  const [listCollapsed, setListCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('rbf_customer_list_collapsed') === '1'; } catch { return false; }
  });
  const toggleListCollapsed = (v: boolean) => {
    setListCollapsed(v);
    try { localStorage.setItem('rbf_customer_list_collapsed', v ? '1' : '0'); } catch { /* egal */ }
  };
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(initialCustomerId || null);
  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [activeTab, setActiveTab] = useState<TabType>('overview');

  // Data states
  const [contacts, setContacts] = useState<CRMContact[]>([]);
  const [interactions, setInteractions] = useState<Interaction[]>([]);
  const [detailInteraction, setDetailInteraction] = useState<Interaction | null>(null);
  // undefined = zu, null = neuer Kontakt, sonst Bearbeiten
  const [editContact, setEditContact] = useState<CRMContact | null | undefined>(undefined);
  const [tickets, setTickets] = useState<TicketType[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Modal states
  const [showContactsModal, setShowContactsModal] = useState(false);
  const [showEditCustomer, setShowEditCustomer] = useState(false);
  const [showTicketDialog, setShowTicketDialog] = useState(false);
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [showPersonalInbox, setShowPersonalInbox] = useState(false);

  // Filter customers
  const filteredCustomers = useMemo(() => {
    return customers.filter(customer => {
      const matchesSearch = customer.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        customer.email?.toLowerCase().includes(searchQuery.toLowerCase());
      // Kunden haben keinen Aktiv-Status in der DB; geloeschte sind serverseitig
      // bereits gefiltert (soft delete) -> Status-Filter wirkt nur auf 'all'/'active'
      const matchesStatus = filterStatus !== 'inactive';
      return matchesSearch && matchesStatus;
    });
  }, [customers, searchQuery, filterStatus]);

  const selectedCustomer = selectedCustomerId
    ? customers.find(c => c.id === selectedCustomerId)
    : null;

  // Load customer data when selected
  const loadCustomerData = useCallback(async (customerId: string) => {
    setIsLoading(true);
    try {
      const [contactsRes, interactionsRes, ticketsRes, tasksRes, contractsRes] = await Promise.all([
        contactsApi.getByCustomer(customerId).catch(() => []),
        interactionsApi.getAll({ customer_id: customerId, limit: 50 }).catch(() => ({ interactions: [] })),
        ticketsApi.getByCustomer(customerId).catch(() => ({ tickets: [] })),
        tasksApi.getAll({ customerId }).catch(() => ({ data: [] })),
        contractsApi.getByCustomer(customerId).catch(() => []),
      ]);

      setContacts(Array.isArray(contactsRes) ? contactsRes : []);
      setInteractions(interactionsRes.interactions || []);
      setTickets(ticketsRes.tickets || []);
      setTasks(tasksRes.data || []);
      setContracts(Array.isArray(contractsRes) ? contractsRes : []);
    } catch (error) {
      console.error('Error loading customer data:', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedCustomerId) {
      loadCustomerData(selectedCustomerId);
    }
  }, [selectedCustomerId, loadCustomerData]);

  // Get entries for selected customer
  const customerEntries = useMemo(() => {
    if (!selectedCustomerId) return [];
    const customerProjects = projects.filter(p => p.customerId === selectedCustomerId);
    const projectIds = customerProjects.map(p => p.id);
    return entries.filter(e => e.projectId !== undefined && projectIds.includes(e.projectId))
      .sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime());
  }, [selectedCustomerId, entries, projects]);

  // Health-Score aus der EINEN Server-Quelle (gleiche Berechnung wie das
  // CRM-Dashboard) — ersetzt die alte clientseitige 5-Faktoren-Rechnung,
  // die ruhige Kunden ohne Interaktionen/Zeiteinträge auf 50 drückte
  const healthQuery = useQuery({
    queryKey: ['crm', 'health', selectedCustomerId],
    queryFn: () => customersApi.getHealthOverview(selectedCustomerId!),
    enabled: !!selectedCustomerId,
    staleTime: 60 * 1000,
  });
  const healthScore = useMemo((): CustomerHealthScore => {
    const entry = healthQuery.data?.customers?.[0];
    if (!entry) return { score: 0, trend: 'stable', factors: [] };
    return { score: entry.score, trend: entry.trend, factors: entry.factors };
  }, [healthQuery.data]);

  // Calculate stats
  const stats = useMemo(() => {
    const totalSeconds = customerEntries.reduce((sum, e) => {
      if (e.duration && e.duration > 0) return sum + e.duration;
      if (e.startTime && e.endTime) {
        const start = new Date(e.startTime);
        const end = new Date(e.endTime);
        if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
          return sum + (end.getTime() - start.getTime()) / 1000;
        }
      }
      return sum;
    }, 0);

    const billableSeconds = customerEntries.filter(e => e.isBillable).reduce((sum, e) => {
      if (e.duration && e.duration > 0) return sum + e.duration;
      if (e.startTime && e.endTime) {
        const start = new Date(e.startTime);
        const end = new Date(e.endTime);
        if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
          return sum + (end.getTime() - start.getTime()) / 1000;
        }
      }
      return sum;
    }, 0);

    return {
      totalHours: Math.round(totalSeconds / 3600),
      unbilledHours: Math.round(billableSeconds / 3600),
      openTickets: tickets.filter(t => t.status !== 'resolved' && t.status !== 'closed').length,
      totalTickets: tickets.length,
      activeTasks: tasks.filter(t => t.status !== 'completed' && t.status !== 'cancelled').length,
      activeContracts: contracts.filter(c => c.status === 'active').length,
      monthlyRevenue: 0, // TODO: Calculate from contracts/invoices
    };
  }, [customerEntries, tickets, tasks, contracts]);

  // Build unified timeline
  const timeline = useMemo((): UnifiedTimelineItem[] => {
    const items: UnifiedTimelineItem[] = [];

    // Add interactions
    interactions.forEach(i => {
      items.push({
        id: i.id,
        type: 'interaction',
        subType: i.type,
        title: i.subject || `${i.type.charAt(0).toUpperCase() + i.type.slice(1)}`,
        description: i.summary || i.content?.substring(0, 100),
        timestamp: i.occurred_at,
        icon: i.type === 'call' ? Phone : i.type === 'email' ? Mail : i.type === 'meeting' ? Users : MessageSquare,
        color: 'bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400',
      });
    });

    // Add tickets
    tickets.forEach(t => {
      items.push({
        id: t.id,
        type: 'ticket',
        subType: t.status,
        title: `Ticket: ${t.title}`,
        description: `${t.ticketNumber} - ${t.status}`,
        timestamp: t.createdAt,
        icon: Ticket,
        color: 'bg-orange-100 dark:bg-orange-900/30 text-orange-600 dark:text-orange-400',
        metadata: { ticketId: t.id },
      });
    });

    // Add tasks
    tasks.forEach(t => {
      items.push({
        id: t.id,
        type: 'task',
        subType: t.status,
        title: `Aufgabe: ${t.title}`,
        description: t.status === 'completed' ? 'Erledigt' : t.dueDate ? `Fällig: ${formatDate(t.dueDate)}` : undefined,
        timestamp: t.createdAt,
        icon: ListTodo,
        color: 'bg-accent-lighter dark:bg-accent-primary/20 text-accent-primary dark:text-accent-primary',
        metadata: { taskId: t.id },
      });
    });

    // Add recent time entries (last 10)
    customerEntries.slice(0, 10).forEach(e => {
      items.push({
        id: e.id,
        type: 'entry',
        title: e.description || 'Zeiteintrag',
        description: formatDuration(e.duration || 0),
        timestamp: e.startTime,
        icon: Clock,
        color: 'bg-accent-lighter dark:bg-accent-primary/30 text-accent-primary dark:text-accent-primary',
      });
    });

    // Sort by timestamp descending
    return items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [interactions, tickets, tasks, customerEntries]);

  const handleCustomerSelect = (customerId: string) => {
    setSelectedCustomerId(customerId);
    setActiveTab('overview');
    onSelectCustomer?.(customerId);
  };

  const handleTimelineItemClick = (item: UnifiedTimelineItem) => {
    if (item.type === 'ticket' && item.metadata?.ticketId) {
      onNavigateToTicket?.(item.metadata.ticketId as string);
    } else if (item.type === 'task' && item.metadata?.taskId) {
      onNavigateToTask?.(item.metadata.taskId as string);
    } else if (item.type === 'interaction') {
      const found = interactions.find(i => i.id === item.id);
      if (found) setDetailInteraction(found);
    }
  };

  // Quick action handlers
  const handleAddContact = () => {
    setEditContact(null);
  };

  const handleAddInteraction = () => {
    // Switch to interactions tab which has the form built-in
    setActiveTab('interactions');
  };

  const handleCreateTicket = () => {
    setShowTicketDialog(true);
  };

  const handleCreateTask = () => {
    setShowTaskModal(true);
  };

  const handleEnablePortalAccess = async (contact: CRMContact) => {
    try {
      const result = await contactsApi.enablePortalAccess(contact.id, true);
      if (result.success) {
        // Copy invitation link to clipboard as fallback
        if (result.invitation_token) {
          const invitationUrl = `${window.location.origin}/portal/activate?token=${result.invitation_token}`;
          await navigator.clipboard.writeText(invitationUrl);
          if (result.email_sent === false) {
            showToast('Portal-Zugang aktiviert — Einladungs-E-Mail konnte NICHT gesendet werden! Link ist in der Zwischenablage.', 'warning');
          } else {
            showToast('Portal-Zugang aktiviert. Einladung per E-Mail versendet, Link zusätzlich in Zwischenablage.', 'success');
          }
        } else {
          showToast('Portal-Zugang aktiviert', 'success');
        }
        // Refresh contacts to show updated status
        if (selectedCustomerId) {
          const updatedContacts = await contactsApi.getByCustomer(selectedCustomerId);
          if (Array.isArray(updatedContacts)) {
            setContacts(updatedContacts);
          }
        }
      } else {
        showToast('Fehler beim Aktivieren des Portal-Zugangs', 'error');
      }
    } catch (error) {
      console.error('Error enabling portal access:', error);
      showToast('Fehler beim Aktivieren des Portal-Zugangs', 'error');
    }
  };

  const handleStartTimer = () => {
    if (selectedCustomerId) {
      const customerProjects = projects.filter(p => p.customerId === selectedCustomerId && p.isActive);
      onStartTimer?.(selectedCustomerId, customerProjects[0]?.id);
    }
  };

  const handleAddManualEntry = () => {
    if (selectedCustomerId) {
      const customerProjects = projects.filter(p => p.customerId === selectedCustomerId && p.isActive);
      onAddManualEntry?.(selectedCustomerId, customerProjects[0]?.id);
    }
  };

  const tabs: { id: TabType; label: string; icon: React.ElementType; count?: number }[] = [
    { id: 'overview', label: 'Übersicht', icon: Activity },
    { id: 'contacts', label: 'Kontakte', icon: Users, count: contacts.length },
    { id: 'interactions', label: 'Interaktionen', icon: MessageSquare, count: interactions.length },
    { id: 'tickets', label: 'Tickets', icon: Ticket, count: stats.openTickets || undefined },
    { id: 'tasks', label: 'Aufgaben', icon: ListTodo, count: stats.activeTasks || undefined },
    { id: 'contracts', label: 'Verträge', icon: FileSignature, count: stats.activeContracts || undefined },
    { id: 'devices', label: 'Geräte', icon: MonitorSmartphone },
    { id: 'licenses', label: 'Lizenzen', icon: Package },
    { id: 'entries', label: 'Zeiten', icon: Clock },
  ];

  return (
    <div className="flex h-full">
      {/* Customer List - Left Panel */}
      {/* Eingeklappt (nur Desktop, nur mit geöffnetem Kunden): Avatar-Leiste */}
      {selectedCustomerId && listCollapsed && (
        <div className="hidden lg:flex w-[4.5rem] flex-col flex-shrink-0 border-r border-gray-200 dark:border-dark-border bg-white dark:bg-dark-100" data-testid="customer-rail">
          <div className="p-3 flex flex-col items-center gap-2 border-b border-gray-200 dark:border-dark-border">
            <IconButton onClick={() => toggleListCollapsed(false)} icon={<PanelLeftOpen size={18} />} tooltip="Kundenliste ausklappen" aria-label="Kundenliste ausklappen" />
            <IconButton onClick={() => toggleListCollapsed(false)} icon={<Search size={18} />} tooltip="Kunden suchen" aria-label="Kunden suchen" />
          </div>
          <div className="flex-1 overflow-y-auto scrollbar-hide py-2 flex flex-col items-center gap-1.5">
            {filteredCustomers.map(customer => (
              <button
                key={customer.id}
                type="button"
                onClick={() => handleCustomerSelect(customer.id)}
                title={customer.name}
                aria-label={customer.name}
                className={`rounded-xl p-0.5 transition ${selectedCustomerId === customer.id ? 'ring-2 ring-accent-primary' : 'opacity-80 hover:opacity-100 hover:ring-2 hover:ring-gray-200 dark:hover:ring-dark-300'}`}
              >
                <CustomerAvatar name={customer.name} color={customer.color} logoUrl={customer.logoUrl} size="md" />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`
        ${selectedCustomerId ? (listCollapsed ? 'hidden' : 'hidden lg:flex lg:w-80 xl:w-96') : 'w-full flex'}
        border-r border-gray-200 dark:border-dark-border bg-white dark:bg-dark-100
        flex-col flex-shrink-0
      `}>
        {/* Search Header */}
        <div className="p-4 border-b border-gray-200 dark:border-dark-border">
          <div className="flex items-center gap-2 mb-3">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Building2 size={24} className="text-accent-primary dark:text-accent-primary" />
              Kunden
            </h1>
            <span className="text-sm text-gray-500 dark:text-dark-400">
              ({filteredCustomers.length})
            </span>
            <div className="flex items-center gap-2 ml-auto">
              {selectedCustomerId && (
                <span className="hidden lg:inline-flex">
                  <IconButton onClick={() => toggleListCollapsed(true)} icon={<PanelLeftClose size={18} />} tooltip="Kundenliste einklappen" aria-label="Kundenliste einklappen" />
                </span>
              )}
              <IconButton
                onClick={() => setShowPersonalInbox(true)}
                icon={<Inbox size={18} />}
                tooltip="Mein Posteingang"
              />
              <IconButton
                onClick={() => setShowCallImport(true)}
                icon={<PhoneCall size={18} />}
                tooltip="Anrufliste übernehmen"
                aria-label="Anrufliste übernehmen"
              />
              {onCreateCustomer && (
                <IconButton
                  onClick={onCreateCustomer}
                  icon={<Plus size={18} />}
                  variant="primary"
                  tooltip="Kunde erstellen"
                />
              )}
            </div>
          </div>

          {/* Search Input */}
          <div className="relative">
            <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Suchen..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 rounded-lg border border-gray-200 dark:border-dark-border
                bg-gray-50 dark:bg-dark-200 text-gray-900 dark:text-white
                focus:ring-2 focus:ring-accent-primary focus:border-transparent"
            />
          </div>

          {/* Filter Tabs */}
          <div className="flex gap-1 mt-3">
            {(['all', 'active', 'inactive'] as const).map(status => (
              <Button
                key={status}
                onClick={() => setFilterStatus(status)}
                variant={filterStatus === status ? 'primary' : 'ghost'}
                size="sm"
              >
                {status === 'all' ? 'Alle' : status === 'active' ? 'Aktiv' : 'Inaktiv'}
              </Button>
            ))}
          </div>
        </div>

        {/* Customer List */}
        <div className="flex-1 overflow-y-auto">
          {isInitialDataLoading && customers.length === 0 ? (
            // Initial app boot — show skeletons instead of the empty state.
            <div className="p-3 space-y-2" aria-busy="true" aria-label="Kunden werden geladen">
              {Array.from({ length: 6 }).map((_, i) => (
                <SkeletonListItem key={i} />
              ))}
            </div>
          ) : filteredCustomers.length === 0 ? (
            <div className="p-8 text-center text-gray-500 dark:text-dark-400">
              <Users size={48} className="mx-auto mb-3 opacity-50" />
              <p>Keine Kunden gefunden</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-dark-border">
              {filteredCustomers.map(customer => {
                const isSelected = selectedCustomerId === customer.id;
                const customerProjects = projects.filter(p => p.customerId === customer.id);

                return (
                  <button
                    key={customer.id}
                    onClick={() => handleCustomerSelect(customer.id)}
                    className={`w-full p-4 text-left transition-colors ${
                      isSelected
                        ? 'bg-accent-light dark:bg-accent-primary/20 border-l-4 border-accent-primary'
                        : 'hover:bg-gray-50 dark:hover:bg-dark-200/50 border-l-4 border-transparent'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <CustomerAvatar
                        name={customer.name}
                        color={customer.color}
                        logoUrl={customer.logoUrl}
                        size="md"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-gray-900 dark:text-white truncate">
                          {customer.name}
                        </p>
                        <p className="text-sm text-gray-500 dark:text-dark-400">
                          {customerProjects.filter(p => p.isActive).length} Projekte
                        </p>
                      </div>
                      <ChevronRight size={16} className="text-gray-400 flex-shrink-0" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Customer Detail - Right Panel */}
      {selectedCustomer ? (
        <div className="flex-1 flex flex-col min-w-0 bg-gray-50 dark:bg-dark-50">
          {/* Customer Header */}
          <div className="bg-white dark:bg-dark-100 border-b border-gray-200 dark:border-dark-border p-4 lg:p-6">
            {/* Back Button (Mobile) */}
            <button
              onClick={() => setSelectedCustomerId(null)}
              className="lg:hidden flex items-center gap-1 text-accent-primary dark:text-accent-primary mb-4"
            >
              <ChevronLeft size={18} />
              <span>Zurück</span>
            </button>

            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-4 min-w-0">
                <CustomerAvatar
                  name={selectedCustomer.name}
                  color={selectedCustomer.color}
                  logoUrl={selectedCustomer.logoUrl}
                  size="lg"
                />
                <div className="min-w-0">
                  <h2 className="text-xl lg:text-2xl font-bold text-gray-900 dark:text-white truncate">
                    {selectedCustomer.name}
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    {selectedCustomer.email && (
                      <span className="text-sm text-gray-500 dark:text-dark-400 truncate">
                        {selectedCustomer.email}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3 flex-shrink-0">
                <HealthBadge
                  score={healthScore.score}
                  trend={healthScore.trend}
                  factors={healthScore.factors}
                />
                <QuickActions
                  customerId={selectedCustomer.id}
                  onEditCustomer={() => setShowEditCustomer(true)}
                  onAddContact={handleAddContact}
                  onAddInteraction={handleAddInteraction}
                  onCreateTicket={handleCreateTicket}
                  onCreateTask={handleCreateTask}
                  onStartTimer={handleStartTimer}
                  onAddManualEntry={handleAddManualEntry}
                />
              </div>
            </div>

            {/* Tabs — was nicht passt, liegt unter „Mehr“ (nie scrollen) */}
            <OverflowTabs tabs={tabs} active={activeTab} onChange={setActiveTab} className="mt-4" />
          </div>

          {/* Tab Content */}
          <div className="flex-1 overflow-y-auto p-4 lg:p-6">
            {isLoading ? (
              <div className="flex items-center justify-center h-64">
                <RefreshCw size={32} className="animate-spin text-accent-primary" />
              </div>
            ) : (
              <>
                {activeTab === 'overview' && (
                  <OverviewTab
                    customer={selectedCustomer}
                    projects={projects}
                    healthScore={healthScore}
                    stats={stats}
                    timeline={timeline}
                    contacts={contacts}
                    onTimelineItemClick={handleTimelineItemClick}
                    onEditCustomer={() => setShowEditCustomer(true)}
                  />
                )}
                {activeTab === 'contacts' && (
                  <ContactsTab
                    contacts={contacts}
                    onAddContact={handleAddContact}
                    onManagePortal={() => setShowContactsModal(true)}
                    onEditContact={(contact) => setEditContact(contact)}
                    onEnablePortalAccess={handleEnablePortalAccess}
                  />
                )}
                {activeTab === 'interactions' && selectedCustomer && (
                  <InteractionsTimeline
                    customerId={selectedCustomer.id}
                    customer={selectedCustomer}
                  />
                )}
                {activeTab === 'tickets' && (
                  <TicketsTab
                    tickets={tickets}
                    onCreateTicket={handleCreateTicket}
                    onTicketClick={(ticket) => onNavigateToTicket?.(ticket.id)}
                  />
                )}
                {activeTab === 'tasks' && (
                  <TasksTab
                    tasks={tasks}
                    onCreateTask={handleCreateTask}
                    onTaskClick={(task) => onNavigateToTask?.(task.id)}
                    onOpenTicket={(ticketId) => onNavigateToTicket?.(ticketId)}
                  />
                )}
                {activeTab === 'contracts' && (
                  <ContractsTab
                    contracts={contracts}
                    onContractClick={(contract) => {
                      // Navigate to contracts view or open contract modal
                      console.log('Open contract:', contract.id);
                    }}
                  />
                )}
                {activeTab === 'devices' && selectedCustomer && (
                  <AssetsView customerId={selectedCustomer.id} embedded />
                )}
                {activeTab === 'licenses' && selectedCustomer && (
                  <CustomerLicenses
                    customerId={selectedCustomer.id}
                    customerName={selectedCustomer.name}
                  />
                )}
                {activeTab === 'entries' && (
                  <TimeEntriesTab
                    entries={customerEntries}
                    projects={projects}
                    onStartTimer={handleStartTimer}
                    onAddManualEntry={handleAddManualEntry}
                  />
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        !selectedCustomerId && (
          <div className="hidden lg:flex flex-1 items-center justify-center bg-gray-50 dark:bg-dark-50">
            <div className="text-center text-gray-500 dark:text-dark-400">
              <Building2 size={64} className="mx-auto mb-4 opacity-30" />
              <p className="text-lg">Wähle einen Kunden</p>
              <p className="text-sm mt-1">um die 360°-Ansicht anzuzeigen</p>
            </div>
          </div>
        )
      )}

      {/* Customer Contacts Modal */}
      {selectedCustomer && (
        <CustomerContacts
          isOpen={showContactsModal}
          customer={selectedCustomer}
          onClose={() => {
            setShowContactsModal(false);
            // Refresh contacts
            if (selectedCustomerId) {
              loadCustomerData(selectedCustomerId);
            }
          }}
        />
      )}

      {selectedCustomer && (
        <ContactEditDialog
          isOpen={editContact !== undefined}
          customerId={selectedCustomer.id}
          contact={editContact ?? null}
          onClose={() => setEditContact(undefined)}
          onSaved={() => { if (selectedCustomerId) loadCustomerData(selectedCustomerId); }}
        />
      )}

      <InteractionDetailDialog
        interaction={detailInteraction}
        onClose={() => setDetailInteraction(null)}
        onEdit={() => { setDetailInteraction(null); setActiveTab('interactions'); }}
        onUpdated={(i) => {
          setDetailInteraction(i);
          setInteractions(prev => prev.map(x => (x.id === i.id ? { ...x, ...i } : x)));
        }}
      />

      {/* Create Ticket Dialog */}
      <CreateTicketDialog
        isOpen={showTicketDialog}
        onClose={() => setShowTicketDialog(false)}
        onCreated={() => {
          setShowTicketDialog(false);
          // Refresh tickets
          if (selectedCustomerId) {
            loadCustomerData(selectedCustomerId);
          }
        }}
        customers={selectedCustomer ? [selectedCustomer] : customers}
        projects={selectedCustomer ? projects.filter(p => p.customerId === selectedCustomer.id) : projects}
      />

      {/* Create Task Modal */}
      {showTaskModal && (
        <TaskModal
          onClose={() => setShowTaskModal(false)}
          onSave={() => {
            setShowTaskModal(false);
            // Refresh tasks
            if (selectedCustomerId) {
              loadCustomerData(selectedCustomerId);
            }
          }}
          defaultCustomerId={selectedCustomerId || undefined}
        />
      )}

      {/* Personal Inbox Drawer */}
      <CallLogImportDialog isOpen={showCallImport} onClose={() => setShowCallImport(false)} customers={customers} projects={projects} />

      {showPersonalInbox && (
        <div className="fixed inset-0 z-50 flex">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setShowPersonalInbox(false)}
          />
          {/* Drawer */}
          <div className="fixed right-0 top-0 h-full w-full max-w-2xl bg-white dark:bg-dark-100 shadow-xl overflow-hidden flex flex-col">
            {/* Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-dark-300">
              <h2 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Inbox className="text-accent-primary" size={20} />
                Mein Posteingang
              </h2>
              <IconButton
                icon={<X size={20} />}
                onClick={() => setShowPersonalInbox(false)}
                tooltip="Schließen"
              />
            </div>
            {/* Content */}
            <div className="flex-1 overflow-y-auto p-4">
              <PersonalInbox
                onEmailSaved={(_interactionId, customerId) => {
                  // Refresh customer data if viewing that customer
                  if (customerId === selectedCustomerId) {
                    loadCustomerData(customerId);
                  }
                  // Optionally navigate to the customer
                  if (customerId && onSelectCustomer) {
                    onSelectCustomer(customerId);
                  }
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Kunde bearbeiten — direkt im Hub (CRM-4), gleicher Dialog wie Settings */}
      {selectedCustomer && (
        <CustomerEditDialog
          isOpen={showEditCustomer}
          customer={selectedCustomer}
          projects={projects}
          onClose={() => setShowEditCustomer(false)}
          onSave={(data) => onUpdateCustomer?.(selectedCustomer.id, data)}
        />
      )}
    </div>
  );
};

export default CustomerHub;
