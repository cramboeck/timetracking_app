/**
 * Agenten-Programm Phase B: Vorschlags-Inbox, Kundengedächtnis.
 */
import { authFetch } from './base';
import type { TimeEntry } from '../../types';

export type ProposalType = 'time_entry' | 'ticket_comment' | 'customer_note' | 'invoice' | 'task' | 'interaction' | 'opportunity' | 'ticket';
export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type NoteCategory = 'billing' | 'technical' | 'contact' | 'general';

export const NOTE_CATEGORY_LABELS: Record<NoteCategory, string> = {
  billing: 'Abrechnung',
  technical: 'Technik',
  contact: 'Ansprechpartner',
  general: 'Allgemein',
};

export interface ProposalSource {
  kind: 'email' | 'calendar' | 'chat' | 'ticket' | 'document' | 'other';
  label: string;
  ref?: string;
  date?: string;
}

export interface TimeEntryProposalPayload {
  startTime: string;
  endTime: string;
  duration: number;
  projectId?: string | null;
  ticketId?: string | null;
  activityId?: string | null;
  entryScope: 'customer_project' | 'internal' | 'absence';
  internalCategory?: string | null;
  description: string;
  isBillable: boolean;
  warnings?: string[];
}
export interface CommentProposalPayload { ticketId: string; content: string; isInternal: boolean }
export interface NoteProposalPayload { customerId: string; category: NoteCategory; content: string }
export interface InvoiceProposalPayload {
  customerId: string;
  periodStart: string; // YYYY-MM-DD
  periodEnd: string;
  header?: string;
  headText?: string;
  note?: string;
  warnings?: Array<'not_linked' | 'no_open_hours' | 'already_billed'>;
}

export interface TaskProposalPayload {
  title: string;
  description?: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  dueDate?: string;
  customerId?: string;
  ticketId?: string;
  estimatedMinutes?: number;
  warnings?: string[];
}
export type InteractionKind = 'call' | 'email' | 'meeting' | 'note' | 'visit' | 'video_call' | 'chat' | 'other';
export interface InteractionProposalPayload {
  customerId: string;
  kind: InteractionKind;
  direction?: 'inbound' | 'outbound';
  subject: string;
  content?: string;
  occurredAt?: string;
  durationMinutes?: number;
  outcome?: 'positive' | 'neutral' | 'negative' | 'pending';
  followUpDate?: string;
  followUpNotes?: string;
  warnings?: string[];
}
export interface OpportunityProposalPayload {
  name: string;
  customerId?: string;
  description?: string;
  value?: number;
  stageId?: string;
  expectedCloseDate?: string;
  nextStep?: string;
  nextStepDate?: string;
  source?: string;
  warnings?: string[];
}
export interface TicketProposalPayload {
  title: string;
  description?: string;
  customerId?: string;
  priority: 'low' | 'normal' | 'high' | 'critical';
  category?: string;
  warnings?: string[];
}

interface ProposalBase {
  id: string;
  status: ProposalStatus;
  title: string;
  reason: string | null;
  sources: ProposalSource[];
  customerId: string | null;
  customerName: string | null;
  customerColor: string | null;
  customerLogoUrl: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
  ticketTitle: string | null;
  projectName: string | null;
  tokenName: string | null;
  batchId: string | null;
  resultRef: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  createdAt: string;
  expiresAt: string | null;
  ownerId: string;
  ownerName: string | null;
}
export type Proposal =
  | (ProposalBase & { type: 'time_entry'; payload: TimeEntryProposalPayload })
  | (ProposalBase & { type: 'ticket_comment'; payload: CommentProposalPayload })
  | (ProposalBase & { type: 'customer_note'; payload: NoteProposalPayload })
  | (ProposalBase & { type: 'invoice'; payload: InvoiceProposalPayload })
  | (ProposalBase & { type: 'task'; payload: TaskProposalPayload })
  | (ProposalBase & { type: 'interaction'; payload: InteractionProposalPayload })
  | (ProposalBase & { type: 'opportunity'; payload: OpportunityProposalPayload })
  | (ProposalBase & { type: 'ticket'; payload: TicketProposalPayload });

export interface CustomerNote {
  id: string;
  category: NoteCategory;
  content: string;
  createdAt: string;
  updatedAt: string;
  authorName: string | null;
  viaAgent: boolean;
}

const stripNulls = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

