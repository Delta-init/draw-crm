import mongoose, { Schema } from "mongoose";
import { handOverOnAssign } from "./leadHandOver.js";
import { ENROLMENT_PAYMENT_METHODS, type ILead, type ILeadNote, type IActivityLog, type IReminder, type IPayment } from "../types/index.js";

// ─── Note Sub-Schema ──────────────────────────────────────────────────────────
const leadNoteSchema = new Schema<ILeadNote & { createdAt: Date; updatedAt: Date }>(
  {
    content: {
      type: String,
      required: [true, "Note content is required"],
      trim: true,
      maxlength: [2000, "Note cannot exceed 2000 characters"],
    },
    author: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Note author is required"],
    },
  },
  {
    timestamps: true,
    _id: true,
  }
);

// ─── Activity Log Sub-Schema ──────────────────────────────────────────────────
const activityLogSchema = new Schema<IActivityLog>(
  {
    action: {
      type: String,
      required: true,
      enum: [
        "lead_created",
        "lead_updated",
        "status_changed",
        "lead_assigned",
        "team_assigned",
        "note_added",
        "note_updated",
        "note_deleted",
        "inactive_reassigned",
        "repeat_enquiry",
        "repeat_verified",
        "whatsapp_followup",
        // A person's leads transferred to someone else (Users page, 2026-11-10), and undone.
        "lead_transferred",
        // Moved in from / out to another sales CRM, or the move undone (2026-11-19).
        "lead_moved",
        // A closed sale left out of the sales figures, and counted again (2026-11-16).
        "sale_not_counted",
        "sale_counted",
      ],
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: [500, "Description cannot exceed 500 characters"],
    },
    // Left out when the CRM did it on its own (a lead moved on for inactivity) —
    // every screen that lists activity shows those as "System".
    performedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    changes: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true, timestamps: false }
);

