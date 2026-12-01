/**
 * API Module Index
 * Re-exports all API modules for easy imports
 */

// Import APIs used in default export
import { authApi, mfaApi, passwordResetApi } from './auth';
import { userApi, teamsApi, organizationsApi, featuresApi } from './user';
import { entriesApi, projectsApi, customersApi, activitiesApi, tasksApi, workSessionsApi, absenceRequestsApi } from './core';
import { ticketsApi } from './tickets';
import { customerPortalApi } from './portal';
import { contractsApi, importApi, socialMediaApi } from './business';
import { interactionsApi, opportunitiesApi, contactsApi } from './crm';
import { leadsApi } from './leads';

// Base utilities
export { API_BASE_URL, getApiBaseUrl, getAuthToken, handleResponse, authFetch, authFetchMultipart, SESSION_EXPIRED_EVENT, tryRefreshAccessToken } from './base';

// Authentication API
export { authApi, mfaApi, passwordResetApi };
export type { TrustedDevice } from './auth';

// User API
export { userApi, teamsApi, organizationsApi, featuresApi };
export type {
  Organization,
  OrganizationMember,
  OrganizationInvitation,
  UserFeatures,
  AvailablePackage,
} from './user';

// Core API (entries, projects, customers, activities, tasks, work sessions)
export { entriesApi, projectsApi, customersApi, activitiesApi, tasksApi, workSessionsApi, absenceRequestsApi };
export type { CreateTaskInput, UpdateTaskInput, SimilarTasksResponse, PaginationMeta, EntryFilters, TeamEntryFilters, TeamMember, TeamEntryStats, TeamEntriesResponse, WorkSession, GpsStamp, WorkDayCoverage, TeamCoverageRow, AbsenceRequest, AbsenceRequestStatus, AbsenceCategory, TimeEntryChange, TimeEntryChangeSnapshot, CustomerHealthEntry, CustomerHealthFactor } from './core';

// Tickets API
export { ticketsApi, knowledgeBaseApi, publicKbApi } from './tickets';
export type {
  TicketDashboardData,
  CannedResponse,
  TicketTag,
  TicketActivity,
  TicketAttachment,
  TicketTemplate,
  KbCategory,
  KbArticle,
  TicketOrigin,
  TicketQuickFilter,
  TicketSort,
  TicketPagination,
  TicketStatsData,
  MonitoringCleanupPreview,
  MonitoringCleanupGroup,
} from './tickets';

// Portal API
export { portalSettingsApi, customerPortalApi, pushApi, PORTAL_SESSION_EXPIRED_EVENT } from './portal';
export type {
  PortalSettings,
  PortalContact,
  PortalTicket,
  PortalAttachment,
  PortalComment,
  PortalTicketEvent,
  PortalTicketMail,
  PortalDevice,
  PortalDeviceAlert,
  PortalInvoice,
  PortalQuote,
  PushSubscription,
  NotificationPreferences,
  DeviceSubscription,
  PortalLicenseData,
  PortalLicenseProduct,
  PortalLicenseRequest,
  LicenseRequestType,
  LicenseRequestStatus,
} from './portal';

// Integrations API (sevDesk, NinjaRMM, Microsoft 365, Infinigate)
export { sevdeskApi, ninjaApi, microsoft365Api, infinigateApi } from './integrations';
export type {
  SevdeskConfig,
  SevdeskCustomer,
  SevdeskInvoice,
  SevdeskQuote,
  SevdeskVoucher,
  DocumentSearchResult,
  PositionSearchResult,
  CreateQuoteInput,
  BillingSummaryItem,
  InvoiceExport,
  NinjaRMMConfig,
  NinjaSyncStatus,
  NinjaOrganization,
  NinjaDevice,
  NinjaDeviceSoftware,
  NinjaDeviceOSPatch,
  NinjaAlert,
  NinjaAlertExclusion,
  Microsoft365Config,
  ProcessedInvoice,
  InvoiceDocument,
  InvoiceLineItem,
  LineItemWithMatch,
  LineItemStats,
  UnmatchedLineItem,
  CustomerAlias,
  PendingLineItem,
  CustomerLicenseData,
  CustomerLicenseProduct,
  AdminLicenseRequest,
  LicenseExpiryItem,
  LineItemIdentifier,
  CustomerLicenseMonthly,
  CustomerLicenseSummary,
  ExtractedInvoiceData,
  SupportEmail,
  TicketEmail,
  InfinigateConfigStatus,
  InfinigateSyncResult,
  PricelistItem,
  InfinigateQuote,
  QuoteRequestPayload,
  LineItemType,
  CustomerHardwareItem,
  InternalExpenseSummary,
  NinjaDiagnosticResult,
  NinjaDeviceHealth,
  NinjaVulnerability,
} from './integrations';

