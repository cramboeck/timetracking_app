import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bot, Play } from 'lucide-react';
import { Ticket, TicketComment, TicketStatus, TicketPriority, TicketResolutionType, TicketTask, Customer, Project, TimeEntry, Task } from '../types';
import { tasksApi, ticketsApi, TicketTag, CannedResponse, TicketActivity, TicketAttachment, organizationsApi, OrganizationMember, aiApi, AISuggestion, microsoft365Api, TicketEmail, contractsApi, Contract } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { addPendingComment, isRetryableError } from '../utils/offlineStorage';
import { ConfirmDialog } from './ConfirmDialog';
import { TicketMergeDialog } from './TicketMergeDialog';
import { useToast, useConfirm } from '../contexts/UIContext';

// Import sub-components
import {
  TicketHeader,
  TicketMetadata,
  TicketDescription,
  TicketTasks,
  TicketAttachments,
  TicketComposer,
  TicketActivityStream,
  TicketAIPanel,
  TicketMetaInfo,
  TicketDeviceLink,
  TicketOrders,
  TicketNinjaInfo,
  SolutionModal,
} from './ticket-detail';

interface TicketDetailProps {
  ticketId: string;
  customers: Customer[];
  projects: Project[];
  onBack: () => void;
  onStartTimer: (ticket: Ticket) => void;
  onTicketDeleted: () => void;
}