// ─── Reminder Sub-Schema ──────────────────────────────────────────────────────
const reminderSchema = new Schema<IReminder>(
  {
    title: {
      type: String,
      trim: true,
      maxlength: [200, "Title cannot exceed 200 characters"],
    },
    note: {
      type: String,
      trim: true,
      maxlength: [1000, "Note cannot exceed 1000 characters"],
    },
    remindAt: {
      type: Date,
      required: [true, "Reminder date/time is required"],
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    isDone: {
      type: Boolean,
      default: false,
    },
    // Stamped by the server scheduler once the on-time push is sent
    notifiedAt: {
      type: Date,
      default: null,
    },
    // Stamped by the server scheduler once the 30-min warning push is sent
    warnedAt: {
      type: Date,
      default: null,
    },
  },
  { _id: true, timestamps: true }
);

// ─── Payment Sub-Schema ───────────────────────────────────────────────────────
const paymentSchema = new Schema<IPayment>(
  {
    amount: {
      type: Number,
      required: [true, "Payment amount is required"],
      min: [0, "Amount cannot be negative"],
    },
    note: {
      type: String,
      trim: true,
      maxlength: [500, "Note cannot exceed 500 characters"],
    },
    paidAt: {
      type: Date,
      required: [true, "Payment date is required"],
      default: Date.now,
    },
    /** Its sale is left out of the sales figures (2026-11-16) — the lead's notCountedInSales, copied here. */
    notCounted: { type: Boolean },
    addedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    /**
     * How it was paid and its receipt (the user, 2026-10-23: "the same as the
     * closing time — the payment upload"), asked whenever a payment is added
     * here. The close takes each one over as a payment of its own, method and
     * receipt filled in. Absent on payments from before.
     */
    method: { type: String, enum: ENROLMENT_PAYMENT_METHODS },
    receipt: {
      type: new Schema({
        name: { type: String },
        url: { type: String, required: true },
        key: { type: String, required: true },
        size: { type: Number },
        mimeType: { type: String },
        uploadedAt: { type: Date },
      }, { _id: false }),
      default: undefined,
    },
    /**
     * Sent to finance as a balance payment (the user, 2026-10-23): a payment
     * after the close only counts once finance has it — on the invoice, in the
     * LMS's access and in CS Portal's balance. `externalId` is the one
     * finance knows it by ("bp-…"); what became of it is asked of finance.
     */
    finance: {
      type: new Schema({
        externalId: { type: String, required: true },
        method: { type: String, required: true },
        sentAt: { type: Date, required: true },
        /** Finance's decision (2026-10-26): only an approved one counts. Absent on ones sent before — read as pending. */
        state: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
        decidedAt: { type: Date },
        reason: { type: String },
      }, { _id: false }),
      default: undefined,
    },
    /**
     * "INR" when the amount is rupees: a balance payment on a Bangalore enrolment, sent in its invoice's currency
     * (2026-10-28). Absent: AED, as every other lead payment.
     */
    currency: { type: String, enum: ["INR"] },
  },
  { _id: true, timestamps: true }
);

// ─── Lead Schema ──────────────────────────────────────────────────────────────
const leadSchema = new Schema<ILead>(
  {
    name: {
      type: String,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, "Please provide a valid email"],
    },
    phone: {
      type: String,
      required: [true, "Phone is required"],
      trim: true,
    },
    hasWhatsapp: {
      type: Boolean,
      default: true,
    },
    source: {
      type: String,
      trim: true,
      maxlength: [100, "Source cannot exceed 100 characters"],
    },
    courses: [
      {
        type: Schema.Types.ObjectId,
        ref: "Course",
      },
    ],
    status: {
      type: String,
      // language_barrier (2026-12-14): closed out like lost / mia / cnc — no shared language with the lead
      enum: ["new", "assigned", "pending_response", "followup", "closed", "lost", "not_connected", "mia", "repeated", "callback", "cnc", "language_barrier"],
      default: "new",
    },
    // 2026-12-14: why a lead was marked lost (as the Sales CRM) — cleared when it leaves lost
    lostReason: {
      type: String,
      enum: ["price_too_high", "not_interested", "competitor", "unresponsive", "budget_issue", "wrong_timing", "other"],
      default: null,
    },
    lostNotes: {
      type: String,
      default: null,
      trim: true,
    },
    assignedTo: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    assignedAt: {
      type: Date,
      default: null,
    },
    // Declared so it can change: a lead handed to someone takes the hand-over
    // time as its created date (see leadHandOver.ts). Still set on create by timestamps.
    createdAt: { type: Date },
    // The first created date, kept once when the lead is first handed over.
    originalCreatedAt: { type: Date, default: undefined },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      default: null,
    },
    reporter: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Reporter is required"],
    },
    notes: {
      type: [leadNoteSchema],
      default: [],
    },
    reminders: {
      type: [reminderSchema],
      default: [],
    },
    payments: {
      type: [paymentSchema],
      default: [],
    },
    /**
     * Its close is left out of every sales figure — revenue, closings, the TVs, leaderboard, reports, commission,
     * rewards (the user, 2026-11-16) — with who, when and why. The sale, its payments and finance stay as they are.
     */
    notCountedInSales: {
      type: new Schema(
        {
          at: { type: Date, required: true },
          byId: { type: Schema.Types.ObjectId, ref: "User" },
          byName: { type: String, default: "" },
          reason: { type: String, default: "", maxlength: 300 },
        },
        { _id: false },
      ),
      default: undefined,
    },
    activityLogs: {
      type: [activityLogSchema],
      default: [],
    },
    platform: {
      type: String,
      trim: true,
      maxlength: [50, "Platform cannot exceed 50 characters"],
    },
    campaign: {
      type: String,
      trim: true,
      maxlength: [200, "Campaign cannot exceed 200 characters"],
    },
    // The lead's calls through 3CX (since 2026-10-12): counted by the call sync from lead_calls
    // (callSyncService.recountLeadCalls) — every call, the connected ones, and the missed + not answered ones.
    // Not edited by hand any more: the counters' PATCH routes and the lead form leave them alone.
    callNotConnected: {
      type: Number,
      default: 0,
      min: [0, "Call not connected count cannot be negative"],
    },
    callCount: {
      type: Number,
      default: 0,
      min: [0, "Call count cannot be negative"],
    },
    callConnected: {
      type: Number,
      default: 0,
      min: [0, "Connected call count cannot be negative"],
    },
    // The same number coming in again from the ads (2026-10-23, services/repeatLeadService.ts): counted, and held by
    // its team leader until they verify it and give it to the same person or another in the team.
    // Moved in from another sales CRM (2026-11-19, services/crmLeadMoveService.ts): where it was, whose, and who moved it.
    movedFrom: {
      type: new Schema(
        { crm: String, leadId: String, ownerName: String, status: String, byName: String, at: Date },
        { _id: false },
      ),
      default: undefined,
    },
    repeatCount: { type: Number, default: 0, min: 0 },
    repeat: {
      type: new Schema(
        {
          waiting: { type: Boolean, default: false },
          at: { type: Date, required: true },
          team: { type: Schema.Types.ObjectId, ref: "Team", default: null },
          previousOwner: { type: Schema.Types.ObjectId, ref: "User", default: null },
          previousStatus: { type: String, default: null },
          alreadyClient: { type: Boolean, default: false },
          holder: { type: Schema.Types.ObjectId, ref: "User", default: null },
          source: { type: String, default: null },
          campaign: { type: String, default: null },
          decidedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
          decidedAt: { type: Date, default: null },
          givenTo: { type: Schema.Types.ObjectId, ref: "User", default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    firstContactTime: {
      type: Date,
      default: null,
    },
    initialLeadResponse: {
      type: String,
      enum: ["very_interested", "not_interested", "let_me_think", null],
      default: null,
    },
    primaryConcern: {
      type: String,
      enum: ["risk", "price", "time", "trust", "exact_concern", null],
      default: null,
    },
    followupStrategyType: {
      type: String,
      enum: ["risk_based", "price_based", "time_based", "trust_based", null],
      default: null,
    },
    sellingAmount: {
      type: Number,
      default: null,
      min: [0, "Selling amount cannot be negative"],
    },
    // ─── Legacy import fields ──────────────────────────────────────────────────
    leadReceivedTime: {
      type: String,
      trim: true,
      maxlength: [50, "Lead received time cannot exceed 50 characters"],
      default: null,
    },
    exactConcern: {
      type: String,
      trim: true,
      maxlength: [1000, "Exact concern cannot exceed 1000 characters"],
      default: null,
    },
    demoScheduled: {
      type: Boolean,
      default: null,
    },
    demoAttended: {
      type: Boolean,
      default: null,
    },
    lastFollowupDate: {
      type: Date,
      default: null,
    },
    comments: {
      type: String,
      trim: true,
      maxlength: [2000, "Comments cannot exceed 2000 characters"],
      default: null,
    },
    // Moves for inactivity (Settings → Automation & alerts). Absent until the first one.
    inactivity: {
      type: new Schema(
        {
          // Everyone who lost this lead for not acting on it — never moved back to them automatically
          lostBy: [{ type: Schema.Types.ObjectId, ref: "User" }],
          moves: { type: Number, default: 0 },
          lastMovedAt: { type: Date, default: null },
          // Nobody left in the team to move it to, for the current assignment — left for a super admin
          stuckAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: undefined,
    },
    // Automatic WhatsApp follow-ups stopped on this lead (services/whatsapp/followups.ts): until someone writes to them
    // on WhatsApp again, which starts a new chain.
    waFollowupStoppedAt: { type: Date, default: null },
    waFollowupStoppedByName: { type: String, default: "" },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

leadSchema.index({ courses: 1 });

// Sparse unique index on email (allows multiple nulls)
leadSchema.index({ email: 1 });
leadSchema.index({ status: 1 });
leadSchema.index({ assignedTo: 1 });
leadSchema.index({ team: 1 });
leadSchema.index({ "repeat.waiting": 1, "repeat.team": 1 }, { partialFilterExpression: { "repeat.waiting": true } });
leadSchema.index({ reporter: 1 });
leadSchema.index({ createdAt: -1 });
// The Inactive leads page and its automatic mover: untouched leads by when they were handed over.
leadSchema.index({ status: 1, assignedAt: 1 });
// Reminders (2026-10-30, "Draw is too slow"): each person's reminders, the badge's count and the scheduler's due /
// warning passes every 30 s were reading every lead; and the 2-minute finance check on balance payments too.
leadSchema.index({ "reminders.createdBy": 1 });
leadSchema.index({ "reminders.isDone": 1, "reminders.remindAt": 1 });
leadSchema.index({ "payments.finance.externalId": 1 }, { sparse: true });

handOverOnAssign(leadSchema);

export const Lead = mongoose.model<ILead>("Lead", leadSchema);
