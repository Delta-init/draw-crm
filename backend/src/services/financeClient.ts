import crypto from "node:crypto";
import { env } from "../config/env.js";
import { signRequest } from "../utils/signing.js";
import { academyOf, type Academy } from "../types/index.js";

/**
 * Calling Delta Finance.
 *
 * The same signed protocol finance uses to call HRMS, pointed at finance: a
 * canonical string over method, path, timestamp, nonce and a body digest. The
 * body is signed as the exact bytes that go on the wire, so it is serialised
 * once here and never re-serialised.
 */

const TIMEOUT_MS = 15_000;

export function financeConfigured(): boolean {
  return Boolean(
    env.FINANCE_API_URL &&
      env.FINANCE_CLIENT_ID &&
      env.FINANCE_INTEGRATION_SECRET &&
      env.FINANCE_ORG_ID,
  );
}

/**
 * The finance organization an academy's closes bill into: Dubai's is
 * FINANCE_ORG_ID, as every close's was before; Bangalore's is
 * FINANCE_ORG_ID_BANGALORE. "" when that one is not set.
 */
export function financeOrgOf(academy: Academy): string {
  return academy === "bangalore" ? env.FINANCE_ORG_ID_BANGALORE : env.FINANCE_ORG_ID;
}

/** Whether closes for this academy can be handed over: the integration on, and the academy's organization set. */
export function academyConfigured(academy: Academy): boolean {
  return financeConfigured() && Boolean(financeOrgOf(academy));
}

/**
 * The academies this server takes a close for: Bangalore only once its finance
 * organization is set (FINANCE_ORG_ID_BANGALORE), whether or not the handover
 * is on — the same rule the close itself is refused by. Advertised to the close
 * dialog, which offers the choice only when Bangalore is listed: the web goes
 * live on push and this server by hand, and a new screen on a server from
 * before must never offer a Bangalore close it cannot take.
 */
export function academiesOffered(): Academy[] {
  return env.FINANCE_ORG_ID_BANGALORE ? ["dubai", "bangalore"] : ["dubai"];
}

/** Trailing slashes and a trailing /api/v1 both stripped: the path carries it. */
function baseUrl(): string {
  return env.FINANCE_API_URL.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
}

export interface FinanceItem {
  id: string;
  name: string;
  sku: string;
  unitPriceMinor: number;
  type: string;
}

export interface EnrolmentResult {
  invoiceId: string;
  invoiceNumber: string;
  customerId: string;
  duplicate: boolean;
  flags: string[];
}

/**
 * Hand an enrolment over.
 *
 * Throws on anything that is not a 2xx, so the caller can decide whether to
 * retry. A 4xx will fail the same way every time — a malformed payload does not
 * become valid by being sent again — so the worker stops retrying those.
 */
export async function sendEnrolment(payload: unknown, academy: Academy = "dubai"): Promise<EnrolmentResult> {
  if (!financeConfigured()) {
    throw Object.assign(new Error("Finance integration is not configured"), { permanent: true });
  }
  // Into the organization it was closed for. One without its organization set
  // waits — retried, not abandoned — until somebody sets it.
  const org = financeOrgOf(academy);
  if (!org) throw new Error("The Bangalore finance organization is not set (FINANCE_ORG_ID_BANGALORE)");

  const path = "/api/v1/integrations/enrolments";
  const raw = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(
    env.FINANCE_INTEGRATION_SECRET,
    "POST",
    path,
    timestamp,
    nonce,
    raw,
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": org,
      },
      body: raw,
      signal: controller.signal,
    });

    const body = (await res.json().catch(() => ({}))) as {
      data?: EnrolmentResult;
      error?: { message?: string; details?: Record<string, string[]> };
    };

    if (!res.ok) {
      /*
       * The field-level reason, not just the headline.
       *
       * Finance answers a bad request with "Request validation failed" and,
       * separately, which field and why — "customer: Invalid email". Dropping
       * the second half left an enrolment stuck failed with a message that
       * explained nothing: correct, permanently refused, and impossible to
       * act on without a look at finance's own log.
       */
      const detail = body.error?.details
        ? Object.entries(body.error.details).map(([field, msgs]) => `${field}: ${msgs.join(", ")}`).join("; ")
        : "";
      const message = [body.error?.message ?? `Finance returned ${res.status}`, detail].filter(Boolean).join(" — ");
      const err = Object.assign(
        new Error(message),
        // 4xx is our fault and will not fix itself. 401 is the exception: a
        // clock that has drifted, or a secret rotated mid-flight, is worth
        // retrying rather than abandoning the enrolment over.
        { permanent: res.status >= 400 && res.status < 500 && res.status !== 401 },
      );
      throw err;
    }
    if (!body.data) throw new Error("Finance returned no result");
    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The finance catalogue, for the course mapping screen.
 *
 * Signed like everything else. Read-only and small, so it is fetched on demand
 * rather than mirrored — a copy of somebody else's catalogue is a copy that
 * goes stale, which is the problem this integration exists to remove.
 */
