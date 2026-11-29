/**
 * Tickets API
 * Handles tickets, knowledge base, tags, SLA, and related features
 */

import {
  Ticket,
  TicketComment,
  TicketStatus,
  TicketPriority,
  TicketResolutionType,
  TicketTask,
  TicketTaskWithInfo,
  SlaPolicy,
  CustomerContact,
  TimeEntry,
} from '../../types';
import { API_BASE_URL, authFetch, authFetchMultipart, handleResponse } from './base';
import type { PortalSettings } from './portal';

// Ticket Dashboard type — spiegelt die echte Response von GET /api/tickets/dashboard.
// Die overview-Zähler kommen als Strings aus pg (COUNT = bigint), daher string | number.
export interface TicketDashboardData {
  overview: {
    open: string | number;
    in_progress: string | number;
    waiting: string | number;
    resolved: string | number;
    closed: string | number;
    active_total: string | number;
    total: string | number;
    critical: string | number;
    high: string | number;
    normal: string | number;
    low: string | number;
  };
  sla: {
    /** null = keine Tickets mit SLA im Zeitraum (nichts gemessen) */
    responseCompliance: number | null;
    resolutionCompliance: number | null;
    responseBreached: number;
    resolutionBreached: number;
    responseOverdue: number;
    resolutionOverdue: number;
  };
  urgentTickets: {
    id: string;
    ticketNumber: string;
    title: string;
    status: TicketStatus;
    priority: TicketPriority;
    customerName: string | null;
    responseMinutesRemaining: number | null;
    resolutionMinutesRemaining: number | null;
  }[];
  recentActivity: {
    id: string;
    ticketId: string;
    action: string;
    oldValue: string | null;
    newValue: string | null;
    // Bei Zuweisungen: aufgeloester Name statt User-ID
    newValueLabel?: string;
    createdAt: string;
    ticketNumber: string;
    ticketTitle: string;
    actorName: string;
  }[];
  trends: {
    ticketsThisWeek: number;
    ticketsLastWeek: number;
    resolvedThisWeek: number;
    avgFirstResponseMinutes: number | null;
    avgResolutionMinutes: number | null;
  };
  topCustomers: {
    id: string;
    name: string;
    color: string | null;
    ticketCount: number;
  }[];
}

