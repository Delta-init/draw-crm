import mongoose from "mongoose";
import { Lead } from "../models/Lead.js";
import { DRAW_TZ, drawDayRange } from "../utils/drawTime.js";
import { Team } from "../models/Team.js";
import { User } from "../models/User.js";
import { COUNTED_PAYMENT, COUNTED_TOTAL } from "../utils/countedPayments.js";
import { bangaloreLeadsUnion, withBangaloreMoney } from "../utils/bangaloreRevenue.js";
import { OldBooksSale } from "../models/OldBooksSale.js";

const ALL_STATUSES = [
  "new", "assigned", "pending_response", "followup", "closed", "lost",
  "not_connected", "mia", "repeated", "callback", "cnc",
  "language_barrier", // 2026-12-14: closed out like lost / mia / cnc
] as const;

type LeadStatus = (typeof ALL_STATUSES)[number];

interface DateFilter {
  createdAt?: { $gte?: Date; $lte?: Date };
}

export class ReportService {
  // ── Date helpers ────────────────────────────────────────────────────────────

  // Whole days on Draw's calendar, as the web's presets and pickers mean them (utils/drawTime.ts).
  private buildDateFilter(dateFrom?: string, dateTo?: string): DateFilter {
    const range = drawDayRange(dateFrom, dateTo);
    return Object.keys(range).length ? { createdAt: range } : {};
  }

  // Build per-status $sum expressions for $group stage
  private statusSumFields() {
    return ALL_STATUSES.reduce<Record<string, unknown>>((acc, s) => {
      acc[s] = { $sum: { $cond: [{ $eq: ["$status", s] }, 1, 0] } };
      return acc;
    }, {});
  }

  // Add up per-status counts that statusSumFields() produced in an earlier $group
  private statusTotalFields() {
    return ALL_STATUSES.reduce<Record<string, unknown>>((acc, s) => {
      acc[s] = { $sum: `$${s}` };
      return acc;
    }, {});
  }

  // ── 1. Overview KPIs + status & source distributions ────────────────────────

  async getOverview(dateFrom?: string, dateTo?: string) {
    const match = this.buildDateFilter(dateFrom, dateTo);

    // Status distribution
    const statusAgg = await Lead.aggregate([
      { $match: match },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]);

    const statusMap: Record<string, number> = {};
    ALL_STATUSES.forEach((s) => (statusMap[s] = 0));
    let total = 0;
    for (const item of statusAgg) {
      statusMap[item._id] = item.count;
      total += item.count;
    }

    // Source distribution
    const sourceAgg = await Lead.aggregate([
      { $match: match },
      { $group: { _id: { $ifNull: ["$source", "other"] }, count: { $sum: 1 } } },
    ]);

    const sourceDist = sourceAgg
      .map((i) => ({ source: (i._id as string) || "other", count: i.count as number }))
      .sort((a, b) => b.count - a.count);

    // Team & user counts
    const [activeTeams, totalTeams, activeUsers] = await Promise.all([
      Team.countDocuments({ status: "active" }),
      Team.countDocuments(),
      User.countDocuments({ status: "active" }),
    ]);

    const conversionRate =
      total > 0 ? +((statusMap.closed / total) * 100).toFixed(1) : 0;

    return {
      summary: {
        total,
        closed: statusMap.closed,
        conversionRate,
        activeTeams,
        totalTeams,
        activeUsers,
      },
      statusDistribution: ALL_STATUSES.map((s) => ({
        status: s,
        count:  statusMap[s],
        pct:    total > 0 ? +((statusMap[s] / total) * 100).toFixed(1) : 0,
      })),
      sourceDistribution: sourceDist,
    };
  }

  // ── 2. Lead timeline (daily / weekly / monthly) ──────────────────────────────