export async function listFinanceItems(academy: Academy = "dubai"): Promise<FinanceItem[]> {
  if (!academyConfigured(academy)) return [];

  const path = "/api/v1/integrations/items";
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "GET", path, timestamp, nonce, "");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      headers: {
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": financeOrgOf(academy),
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Finance returned ${res.status}`);
    const body = (await res.json()) as { data?: FinanceItem[] };
    return body.data ?? [];
  } finally {
    clearTimeout(timer);
  }
}

export interface EnrolmentStatus {
  externalId: string;
  invoiceId: string;
  invoiceNumber: string;
  status: string;
  /** pending | approved | returned | not_required */
  approval: string;
  returnedReason: string;
  issueDate: string;
  currency: string;
  totalMinor: number;
  amountPaidMinor: number;
  balanceMinor: number;
  /**
   * Once approved, what the Delta LMS made of the student — and who looks after
   * them in CS Portal (code, CS, CS team). Passed on to My Enrolments as
   * finance gives it; absent from a finance before it said.
   */
  lms?: { state: string; detail?: string; courses: string[] } | null;
  commission?: {
    state: string; detail?: string; code?: string; cs?: string; team?: string; live?: boolean;
    /** Their welcome went (CS Portal onboarded them); absent when it couldn't be asked. */
    onboarded?: { done: boolean; at?: string; by?: string };
    /**
     * The MT5 bonus promised at this close and its broker-admin approval: none (no bonus —
     * nothing to approve), not_requested, pending, approved, rejected, or unknown.
     */
    bonus?: { state: string; amount?: number; currency?: string; at?: string; by?: string; reason?: string };
  } | null;
  /** Each course change this CRM asked for, oldest first (2026-11-23); absent from a finance before it. */
  courseChanges?: FinanceCourseChange[];
}

/** A course change this CRM asked for, as finance answers for it (2026-11-23). */
export interface FinanceCourseChange {
  externalId: string;
  status: "pending" | "approved" | "rejected";
  /** The new course's name. */
  course: string;
  priceMinor: number;
  currency: string;
  /** Why it was rejected. */
  reason?: string;
  decidedAt?: string;
  decidedBy?: string;
  /** The approver's note. */
  note?: string;
}

/**
 * What became of enrolments already handed over.
 *
 * The outbox remembers that finance took the enrolment and what it called the
 * invoice. It cannot know that somebody in accounts approved it an hour later,
 * so a counsellor asking "was my sale accepted" could only be sent to finance
 * to look. This is that answer, asked for in one call for a whole page rather
 * than one per row.
 *
 * Never throws. A page of enrolments is still worth showing when finance is
 * restarting — the rows simply cannot say what happened to them yet, which is
 * the truth at that moment.
 */
export async function fetchEnrolmentStatuses(studentIds: string[], academy: Academy = "dubai"): Promise<EnrolmentStatus[]> {
  if (!academyConfigured(academy) || studentIds.length === 0) return [];

  const path = "/api/v1/integrations/enrolments/status";
  const raw = JSON.stringify({ source: "draw-crm", externalIds: studentIds.slice(0, 200) });
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(
    env.FINANCE_INTEGRATION_SECRET,
    "POST",
    path,
    timestamp,
    nonce,
    raw,
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": financeOrgOf(academy),
      },
      body: raw,
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const body = (await res.json().catch(() => ({}))) as { data?: EnrolmentStatus[] };
    return body.data ?? [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The same answer for enrolments closed into more than one academy: each is
 * asked of the finance organization it was closed into — one call per
 * organization, never one per enrolment — and the answers put together. An
 * organization that can't be reached leaves its own enrolments out, and only
 * those. Never throws.
 */
export async function fetchEnrolmentStatusesFor(
  items: { id: string; academy?: unknown }[],
): Promise<EnrolmentStatus[]> {
  const byAcademy = new Map<Academy, string[]>();
  for (const item of items) {
    const academy = academyOf(item.academy);
    byAcademy.set(academy, [...(byAcademy.get(academy) ?? []), item.id]);
  }
  const answers = await Promise.all(
    [...byAcademy].map(([academy, ids]) => fetchEnrolmentStatuses(ids, academy)),
  );
  return answers.flat();
}

/** What finance adds to an enrolment's status for the Balance payments page (2026-10-13). */
export interface BalanceFields {
  course?: string;
  nextDueOn?: string;
  /** `id` and `taxInvoiceNumber` (2026-11-25): finance's own id for the payment and its TI-…, absent from a finance before. */
  payments?: { id?: string; amountMinor: number; paidOn: string; method: string; receiptNumber?: string; taxInvoiceNumber?: string }[];
  balancePayments?: FinanceBalancePayment[];
}

/** A balance payment this CRM sent, as finance answers for it. */
export interface FinanceBalancePayment {
  externalId: string;
  amountMinor: number;
  currency: string;
  method: string;
  paidOn: string;
  status: "pending" | "approved" | "rejected";
  reason?: string;
  decidedAt?: string;
  decidedBy?: string;
  receiptNumber?: string;
}

/** Finance refused a balance payment, or could not be reached: `status` is its HTTP answer (0 when unreachable). */
export class FinanceRefusal extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/**
 * Hand finance the next payment of a part-paid enrolment (the user,
 * 2026-10-13), with its receipt: it waits there for accounts to approve it.
 * Idempotent on `externalId`, so a retry after a timeout is the same payment.
 * Throws FinanceRefusal with finance's own reason ("more than the AED 600.00
 * left on invoice IN-00041", "not approved yet") for the screen to show.
 */
export async function sendBalancePayment(payload: {
  enrolmentExternalId: string;
  externalId: string;
  amountMinor: number;
  method: string;
  paidOn: string;
  receipt: { name: string; url: string; key: string; size?: number; mimeType?: string };
  note?: string;
  recordedBy: { name: string; email: string };
}, orgId: string): Promise<FinanceBalancePayment & { id: string }> {
  if (!financeConfigured() || !orgId) throw new FinanceRefusal("The finance connection is not set up", 503);

  const path = "/api/v1/integrations/enrolments/balance-payments";
  const raw = JSON.stringify({ source: "draw-crm", ...payload });
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "POST", path, timestamp, nonce, raw);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": orgId,
      },
      body: raw,
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({}))) as { data?: FinanceBalancePayment & { id: string }; error?: { message?: string } };
    if (!res.ok || !body.data) throw new FinanceRefusal(body.error?.message ?? `Finance returned ${res.status}`, res.status);
    return body.data;
  } catch (err) {
    if (err instanceof FinanceRefusal) throw err;
    throw new FinanceRefusal("Finance could not be reached — try again in a minute", 0);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask finance to move an approved enrolment to another course at another fee (the user, 2026-11-23): it waits in
 * finance's Approvals as a "Course change"; approved there, the invoice's line and price change and the LMS opens the
 * new course. `course` is the course exactly as the close sends it, less its amount. Idempotent on `externalId`, so a
 * retry after a timeout is the same request. Throws FinanceRefusal with finance's own reason ("AED 2,250.00 is already
 * paid — the new fee can't be less", "another course change is still pending") for the screen to show.
 */
export async function sendCourseChange(payload: {
  enrolmentExternalId: string;
  externalId: string;
  course: { name: string; itemId?: string; lmsCourseSlug?: string; lmsCourseSlugs?: string[] };
  priceMinor: number;
  reason: string;
  requestedBy: { name: string; email: string };
}, orgId: string): Promise<Partial<FinanceCourseChange> & { id?: string }> {
  if (!financeConfigured() || !orgId) throw new FinanceRefusal("The finance connection is not set up", 503);

  const path = "/api/v1/integrations/enrolments/course-changes";
  const raw = JSON.stringify({ source: "draw-crm", ...payload });
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "POST", path, timestamp, nonce, raw);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": orgId,
      },
      body: raw,
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({}))) as { data?: Partial<FinanceCourseChange> & { id?: string }; error?: { message?: string } };
    if (!res.ok || !body.data) throw new FinanceRefusal(body.error?.message ?? `Finance returned ${res.status}`, res.status);
    return body.data;
  } catch (err) {
    if (err instanceof FinanceRefusal) throw err;
    throw new FinanceRefusal("Finance could not be reached — try again in a minute", 0);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The sales note of an enrolment already with finance, as it is now in this
 * CRM (the owner, 2026-10-17: every save reaches finance). Only the note
 * changes there — not the approval, not the bill. Throws on anything but a
 * 2xx; a 404 means finance does not have this enrolment.
 */
export async function sendSalesNote(externalId: string, salesNote: string, orgId: string): Promise<void> {
  if (!financeConfigured() || !orgId) throw new Error("The finance connection is not set up");

  const path = "/api/v1/integrations/enrolments/sales-note";
  const raw = JSON.stringify({ source: "crm", externalId, salesNote });
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "POST", path, timestamp, nonce, raw);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": orgId,
      },
      body: raw,
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(body.error?.message ?? `Finance returned ${res.status}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

// ── Commission payouts (2026-10-21) ─────────────────────────────────────────────────────────────────────────────

/** This CRM as finance knows it — the code its commission is kept under there. */
/**
 * Ask finance to send one of our approved enrolments to the LMS now (2026-12-19) — one it never queued, or one that
 * stopped. Throws a FinanceRefusal with finance's own words when it will not (not approved, already has its account).
 */
export async function sendLmsHandover(studentId: string, academy: Academy = "dubai"): Promise<{ state: string; detail: string }> {
  if (!academyConfigured(academy)) throw new Error("The finance connection is not set up");

  const path = "/api/v1/integrations/enrolments/lms-handover";
  const raw = JSON.stringify({ source: "draw-crm", externalId: studentId });
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "POST", path, timestamp, nonce, raw);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": financeOrgOf(academy),
      },
      body: raw,
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({}))) as { data?: { state?: string; detail?: string }; error?: { message?: string } };
    if (!res.ok) {
      const message = res.status === 404 && !body.error?.message
        ? "Finance on the server is older than this button — it has to be updated first"
        : body.error?.message ?? `Finance returned ${res.status}`;
      if (res.status >= 400 && res.status < 500) throw new FinanceRefusal(message, res.status);
      throw new Error(message);
    }
    return { state: body.data?.state ?? "pending", detail: body.data?.detail ?? "" };
  } finally {
    clearTimeout(timer);
  }
}