export const TicketDetail = ({ ticketId, customers, onBack, onStartTimer, onTicketDeleted }: TicketDetailProps) => {
  const queryClient = useQueryClient();
  const showToast = useToast();
  const confirm = useConfirm();
  const { currentUser } = useAuth();

  // Edit mode
  const [isEditing, setIsEditing] = useState(false);
  const [composeRequest, setComposeRequest] = useState<{ mode: 'note' | 'reply'; seq: number } | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editStatus, setEditStatus] = useState<TicketStatus>('open');
  const [editPriority, setEditPriority] = useState<TicketPriority>('normal');

  // Delete/Archive dialogs
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);

  // Merge
  const [showMergeDialog, setShowMergeDialog] = useState(false);

  // Solution Modal
  const [showSolutionModal, setShowSolutionModal] = useState(false);
  const [solutionText, setSolutionText] = useState('');
  const [resolutionType, setResolutionType] = useState<TicketResolutionType>('solved');

  // AI Assistant — UI toggles. Data flows via useQuery.
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Lazy-load gates for sections that fetch on demand

  // Local upload state (mutation isPending isn't quite right while reading FormData)
  const [uploadingFiles, setUploadingFiles] = useState(false);

  // ─── Reads ─────────────────────────────────────────────────────────────────

  type TicketWithRelations = Ticket & {
    comments?: TicketComment[];
    timeEntries?: TimeEntry[];
  };

  const ticketQuery = useQuery({
    queryKey: ['ticket', ticketId],
    queryFn: async () => {
      const res = await ticketsApi.getById(ticketId);
      const data = res.data as TicketWithRelations;
      // Seed edit fields whenever we load fresh ticket data
      setEditTitle(data.title);
      setEditDescription(data.description || '');
      setEditStatus(data.status);
      setEditPriority(data.priority);
      return data;
    },
  });
  const ticket = ticketQuery.data ?? null;
  const comments: TicketComment[] = ticket?.comments ?? [];
  const timeEntries: TimeEntry[] = ticket?.timeEntries ?? [];
  const loading = ticketQuery.isLoading;
  const error = ticketQuery.error ? 'Fehler beim Laden des Tickets' : null;
  const loadTicket = () => ticketQuery.refetch();

  const ticketTagsQuery = useQuery({
    queryKey: ['ticket', ticketId, 'tags'],
    queryFn: async () => (await ticketsApi.getTicketTags(ticketId)).data as TicketTag[],
  });
  const ticketTags = ticketTagsQuery.data ?? [];

  // Fetch customer contracts (for maintenance contract display)
  const customerContractsQuery = useQuery({
    queryKey: ['contracts', 'customer', ticket?.customerId],
    queryFn: async () => {
      if (!ticket?.customerId) return [];
      const res = await contractsApi.getContractsByCustomer(ticket.customerId);
      return res.success ? res.data : [];
    },
    enabled: !!ticket?.customerId,
    staleTime: 5 * 60_000,
  });
  const activeContract = (customerContractsQuery.data ?? []).find(
    (c: Contract) => c.status === 'active'
  );

  const userRoleQuery = useQuery({
    queryKey: ['org', 'current'],
    queryFn: async () => (await organizationsApi.getCurrent()).data,
    staleTime: 5 * 60_000,
  });
  const userRole: string | null = userRoleQuery.data?.user_role ?? null;

  const allTagsQuery = useQuery({
    queryKey: ['tickets', 'allTags'],
    queryFn: async () => (await ticketsApi.getTags()).data as TicketTag[],
  });
  const allTags = allTagsQuery.data ?? [];

  const cannedResponsesQuery = useQuery({
    queryKey: ['tickets', 'cannedResponses'],
    queryFn: async () => (await ticketsApi.getCannedResponses()).data as CannedResponse[],
    staleTime: 5 * 60_000,
  });
  const cannedResponses = cannedResponsesQuery.data ?? [];

  const attachmentsQuery = useQuery({
    queryKey: ['ticket', ticketId, 'attachments'],
    queryFn: async () => (await ticketsApi.getAttachments(ticketId)).data as TicketAttachment[],
  });
  const attachments = attachmentsQuery.data ?? [];

  const tasksQuery = useQuery({
    queryKey: ['ticket', ticketId, 'tasks'],
    queryFn: async () => (await ticketsApi.getTasks(ticketId)).data as TicketTask[],
  });
  const tasks = tasksQuery.data ?? [];
  const loadingTasks = tasksQuery.isLoading;

  const activitiesQuery = useQuery({
    queryKey: ['ticket', ticketId, 'activities'],
    queryFn: async () => (await ticketsApi.getActivities(ticketId)).data as TicketActivity[],
  });
  const activities = activitiesQuery.data ?? [];
  const loadingActivities = activitiesQuery.isFetching;

  const ticketEmailsQuery = useQuery({
    queryKey: ['ticket', ticketId, 'emails'],
    queryFn: async () => {
      const res = await microsoft365Api.getTicketEmails(ticketId);
      return (res.success ? res.data || [] : []) as TicketEmail[];
    },
    enabled: !!ticket,
  });
  const ticketEmails = ticketEmailsQuery.data ?? [];
  const loadingEmails = ticketEmailsQuery.isFetching;

  const teamMembersQuery = useQuery({
    queryKey: ['teamMembers', 'current'],
    queryFn: async () => {
      const orgResponse = await organizationsApi.getCurrent();
      if (!orgResponse.success || !orgResponse.data) return [] as OrganizationMember[];
      const membersResponse = await organizationsApi.getMembers(orgResponse.data.id);
      return (membersResponse.success ? membersResponse.data : []) as OrganizationMember[];
    },
    staleTime: 5 * 60_000,
  });
  const teamMembers = teamMembersQuery.data ?? [];

  const aiConfigQuery = useQuery({
    queryKey: ['ai', 'config'],
    queryFn: async () => (await aiApi.getConfig()).data,
    staleTime: 5 * 60_000,
  });
  const aiConfigured = Boolean(aiConfigQuery.data?.enabled && aiConfigQuery.data?.hasApiKey);

  const aiSuggestionsQuery = useQuery({
    queryKey: ['ticket', ticketId, 'aiSuggestions'],
    queryFn: async () => (await aiApi.getSuggestions(ticketId)).data || [],
    enabled: showAiPanel,
  });
  const aiSuggestions = aiSuggestionsQuery.data ?? [];

  // ─── Mutations ─────────────────────────────────────────────────────────────

  const setTicketTagsCache = (data: TicketTag[]) =>
    queryClient.setQueryData<TicketTag[]>(['ticket', ticketId, 'tags'], data);

  const addTagMutation = useMutation({
    mutationFn: (tagId: string) => ticketsApi.addTagToTicket(ticketId, tagId),
    onSuccess: (res) => setTicketTagsCache(res.data),
    onError: (err) => console.error('Failed to add tag:', err),
  });

  const removeTagMutation = useMutation({
    mutationFn: (tagId: string) => ticketsApi.removeTagFromTicket(ticketId, tagId),
    onSuccess: (res) => setTicketTagsCache(res.data),
    onError: (err) => console.error('Failed to remove tag:', err),
  });

  const createTagMutation = useMutation({
    mutationFn: (name: string) => {
      const colors = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];
      const randomColor = colors[Math.floor(Math.random() * colors.length)];
      return ticketsApi.createTag({ name, color: randomColor });
    },
    onSuccess: (res) => {
      queryClient.setQueryData<TicketTag[]>(['tickets', 'allTags'], (prev) =>
        prev ? [...prev, res.data] : [res.data]
      );
      addTagMutation.mutate(res.data.id);
    },
    onError: (err) => console.error('Failed to create tag:', err),
  });

  const handleAddTag = (tagId: string) => addTagMutation.mutate(tagId);
  const handleRemoveTag = (tagId: string) => removeTagMutation.mutate(tagId);
  const handleCreateTag = (name: string) => createTagMutation.mutate(name);

  const setTicketCache = (data: TicketWithRelations) =>
    queryClient.setQueryData<TicketWithRelations>(['ticket', ticketId], (prev) =>
      prev ? { ...prev, ...data } : data
    );

  const updateTicketMutation = useMutation({
    mutationFn: (payload: Parameters<typeof ticketsApi.update>[1]) =>
      ticketsApi.update(ticketId, payload),
    onSuccess: (res) => {
      setTicketCache(res.data);
      queryClient.invalidateQueries({ queryKey: ['tickets'] });
    },
    onError: (err) => {
      console.error('Failed to update ticket:', err);
      showToast('Fehler beim Speichern des Tickets', 'error');
    },
  });

  const handleAssign = (assignedToUserId: string | null) => {
    updateTicketMutation.mutate({ assignedToUserId }, {
      onSuccess: () => {
        if (!assignedToUserId) {
          showToast('Zuweisung entfernt', 'success');
          return;
        }
        if (assignedToUserId === currentUser?.id) {
          showToast('Ticket dir zugewiesen', 'success');
          return;
        }
        const member = teamMembers.find(m => m.user_id === assignedToUserId);
        showToast(`Ticket ${member?.display_name || member?.username || 'Bearbeiter'} zugewiesen`, 'success');
      },
    });
  };
  // Tastenkürzel aus Tickets.tsx: A = Mir zuweisen, N = Notiz, R = Antwort
  useEffect(() => {
    const onShortcut = (e: Event) => {
      const action = (e as CustomEvent<string>).detail;
      if (action === 'note' || action === 'reply') {
        setComposeRequest(prev => ({ mode: action, seq: (prev?.seq ?? 0) + 1 }));
      } else if (action === 'assign_me' && currentUser?.id && ticket?.assignedToUserId !== currentUser.id) {
        handleAssign(currentUser.id);
      }
    };
    window.addEventListener('rbf-ticket-shortcut', onShortcut);
    return () => window.removeEventListener('rbf-ticket-shortcut', onShortcut);
  });


  const handleSaveEdit = () => {
    if (!ticket) return;

    // Check if we're closing the ticket and need solution
    if (editStatus === 'closed' && ticket.status !== 'closed') {
      setSolutionText(ticket.solution || '');
      setResolutionType(ticket.resolutionType || 'solved');
      setShowSolutionModal(true);
      return;
    }

    updateTicketMutation.mutate(
      {
        title: editTitle,
        description: editDescription,
        status: editStatus,
        priority: editPriority,
      },
      { onSuccess: () => setIsEditing(false) }
    );
  };

  const handleCancelEdit = () => {
    if (ticket) {
      setIsEditing(false);
      setEditTitle(ticket.title);
      setEditDescription(ticket.description || '');
      setEditStatus(ticket.status);
      setEditPriority(ticket.priority);
    }
  };

  const saveSolutionMutation = useMutation({
    mutationFn: () =>
      ticketsApi.update(ticketId, {
        status: 'closed',
        solution: solutionText.trim(),
        resolutionType: resolutionType,
      }),
    onSuccess: (res) => {
      setTicketCache(res.data);
      queryClient.invalidateQueries({ queryKey: ['tickets'] });
      setIsEditing(false);
      setShowSolutionModal(false);
      setSolutionText('');
      showToast('Ticket erfolgreich geschlossen', 'success');
    },
    onError: (err: any) => {
      console.error('Failed to save solution:', err);
      const errorMessage = err?.message || 'Fehler beim Speichern der Lösung';
      showToast(errorMessage, 'error');
    },
  });
  const savingSolution = saveSolutionMutation.isPending;

  const handleSaveSolution = () => {
    if (!ticket || !solutionText.trim()) return;
    saveSolutionMutation.mutate();
  };

  const addCommentMutation = useMutation({
    // Offline sofort scheitern lassen statt TanStack-Pause (networkMode
    // 'online' hielte den Promise offen — beim Reload wäre der Kommentar
    // weg). Der Fehler landet im Catch von handleAddComment → Offline-Queue.
    networkMode: 'always',
    mutationFn: (vars: { content: string; isInternal: boolean; notifyCustomer: boolean; replyViaEmail: boolean }) =>
      ticketsApi.addComment(ticketId, vars.content, {
        isInternal: vars.isInternal,
        notifyCustomer: vars.notifyCustomer,
        replyViaEmail: vars.replyViaEmail,
      }),
    onSuccess: (res, vars) => {
      // Append comment optimistically into the ticket cache so SLA bar / list re-renders instantly
      queryClient.setQueryData<TicketWithRelations>(['ticket', ticketId], (prev) =>
        prev ? { ...prev, comments: [...(prev.comments ?? []), res.data] } : prev
      );
      // For public replies, refetch to pick up first_response_at (SLA tracking)
      if (!vars.isInternal) ticketQuery.refetch();
      // Graph-Reply angefordert, aber Versand fehlgeschlagen → deutlich melden
      // (vorher fire-and-forget: Kommentar gespeichert, Mail ging still nie raus)
      if (vars.replyViaEmail && res.emailReplySent === false) {
        showToast('Kommentar gespeichert, aber die E-Mail-Antwort konnte NICHT versendet werden. Bitte den Kunden auf anderem Weg informieren.', 'error', 10000);
      } else if (vars.replyViaEmail && res.emailReplySent) {
        showToast('Antwort per E-Mail an den Kunden gesendet', 'success');
      }
    },
  });

  const handleAddComment = async (content: string, isInternal: boolean, notifyCustomer: boolean, replyViaEmail: boolean) => {
    try {
      await addCommentMutation.mutateAsync({ content, isInternal, notifyCustomer, replyViaEmail });
    } catch (error) {
      // Offline / Server nicht erreichbar: Kommentar in die Offline-Queue —
      // gleiche clientId-Idempotenz wie bei Zeiteinträgen. Bei permanenten
      // Fehlern (4xx) bleibt der Text im Formular stehen.
      if (isRetryableError(error)) {
        addPendingComment({
          clientId: crypto.randomUUID(),
          ticketId,
          ticketNumber: ticket?.ticketNumber,
          content,
          isInternal,
          notifyCustomer,
          replyViaEmail,
        });
        showToast('Keine Verbindung — der Kommentar wird automatisch gesendet, sobald du wieder online bist.', 'info', 6000);
        return; // Formular darf leeren, der Kommentar ist gesichert
      }
      const message = error instanceof Error ? error.message : 'Unbekannter Fehler';
      showToast(`Kommentar konnte nicht gespeichert werden: ${message}`, 'error');
      throw error;
    }
  };

  const deleteMutation = useMutation({
    mutationFn: () => ticketsApi.delete(ticketId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tickets'] });
      setShowDeleteConfirm(false);
      onTicketDeleted();
    },
    onError: (err) => {
      console.error('Failed to delete ticket:', err);
      showToast('Fehler beim Loeschen des Tickets', 'error');
      setShowDeleteConfirm(false);
    },
  });
  const deleting = deleteMutation.isPending;
  const handleDelete = () => deleteMutation.mutate();

  const archiveMutation = useMutation({
    mutationFn: (status: 'archived' | 'open') => ticketsApi.update(ticketId, { status }),
    onSuccess: (res, status) => {
      setTicketCache(res.data);
      setEditStatus(status);
      queryClient.invalidateQueries({ queryKey: ['tickets'] });
      if (status === 'archived') setShowArchiveConfirm(false);
    },
    onError: (err, status) => {
      console.error(`Failed to ${status === 'archived' ? 'archive' : 'restore'} ticket:`, err);
      showToast(status === 'archived' ? 'Fehler beim Archivieren des Tickets' : 'Fehler beim Wiederherstellen des Tickets', 'error');
    },
  });
  const archiving = archiveMutation.isPending;
  const handleArchive = () => archiveMutation.mutate('archived');
  const handleRestore = () => archiveMutation.mutate('open');

  // Quick status change (without entering edit mode)
  const handleQuickStatusChange = (newStatus: TicketStatus) => {
    if (!ticket || newStatus === ticket.status) return;

    // If closing, require solution
    if (newStatus === 'closed' && ticket.status !== 'closed') {
      setSolutionText(ticket.solution || '');
      setResolutionType(ticket.resolutionType || 'solved');
      setShowSolutionModal(true);
      setEditStatus('closed');
      return;
    }

    updateTicketMutation.mutate({ status: newStatus });
  };

  // Quick priority change (without entering edit mode)
  const handleQuickPriorityChange = (newPriority: TicketPriority) => {
    if (!ticket || newPriority === ticket.priority) return;
    updateTicketMutation.mutate({ priority: newPriority });
  };

  // Aufgaben aus „Aufgaben“ (tasks.ticket_id = dieses Ticket) — zweite Quelle
  // neben ticket_tasks. Key liegt unter ['tasks'], damit jede Aenderung im
  // TaskHub (und invalidateTasksOverview hier) ihn mit auffrischt.
  const linkedTasksQuery = useQuery({
    queryKey: ['tasks', 'list', 'ticket-linked', ticketId],
    queryFn: async () => (await tasksApi.getAll({ ticketId, source: 'standalone', view: 'all', includeCompleted: true })).data ?? [],
    staleTime: 30_000,
  });
  const linkedToggleMutation = useMutation({
    mutationFn: (task: Task) =>
      tasksApi.update(task.id, { status: task.status === 'completed' ? 'pending' : 'completed' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['tasks'] }),
  });

  // Task handlers — write through setQueryData so the UI stays instant; also
  // invalidate the global ['tasks'] key so the TaskHub picks up changes.
  const tasksKey = ['ticket', ticketId, 'tasks'] as const;
  const writeTasks = (updater: (prev: TicketTask[]) => TicketTask[]) =>
    queryClient.setQueryData<TicketTask[]>(tasksKey, (prev) => updater(prev ?? []));
  const invalidateTasksOverview = () =>
    queryClient.invalidateQueries({ queryKey: ['tasks'] });

  const handleAddTask = async (title: string, visible: boolean, dueDate?: string | null, assignedTo?: string | null) => {
    const response = await ticketsApi.createTask(ticketId, { title, visibleToCustomer: visible, dueDate, assignedTo: assignedTo || undefined });
    writeTasks((prev) => [...prev, response.data]);
    invalidateTasksOverview();
  };

  const handleToggleTask = async (task: TicketTask) => {
    const response = await ticketsApi.updateTask(ticketId, task.id, { completed: !task.completed });
    writeTasks((prev) => prev.map((t) => (t.id === task.id ? response.data : t)));
    invalidateTasksOverview();
  };

  const handleToggleTaskVisibility = async (task: TicketTask) => {
    const response = await ticketsApi.updateTask(ticketId, task.id, {
      visibleToCustomer: !task.visibleToCustomer,
    });
    writeTasks((prev) => prev.map((t) => (t.id === task.id ? response.data : t)));
    invalidateTasksOverview();
  };

  const handleUpdateTask = async (taskId: string, title: string, dueDate?: string | null, assignedTo?: string | null) => {
    const response = await ticketsApi.updateTask(ticketId, taskId, { title, dueDate, assignedTo });
    writeTasks((prev) => prev.map((t) => (t.id === taskId ? response.data : t)));
    invalidateTasksOverview();
  };

  const handleDeleteTask = async (taskId: string) => {
    await ticketsApi.deleteTask(ticketId, taskId);
    writeTasks((prev) => prev.filter((t) => t.id !== taskId));
    invalidateTasksOverview();
  };

  const handleReorderTasks = async (taskIds: string[]) => {
    await ticketsApi.reorderTasks(ticketId, taskIds);
    queryClient.invalidateQueries({ queryKey: tasksKey });
  };

  // Attachment handlers
  const attachmentsKey = ['ticket', ticketId, 'attachments'] as const;
  const writeAttachments = (updater: (prev: TicketAttachment[]) => TicketAttachment[]) =>
    queryClient.setQueryData<TicketAttachment[]>(attachmentsKey, (prev) => updater(prev ?? []));

  const handleUploadFiles = async (files: FileList) => {
    try {
      setUploadingFiles(true);
      const formData = new FormData();
      Array.from(files).forEach(file => {
        formData.append('files', file);
      });
      const result = await ticketsApi.uploadAttachments(ticketId, formData);
      writeAttachments((prev) => [...prev, ...result.data]);
    } catch (err: any) {
      console.error('Failed to upload files:', err);
      // Server liefert konkrete Gründe (Datei zu groß, Dateityp nicht
      // erlaubt, zu viele Dateien) — die sollen beim User ankommen.
      showToast(err?.message || 'Fehler beim Hochladen der Dateien', 'error');
    } finally {
      setUploadingFiles(false);
    }
  };

  const deleteAttachmentMutation = useMutation({
    mutationFn: (attachmentId: string) => ticketsApi.deleteAttachment(ticketId, attachmentId),
    onSuccess: (_res, attachmentId) => {
      writeAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
    },
    onError: (err) => {
      console.error('Failed to delete attachment:', err);
      showToast('Fehler beim Loeschen des Anhangs', 'error');
    },
  });
  const handleDeleteAttachment = async (attachmentId: string) => {
    const ok = await confirm({
      title: 'Anhang loeschen?',
      message: 'Anhang wirklich loeschen?',
      confirmText: 'Loeschen',
      variant: 'danger',
    });
    if (!ok) return;
    await deleteAttachmentMutation.mutateAsync(attachmentId);
  };

  // Device link handler
  const handleAssetChange = async (assetId: string | null) => {
    try {
      await updateTicketMutation.mutateAsync({ assetId });
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      showToast(assetId ? 'Gerät verknüpft' : 'Geräteverknüpfung entfernt', 'success');
    } catch {
      showToast('Gerät konnte nicht verknüpft werden', 'error');
    }
  };


  // AI handlers
  const aiSuggestionsKey = ['ticket', ticketId, 'aiSuggestions'] as const;

  const generateAiMutation = useMutation({
    mutationFn: (suggestionType: 'solution' | 'category' | 'priority' | 'response') =>
      aiApi.generateSuggestion(ticketId, suggestionType),
    onMutate: () => setAiError(null),
    onSuccess: (response) => {
      if (response.success && response.data) {
        queryClient.setQueryData<AISuggestion[]>(aiSuggestionsKey, (prev) => [response.data, ...(prev ?? [])]);
      }
    },
    onError: (err: any) => setAiError(err.message || 'Fehler beim Generieren des Vorschlags'),
  });
  const loadingAiSuggestion = generateAiMutation.isPending;
  const generateAiSuggestion = (suggestionType: 'solution' | 'category' | 'priority' | 'response') =>
    generateAiMutation.mutate(suggestionType);

  const feedbackMutation = useMutation({
    mutationFn: (vars: { suggestionId: string; isHelpful: boolean }) =>
      aiApi.markSuggestionFeedback(vars.suggestionId, vars.isHelpful),
    onSuccess: () => aiSuggestionsQuery.refetch(),
    onError: (err) => console.error('Failed to mark feedback:', err),
  });
  const handleSuggestionFeedback = (suggestionId: string, isHelpful: boolean) =>
    feedbackMutation.mutate({ suggestionId, isHelpful });

  const applyResponseSuggestion = (_content: string) => {
    // This will be handled via the comment component's internal state
    // We trigger this by scrolling to the comment area
    document.querySelector('textarea[placeholder*="Kommentar"]')?.scrollIntoView({ behavior: 'smooth' });
  };

  const applyPrioritySuggestion = async (content: string) => {
    if (!ticket) return;

    const priorities: Record<string, TicketPriority> = {
      'kritisch': 'critical',
      'critical': 'critical',
      'hoch': 'high',
      'high': 'high',
      'normal': 'normal',
      'medium': 'normal',
      'mittel': 'normal',
      'niedrig': 'low',
      'low': 'low',
      'gering': 'low',
    };

    const lowerContent = content.toLowerCase();
    let detectedPriority: TicketPriority | null = null;

    for (const [keyword, priority] of Object.entries(priorities)) {
      if (lowerContent.includes(keyword)) {
        detectedPriority = priority;
        break;
      }
    }

    if (detectedPriority) {
      updateTicketMutation.mutate(
        { priority: detectedPriority },
        { onSuccess: () => setEditPriority(detectedPriority) }
      );
    }
  };

  const copySuggestionToClipboard = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
    } catch (err) {
      console.error('Failed to copy to clipboard:', err);
    }
  };

  // Loading state
  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent-primary"></div>
      </div>
    );
  }

  // Error state
  if (error || !ticket) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-gray-500 dark:text-dark-400">
        <p>{error || 'Ticket nicht gefunden'}</p>
        <button onClick={onBack} className="mt-2 text-accent-primary hover:underline">
          Zurueck zur Liste
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <TicketHeader
        ticket={ticket}
        ticketTags={ticketTags}
        allTags={allTags}
        userRole={userRole}
        isEditing={isEditing}
        editTitle={editTitle}
        editDescription={editDescription}
        editStatus={editStatus}
        editPriority={editPriority}
        archiving={archiving}
        saving={updateTicketMutation.isPending}
        onBack={onBack}
        onToggleEdit={() => setIsEditing(!isEditing)}
        onEditTitleChange={setEditTitle}
        onEditDescriptionChange={setEditDescription}
        onEditStatusChange={setEditStatus}
        onEditPriorityChange={setEditPriority}
        onSaveEdit={handleSaveEdit}
        onCancelEdit={handleCancelEdit}
        onRestore={handleRestore}
        onShowArchiveConfirm={() => setShowArchiveConfirm(true)}
        onShowDeleteConfirm={() => setShowDeleteConfirm(true)}
        onShowMergeDialog={() => setShowMergeDialog(true)}
        onAddTag={handleAddTag}
        onRemoveTag={handleRemoveTag}
        onCreateTag={handleCreateTag}
        onQuickStatusChange={handleQuickStatusChange}
        onQuickPriorityChange={handleQuickPriorityChange}
      />

      {/* Content - Desktop: Two columns, Mobile: Single column */}
      <div className="flex-1 overflow-y-auto">
        {/* Mobile: Timer-Start ganz oben — die Sidebar mit dem grossen Knopf
            steht dort erst unter Beschreibung, Anhaengen und Kommentaren */}
        <div className="lg:hidden px-4 pt-4">
          <button
            type="button"
            onClick={() => onStartTimer(ticket)}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 text-white text-sm font-medium"
          >
            <Play size={16} /> Timer für dieses Ticket starten
          </button>
        </div>
        <div className="p-4 sm:p-6 lg:flex lg:gap-6">

          {/* Main Content Column */}
          <div className="lg:flex-1 lg:min-w-0 space-y-6">
            {/* Description and Solution */}
            <TicketDescription
              ticket={ticket}
              isEditing={isEditing}
              editDescription={editDescription}
              onEditDescriptionChange={setEditDescription}
            />

            {/* Attachments */}
            <TicketAttachments
              attachments={attachments}
              uploadingFiles={uploadingFiles}
              onUploadFiles={handleUploadFiles}
              onDeleteAttachment={handleDeleteAttachment}
            />

            {/* Eingabe: Arbeitsnotiz | Antwort an Kunden */}
            <TicketComposer
              ticket={ticket}
              customers={customers}
              cannedResponses={cannedResponses}
              onAddComment={handleAddComment}
              request={composeRequest}
            />

            {/* EIN Verlauf: Kommentare, E-Mails, Änderungen, Zeiten */}
            <TicketActivityStream
              comments={comments}
              emails={ticketEmails}
              activities={activities}
              timeEntries={timeEntries}
              loading={loadingActivities || loadingEmails}
            />
          </div>

          {/* Sidebar - Desktop: rechts sticky, Mobile: unter dem Inhalt */}
          <div className="lg:w-80 xl:w-96 lg:flex-shrink-0 space-y-4 mt-6 lg:mt-0">
            <div className="lg:sticky lg:top-0 space-y-4 lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto">
              {/* Metadata (info cards, SLA, timer button) */}
              <TicketMetadata
                ticket={ticket}
                customers={customers}
                timeEntries={timeEntries}
                activeContract={activeContract}
                onStartTimer={onStartTimer}
                teamMembers={teamMembers}
                currentUserId={currentUser?.id}
                onAssign={handleAssign}
                assigning={updateTicketMutation.isPending}
                onCategoryChange={(category) => updateTicketMutation.mutate({ category }, {
                  onSuccess: () => showToast(category ? `Bereich „${category}" gesetzt` : 'Bereich entfernt', 'success'),
                })}
              />

              {/* NinjaRMM Alert Info - for tickets from NinjaRMM */}
              {(ticket.source === 'ninja_alert' || ticket.source === 'ninja_webhook') && ticket.deviceId && (
                <TicketNinjaInfo
                  deviceId={ticket.deviceId}
                  ninjaAlertId={ticket.ninjaAlertId}
                  deviceName={ticket.deviceName}
                />
              )}

              {/* Tasks - now in sidebar, collapsible */}
              <TicketTasks
                ticketId={ticketId}
                tasks={tasks}
                loadingTasks={loadingTasks}
                teamMembers={teamMembers}
                onAddTask={handleAddTask}
                onToggleTask={handleToggleTask}
                onToggleTaskVisibility={handleToggleTaskVisibility}
                onUpdateTask={handleUpdateTask}
                onDeleteTask={handleDeleteTask}
                onReorderTasks={handleReorderTasks}
                linkedTasks={linkedTasksQuery.data ?? []}
                onToggleLinkedTask={(task) => linkedToggleMutation.mutate(task)}
              />

              {/* Geraet (AS-2): Assets aus der Geraeteverwaltung, NinjaOne optional */}
              <TicketDeviceLink
                customerId={ticket.customerId}
                linkedAssetId={ticket.assetId ?? null}
                linkedDeviceId={ticket.deviceId}
                onAssetChange={handleAssetChange}
              />

              {/* Bestellungen (WE-1): Referenz fürs Bestellen + Lieferstand */}
              <TicketOrders ticketId={ticket.id} />

              {/* AI Assistant Button */}
              {aiConfigured && (
                <button
                  onClick={() => {
                    if (!showAiPanel) {
                      aiSuggestionsQuery.refetch();
                    }
                    setShowAiPanel(!showAiPanel);
                  }}
                  className={`w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg font-medium transition-colors ${
                    showAiPanel
                      ? 'bg-purple-600 hover:bg-purple-700 text-white'
                      : 'bg-purple-100 hover:bg-purple-200 text-purple-700 dark:bg-purple-900/30 dark:hover:bg-purple-900/50 dark:text-purple-300'
                  }`}
                >
                  <Bot size={20} />
                  KI-Assistent {showAiPanel ? 'ausblenden' : 'anzeigen'}
                </button>
              )}

              {/* AI Assistant Panel */}
              {showAiPanel && aiConfigured && (
                <TicketAIPanel
                  suggestions={aiSuggestions}
                  loading={loadingAiSuggestion}
                  error={aiError}
                  onGenerateSuggestion={generateAiSuggestion}
                  onFeedback={handleSuggestionFeedback}
                  onApplyResponse={applyResponseSuggestion}
                  onApplyPriority={applyPrioritySuggestion}
                  onApplySolution={(content) => {
                    setSolutionText(content);
                    setShowSolutionModal(true);
                  }}
                  onCopy={copySuggestionToClipboard}
                />
              )}

              {/* Meta Info */}
              <TicketMetaInfo ticket={ticket} />
            </div>
          </div>
        </div>
      </div>

      {/* Dialogs */}
      <ConfirmDialog
        isOpen={showArchiveConfirm}
        onClose={() => setShowArchiveConfirm(false)}
        onConfirm={handleArchive}
        title="Ticket archivieren"
        message={`Moechtest du das Ticket "${ticket.ticketNumber}" archivieren? Du kannst es jederzeit wiederherstellen.`}
        confirmText={archiving ? 'Archivieren...' : 'Archivieren'}
        variant="info"
      />

      <ConfirmDialog
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDelete}
        title="Ticket loeschen"
        message={`Moechtest du das Ticket "${ticket.ticketNumber}" wirklich loeschen? Diese Aktion kann nicht rueckgaengig gemacht werden.`}
        confirmText={deleting ? 'Loeschen...' : 'Loeschen'}
        variant="danger"
      />

      <TicketMergeDialog
        isOpen={showMergeDialog}
        targetTicket={ticket}
        onClose={() => setShowMergeDialog(false)}
        onMerged={(mergedTicket) => {
          setTicketCache(mergedTicket);
          setShowMergeDialog(false);
          loadTicket();
        }}
      />

      <SolutionModal
        isOpen={showSolutionModal}
        solutionText={solutionText}
        resolutionType={resolutionType}
        saving={savingSolution}
        onSolutionTextChange={setSolutionText}
        onResolutionTypeChange={setResolutionType}
        onSave={handleSaveSolution}
        onClose={() => {
          setShowSolutionModal(false);
          setSolutionText('');
        }}
      />
    </div>
  );
};