  async getTimeline(
    period: "daily" | "weekly" | "monthly",
    dateFrom?: string,
    dateTo?: string,
  ) {
    const match = this.buildDateFilter(dateFrom, dateTo);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let groupId: any;
    if (period === "daily") {
      groupId = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: DRAW_TZ } };
    } else if (period === "weekly") {
      groupId = {
        year: { $isoWeekYear: { date: "$createdAt", timezone: DRAW_TZ } },
        week: { $isoWeek: { date: "$createdAt", timezone: DRAW_TZ } },
      };
    } else {
      groupId = {
        year:  { $year: { date: "$createdAt", timezone: DRAW_TZ } },
        month: { $month: { date: "$createdAt", timezone: DRAW_TZ } },
      };
    }

    const agg = await Lead.aggregate([
      { $match: match },
      {
        $group: {
          _id:   groupId,
          total: { $sum: 1 },
          ...this.statusSumFields(),
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

    return agg.map((item) => {
      let label: string;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const id = item._id as any;

      if (typeof id === "string") {
        label = id; // YYYY-MM-DD
      } else if (id?.week !== undefined) {
        label = `W${id.week} '${String(id.year).slice(2)}`;
      } else {
        label = `${MONTHS[id.month]} '${String(id.year).slice(2)}`;
      }

      const row: Record<string, number | string> = { label, total: item.total as number };
      ALL_STATUSES.forEach((s) => { row[s] = item[s] as number ?? 0; });
      return row;
    });
  }

  // ── 3. User rankings ─────────────────────────────────────────────────────────
  //
  // Money is counted the way the Revenue tab counts it, so the two agree:
  //   revenue        payments *paid* in the period, whenever the lead came in,
  //                  credited to whoever the lead is assigned to now
  //   pendingAmount  still owed, all time: per team the member sells in, the
  //                  selling amount (else the courses' list price) less
  //                  everything paid, never below 0 — the member "due" of the
  //                  Revenue tab and the team page
  // Lead flow stays on leads *created* in the period: total, the status counts
  // and conversionRate. Someone paid in the period with no new lead in it is
  // listed with a total of 0.

  async getUserRankings(dateFrom?: string, dateTo?: string, limit = 20) {
    const leadMatch    = this.buildDateFilter(dateFrom, dateTo);
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const take         = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 20;
    const assigned     = { assignedTo: { $exists: true, $ne: null } };
    // A Bangalore enrolment's rupees too, in AED (utils/bangaloreRevenue.ts)
    const blr          = await bangaloreLeadsUnion();

    const agg = await Lead.aggregate([
      // Leads that came in during the period
      { $match: { ...leadMatch, ...assigned } },
      { $group: { _id: "$assignedTo", total: { $sum: 1 }, ...this.statusSumFields() } },
      { $addFields: { listed: true } },
      // Payments received during the period
      {
        $unionWith: {
          coll: Lead.collection.name,
          pipeline: [
            ...blr,
            { $match: assigned },
            { $unwind: "$payments" },
            { $match: COUNTED_PAYMENT },
            { $match: paymentMatch },
            { $group: { _id: "$assignedTo", revenue: { $sum: "$payments.amount" } } },
            { $addFields: { listed: true } },
          ],
        },
      },
      // Still owed, all time, per (team × member)
      {
        $unionWith: {
          coll: Lead.collection.name,
          pipeline: [
            { $match: { ...assigned, team: { $exists: true, $ne: null } } },
            { $lookup: { from: "courses", localField: "courses", foreignField: "_id", as: "courseInfo" } },
            {
              $addFields: {
                effectiveAmount: {
                  $ifNull: [
                    "$sellingAmount",
                    {
                      $cond: [
                        { $gt: [{ $size: { $ifNull: ["$courseInfo", []] } }, 0] },
                        { $sum: "$courseInfo.amount" },
                        null,
                      ],
                    },
                  ],
                },
              },
            },
            { $match: { effectiveAmount: { $ne: null } } },
            {
              $group: {
                _id:                  { team: "$team", member: "$assignedTo" },
                totalEffectiveAmount: { $sum: "$effectiveAmount" },
                totalPaid:            { $sum: COUNTED_TOTAL },
              },
            },
            {
              $project: {
                _id:           "$_id.member",
                pendingAmount: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
              },
            },
          ],
        },
      },
      {
        $group: {
          _id:           "$_id",
          listed:        { $max: "$listed" },
          total:         { $sum: "$total" },
          revenue:       { $sum: "$revenue" },
          pendingAmount: { $sum: "$pendingAmount" },
          ...this.statusTotalFields(),
        },
      },
      // Only people with a lead or a payment in the period
      { $match: { listed: true } },
      { $sort: { revenue: -1, total: -1, _id: 1 } },
      {
        $lookup: {
          from:         "users",
          localField:   "_id",
          foreignField: "_id",
          as:           "user",
        },
      },
      { $unwind: { path: "$user", preserveNullAndEmptyArrays: false } },
      { $limit: take },
      {
        $project: {
          userId:        "$_id",
          name:          "$user.name",
          email:         "$user.email",
          designation:   "$user.designation",
          total:         1,
          revenue:       1,
          pendingAmount: 1,
          new: 1, assigned: 1, pending_response: 1, followup: 1,
          lost: 1, not_connected: 1, mia: 1, repeated: 1, callback: 1, cnc: 1, language_barrier: 1, closed: 1,
          conversionRate: {
            $cond: [
              { $gt: ["$total", 0] },
              { $round: [{ $multiply: [{ $divide: ["$closed", "$total"] }, 100] }, 1] },
              0,
            ],
          },
        } as Record<string, unknown>,
      },
    ]);

    return agg.map((item, i) => ({ ...item, rank: i + 1 }));
  }

  // ── 4. Team rankings ─────────────────────────────────────────────────────────
  //
  // totalPayments is what the team received in the period — payments *paid*
  // in it, whenever the lead came in — as on the Revenue tab. Lead flow stays
  // on leads *created* in the period. With no dates (the dashboard) that is
  // every payment and every lead, as before.

  async getTeamRankings(dateFrom?: string, dateTo?: string) {
    const leadMatch    = this.buildDateFilter(dateFrom, dateTo);
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const inTeam       = { team: { $exists: true, $ne: null } };
    // A Bangalore enrolment's rupees too, in AED (utils/bangaloreRevenue.ts)
    const blr          = await bangaloreLeadsUnion();

    // This-month window for the thisMonth field (always current month, regardless of date filter)
    const rankNow = new Date();
    const rankMonthStart = new Date(Date.UTC(rankNow.getUTCFullYear(), rankNow.getUTCMonth(), 1));

    const agg = await Lead.aggregate([
      // Leads that came in during the period
      { $match: { ...leadMatch, ...inTeam } },
      { $group: { _id: "$team", total: { $sum: 1 }, ...this.statusSumFields() } },
      // Payments received during the period
      {
        $unionWith: {
          coll: Lead.collection.name,
          pipeline: [
            ...blr,
            { $match: inTeam },
            { $unwind: "$payments" },
            { $match: COUNTED_PAYMENT },
            { $match: paymentMatch },
            { $group: { _id: "$team", totalPayments: { $sum: "$payments.amount" } } },
          ],
        },
      },
      {
        $group: {
          _id:           "$_id",
          total:         { $sum: "$total" },
          totalPayments: { $sum: "$totalPayments" },
          ...this.statusTotalFields(),
        },
      },
      // Rank by money received
      { $sort: { totalPayments: -1, total: -1, _id: 1 } },
      {
        $lookup: {
          from:         "teams",
          localField:   "_id",
          foreignField: "_id",
          as:           "team",
        },
      },
      { $unwind: { path: "$team", preserveNullAndEmptyArrays: false } },
      {
        $project: {
          teamId:        "$_id",
          name:          "$team.name",
          description:   "$team.description",
          memberCount:   { $size: { $ifNull: ["$team.members", []] } },
          total:         1,
          totalPayments: 1,
          new: 1, assigned: 1, pending_response: 1, followup: 1,
          lost: 1, not_connected: 1, mia: 1, repeated: 1, callback: 1, cnc: 1, language_barrier: 1, closed: 1,
          conversionRate: {
            $cond: [
              { $gt: ["$total", 0] },
              { $round: [{ $multiply: [{ $divide: ["$closed", "$total"] }, 100] }, 1] },
              0,
            ],
          },
        } as Record<string, unknown>,
      },
    ]);

    // Enrich each team with this month's lead count
    const enriched = await Promise.all(
      agg.map(async (item, i) => {
        const thisMonth = await Lead.countDocuments({
          team: item.teamId,
          createdAt: { $gte: rankMonthStart },
        });
        return { ...item, rank: i + 1, thisMonth };
      }),
    );
    return enriched;
  }

  // ── 5. Team lead split over time ─────────────────────────────────────────────

  async getTeamSplit(
    period: "daily" | "weekly" | "monthly" | "yearly",
    dateFrom?: string,
    dateTo?: string,
  ) {
    const match = this.buildDateFilter(dateFrom, dateTo);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let bucketId: any;
    if (period === "daily") {
      bucketId = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: DRAW_TZ } };
    } else if (period === "weekly") {
      bucketId = { year: { $isoWeekYear: { date: "$createdAt", timezone: DRAW_TZ } }, week: { $isoWeek: { date: "$createdAt", timezone: DRAW_TZ } } };
    } else if (period === "monthly") {
      bucketId = { year: { $year: { date: "$createdAt", timezone: DRAW_TZ } }, month: { $month: { date: "$createdAt", timezone: DRAW_TZ } } };
    } else {
      bucketId = { year: { $year: { date: "$createdAt", timezone: DRAW_TZ } } };
    }

    // Aggregate: per (time-bucket, team) → count + status breakdown
    const agg = await Lead.aggregate([
      { $match: match },
      {
        $group: {
          _id:   { bucket: bucketId, team: "$team" },
          count: { $sum: 1 },
          ...this.statusSumFields(),
        },
      },
      { $sort: { "_id.bucket": 1 } },
      {
        $lookup: {
          from:         "teams",
          localField:   "_id.team",
          foreignField: "_id",
          as:           "teamInfo",
        },
      },
      { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          bucket:   "$_id.bucket",
          teamId:   "$_id.team",
          teamName: { $ifNull: ["$teamInfo.name", "Unassigned"] },
          count:    1,
          new: 1, assigned: 1, pending_response: 1, followup: 1,
          lost: 1, not_connected: 1, mia: 1, repeated: 1, callback: 1, cnc: 1, language_barrier: 1, closed: 1,
        } as Record<string, unknown>,
      },
    ]);

    // Collect all unique team names (for chart series)
    const teamSet = new Map<string, string>(); // teamId → teamName
    for (const row of agg) {
      const tid = row.teamId ? String(row.teamId) : "unassigned";
      teamSet.set(tid, row.teamName as string);
    }

    // Build per-bucket totals
    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bucketMap = new Map<string, Record<string, any>>();

    for (const row of agg) {
      // Determine label from bucket
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = row.bucket as any;
      let label: string;
      if (typeof b === "string") {
        label = b;
      } else if (b?.week !== undefined) {
        label = `W${b.week} '${String(b.year).slice(2)}`;
      } else if (b?.month !== undefined) {
        label = `${MONTHS[b.month as number]} '${String(b.year).slice(2)}`;
      } else {
        label = String(b?.year ?? "—");
      }

      if (!bucketMap.has(label)) {
        bucketMap.set(label, { label, total: 0 });
      }

      const bucket = bucketMap.get(label)!;
      const tid    = row.teamId ? String(row.teamId) : "unassigned";
      const tname  = row.teamName as string;

      bucket[tname] = (bucket[tname] ?? 0) + (row.count as number);
      bucket.total  = (bucket.total  ?? 0) + (row.count as number);

      // also accumulate status breakdown per team
      const statusKey = `${tname}__status`;
      if (!bucket[statusKey]) {
        bucket[statusKey] = { new: 0, assigned: 0, pending_response: 0, followup: 0, closed: 0, lost: 0, not_connected: 0, mia: 0, repeated: 0, callback: 0, cnc: 0, language_barrier: 0 };
      }
      ALL_STATUSES.forEach((s) => {
        bucket[statusKey][s] = (bucket[statusKey][s] ?? 0) + ((row[s] as number) ?? 0);
      });
    }

    // Team summary totals (across all periods)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const teamTotals = new Map<string, Record<string, any>>();
    for (const row of agg) {
      const tname = row.teamName as string;
      if (!teamTotals.has(tname)) {
        teamTotals.set(tname, { teamName: tname, total: 0, closed: 0, ...Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) });
      }
      const t = teamTotals.get(tname)!;
      t.total += row.count as number;
      ALL_STATUSES.forEach((s) => { t[s] += (row[s] as number) ?? 0; });
    }

    const teams = Array.from(teamSet.values());
    const timeline = Array.from(bucketMap.values());
    const summary  = Array.from(teamTotals.values()).sort((a, b) => b.total - a.total).map((t, i) => ({
      ...t,
      rank: i + 1,
      conversionRate: t.total > 0 ? +((t.closed / t.total) * 100).toFixed(1) : 0,
    }));

    return { teams, timeline, summary };
  }

  // ── Revenue helpers ──────────────────────────────────────────────────────────

  /** Build a match filter on payments.paidAt (used after $unwind: "$payments") */
  private buildPaymentDateFilter(dateFrom?: string, dateTo?: string): Record<string, unknown> {
    const range = drawDayRange(dateFrom, dateTo);
    return Object.keys(range).length ? { "payments.paidAt": range } : {};
  }

  // ── 6. Revenue overview ───────────────────────────────────────────────────────

  /**
   * Finance's old books in the range (2026-11-25, services/oldBooks.ts): each payment counted for its salesperson
   * here, with the invoice, the client and the course — the Reports page's "Old books collected" card. Already inside
   * every revenue figure (bangaloreLeadsUnion); this only lists them. `notHere`: those whose salesperson isn't a user
   * here are left out.
   */
  async getOldBooks(dateFrom?: string, dateTo?: string) {
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const rows = await OldBooksSale.aggregate<{ invoiceNumber: string; customerName: string; course: string; userId: unknown; name?: string; amount: number; paidAt: Date; paidInFull: boolean }>([
      { $match: { assignedTo: { $ne: null }, "payments.0": { $exists: true } } },
      { $unwind: "$payments" },
      { $match: paymentMatch },
      { $lookup: { from: "users", localField: "assignedTo", foreignField: "_id", as: "u", pipeline: [{ $project: { name: 1 } }] } },
      {
        $project: {
          _id: 0, invoiceNumber: 1, customerName: 1, course: 1, userId: "$assignedTo", name: { $first: "$u.name" },
          amount: "$payments.amount", paidAt: "$payments.paidAt", paidInFull: { $ne: ["$paidInFullAt", null] },
        },
      },
      { $sort: { paidAt: -1 } },
    ]);
    const total = Math.round(rows.reduce((s, r) => s + (r.amount ?? 0), 0) * 100) / 100;
    return { total, count: rows.length, rows: rows.map((r) => ({ ...r, userId: String(r.userId), name: r.name ?? "Unknown user" })) };
  }

  async getRevenueOverview(dateFrom?: string, dateTo?: string) {
    // A Bangalore enrolment's rupees too, in AED (utils/bangaloreRevenue.ts)
    const blr          = await bangaloreLeadsUnion();
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const leadMatch    = this.buildDateFilter(dateFrom, dateTo);

    const [summaryAgg, teamAgg, agentAgg, pendingAgg, overpaidAgg] = await Promise.all([
      // ── total revenue / payment count / paying leads
      Lead.aggregate([
        ...blr,
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          null,
            totalRevenue: { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
      ]),

      // ── top teams by revenue
      Lead.aggregate([
        ...blr,
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          "$team",
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 10 },
        {
          $lookup: {
            from: "teams", localField: "_id", foreignField: "_id", as: "teamInfo",
          },
        },
        { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            teamId:       "$_id",
            name:         { $ifNull: ["$teamInfo.name", "Unassigned"] },
            revenue:      1,
            paymentCount: 1,
          },
        },
      ]),

      // ── top agents by revenue (attributed to lead's assignedTo)
      Lead.aggregate([
        ...blr,
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          "$assignedTo",
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 15 },
        {
          $lookup: {
            from: "users", localField: "_id", foreignField: "_id", as: "userInfo",
          },
        },
        { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: false } },
        {
          $project: {
            userId:       "$_id",
            name:         "$userInfo.name",
            email:        "$userInfo.email",
            designation:  "$userInfo.designation",
            revenue:      1,
            paymentCount: 1,
          },
        },
      ]),

      // ── total pending (sellingAmount ?? course.amount − payments received)
      Lead.aggregate([
        { $match: leadMatch },
        { $lookup: { from: "courses", localField: "courses", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: [
                "$sellingAmount",
                {
                  $cond: [
                    { $gt: [{ $size: { $ifNull: ["$courseInfo", []] } }, 0] },
                    { $sum: "$courseInfo.amount" },
                    null,
                  ],
                },
              ],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  null,
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            totalPending: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),

      // ── overpaid leads (sellingAmount set AND totalPaid > sellingAmount)
      Lead.aggregate([
        { $match: { ...leadMatch, sellingAmount: { $exists: true, $ne: null } } },
        { $addFields: { totalPaidCalc: COUNTED_TOTAL } },
        { $match: { $expr: { $gt: ["$totalPaidCalc", "$sellingAmount"] } } },
        {
          $group: {
            _id:           null,
            overpaidCount: { $sum: 1 },
            overpaidTotal: { $sum: { $subtract: ["$totalPaidCalc", "$sellingAmount"] } },
          },
        },
      ]),
    ]);

    const summary        = summaryAgg[0] ?? { totalRevenue: 0, paymentCount: 0, leadIds: [] };
    const totalRevenue   = summary.totalRevenue   as number ?? 0;
    const paymentCount   = summary.paymentCount   as number ?? 0;
    const payingLeadCount = (summary.leadIds as unknown[])?.length ?? 0;
    const avgRevenuePerLead = payingLeadCount > 0
      ? +((totalRevenue / payingLeadCount).toFixed(2))
      : 0;
    const totalPending   = (pendingAgg[0]?.totalPending as number) ?? 0;
    const overpaidCount  = (overpaidAgg[0]?.overpaidCount as number) ?? 0;
    const overpaidTotal  = (overpaidAgg[0]?.overpaidTotal as number) ?? 0;

    const topTeam  = teamAgg[0]  ? { name: teamAgg[0].name  as string, revenue: teamAgg[0].revenue  as number } : null;
    const topAgent = agentAgg[0] ? { name: agentAgg[0].name as string, revenue: agentAgg[0].revenue as number, designation: agentAgg[0].designation as string | undefined } : null;

    return {
      totalRevenue,
      totalPending,
      overpaidCount,
      overpaidTotal,
      payingLeadCount,
      paymentCount,
      avgRevenuePerLead,
      topTeam,
      topAgent,
      teamBreakdown:  teamAgg.map((t, i)  => ({ ...t, rank: i + 1 })),
      agentBreakdown: agentAgg.map((a, i) => ({ ...a, rank: i + 1 })),
    };
  }

  // ── 7. Revenue timeline (per team, per time bucket) ───────────────────────────

  async getRevenueTimeline(
    period: "daily" | "weekly" | "monthly" | "yearly",
    dateFrom?: string,
    dateTo?: string,
  ) {
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let bucketId: any;
    if (period === "daily") {
      bucketId = { $dateToString: { format: "%Y-%m-%d", date: "$payments.paidAt", timezone: DRAW_TZ } };
    } else if (period === "weekly") {
      bucketId = { year: { $isoWeekYear: { date: "$payments.paidAt", timezone: DRAW_TZ } }, week: { $isoWeek: { date: "$payments.paidAt", timezone: DRAW_TZ } } };
    } else if (period === "monthly") {
      bucketId = { year: { $year: { date: "$payments.paidAt", timezone: DRAW_TZ } }, month: { $month: { date: "$payments.paidAt", timezone: DRAW_TZ } } };
    } else {
      bucketId = { year: { $year: { date: "$payments.paidAt", timezone: DRAW_TZ } } };
    }

    // A Bangalore enrolment's rupees too, in AED (utils/bangaloreRevenue.ts)
    const blr = await bangaloreLeadsUnion();
    const agg = await Lead.aggregate([
      ...blr,
      { $unwind: "$payments" },
      { $match: COUNTED_PAYMENT },
      { $match: paymentMatch },
      {
        $group: {
          _id:     { bucket: bucketId, team: "$team" },
          revenue: { $sum: "$payments.amount" },
        },
      },
      { $sort: { "_id.bucket": 1 } },
      {
        $lookup: {
          from: "teams", localField: "_id.team", foreignField: "_id", as: "teamInfo",
        },
      },
      { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          bucket:   "$_id.bucket",
          teamName: { $ifNull: ["$teamInfo.name", "Unassigned"] },
          revenue:  1,
        },
      },
    ]);

    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    const teamSet   = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bucketMap = new Map<string, Record<string, any>>();

    for (const row of agg) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = row.bucket as any;
      let label: string;
      if (typeof b === "string") {
        label = b;
      } else if (b?.week !== undefined) {
        label = `W${b.week as number} '${String(b.year as number).slice(2)}`;
      } else if (b?.month !== undefined) {
        label = `${MONTHS[b.month as number]} '${String(b.year as number).slice(2)}`;
      } else {
        label = String(b?.year ?? "—");
      }

      const teamName = row.teamName as string;
      teamSet.add(teamName);

      if (!bucketMap.has(label)) bucketMap.set(label, { label, total: 0 });
      const bucket = bucketMap.get(label)!;
      bucket[teamName] = ((bucket[teamName] as number) ?? 0) + (row.revenue as number);
      bucket.total     = ((bucket.total    as number) ?? 0) + (row.revenue as number);
    }

    return {
      teams:    Array.from(teamSet),
      timeline: Array.from(bucketMap.values()),
    };
  }

  // ── 8. Revenue teams with member breakdown ───────────────────────────────────

  async getRevenueTeams(dateFrom?: string, dateTo?: string) {
    // A Bangalore enrolment's rupees too, in AED (utils/bangaloreRevenue.ts)
    const blr          = await bangaloreLeadsUnion();
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);

    const [agg, pendingTeamAgg, pendingMemberAgg] = await Promise.all([
      // ── existing: revenue by team × member (payment-filtered)
      Lead.aggregate([
        ...blr,
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          { team: "$team", member: "$assignedTo" },
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
        {
          $lookup: {
            from: "users", localField: "_id.member", foreignField: "_id", as: "userInfo",
          },
        },
        { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id:              "$_id.team",
            teamRevenue:      { $sum: "$revenue" },
            teamPaymentCount: { $sum: "$paymentCount" },
            teamLeadCount:    { $sum: { $size: "$leadIds" } },
            members: {
              $push: {
                userId:       "$_id.member",
                name:         { $ifNull: ["$userInfo.name", "Unassigned"] },
                designation:  "$userInfo.designation",
                revenue:      "$revenue",
                paymentCount: "$paymentCount",
                leadCount:    { $size: "$leadIds" },
              },
            },
          },
        },
        { $sort: { teamRevenue: -1 } },
        {
          $lookup: {
            from: "teams", localField: "_id", foreignField: "_id", as: "teamInfo",
          },
        },
        { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            teamId:       "$_id",
            name:         { $ifNull: ["$teamInfo.name", "Unassigned"] },
            revenue:      "$teamRevenue",
            paymentCount: "$teamPaymentCount",
            leadCount:    "$teamLeadCount",
            members:      1,
          },
        },
      ]),

      // ── pending per team (sellingAmount ?? course.amount − payments)
      Lead.aggregate([
        { $match: { team: { $exists: true, $ne: null } } },
        { $lookup: { from: "courses", localField: "courses", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: [
                "$sellingAmount",
                {
                  $cond: [
                    { $gt: [{ $size: { $ifNull: ["$courseInfo", []] } }, 0] },
                    { $sum: "$courseInfo.amount" },
                    null,
                  ],
                },
              ],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  "$team",
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            pendingAmount: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),

      // ── pending per (team × member)
      Lead.aggregate([
        { $match: { team: { $exists: true, $ne: null }, assignedTo: { $exists: true, $ne: null } } },
        { $lookup: { from: "courses", localField: "courses", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: [
                "$sellingAmount",
                {
                  $cond: [
                    { $gt: [{ $size: { $ifNull: ["$courseInfo", []] } }, 0] },
                    { $sum: "$courseInfo.amount" },
                    null,
                  ],
                },
              ],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  { team: "$team", member: "$assignedTo" },
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            pendingAmount: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),
    ]);

    // Build lookup maps
    const pendingByTeam   = new Map(pendingTeamAgg.map((r) => [String(r._id), r.pendingAmount as number]));
    const pendingByMember = new Map(
      pendingMemberAgg.map((r) => [
        `${String((r._id as { team: unknown; member: unknown }).team)}__${String((r._id as { team: unknown; member: unknown }).member)}`,
        r.pendingAmount as number,
      ]),
    );

    // Sort members desc + add pct + pending
    return agg.map((team, i) => {
      const teamPending = pendingByTeam.get(String(team.teamId)) ?? 0;
      return {
        ...team,
        rank:          i + 1,
        pendingAmount: teamPending,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        members: (team.members as any[])
          .sort((a, b) => (b.revenue as number) - (a.revenue as number))
          .map((m) => ({
            ...m,
            pendingAmount: pendingByMember.get(`${String(team.teamId)}__${String(m.userId)}`) ?? 0,
            pct: (team.revenue as number) > 0
              ? +(((m.revenue as number) / (team.revenue as number)) * 100).toFixed(1)
              : 0,
          })),
      };
    });
  }

  // ── 9. Team-scoped revenue overview (KPIs + member breakdown) ────────────────

  async getTeamRevenue(teamId: string, dateFrom?: string, dateTo?: string) {
    // A Bangalore enrolment's rupees too, in AED (utils/bangaloreRevenue.ts)
    const blr          = await bangaloreLeadsUnion();
    const teamOid      = new mongoose.Types.ObjectId(teamId);
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const teamFilter   = { team: teamOid };

    const [summaryAgg, memberAgg, pendingAgg, pendingMemberAgg] = await Promise.all([
      Lead.aggregate([
        ...blr,
        { $match: teamFilter },
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          null,
            totalRevenue: { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
      ]),

      Lead.aggregate([
        ...blr,
        { $match: teamFilter },
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          "$assignedTo",
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
        { $sort: { revenue: -1 } },
        {
          $lookup: {
            from: "users", localField: "_id", foreignField: "_id", as: "userInfo",
          },
        },
        { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            userId:       "$_id",
            name:         { $ifNull: ["$userInfo.name", "Unassigned"] },
            designation:  "$userInfo.designation",
            revenue:      1,
            paymentCount: 1,
            leadCount:    { $size: "$leadIds" },
          },
        },
      ]),

      // ── team-level pending (sellingAmount ?? course.amount − payments)
      Lead.aggregate([
        { $match: teamFilter },
        { $lookup: { from: "courses", localField: "courses", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: [
                "$sellingAmount",
                {
                  $cond: [
                    { $gt: [{ $size: { $ifNull: ["$courseInfo", []] } }, 0] },
                    { $sum: "$courseInfo.amount" },
                    null,
                  ],
                },
              ],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  null,
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            totalPending: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),

      // ── per-member pending
      Lead.aggregate([
        { $match: { ...teamFilter, assignedTo: { $exists: true, $ne: null } } },
        { $lookup: { from: "courses", localField: "courses", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: [
                "$sellingAmount",
                {
                  $cond: [
                    { $gt: [{ $size: { $ifNull: ["$courseInfo", []] } }, 0] },
                    { $sum: "$courseInfo.amount" },
                    null,
                  ],
                },
              ],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  "$assignedTo",
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            pendingAmount: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),
    ]);

    const summary         = summaryAgg[0] ?? { totalRevenue: 0, paymentCount: 0, leadIds: [] };
    const totalRevenue    = summary.totalRevenue   as number ?? 0;
    const paymentCount    = summary.paymentCount   as number ?? 0;
    const payingLeadCount = (summary.leadIds as unknown[])?.length ?? 0;
    const avgRevenuePerLead = payingLeadCount > 0
      ? +((totalRevenue / payingLeadCount).toFixed(2))
      : 0;
    const totalPending = (pendingAgg[0]?.totalPending as number) ?? 0;

    const pendingByMember = new Map(
      pendingMemberAgg.map((r) => [String(r._id), r.pendingAmount as number]),
    );

    const topMember = memberAgg[0]
      ? { name: memberAgg[0].name as string, revenue: memberAgg[0].revenue as number, designation: memberAgg[0].designation as string | undefined }
      : null;

    return {
      totalRevenue,
      totalPending,
      payingLeadCount,
      paymentCount,
      avgRevenuePerLead,
      topMember,
      memberBreakdown: memberAgg.map((m, i) => ({
        ...m,
        rank:          i + 1,
        pendingAmount: pendingByMember.get(String(m.userId)) ?? 0,
        pct: totalRevenue > 0
          ? +(((m.revenue as number) / totalRevenue) * 100).toFixed(1)
          : 0,
      })),
    };
  }

  // ── 10. Team-scoped revenue timeline (by member, per time bucket) ─────────────

  async getTeamRevenueTimeline(
    teamId: string,
    period: "daily" | "weekly" | "monthly" | "yearly",
    dateFrom?: string,
    dateTo?: string,
  ) {
    const teamOid      = new mongoose.Types.ObjectId(teamId);
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let bucketId: any;
    if (period === "daily") {
      bucketId = { $dateToString: { format: "%Y-%m-%d", date: "$payments.paidAt", timezone: DRAW_TZ } };
    } else if (period === "weekly") {
      bucketId = { year: { $isoWeekYear: { date: "$payments.paidAt", timezone: DRAW_TZ } }, week: { $isoWeek: { date: "$payments.paidAt", timezone: DRAW_TZ } } };
    } else if (period === "monthly") {
      bucketId = { year: { $year: { date: "$payments.paidAt", timezone: DRAW_TZ } }, month: { $month: { date: "$payments.paidAt", timezone: DRAW_TZ } } };
    } else {
      bucketId = { year: { $year: { date: "$payments.paidAt", timezone: DRAW_TZ } } };
    }

    // A Bangalore enrolment's rupees too, in AED (utils/bangaloreRevenue.ts)
    const blr = await bangaloreLeadsUnion();
    const agg = await Lead.aggregate([
      ...blr,
      { $match: { team: teamOid } },
      { $unwind: "$payments" },
      { $match: COUNTED_PAYMENT },
      { $match: paymentMatch },
      {
        $group: {
          _id:     { bucket: bucketId, member: "$assignedTo" },
          revenue: { $sum: "$payments.amount" },
        },
      },
      { $sort: { "_id.bucket": 1 } },
      {
        $lookup: {
          from: "users", localField: "_id.member", foreignField: "_id", as: "userInfo",
        },
      },
      { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          bucket:     "$_id.bucket",
          memberName: { $ifNull: ["$userInfo.name", "Unassigned"] },
          revenue:    1,
        },
      },
    ]);

    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    const memberSet = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bucketMap = new Map<string, Record<string, any>>();

    for (const row of agg) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = row.bucket as any;
      let label: string;
      if (typeof b === "string") {
        label = b;
      } else if (b?.week !== undefined) {
        label = `W${b.week as number} '${String(b.year as number).slice(2)}`;
      } else if (b?.month !== undefined) {
        label = `${MONTHS[b.month as number]} '${String(b.year as number).slice(2)}`;
      } else {
        label = String(b?.year ?? "—");
      }

      const memberName = row.memberName as string;
      memberSet.add(memberName);

      if (!bucketMap.has(label)) bucketMap.set(label, { label, total: 0 });
      const bucket = bucketMap.get(label)!;
      bucket[memberName] = ((bucket[memberName] as number) ?? 0) + (row.revenue as number);
      bucket.total       = ((bucket.total       as number) ?? 0) + (row.revenue as number);
    }

    return {
      members:  Array.from(memberSet),
      timeline: Array.from(bucketMap.values()),
    };
  }

  // ── 11. Source analytics (per source: status breakdown + revenue) ─────────────

  async getSourceAnalytics(dateFrom?: string, dateTo?: string, teamId?: string) {
    const match: Record<string, unknown> = {
      ...this.buildDateFilter(dateFrom, dateTo),
    };
    if (teamId) {
      match.team = new mongoose.Types.ObjectId(teamId);
    }

    const agg = await Lead.aggregate([
      { $match: match },
      ...(await withBangaloreMoney()),
      {
        $group: {
          _id:            { $ifNull: ["$source", "other"] },
          total:          { $sum: 1 },
          revenue:        { $sum: COUNTED_TOTAL },
          ...this.statusSumFields(),
        },
      },
      { $sort: { total: -1 } },
    ]);

    return agg.map((item) => {
      const total   = item.total as number;
      const closed  = (item.closed as number) ?? 0;
      const lost    = (item.lost   as number) ?? 0;
      return {
        source:         (item._id as string) || "other",
        total,
        closed,
        lost,
        revenue:        (item.revenue as number) ?? 0,
        conversionRate: total > 0 ? +((closed / total) * 100).toFixed(1) : 0,
        lostRate:       total > 0 ? +((lost / total) * 100).toFixed(1) : 0,
      };
    });
  }

  // ── 12. Campaign breakdown for a given source ─────────────────────────────────

  async getSourceCampaigns(source: string, dateFrom?: string, dateTo?: string) {
    const match: Record<string, unknown> = {
      ...this.buildDateFilter(dateFrom, dateTo),
      source,
    };

    const agg = await Lead.aggregate([
      { $match: match },
      ...(await withBangaloreMoney()),
      {
        $group: {
          _id:            { $ifNull: ["$campaign", "(no campaign)"] },
          total:          { $sum: 1 },
          revenue:        { $sum: COUNTED_TOTAL },
          ...this.statusSumFields(),
        },
      },
      { $sort: { total: -1 } },
    ]);

    return agg.map((item) => {
      const total   = item.total as number;
      const closed = (item.closed as number) ?? 0;
      const lost   = (item.lost   as number) ?? 0;
      return {
        campaignId:     (item._id as string) || "(no campaign)",
        total,
        closed,
        lost,
        revenue:        (item.revenue as number) ?? 0,
        conversionRate: total > 0 ? +((closed / total) * 100).toFixed(1) : 0,
        lostRate:       total > 0 ? +((lost / total) * 100).toFixed(1) : 0,
      };
    });
  }

  // ── 13. Status breakdown by period (for comparing periods) ────────────────────

  async getStatusByPeriod(
    period: "daily" | "weekly" | "monthly",
    status: LeadStatus,
    dateFrom?: string,
    dateTo?: string,
  ) {
    const match = {
      ...this.buildDateFilter(dateFrom, dateTo),
      status,
    };

    const groupId =
      period === "daily"
        ? { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: DRAW_TZ } }
        : period === "weekly"
        ? { year: { $isoWeekYear: { date: "$createdAt", timezone: DRAW_TZ } }, week: { $isoWeek: { date: "$createdAt", timezone: DRAW_TZ } } }
        : { year: { $year: { date: "$createdAt", timezone: DRAW_TZ } }, month: { $month: { date: "$createdAt", timezone: DRAW_TZ } } };

    return Lead.aggregate([
      { $match: match },
      { $group: { _id: groupId, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);
  }
}