// Business API (maintenance, contracts, import, AI, social media)
export {
  maintenanceApi,
  contractsApi,
  importApi,
  aiApi,
  bookstackApi,
  socialMediaApi,
  DEFAULT_SYSTEM_PROMPTS,
} from './business';
export type { AIDocSource, BookstackConfig } from './business';

// CRM API (interactions, opportunities, pipeline, contacts)
export { interactionsApi, pipelineStagesApi, opportunitiesApi, contactsApi, callLogApi } from './crm';
export type { ExtractedCall, CommitCall, CallDirection } from './crm';

// Leads API
export { leadsApi } from './leads';
export type {
  LeadStatus,
  LeadSource,
  LeadPriority,
  LeadActivityType,
  Lead,
  LeadActivity,
  LeadPipelineStats,
  CreateLeadInput,
  UpdateLeadInput,
  CreateLeadActivityInput,
} from './leads';
export type {
  InteractionType,
  InteractionDirection,
  InteractionOutcome,
  Interaction,
  InteractionFilters,
  FollowUpGrouped,
  InteractionStats,
  TimelineItem,
  OpportunityStatus,
  PipelineStage,
  Opportunity,
  OpportunityActivity,
  PipelineView,
  OpportunityForecast,
  OpportunityStats,
  ContactRole,
  PreferredContactMethod,
  CRMContact,
  ContactFilters,
  CreateContactInput,
} from './crm';
export type {
  MaintenanceType,
  MaintenanceStatus,
  ApprovalStatus,
  MaintenanceAnnouncement,
  MaintenanceAnnouncementCustomer,
  MaintenanceAnnouncementDevice,
  MaintenanceActivityLog,
  MaintenanceTemplate,
  MaintenanceDashboard,
  MaintenanceApprovalDetails,
  Contract,
  ContractPosition,
  ContractHourlyTracking,
  ContractSummary,
  AIConfig,
  AISuggestion,
  SocialMediaPost,
  SocialMediaPostPlatform,
  SocialMediaAccount,
  SocialMediaTemplate,
  SocialMediaHashtagGroup,
  SocialMediaStory,
  GeneratedStoryContent,
  GeneratedImage,
  StoryTemplate,
  MarketingAnalysis,
  ThemeSelectionOutput,
  WizardContentGeneration,
  ContentImprovement,
  AutoImprovementIteration,
  AutoImprovementResult,
  CarouselSlide,
  CarouselContent,
} from './business';

// Default export for backwards compatibility
const api = {
  auth: authApi,
  user: userApi,
  entries: entriesApi,
  projects: projectsApi,
  customers: customersApi,
  activities: activitiesApi,
  passwordReset: passwordResetApi,
  teams: teamsApi,
  tickets: ticketsApi,
  customerPortal: customerPortalApi,
  features: featuresApi,
  organizations: organizationsApi,
  tasks: tasksApi,
  contracts: contractsApi,
  import: importApi,
  socialMedia: socialMediaApi,
  interactions: interactionsApi,
  opportunities: opportunitiesApi,
  leads: leadsApi,
  contacts: contactsApi,
};

export default api;

// Assets (AS-1/2/3) — Geräte unabhängig von NinjaOne
export { assetsApi, assetToolsApi, ASSET_TYPE_LABELS, ASSET_STATUS_LABELS } from './assets';
export type { AssetNinjaInfo, AssetNinjaPatch, AssetNinjaRefresh } from './assets';
export type {
  Asset, AssetHistory, AssetInput, AssetListFilters, AssetType, AssetStatus,
  AssetEvent, AssetAttachment, AssetDetailData, LabelData, LabelCompany,
  InventoryItem, InventorySummary, InventoryDetail, ImportRow, ImportResult, PublicLabelInfo,
} from './assets';
export { apiTokensApi, API_TOKEN_SCOPE_INFO } from './apiTokens';
export type { ApiTokenScope, ApiTokenInfo, ApiTokenRequestLog } from './apiTokens';
export { agentApi, NOTE_CATEGORY_LABELS } from './agent';
export type { Proposal, ProposalSource, ProposalStatus, ProposalType, TimeEntryProposalPayload, CommentProposalPayload, NoteProposalPayload, InvoiceProposalPayload, TaskProposalPayload, InteractionProposalPayload, OpportunityProposalPayload, TicketProposalPayload, CustomerNote, NoteCategory } from './agent';
export { purchaseOrdersApi, PURCHASE_ORDER_STATUS_LABELS, trackingUrl } from './purchaseOrders';
export type { PurchaseOrder, PurchaseOrderLine, PurchaseOrderStatus, PurchaseOrderFilter, PurchaseOrderTracking, AssignTarget, ReceiveLineInput, GoodsReceiptResult, BillingCheckItem, BillingCheckState, ReprocessStatus, IgnoredOrderMail } from './purchaseOrders';
