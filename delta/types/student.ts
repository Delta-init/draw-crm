import type { User } from "@/types";
import type { Course } from "@/types/course";
import type { Team } from "@/types/team";
import type { InitialLeadResponse, PrimaryConcern, FollowupStrategyType } from "@/types/lead";

export type StudentStatus  = "active" | "inactive" | "graduated" | "dropped";
export type FeeStatus      = "paid" | "partial" | "pending";

/** Same list finance's own schema accepts, so a closing here reaches the
    outbox in a shape finance will not refuse. */
export const ENROLMENT_LANGUAGES = ["English", "Malayalam", "Hindi/Urdu", "Tamil"] as const;
export type EnrolmentLanguage = (typeof ENROLMENT_LANGUAGES)[number];

export const ENROLMENT_PAYMENT_METHODS = [
  // "pos": the card machine (the owner, 2026-11-13) — beside Card, and taken as Card is.
  "cash", "bank_transfer", "cheque", "card", "pos", "easebuzz_emi", "tabby", "tabby_dgo", "tamara", "tamara_ksa", "billexpro", // tamara_ksa: Tamara's Saudi account (2026-11-17); tabby_dgo: Tabby's DGO account (2026-11-18)
  // Rupees into the INR account (the user, 2026-10-13) — finance's "INR Bank Account".
  "inr_bank_account",
  // Razorpay pays out in rupees (the owner, 2026-11-13) — taken as INR Transfer is: see RUPEE_METHODS.
  "razorpay",
] as const;
export type EnrolmentPaymentMethod = (typeof ENROLMENT_PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<EnrolmentPaymentMethod, string> = {
  cash: "Cash", bank_transfer: "Bank Transfer", cheque: "Cheque", card: "Card", pos: "POS",
  easebuzz_emi: "Easebuzz EMI", tabby: "Tabby", tabby_dgo: "Tabby DGO", tamara: "Tamara", tamara_ksa: "Tamara KSA", billexpro: "BillExPro",
  inr_bank_account: "INR Transfer", razorpay: "Razorpay",
};
/**
 * The methods that are rupees (2026-11-13): INR Transfer, and Razorpay, which pays out in rupees. Picking either at
 * the close makes that payment rupees (PaymentRowsEditor) — asked of this one list, so the two never drift apart.
 * The server keeps the same list (backend types/index.ts).
 */
export const RUPEE_METHODS: readonly EnrolmentPaymentMethod[] = ["inr_bank_account", "razorpay"];
export const isRupeeMethod = (method?: string | null): boolean => (RUPEE_METHODS as readonly string[]).includes(method ?? "");

export interface Student {
  _id: string;
  enrollmentNumber: string;
  name: string;
  phone?: string;
  email?: string;
  courses?: (Course | string)[] | null;
  team?:   Team   | string | null;
  assignedTo?: User | string | null;
  leadId?: { _id: string; name: string; phone?: string; status: string } | string | null;

  initialLeadResponse?:  InitialLeadResponse  | null;
  primaryConcern?:       PrimaryConcern        | null;
  followupStrategyType?: FollowupStrategyType  | null;
  demoScheduled: boolean;
  demoAttended:  boolean;
  firstContactTime?: string | null;
  lastFollowupDate?: string | null;

  enrollmentDate: string;
  feeStatus:      FeeStatus;
  totalFee:       number;
  paidAmount:     number;
  pendingAmount:  number;
  status:         StudentStatus;
  language?: EnrolmentLanguage;
  paymentMethod?: EnrolmentPaymentMethod;
  /** Taken at the close, and required there. Absent on older enrolments. */
  paymentReceipt?: StoredReceipt | null;
  /** Each payment taken at the close, when the client paid in more than one way. Absent on older enrolments. */
  payments?: StudentPayment[];
  notes?: string;
  /** Whether a bonus was given at the close. Absent on enrolments from before it was asked. */
  hasBonus?: boolean | null;
  /** The bonus, in the fee's currency; 0 when none. Never part of the balance. */
  bonusAmount?: number;
  /** Which academy it was closed for — its money is in that academy's currency. Absent on closes from before: Dubai. */
  academy?: "dubai" | "bangalore";
  /** Course changes asked of finance after it approved the enrolment (2026-11-23), oldest first. */
  courseChanges?: CourseChange[];
  createdAt: string;
  updatedAt: string;
}

/**
 * A course change asked of finance once it approved the enrolment (2026-11-23): the new course and fee, why, and what
 * finance made of it. Approved, the enrolment and the lead move to it; rejected, `rejectReason` says why.
 */
export interface CourseChange {
  externalId: string;
  /** Null for one taken from finance whose course isn't a course here. */
  courseId: string | null;
  courseName: string;
  /** In the enrolment's currency (INR for Bangalore). */
  fee: number;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requestedBy?: { id?: string | null; name?: string };
  requestedAt: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  rejectReason?: string;
  appliedAt?: string;
}

/** A receipt, once it is in storage. */
export interface StoredReceipt {
  name: string;
  url: string;
  key: string;
  size?: number;
  mimeType?: string;
}

/** What the outbox knows: whether the enrolment reached finance at all. */
export interface Handover {
  status: "pending" | "sent" | "failed";
  attempts: number;
  lastError: string;
  invoiceId: string;
  invoiceNumber: string;
  flags: string[];
  sentAt: string | null;
  approvalState: "pending" | "approved" | "returned" | "not_required" | "unknown";
  returnedReason: string;
  returnedAt: string | null;
  /** When it was last sent again after a send-back, and how many times; absent from a server from before. */
  resentAt?: string | null;
  resends?: number;
}

/** What finance knows: whether anybody has approved it. Null when finance
    could not be reached — different from "nobody has looked yet". */
export interface InvoiceState {
  externalId: string;
  invoiceId: string;
  invoiceNumber: string;
  status: string;
  approval: "pending" | "approved" | "returned" | "not_required";
  returnedReason: string;
  issueDate: string;
  currency: string;
  totalMinor: number;
  amountPaidMinor: number;
  balanceMinor: number;
  /** Once approved, what the Delta LMS made of the student. Null before; absent from a finance that did not say. */
  lms?: EnrolmentLms | null;
  /** …and who looks after them in CS Portal: their code, CS and CS team. */
  commission?: EnrolmentCommission | null;
}

/** Whether the LMS took the student — a new account or theirs — and on which courses, or why not yet. */
export interface EnrolmentLms {
  state: "created" | "existing" | "waiting" | "unmapped" | "failed";
  detail?: string;
  courses: string[];
}

/** Whether they went on to CS Portal, and who looks after them there (asked of it live unless `live` is false). */
export interface EnrolmentCommission {
  state: "sent" | "waiting" | "skipped" | "failed" | "not_sent";
  detail?: string;
  code?: string;
  /** Their CS; "" while they wait in Delta Open Students. */
  cs?: string;
  team?: string;
  live?: boolean;
  /** Their welcome went (CS Portal onboarded them); absent when it couldn't be asked. */
  onboarded?: { done: boolean; at?: string; by?: string };
  /** The MT5 bonus promised at the close, and its broker-admin approval ("none": no bonus, nothing to approve). */
  bonus?: { state: "none" | "not_requested" | "pending" | "approved" | "rejected" | "unknown"; amount?: number; currency?: string; at?: string; by?: string; reason?: string };
}

/**
 * One of an enrolment's five steps after the close — finance approved, LMS
 * account, CS assigned, onboarded, MT5 bonus — as the server works them out.
 * done green, waiting yellow, failed red; unknown and skipped grey.
 */
export interface EnrolmentStep {
  key: "finance" | "lms" | "cs" | "onboarded" | "bonus";
  label: string;
  state: "done" | "waiting" | "failed" | "unknown" | "skipped";
  detail?: string;
  at?: string;
  by?: string;
  /** The LMS step: approved by finance and no LMS account yet — it can be sent now (2026-12-19). */
  canSend?: boolean;
}

export interface Enrolment extends Student {
  handover: Handover | null;
  invoice: InvoiceState | null;
  /** Its five steps; absent from a server from before they were shown. */
  steps?: EnrolmentStep[];
}

/** One enrolment, for its own page: its steps, and its commission as the viewer may see it. */
export interface EnrolmentDetail extends Enrolment {
  commission: {
    state: "progress" | "counted" | "waiting" | "excluded" | "reversed";
    reason: string;
    month: string;
    countedAt: string | null;
    paidShare?: number;
    lines: { role: "sales" | "tl" | "sm"; userName: string; amount: number; earned?: number; balance?: number; amountInr?: number; earnedInr?: number; note: string }[];
  } | null;
}

/**
 * What correcting a sent-back enrolment starts from: the enrolment, whether
 * finance has it sent back and why, the money the lead holds of its own (a
 * payment of its own on the form, at that figure), and — for whoever may move
 * a sale — the counsellors and teams.
 */
export interface EnrolmentCorrectionStart {
  sentBack: boolean;
  returnedReason: string;
  invoiceNumber: string;
  /** What the outbox last heard, and when it was last sent again — for the student page. */
  approvalState?: Handover["approvalState"];
  resentAt?: string | null;
  resends?: number;
  mayMove: boolean;
  /** The academy it was closed for. Absent from a server from before: Dubai. */
  academy?: "dubai" | "bangalore";
  /** The academies a correction may put it in (2026-10-26) — both where Bangalore is on. Absent from a server from before: only its own. */
  academies?: ("dubai" | "bangalore")[];
  ownOnLead: number;
  counsellors?: { _id: string; name: string }[];
  teams?: { _id: string; name: string }[];
  student: Student;
}

/** Everything a close took, sent again as the correction. */
export interface EnrolmentCorrectionInput {
  name: string;
  phone: string;
  email: string;
  courses: string[];
  team?: string | null;
  assignedTo?: string | null;
  enrollmentDate: string;
  feeStatus: string;
  totalFee: number;
  paidAmount: number;
  notes: string;
  language: string;
  payments: ({ method: string; amount: number; receipt: StoredReceipt | null; paidAt: string; collectedBefore?: boolean } & PaymentInAed)[];
  hasBonus: boolean;
  bonusAmount: number;
  /** Only ever the one it was closed for: the server refuses a correction that moves it. */
  academy?: "dubai" | "bangalore";
}

/**
 * Whether an email can be this client's (one email, one client — 2026-10-10):
 * finance files an enrolment under whoever has its email, so one another
 * client here already holds is refused, naming them — never their phone.
 */
export interface EmailCheck {
  ok: boolean;
  takenBy?: { kind: "student" | "lead"; name: string; code?: string };
  /** "This email is already used by mohammed lebbie (STU-0021), a different client — enter Halif's own email." */
  message?: string;
}

export interface EnrolmentCounts {
  total: number;
  onThisPage: number;
  approved: number;
  pending: number;
  returned: number;
  notInvoiced: number;
  failed: number;
  flagged: number;
}

export interface StudentFilters {
  search?: string;
  status?: string;
  feeStatus?: string;
  course?: string;
  team?: string;
  assignedTo?: string;
  initialLeadResponse?: string;
  primaryConcern?: string;
  followupStrategyType?: string;
  demoScheduled?: string;
  demoAttended?: string;
  enrollmentFrom?: string;
  enrollmentTo?: string;
  page?: number;
  limit?: number;
}

export interface CreateStudentInput {
  leadId: string;
  name: string;
  phone?: string;
  email?: string;
  courses?: string[] | null;
  team?: string | null;
  assignedTo?: string | null;
  initialLeadResponse?: string | null;
  primaryConcern?: string | null;
  followupStrategyType?: string | null;
  demoScheduled?: boolean;
  demoAttended?: boolean;
  firstContactTime?: string | null;
  lastFollowupDate?: string | null;
  enrollmentDate?: string;
  status?: StudentStatus;
  feeStatus?: FeeStatus;
  totalFee?: number;
  paidAmount?: number;
  notes?: string;
  language?: string;
  /** The student's MT5 ID, optional at the close (2026-12-18). */
  mt5Login?: string;
  paymentMethod?: string;
  paymentReceipt?: StoredReceipt | null;
  /** Each payment taken now (and the money already on the lead, as one). They add up to paidAmount. */
  payments?: StudentPayment[];
  hasBonus?: boolean;
  bonusAmount?: number;
  /** Dubai or Bangalore; the server takes Dubai when it is not said. */
  academy?: "dubai" | "bangalore";
  /**
   * Who held the mentor's meeting the sale was made with (2026-11-18): None, or one of the held meetings offered —
   * the server checks it against the LMS and takes the mentor and day from there.
   */
  mentorMeeting?: CloseMentorMeeting;
}

/** The close's answer to "Meeting done by" (2026-11-18). */
export type CloseMentorMeeting =
  | { none: true }
  | { meetingId: string; mentorEmail: string; mentorName: string; at: string };

/** A meeting with a mentor that has been held, booked by the person closing (or the lead's owner), the last 60 days. */
export interface HeldMeeting {
  id: string;
  title: string;
  kind: string;
  startsAt: string;
  durationMins: number;
  attendeeNames: string[];
  bookedByEmail: string;
  mentor: { id: string; name: string; email: string };
  /** An attendee's name is the client's. */
  client: boolean;
}

/**
 * One payment taken at the close — a client may pay part in cash and part by
 * card, each with its own receipt. They add up to the enrolment's paidAmount.
 */
export interface StudentPayment extends PaymentInAed {
  method: string;
  amount: number;
  receipt: StoredReceipt;
  paidAt: string;
  /** The money already on the lead before the close, as one payment. */
  collectedBefore?: boolean;
}

/**
 * A Bangalore close's payment taken in AED: "AED", how much of it, and
 * 1 AED = `exchangeRate` INR. The payment's own amount is the INR figure.
 */
/** Handed over in the other currency: AED on a Bangalore close, INR on a Dubai one (2026-10-13). */
export interface PaymentInAed {
  currency?: "AED" | "INR";
  amountInCurrency?: number;
  exchangeRate?: number;
}