export const FINANCE_CRM_CODE = "draw";

/** Where finance stands on a person's month of commission: a manager approved it, then accounts paid it. */
export interface CommissionPayout {
  userId: string;
  state: "approved" | "paid";
  /** What was approved — the month's commission payable, frozen then. */
  amount: number;
  currency: string;
  approvedByName: string;
  approvedAt: string;
  paidOn?: string | null;
  paymentMethod?: string | null;
  reference?: string | null;
  /**
   * The month's rupee part (2026-11-13), approved and paid apart from the AED one: its own state and amount, in INR.
   * Absent: no rupee part.
   */
  inr?: { state: "approved" | "paid"; amount: number; paidOn?: string | null };
  /**
   * A month that is only rupees (2026-11-20): `amount` 0, the state and approver from the rupee payout, the figure in
   * `inr`. Absent from a finance before it, which sent no row for such a month.
   */
  inrOnly?: boolean;
}

/**
 * This CRM's commission payouts for a month, from finance (signed like everything else) — for My Pay's
 * "Approved / Paid" (the user, 2026-10-21). Throws when finance can't be asked; My Pay shows the month without them.
 */
export async function fetchCommissionPayouts(month: string): Promise<CommissionPayout[]> {
  if (!financeConfigured()) throw new Error("Finance is not configured");
  const path = `/api/v1/integrations/crm-commission/payouts?crm=${FINANCE_CRM_CODE}&month=${encodeURIComponent(month)}`;
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "GET", path, timestamp, nonce, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      headers: {
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Finance returned ${res.status}`);
    const body = (await res.json()) as { data?: CommissionPayout[] };
    return body.data ?? [];
  } finally {
    clearTimeout(timer);
  }
}


/** One of the old books' invoices (finance's GET /integrations/old-books/payments, 2026-11-25). */
export interface OldBooksInvoice {
  invoiceId: string;
  invoiceNumber: string;
  organizationId: string;
  customerName: string;
  salespersonName: string;
  /** The salesperson's email in finance, lower-case; "" when none. */
  salespersonEmail: string;
  course: string;
  currency: string;
  issueDate: string;
  totalMinor: number;
  balanceMinor: number;
  status: string;
  /** Every payment on it, oldest first. */
  payments: { id: string; paidOn: string; amountMinor: number; method: string }[];
  /** Where it is from (2026-11-29): the old books, or typed straight into finance — revenue only, no commission. Absent from an older finance: old books. */
  source?: "old_books" | "finance";
}

/**
 * The old books' invoices with money paid on or after `from` (YYYY-MM-DD) — every CRM's own and the others'; each CRM
 * keeps the ones whose salesperson is one of its users. Throws when finance can't be asked (the caller keeps what it
 * has).
 */
export async function fetchOldBooksPayments(from: string): Promise<OldBooksInvoice[]> {
  if (!financeConfigured()) throw new Error("Finance is not configured");
  const path = `/api/v1/integrations/old-books/payments?from=${encodeURIComponent(from)}&typed=1`;
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "GET", path, timestamp, nonce, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      headers: {
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Finance returned ${res.status}`);
    const body = (await res.json()) as { data?: OldBooksInvoice[] };
    return Array.isArray(body.data) ? body.data : [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The teams of enrolments already with finance (2026-12-05), up to 500 at a time: fills in closes sent before this
 * CRM said its team. Only the team changes there. Throws on anything but a 2xx.
 */
export async function sendEnrolmentTeams(items: { externalId: string; team: string }[], orgId: string): Promise<{ updated: number; unchanged: number; notFound: number }> {
  if (!financeConfigured() || !orgId) throw new Error("The finance connection is not set up");
  const path = "/api/v1/integrations/enrolments/teams";
  const raw = JSON.stringify({ source: "draw-crm", items });
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = signRequest(env.FINANCE_INTEGRATION_SECRET, "POST", path, timestamp, nonce, raw);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS * 4);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-delta-client": env.FINANCE_CLIENT_ID,
        "x-delta-timestamp": timestamp,
        "x-delta-nonce": nonce,
        "x-delta-signature": signature,
        "x-delta-org": orgId,
      },
      body: raw,
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({}))) as { data?: { updated: number; unchanged: number; notFound: number }; error?: { message?: string } };
    if (!res.ok) throw new Error(body.error?.message ?? `Finance returned ${res.status}`);
    return body.data ?? { updated: 0, unchanged: 0, notFound: 0 };
  } finally {
    clearTimeout(timer);
  }
}
