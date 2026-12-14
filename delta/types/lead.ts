import type { User } from "@/types";
import type { Team } from "@/types/team";
import type { Course } from "@/types/course";

export type LeadStatus = "new" | "assigned" | "pending_response" | "followup" | "closed" | "lost" | "not_connected" | "mia" | "repeated" | "callback" | "cnc" | "language_barrier";

export type InitialLeadResponse  = "very_interested" | "not_interested" | "let_me_think";
export type PrimaryConcern       = "risk" | "price" | "time" | "trust" | "exact_concern";
export type FollowupStrategyType = "risk_based" | "price_based" | "time_based" | "trust_based";

export type ActivityAction =
  | "lead_created"
  | "lead_updated"
  | "status_changed"
  | "lead_assigned"
  | "team_assigned"
  | "note_added"
  | "note_updated"
  | "note_deleted"
  | "inactive_reassigned"
  | "repeat_enquiry"
  | "repeat_verified"
  // Moved in from / out to another sales CRM, or the move undone (2026-11-19).
  | "lead_moved";

export interface LeadNote {
  _id: string;
  content: string;
  author: User | string;
  createdAt: string;
  updatedAt: string;
}

export interface Payment {
  _id: string;
  amount: number;
  /** Its sale is left out of the sales figures (2026-11-16). */
  notCounted?: boolean;
  note?: string;
  paidAt: string;
  addedBy: User | string;
  createdAt?: string;
  updatedAt?: string;
  /** How it was paid and its receipt (2026-10-23); absent on payments from before. */
  method?: string;
  receipt?: { name?: string; url: string; key: string; size?: number; mimeType?: string };
  /** Sent to finance as a balance payment (2026-10-23). */
  /** Sent to finance as a balance payment, and finance's decision on it (2026-10-26) — it counts only once approved. */
  finance?: { externalId: string; method: string; sentAt: string; state?: "pending" | "approved" | "rejected"; reason?: string };
}

export interface Reminder {
  _id: string;
  title?: string;
  note?: string;
  remindAt: string;
  createdBy: User | string;
  isDone: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ReminderWithLead extends Reminder {
  lead: {
    _id: string;
    name: string;
    phone?: string;
    email?: string;
    status: LeadStatus;
    assignedTo?: User | string | null;
    team?: { _id: string; name: string } | string | null;
  };
}

export interface ActivityLog {
  _id: string;
  action: ActivityAction;
  description: string;
  /** Missing when the CRM did it on its own (a lead moved on for inactivity) — shown as "System". */
  performedBy?: User | string | null;
  changes?: Record<string, { from: unknown; to: unknown }>;
  createdAt: string;
}

export interface Lead {
  _id: string;
  name: string;
  email?: string;
  phone?: string;
  hasWhatsapp?: boolean;
  source?: string;
  campaignId?: string;
  status: LeadStatus;
  courses?: (Course | string)[] | null;
  assignedTo?: User | string | null;
  assignedAt?: string | null;
  team?: Team | string | null;
  reporter?: User | string | null;
  notes: LeadNote[];
  reminders: Reminder[];
  payments: Payment[];
  activityLogs: ActivityLog[];
  /** From 3CX (since 2026-10-12): every call, the connected ones, the missed + not answered ones. */
  callNotConnected?: number;
  callCount?: number;
  callConnected?: number;
  platform?: string;
  campaign?: string;
  leadReceivedTime?: string | null;
  lastFollowupDate?: string | null;
  demoScheduled?: boolean | null;
  demoAttended?: boolean | null;
  exactConcern?: string | null;
  comments?: string | null;
  firstContactTime?: string | null;
  initialLeadResponse?: InitialLeadResponse | null;
  primaryConcern?: PrimaryConcern | null;
  followupStrategyType?: FollowupStrategyType | null;
  sellingAmount?: number | null;
  /** 2026-12-14: set when marked lost (one of LOST_REASONS), cleared when it leaves lost; old lost leads have none. */
  lostReason?: string | null;
  lostNotes?: string | null;
  createdAt: string;
  /** The first created date, when the lead has since been handed to someone (createdAt is then the hand-over). */
  originalCreatedAt?: string | null;
  updatedAt: string;
}

export interface LeadFilters {
  page?: number;
  limit?: number;
  status?: string;
  assignedTo?: string;
  team?: string;
  reporter?: string;
  course?: string;
  source?: string;
  /** One of LOST_REASONS (2026-12-14) — the API shows lost leads with that reason */
  lostReason?: string;
  campaignId?: string;
  demoScheduled?: string;
  demoAttended?: string;
  followupFrom?: string;
  followupTo?: string;
  search?: string;
  /** YYYY-MM-DD — leads created on or after this date */
  dateFrom?: string;
  /** YYYY-MM-DD — leads created on or before this date */
  dateTo?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}

export interface LeadStats {
  total: number;
  new: number;
  assigned: number;
  pending_response: number;
  followup: number;
  closed: number;
  lost: number;
  not_connected: number;
  mia: number;
  repeated: number;
  callback: number;
  cnc: number;
  /** 2026-12-14: closed out — no shared language with the lead. */
  language_barrier: number;
}

export interface InvalidRow {
  row: number;
  data: Record<string, unknown>;
  errors: string[];
}

export interface UploadLeadsResult {
  total: number;
  created: number;
  assigned: number;
  invalid: number;
  invalidDetails: InvalidRow[];
  /** Rows whose number was already a lead: held for its team leader to verify, not created again (2026-10-23). */
  cameAgain?: number;
  repeatDetails?: { row: number; phone: string; leadId: string; outcome: string; message: string }[];
}

export interface AutoAssignResult {
  assigned: number;
  results: { leadId: string; assignedTo: string }[];
}