// Canned Response type — Server liefert rohe snake_case-Zeilen
export interface CannedResponse {
  id: string;
  user_id: string | null;
  organization_id: string;
  title: string;
  content: string;
  shortcut?: string | null;
  category?: string | null;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

// Ticket Tag type — Server liefert rohe snake_case-Zeilen;
// ticket_count nur in der /tags/list-Antwort (COUNT als String aus pg)
export interface TicketTag {
  id: string;
  name: string;
  color: string;
  description?: string | null;
  ticket_count?: string | number;
}

// Ticket Activity type — spiegelt GET /tickets/:ticketId/activities
export interface TicketActivity {
  id: string;
  ticketId: string;
  userId: string | null;
  customerContactId?: string | null;
  actionType: string;
  oldValue?: string | null;
  newValue?: string | null;
  // Anzeige-Labels bei Zuweisungen (Name statt User-ID)
  oldValueLabel?: string;
  newValueLabel?: string;
  metadata?: unknown;
  createdAt: string;
  userName?: string | null;
  contactName?: string | null;
}

// Ticket Attachment type (matches backend response)
export interface TicketAttachment {
  id: string;
  ticketId?: string;
  filename: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
  uploadedByName?: string;
  uploadedByType?: 'user' | 'customer';
  // 'upload' = via UI/Portal hochgeladen, 'email' = aus eingehender E-Mail
  // übernommen (read-only, kein Delete-Endpoint)
  source?: 'upload' | 'email';
  createdAt: string;
}

// Ticket Template type
export interface TicketTemplate {
  id: string;
  organizationId: string;
  name: string;
  titleTemplate?: string;
  descriptionTemplate?: string;
  defaultPriority?: 'low' | 'normal' | 'high' | 'critical';
  defaultCustomerId?: string;
  defaultProjectId?: string;
  category?: string;
  isActive: boolean;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

// Tickets API
export type TicketOrigin = 'customer' | 'monitoring';
export type TicketQuickFilter = 'sla_risk' | 'critical' | 'customer_replied';
export type TicketSort = 'created_desc' | 'created_asc' | 'updated_desc' | 'priority' | 'sla' | 'number_desc' | 'customer' | 'status';
export interface TicketPagination { page: number; limit: number; total: number; totalPages: number; hasMore: boolean }
export interface TicketStatsData {
  open_count: number | string;
  in_progress_count: number | string;
  waiting_count: number | string;
  resolved_count: number | string;
  closed_count: number | string;
  critical_count: number | string;
  high_priority_count: number | string;
  total_count: number | string;
  unassigned_count?: number | string;
  sla_risk_count?: number | string;
  monitoring_active?: number | string;
  customer_active?: number | string;
}
export interface MonitoringCleanupGroup {
  key: string; label: string; severity: string | null; customerName: string | null; deviceName: string | null;
  count: number; oldest: string; newest: string;
}
export interface MonitoringCleanupPreview {
  totalOpen: number; groupCount: number; duplicateCount: number;
  bySeverity: Record<string, number>; groups: MonitoringCleanupGroup[];
}

export const ticketsApi = {
  getAll: async (filters?: { status?: TicketStatus | 'active' | 'board'; customerId?: string; priority?: TicketPriority; limit?: number; searchText?: string; assignedTo?: string; category?: string; origin?: TicketOrigin; quick?: TicketQuickFilter; sort?: TicketSort; page?: number }): Promise<{ success: boolean; data: Ticket[]; pagination?: TicketPagination }> => {
    const params = new URLSearchParams();
    if (filters?.origin) params.append('origin', filters.origin);
    if (filters?.quick) params.append('quick', filters.quick);
    if (filters?.sort) params.append('sort', filters.sort);
    if (filters?.page) params.append('page', String(filters.page));
    if (filters?.status) params.append('status', filters.status);
    if (filters?.customerId) params.append('customerId', filters.customerId);
    if (filters?.priority) params.append('priority', filters.priority);
    if (filters?.assignedTo) params.append('assignedTo', filters.assignedTo); // 'none' = unzugewiesen
    if (filters?.category) params.append('category', filters.category);
    if (filters?.limit) params.append('limit', String(filters.limit));
    if (filters?.searchText) params.append('searchText', filters.searchText);
    const query = params.toString() ? `?${params.toString()}` : '';
    return authFetch(`/tickets${query}`);
  },

  // Get tickets for a specific customer
  getByCustomer: async (customerId: string): Promise<{ tickets: Ticket[]; total: number }> => {
    const result = await authFetch(`/tickets?customerId=${customerId}`);
    return { tickets: result.data || [], total: (result.data || []).length };
  },

  getStats: async (origin?: TicketOrigin): Promise<{ success: boolean; data: TicketStatsData }> => {
    return authFetch(`/tickets/stats${origin ? `?origin=${origin}` : ''}`);
  },

  // Monitoring-Bereinigung (NinjaOne-Ticket-Flut), nur Admins
  getMonitoringCleanupPreview: async (): Promise<{ success: boolean; data: MonitoringCleanupPreview }> => {
    return authFetch('/tickets/monitoring/cleanup-preview');
  },
  runMonitoringCleanup: async (body: { mode: 'merge_duplicates' | 'close_severity'; severities?: string[]; includeWorked?: boolean }): Promise<{ success: boolean; data: { closed: number; kept: number; skippedWorked: number } }> => {
    return authFetch('/tickets/monitoring/cleanup', { method: 'POST', body: JSON.stringify(body) });
  },

  getDashboard: async (): Promise<{ success: boolean; data: TicketDashboardData }> => {
    return authFetch('/tickets/dashboard');
  },

  getById: async (id: string): Promise<{ success: boolean; data: Ticket & { comments: TicketComment[]; timeEntries: TimeEntry[] } }> => {
    return authFetch(`/tickets/${id}`);
  },

  create: async (ticket: {
    customerId?: string | null; // null/weggelassen = internes Ticket
    projectId?: string;
    title: string;
    description?: string;
    priority?: TicketPriority;
    assignedToUserId?: string | null;
    category?: string | null;
  }): Promise<{ success: boolean; data: Ticket }> => {
    return authFetch('/tickets', {
      method: 'POST',
      body: JSON.stringify(ticket),
    });
  },

  update: async (id: string, updates: Partial<{
    customerId: string;
    projectId: string | null;
    title: string;
    description: string;
    status: TicketStatus;
    priority: TicketPriority;
    assignedToUserId: string | null;
    category: string | null;
    solution: string;
    resolutionType: TicketResolutionType;
    deviceId: string | null;
    assetId: string | null;
  }>): Promise<{ success: boolean; data: Ticket; requiresSolution?: boolean }> => {
    return authFetch(`/tickets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  },

  delete: async (id: string): Promise<{ success: boolean; message: string }> => {
    return authFetch(`/tickets/${id}`, { method: 'DELETE' });
  },

  addComment: async (
    ticketId: string,
    content: string,
    options?: {
      isInternal?: boolean;
      notifyCustomer?: boolean;  // Send email notification to customer
      replyViaEmail?: boolean;   // Reply in original email thread (for email-sourced tickets)
      clientId?: string;         // Offline-Sync: idempotente Wiederholung (Server nutzt sie als Kommentar-ID)
    }
  ): Promise<{ success: boolean; data: TicketComment; emailReplySent?: boolean }> => {
    return authFetch(`/tickets/${ticketId}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        content,
        isInternal: options?.isInternal,
        notifyCustomer: options?.notifyCustomer,
        replyViaEmail: options?.replyViaEmail,
        clientId: options?.clientId,
      }),
    });
  },

  merge: async (targetTicketId: string, sourceTicketIds: string[]): Promise<{ success: boolean; message: string; data: Ticket; mergedCount: number }> => {
    return authFetch(`/tickets/${targetTicketId}/merge`, {
      method: 'POST',
      body: JSON.stringify({ sourceTicketIds }),
    });
  },

  // Bulk Actions
  bulkUpdateStatus: async (ticketIds: string[], status: TicketStatus): Promise<{ success: boolean; message: string; count: number }> => {
    return authFetch('/tickets/bulk/status', {
      method: 'POST',
      body: JSON.stringify({ ticketIds, status }),
    });
  },

  bulkUpdatePriority: async (ticketIds: string[], priority: TicketPriority): Promise<{ success: boolean; message: string; count: number }> => {
    return authFetch('/tickets/bulk/priority', {
      method: 'POST',
      body: JSON.stringify({ ticketIds, priority }),
    });
  },

  bulkAssign: async (ticketIds: string[], assignedToUserId: string | null): Promise<{ success: boolean; message: string; count: number }> => {
    return authFetch('/tickets/bulk/assign', {
      method: 'POST',
      body: JSON.stringify({ ticketIds, assignedToUserId }),
    });
  },

  bulkArchive: async (ticketIds: string[]): Promise<{ success: boolean; message: string; count: number }> => {
    return authFetch('/tickets/bulk/archive', {
      method: 'POST',
      body: JSON.stringify({ ticketIds }),
    });
  },

  bulkDelete: async (ticketIds: string[]): Promise<{ success: boolean; message: string; count: number }> => {
    return authFetch('/tickets/bulk', {
      method: 'DELETE',
      body: JSON.stringify({ ticketIds }),
    });
  },

  // Customer Contacts
  getContacts: async (customerId: string): Promise<{ success: boolean; data: CustomerContact[] }> => {
    return authFetch(`/customers/${customerId}/contacts`);
  },

  createContact: async (customerId: string, contact: {
    name: string;
    email: string;
    isPrimary?: boolean;
    canCreateTickets?: boolean;
    canViewAllTickets?: boolean;
    canViewDevices?: boolean;
    canViewInvoices?: boolean;
    canViewQuotes?: boolean;
    canViewTimeReport?: boolean;
    canViewContract?: boolean;
    canViewLicenses?: boolean;
    notifyTicketCreated?: boolean;
    notifyTicketStatusChanged?: boolean;
    notifyTicketReply?: boolean;
  }): Promise<{ success: boolean; data: CustomerContact }> => {
    return authFetch(`/customers/${customerId}/contacts`, {
      method: 'POST',
      body: JSON.stringify(contact),
    });
  },

  updateContact: async (customerId: string, contactId: string, updates: {
    name?: string;
    email?: string;
    isPrimary?: boolean;
    canCreateTickets?: boolean;
    canViewAllTickets?: boolean;
    canViewDevices?: boolean;
    canViewInvoices?: boolean;
    canViewQuotes?: boolean;
    canViewTimeReport?: boolean;
    canViewContract?: boolean;
    canViewLicenses?: boolean;
    notifyTicketCreated?: boolean;
    notifyTicketStatusChanged?: boolean;
    notifyTicketReply?: boolean;
  }): Promise<{ success: boolean; data: CustomerContact }> => {
    return authFetch(`/customers/${customerId}/contacts/${contactId}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  },

  deleteContact: async (customerId: string, contactId: string): Promise<{ success: boolean }> => {
    return authFetch(`/customers/${customerId}/contacts/${contactId}`, { method: 'DELETE' });
  },

  sendContactInvite: async (customerId: string, contactId: string): Promise<{ success: boolean }> => {
    return authFetch(`/customers/${customerId}/contacts/${contactId}/send-invite`, { method: 'POST' });
  },

  setContactPassword: async (customerId: string, contactId: string, password: string): Promise<{ success: boolean }> => {
    return authFetch(`/customers/${customerId}/contacts/${contactId}/set-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  // Canned Responses
  getCannedResponses: async (category?: string): Promise<{ success: boolean; data: CannedResponse[] }> => {
    const params = category ? `?category=${category}` : '';
    return authFetch(`/tickets/canned-responses/list${params}`);
  },

  createCannedResponse: async (data: { title: string; content: string; shortcut?: string; category?: string }): Promise<{ success: boolean; data: CannedResponse }> => {
    return authFetch('/tickets/canned-responses', { method: 'POST', body: JSON.stringify(data) });
  },

  updateCannedResponse: async (id: string, data: { title?: string; content?: string; shortcut?: string; category?: string }): Promise<{ success: boolean; data: CannedResponse }> => {
    return authFetch(`/tickets/canned-responses/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  },

  deleteCannedResponse: async (id: string): Promise<{ success: boolean }> => {
    return authFetch(`/tickets/canned-responses/${id}`, { method: 'DELETE' });
  },

  useCannedResponse: async (id: string): Promise<{ success: boolean; data: CannedResponse }> => {
    return authFetch(`/tickets/canned-responses/${id}/use`, { method: 'POST' });
  },

  seedDefaultCannedResponses: async (): Promise<{ success: boolean; message: string; seeded: boolean; count?: number }> => {
    return authFetch('/tickets/canned-responses/seed-defaults', { method: 'POST' });
  },

  // Tags
  getTags: async (): Promise<{ success: boolean; data: TicketTag[] }> => {
    return authFetch('/tickets/tags/list');
  },

  createTag: async (data: { name: string; color?: string }): Promise<{ success: boolean; data: TicketTag }> => {
    return authFetch('/tickets/tags', { method: 'POST', body: JSON.stringify(data) });
  },

  updateTag: async (id: string, data: { name?: string; color?: string }): Promise<{ success: boolean; data: TicketTag }> => {
    return authFetch(`/tickets/tags/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  },

  deleteTag: async (id: string): Promise<{ success: boolean }> => {
    return authFetch(`/tickets/tags/${id}`, { method: 'DELETE' });
  },

  getTicketTags: async (ticketId: string): Promise<{ success: boolean; data: TicketTag[] }> => {
    return authFetch(`/tickets/${ticketId}/tags`);
  },

  addTagToTicket: async (ticketId: string, tagId: string): Promise<{ success: boolean; data: TicketTag[] }> => {
    return authFetch(`/tickets/${ticketId}/tags/${tagId}`, { method: 'POST' });
  },

  removeTagFromTicket: async (ticketId: string, tagId: string): Promise<{ success: boolean; data: TicketTag[] }> => {
    return authFetch(`/tickets/${ticketId}/tags/${tagId}`, { method: 'DELETE' });
  },

  // Activities
  getActivities: async (ticketId: string, limit?: number, offset?: number): Promise<{ success: boolean; data: TicketActivity[] }> => {
    const params = new URLSearchParams();
    if (limit) params.append('limit', limit.toString());
    if (offset) params.append('offset', offset.toString());
    const query = params.toString() ? `?${params.toString()}` : '';
    return authFetch(`/tickets/${ticketId}/activities${query}`);
  },

  // Search
  search: async (query: string, filters?: { status?: TicketStatus; priority?: TicketPriority; customerId?: string; limit?: number }): Promise<{ success: boolean; data: Ticket[] }> => {
    const params = new URLSearchParams();
    params.append('q', query);
    if (filters?.status) params.append('status', filters.status);
    if (filters?.priority) params.append('priority', filters.priority);
    if (filters?.customerId) params.append('customerId', filters.customerId);
    if (filters?.limit) params.append('limit', filters.limit.toString());
    return authFetch(`/tickets/search/query?${params.toString()}`);
  },

  // SLA Policies
  getSlaPolices: async (): Promise<{ success: boolean; data: SlaPolicy[] }> => {
    return authFetch('/tickets/sla/policies');
  },

  createSlaPolicy: async (policy: { name: string; description?: string; priority: 'low' | 'normal' | 'high' | 'critical' | 'all'; firstResponseMinutes: number; resolutionMinutes: number; businessHoursOnly?: boolean; isDefault?: boolean }): Promise<{ success: boolean; data: SlaPolicy }> => {
    return authFetch('/tickets/sla/policies', { method: 'POST', body: JSON.stringify(policy) });
  },

  updateSlaPolicy: async (id: string, updates: { name?: string; description?: string; priority?: 'low' | 'normal' | 'high' | 'critical' | 'all'; firstResponseMinutes?: number; resolutionMinutes?: number; businessHoursOnly?: boolean; isActive?: boolean; isDefault?: boolean }): Promise<{ success: boolean; data: SlaPolicy }> => {
    return authFetch(`/tickets/sla/policies/${id}`, { method: 'PUT', body: JSON.stringify(updates) });
  },

  deleteSlaPolicy: async (id: string): Promise<{ success: boolean }> => {
    return authFetch(`/tickets/sla/policies/${id}`, { method: 'DELETE' });
  },

  applySlaToTicket: async (ticketId: string): Promise<{ success: boolean; data: Ticket }> => {
    return authFetch(`/tickets/sla/apply/${ticketId}`, { method: 'POST' });
  },

  // Attachments
  getAttachments: async (ticketId: string): Promise<{ success: boolean; data: TicketAttachment[] }> => {
    return authFetch(`/tickets/${ticketId}/attachments`);
  },

  uploadAttachments: async (ticketId: string, formData: FormData): Promise<{ success: boolean; data: TicketAttachment[] }> => {
    // authFetchMultipart handles the 401→refresh→replay flow and surfaces
    // the server's error message (e.g. "Datei zu groß — maximal 10 MB").
    return authFetchMultipart(`/tickets/${ticketId}/attachments`, formData);
  },

  deleteAttachment: async (ticketId: string, attachmentId: string): Promise<{ success: boolean }> => {
    return authFetch(`/tickets/${ticketId}/attachments/${attachmentId}`, { method: 'DELETE' });
  },

  // Tasks
  getTasks: async (ticketId: string): Promise<{ success: boolean; data: TicketTask[] }> => {
    return authFetch(`/tickets/${ticketId}/tasks`);
  },

  createTask: async (ticketId: string, data: { title: string; visibleToCustomer?: boolean; assignedTo?: string | null; dueDate?: string | null; description?: string | null }): Promise<{ success: boolean; data: TicketTask }> => {
    return authFetch(`/tickets/${ticketId}/tasks`, { method: 'POST', body: JSON.stringify(data) });
  },

  updateTask: async (ticketId: string, taskId: string, updates: { title?: string; completed?: boolean; visibleToCustomer?: boolean; assignedTo?: string | null; dueDate?: string | null; description?: string | null }): Promise<{ success: boolean; data: TicketTask }> => {
    return authFetch(`/tickets/${ticketId}/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify(updates) });
  },

  reorderTasks: async (ticketId: string, taskIds: string[]): Promise<{ success: boolean; data: TicketTask[] }> => {
    return authFetch(`/tickets/${ticketId}/tasks/reorder`, { method: 'PUT', body: JSON.stringify({ taskIds }) });
  },

  deleteTask: async (ticketId: string, taskId: string): Promise<{ success: boolean }> => {
    return authFetch(`/tickets/${ticketId}/tasks/${taskId}`, { method: 'DELETE' });
  },

  getAllTasks: async (filters?: { status?: 'open' | 'completed' | 'all'; customerId?: string }): Promise<{ success: boolean; data: TicketTaskWithInfo[] }> => {
    const params = new URLSearchParams();
    if (filters?.status && filters.status !== 'all') params.append('status', filters.status);
    if (filters?.customerId) params.append('customerId', filters.customerId);
    const queryString = params.toString();
    return authFetch(`/tickets/tasks/all${queryString ? `?${queryString}` : ''}`);
  },

  // Templates
  getTemplates: async (options?: { category?: string; activeOnly?: boolean }): Promise<{ success: boolean; data: TicketTemplate[] }> => {
    const params = new URLSearchParams();
    if (options?.category) params.append('category', options.category);
    if (options?.activeOnly) params.append('activeOnly', 'true');
    const queryString = params.toString();
    return authFetch(`/tickets/templates${queryString ? `?${queryString}` : ''}`);
  },

  getTemplate: async (id: string): Promise<{ success: boolean; data: TicketTemplate }> => {
    return authFetch(`/tickets/templates/${id}`);
  },

  createTemplate: async (data: {
    name: string;
    titleTemplate?: string;
    descriptionTemplate?: string;
    defaultPriority?: 'low' | 'normal' | 'high' | 'critical';
    defaultCustomerId?: string;
    defaultProjectId?: string;
    category?: string;
    isActive?: boolean;
  }): Promise<{ success: boolean; data: TicketTemplate }> => {
    return authFetch('/tickets/templates', { method: 'POST', body: JSON.stringify(data) });
  },

  updateTemplate: async (id: string, data: {
    name?: string;
    titleTemplate?: string;
    descriptionTemplate?: string;
    defaultPriority?: 'low' | 'normal' | 'high' | 'critical' | null;
    defaultCustomerId?: string | null;
    defaultProjectId?: string | null;
    category?: string | null;
    isActive?: boolean;
  }): Promise<{ success: boolean; data: TicketTemplate }> => {
    return authFetch(`/tickets/templates/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  },

  deleteTemplate: async (id: string): Promise<{ success: boolean }> => {
    return authFetch(`/tickets/templates/${id}`, { method: 'DELETE' });
  },

  useTemplate: async (id: string): Promise<{ success: boolean; data: TicketTemplate }> => {
    return authFetch(`/tickets/templates/${id}/use`, { method: 'POST' });
  },
};

// Knowledge Base types
export interface KbCategory {
  id: string;
  userId: string;
  name: string;
  description?: string;
  icon: string;
  sortOrder: number;
  isPublic: boolean;
  articleCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface KbArticle {
  id: string;
  userId: string;
  categoryId?: string;
  categoryName?: string;
  title: string;
  slug: string;
  content: string;
  excerpt?: string;
  isPublished: boolean;
  isFeatured: boolean;
  viewCount: number;
  helpfulYes: number;
  helpfulNo: number;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
}

// Knowledge Base API (admin)
export const knowledgeBaseApi = {
  getCategories: async (): Promise<{ success: boolean; data: KbCategory[] }> => {
    return authFetch('/knowledge-base/categories');
  },

  createCategory: async (data: { name: string; description?: string; icon?: string; sortOrder?: number; isPublic?: boolean }): Promise<{ success: boolean; data: KbCategory }> => {
    return authFetch('/knowledge-base/categories', { method: 'POST', body: JSON.stringify(data) });
  },

  updateCategory: async (id: string, data: Partial<KbCategory>): Promise<{ success: boolean; data: KbCategory }> => {
    return authFetch(`/knowledge-base/categories/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  },

  deleteCategory: async (id: string): Promise<{ success: boolean }> => {
    return authFetch(`/knowledge-base/categories/${id}`, { method: 'DELETE' });
  },

  getArticles: async (filters?: { categoryId?: string; published?: boolean }): Promise<{ success: boolean; data: KbArticle[] }> => {
    const params = new URLSearchParams();
    if (filters?.categoryId) params.append('categoryId', filters.categoryId);
    if (filters?.published !== undefined) params.append('published', String(filters.published));
    return authFetch(`/knowledge-base/articles?${params.toString()}`);
  },

  getArticle: async (id: string): Promise<{ success: boolean; data: KbArticle }> => {
    return authFetch(`/knowledge-base/articles/${id}`);
  },

  createArticle: async (data: { categoryId?: string; title: string; content: string; excerpt?: string; isPublished?: boolean; isFeatured?: boolean }): Promise<{ success: boolean; data: KbArticle }> => {
    return authFetch('/knowledge-base/articles', { method: 'POST', body: JSON.stringify(data) });
  },

  updateArticle: async (id: string, data: Partial<KbArticle>): Promise<{ success: boolean; data: KbArticle }> => {
    return authFetch(`/knowledge-base/articles/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  },

  deleteArticle: async (id: string): Promise<{ success: boolean }> => {
    return authFetch(`/knowledge-base/articles/${id}`, { method: 'DELETE' });
  },
};

// PortalSettings is now in portal.ts (canonical interface)

// Public Knowledge Base API (portal)
export const publicKbApi = {
  getKnowledgeBase: async (userId: string): Promise<{ success: boolean; data: { categories: KbCategory[]; featuredArticles: KbArticle[]; recentArticles: KbArticle[] } }> => {
    const response = await fetch(`${API_BASE_URL}/knowledge-base/public/${userId}`);
    return handleResponse(response);
  },

  getArticles: async (userId: string, filters?: { categoryId?: string; search?: string }): Promise<{ success: boolean; data: KbArticle[] }> => {
    const params = new URLSearchParams();
    if (filters?.categoryId) params.append('categoryId', filters.categoryId);
    if (filters?.search) params.append('search', filters.search);
    const response = await fetch(`${API_BASE_URL}/knowledge-base/public/${userId}/articles?${params.toString()}`);
    return handleResponse(response);
  },

  getArticle: async (userId: string, slug: string): Promise<{ success: boolean; data: KbArticle }> => {
    const response = await fetch(`${API_BASE_URL}/knowledge-base/public/${userId}/articles/${slug}`);
    return handleResponse(response);
  },

  sendFeedback: async (userId: string, slug: string, helpful: boolean): Promise<{ success: boolean; data: { helpfulYes: number; helpfulNo: number } }> => {
    const response = await fetch(`${API_BASE_URL}/knowledge-base/public/${userId}/articles/${slug}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ helpful }),
    });
    return handleResponse(response);
  },

  getSettings: async (userId: string): Promise<{ success: boolean; data: PortalSettings }> => {
    const response = await fetch(`${API_BASE_URL}/knowledge-base/public/${userId}/settings`);
    return handleResponse(response);
  },
};
