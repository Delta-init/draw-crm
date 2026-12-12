import { Types } from "mongoose";
import { ActivityEvent } from "../models/ActivityEvent.js";
import { LoginEvent } from "../models/LoginEvent.js";
import { Lead } from "../models/Lead.js";

/*
 * The activity log (2026-12-12): what the website reports (pages, listening), and one person's day as a timeline —
 * the log, their sign-ins and every change they made to a lead, in order. Day = a Dubai day.
 */

export type TrackedEvent =
  | { kind: "page"; path: string; title?: string; at: string; seconds: number }
  | { kind: "listen"; callId: string; part?: number; at: string; seconds: number };

/** What the website sends, kept; anything unreadable is dropped. At most 50 a call; times within the last day. */
export async function recordTracked(userId: string, events: TrackedEvent[]): Promise<number> {
  const now = Date.now();
  type Doc = { user: Types.ObjectId; kind: "page" | "listen"; path: string; label: string; seconds: number; createdAt: Date; target?: { type: string; id: string } };
  const docs = events.slice(0, 50).flatMap((e): Doc[] => {
    const at = new Date(e.at);
    if (!Number.isFinite(at.getTime()) || at.getTime() > now + 60_000 || now - at.getTime() > 86_400_000) return [];
    const seconds = Math.max(0, Math.min(Math.round(Number(e.seconds) || 0), 24 * 3600));
    if (e.kind === "page") {
      const path = String(e.path ?? "").split("?")[0]!.slice(0, 300);
      if (!path.startsWith("/")) return [];
      return [{ user: new Types.ObjectId(userId), kind: "page" as const, path, label: `Opened ${path}`.slice(0, 200), seconds, createdAt: at }];
    }
    if (e.kind === "listen") {
      const id = String(e.callId ?? "");
      if (!Types.ObjectId.isValid(id)) return [];
      const part = Number(e.part) > 0 ? ` (part ${Number(e.part) + 1})` : "";
      return [{ user: new Types.ObjectId(userId), kind: "listen" as const, path: `/calls/${id}`, label: `Listened to a call recording${part}`, target: { type: "call", id }, seconds, createdAt: at }];
    }
    return [];
  });
  if (docs.length) await ActivityEvent.insertMany(docs, { ordered: false });
  return docs.length;
}

const DUBAI_MS = 4 * 3600_000;
/** A Dubai day's start and end, in UTC. */
export function dubaiDay(day: string): { from: Date; to: Date } {
  const from = new Date(new Date(`${day}T00:00:00.000Z`).getTime() - DUBAI_MS);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}

export interface TimelineLine { at: string; kind: string; label: string; detail?: string; seconds?: number; target?: { type: string; id: string; name?: string } | null }

/** Everything one person did on one Dubai day, oldest first. */
export async function timelineFor(userId: string, day: string): Promise<{ day: string; lines: TimelineLine[]; totals: Record<string, number> }> {
  const { from, to } = dubaiDay(day);
  const user = new Types.ObjectId(userId);
  const [events, logins, leadLines] = await Promise.all([
    ActivityEvent.find({ user, createdAt: { $gte: from, $lt: to } }).sort({ createdAt: 1 }).limit(5000).lean(),
    LoginEvent.find({ user, createdAt: { $gte: from, $lt: to } }).sort({ createdAt: 1 }).lean(),
    Lead.aggregate([
      { $match: { activityLogs: { $elemMatch: { performedBy: user, createdAt: { $gte: from, $lt: to } } } } },
      { $unwind: "$activityLogs" },
      { $match: { "activityLogs.performedBy": user, "activityLogs.createdAt": { $gte: from, $lt: to } } },
      { $project: { name: 1, a: "$activityLogs" } },
      { $limit: 5000 },
    ]),
  ]);
  // Lead names for the log's lines that name a lead.
  const leadIds = [...new Set(events.filter((e) => e.target?.type === "lead").map((e) => e.target!.id))].filter((id) => Types.ObjectId.isValid(id));
  const names = new Map((await Lead.find({ _id: { $in: leadIds } }).select("name").lean()).map((l) => [String(l._id), String((l as { name?: string }).name ?? "")]));

  const lines: TimelineLine[] = [
    ...events.map((e) => ({
      at: new Date(e.createdAt).toISOString(), kind: e.kind, label: e.label, detail: e.kind === "page" ? e.path : e.status && e.status >= 400 ? `refused (${e.status})` : undefined,
      seconds: e.seconds, target: e.target ? { ...e.target, ...(names.get(e.target.id) ? { name: names.get(e.target.id) } : {}) } : null,
    })),
    ...logins.map((l) => ({ at: new Date((l as { createdAt: Date }).createdAt).toISOString(), kind: "sign", label: l.kind === "login" ? "Signed in" : l.kind === "logout" ? "Signed out" : "Sign-in refused", detail: [l.device, l.ip].filter(Boolean).join(" · ") })),
    ...(leadLines as Array<{ _id: Types.ObjectId; name?: string; a: { action: string; description?: string; createdAt: Date } }>).map((r) => ({
      at: new Date(r.a.createdAt).toISOString(), kind: "lead", label: String(r.a.description ?? r.a.action).slice(0, 200), detail: r.a.action,
      target: { type: "lead", id: String(r._id), name: String(r.name ?? "") },
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const totals: Record<string, number> = {};
  for (const l of lines) totals[l.kind] = (totals[l.kind] ?? 0) + 1;
  totals.pageSeconds = events.filter((e) => e.kind === "page").reduce((s, e) => s + (e.seconds ?? 0), 0);
  totals.listenSeconds = events.filter((e) => e.kind === "listen").reduce((s, e) => s + (e.seconds ?? 0), 0);
  return { day, lines, totals };
}