export const agentApi = {
  proposals: async (status: 'pending' | 'history' = 'pending'): Promise<{ success: boolean; data: Proposal[] }> =>
    authFetch(`/agent/proposals?status=${status}`),
  pendingCount: async (): Promise<{ success: boolean; data: { pending: number } }> =>
    authFetch('/agent/proposals/count'),
  /** Rechnungs-Vorschlag als erledigt vermerken — NACHDEM die Rechnung im normalen Dialog angelegt wurde. */
  approveInvoice: async (id: string, invoiceNumber?: string): Promise<{ success: boolean }> =>
    authFetch(`/agent/proposals/${encodeURIComponent(id)}/approve-invoice`, { method: 'POST', body: JSON.stringify(invoiceNumber ? { invoiceNumber } : {}) }),
  reject: async (id: string, note?: string): Promise<{ success: boolean }> =>
    authFetch(`/agent/proposals/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify(note ? { note } : {}) }),

  /** Zeit-Vorschlag übernehmen — über den normalen Zeiteintrags-Endpunkt. */
  approveTimeEntry: async (id: string, p: TimeEntryProposalPayload, clientId: string): Promise<{ success: boolean; data: TimeEntry }> => {
    const { warnings: _w, ...rest } = p;
    void _w;
    return authFetch('/entries', {
      method: 'POST',
      body: JSON.stringify({ ...stripNulls(rest), isRunning: false, proposalId: id, clientId }),
    });
  },
  /** Kommentar-Vorschlag übernehmen — über den normalen Kommentar-Endpunkt. */
  approveComment: async (id: string, p: CommentProposalPayload): Promise<{ success: boolean }> =>
    authFetch(`/tickets/${encodeURIComponent(p.ticketId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content: p.content, isInternal: p.isInternal, notifyCustomer: !p.isInternal, proposalId: id }),
    }),
  /** Aufgabe übernehmen — über POST /tasks. */
  approveTask: async (id: string, p: TaskProposalPayload): Promise<{ success: boolean }> =>
    authFetch('/tasks', {
      method: 'POST',
      body: JSON.stringify(stripNulls({
        title: p.title, description: p.description, priority: p.priority, dueDate: p.dueDate,
        customerId: p.customerId, ticketId: p.ticketId, estimatedMinutes: p.estimatedMinutes, proposalId: id,
      })),
    }),
  /** CRM-Eintrag übernehmen — über POST /interactions. */
  approveInteraction: async (id: string, p: InteractionProposalPayload): Promise<{ id: string }> =>
    authFetch('/interactions', {
      method: 'POST',
      body: JSON.stringify(stripNulls({
        customer_id: p.customerId, type: p.kind, direction: p.direction, subject: p.subject, content: p.content,
        occurred_at: p.occurredAt, duration_minutes: p.durationMinutes, outcome: p.outcome,
        follow_up_required: !!p.followUpDate, follow_up_date: p.followUpDate, follow_up_notes: p.followUpNotes,
        proposalId: id,
      })),
    }),
  /** Verkaufschance übernehmen — über POST /opportunities. */
  approveOpportunity: async (id: string, p: OpportunityProposalPayload): Promise<{ id: string }> =>
    authFetch('/opportunities', {
      method: 'POST',
      body: JSON.stringify(stripNulls({
        name: p.name, customer_id: p.customerId, description: p.description, value: p.value, stage_id: p.stageId,
        expected_close_date: p.expectedCloseDate, next_step: p.nextStep, next_step_date: p.nextStepDate, source: p.source,
        proposalId: id,
      })),
    }),
  /** Ticket übernehmen — über POST /tickets (ohne Kunde = intern). */
  approveTicket: async (id: string, p: TicketProposalPayload): Promise<{ success: boolean; data: { id: string; ticketNumber: string } }> =>
    authFetch('/tickets', {
      method: 'POST',
      body: JSON.stringify(stripNulls({
        title: p.title, description: p.description, customerId: p.customerId, priority: p.priority, category: p.category, proposalId: id,
      })),
    }),
  approveNote: async (id: string, edits: { category?: NoteCategory; content?: string }): Promise<{ success: boolean }> =>
    authFetch(`/agent/proposals/${encodeURIComponent(id)}/approve-note`, { method: 'POST', body: JSON.stringify(edits) }),

  notes: async (customerId: string): Promise<{ success: boolean; data: CustomerNote[] }> =>
    authFetch(`/agent/customers/${encodeURIComponent(customerId)}/notes`),
  createNote: async (customerId: string, input: { category: NoteCategory; content: string }): Promise<{ success: boolean }> =>
    authFetch(`/agent/customers/${encodeURIComponent(customerId)}/notes`, { method: 'POST', body: JSON.stringify(input) }),
  updateNote: async (id: string, input: { category: NoteCategory; content: string }): Promise<{ success: boolean }> =>
    authFetch(`/agent/notes/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }),
  deleteNote: async (id: string): Promise<{ success: boolean }> =>
    authFetch(`/agent/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
