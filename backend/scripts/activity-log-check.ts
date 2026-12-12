/**
 * The activity log (the user, 2026-12-12: "entire logs — what he is doing, hearing call recordings, page movements")
 * against a scratch database: the server writes a signed-in person's saves, deletes and exports and a recording
 * opened (never a read, never the heartbeat, never someone viewing as them); the website's pages and listening are
 * kept (bad ones dropped); one person's day comes back in order with their lead changes and sign-ins, for the Super
 * Admin only. Run: scripts/activity-log-check.sh.
 */
import { Types } from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri) || !/scratch/.test(uri)) { console.error(`Refusing: ${uri}`); process.exit(1); }
let failures = 0, checks = 0;
const check = (label: string, ok: boolean, detail = "") => { checks++; if (ok) console.log(`  ✓ ${label}`); else { failures++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); } };
const j = (v: unknown) => String(JSON.stringify(v)).slice(0, 500);

const vapid = (await import("web-push")).default.generateVAPIDKeys();
Object.assign(process.env, { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, JWT_SECRET: "activity-log-check-jwt", JWT_REFRESH_SECRET: "activity-log-check-refresh", NODE_ENV: "test", RUN_SCHEDULERS: "false" });
const mongoose = (await import("mongoose")).default;
await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const db = mongoose.connection.db!;
const { signAccessToken } = await import("../src/utils/jwt.js");
const express = (await import("express")).default;
const routes = (await import("../src/routes/index.js")).default;
const { errorHandler } = await import("../src/middleware/errorHandler.js");
const { activityLog, lineFor, targetOf } = await import("../src/middleware/activityLog.js");
const { ActivityEvent } = await import("../src/models/ActivityEvent.js");
const app = express();
app.use(express.json());
app.use(activityLog);
app.use("/api/v1", routes);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as { port: number }).port;
const tokens: Record<string, string> = {};
const api = async (method: string, path: string, who: string | null, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, { method, headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};
const settle = () => new Promise((r) => setTimeout(r, 300));

const role = { admin: new Types.ObjectId(), staff: new Types.ObjectId() };
await db.collection("roles").insertMany([
  { _id: role.admin, roleName: "Super Admin", isSystemRole: true, permissions: {} },
  { _id: role.staff, roleName: "Sales Staff", isSystemRole: false, permissions: { leads: { view: true, edit: true, create: true }, activity: { view: true } } },
]);
const ids: Record<string, Types.ObjectId> = {};
for (const [n, r] of [["Admin", role.admin], ["Ann", role.staff]] as const) {
  ids[n] = new Types.ObjectId();
  await db.collection("users").insertOne({ _id: ids[n], name: n, email: `${n.toLowerCase()}@test.local`, password: "x", role: r, status: "active" });
  tokens[n] = signAccessToken({ userId: String(ids[n]), email: `${n.toLowerCase()}@test.local`, roleId: String(r) });
}
const lead = new Types.ObjectId();
const now = new Date();
await db.collection("leads").insertOne({ _id: lead, name: "Client A", phone: "+971500000001", assignedTo: ids.Ann, status: "assigned", notes: [], activityLogs: [{ action: "status_changed", description: "Status changed from \"assigned\" to \"followup\"", performedBy: ids.Ann, createdAt: now }] });

console.log("\nThe rules");
check("a save is kept, with what it was done to", lineFor("PUT", `/api/v1/leads/${lead}`)?.kind === "action" && targetOf(`/api/v1/leads/${lead}/notes`)?.id === String(lead) && targetOf(`/api/v1/leads/${lead}/notes`)?.type === "lead");
check("a read isn't; the heartbeat and the page log aren't", lineFor("GET", "/api/v1/leads") === null && lineFor("POST", "/api/v1/activity/heartbeat") === null && lineFor("POST", "/api/v1/activity/track") === null);
check("a recording opened and an export are", lineFor("GET", `/api/v1/calls/log/${lead}/recording-link`)?.kind === "listen" && lineFor("GET", "/api/v1/reports/export")?.kind === "export");

console.log("\nThe server writes saves");
let r = await api("PUT", `/leads/${lead}`, "Ann", { notes: "x" });
await settle();
let ev = await ActivityEvent.find({ user: ids.Ann }).lean();
check("Ann's save of the lead: one line, its route and the lead, whatever came back", ev.length === 1 && ev[0]!.kind === "action" && ev[0]!.target?.id === String(lead) && ev[0]!.method === "PUT" && typeof ev[0]!.status === "number", j({ s: r.status, ev }));
await api("GET", "/leads", "Ann");
await settle();
check("…reading the leads adds nothing", (await ActivityEvent.countDocuments({ user: ids.Ann })) === 1);
await api("POST", "/activity/heartbeat", "Ann", { active: true });
await settle();
check("…nor the heartbeat", (await ActivityEvent.countDocuments({ user: ids.Ann })) === 1);
await api("PUT", `/leads/${lead}`, null, { notes: "x" });
await settle();
check("nobody signed in: nothing", (await ActivityEvent.countDocuments({})) === 1);

console.log("\nThe website's pages and listening");
const t0 = new Date(Date.now() - 5 * 60_000).toISOString();
r = await api("POST", "/activity/track", "Ann", { events: [
  { kind: "page", path: "/leads?status=new", title: "Leads", at: t0, seconds: 75 },
  { kind: "listen", callId: String(new Types.ObjectId()), part: 1, at: t0, seconds: 42.4 },
  { kind: "page", path: "no-slash", at: t0, seconds: 3 },
  { kind: "listen", callId: "nope", at: t0, seconds: 3 },
  { kind: "page", path: "/old", at: new Date(Date.now() - 3 * 86_400_000).toISOString(), seconds: 3 },
] });
check("two kept, three bad ones dropped", r.status === 200 && r.body.data?.kept === 2, j(r.body));
const page = await ActivityEvent.findOne({ user: ids.Ann, kind: "page" }).lean();
const listen = await ActivityEvent.findOne({ user: ids.Ann, kind: "listen" }).lean();
check("the page without its query, 75 seconds; the listening rounded, its part named", page?.path === "/leads" && page.seconds === 75 && listen?.seconds === 42 && /part 2/.test(listen.label), j({ page, listen }));
r = await api("POST", "/activity/track", "Ann", { events: "x" });
check("not a list: refused", r.status === 400);
r = await api("POST", "/activity/track", null, { events: [] });
check("not signed in: refused", r.status === 401);

console.log("\nThe Timeline");
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=${day}`, "Admin");
const kinds = (r.body.data?.lines ?? []).map((l: any) => l.kind);
check("the Super Admin: Ann's day with her page, listening, save and lead change, in order", r.status === 200 && ["page", "listen", "action", "lead"].every((k) => kinds.includes(k))
  && r.body.data.lines.every((l: any, i: number, a: any[]) => i === 0 || a[i - 1].at <= l.at), j(r.body));
check("…the lead named on its lines, and the totals", r.body.data?.lines.some((l: any) => l.kind === "action" && l.target?.name === "Client A") && r.body.data.totals.pageSeconds === 75 && r.body.data.totals.listenSeconds === 42, j(r.body.data?.totals));
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=${day}`, "Ann");
check("anyone else, even with the Activity box: refused", r.status === 403);
r = await api("GET", `/activity/timeline?userId=nope&day=${day}`, "Admin");
check("no person: refused", r.status === 400);
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=2026-1-1`, "Admin");
check("a day not YYYY-MM-DD: refused", r.status === 400);
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=2020-01-01`, "Admin");
check("a day with nothing: empty", r.status === 200 && r.body.data.lines.length === 0);

server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${checks - failures}/${checks} checks passed${failures ? ` — ${failures} FAILED` : ""}`);
process.exit(failures ? 1 : 0);
