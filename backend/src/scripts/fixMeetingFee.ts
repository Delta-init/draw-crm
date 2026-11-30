/**
 * Gives the mentor's meeting fee to a month's sales that missed it (the user, 2026-12-01: "this meeting done by the
 * mentors so they need to get commission also").
 *
 * The fee is worked out once, when a sale is counted, and never redone. A sale counted before Root's meeting fees were
 * live, or whose close named its mentor only afterwards, pays the mentor nothing. This asks Root again for each of the
 * month's counted sales whose close names a mentor that the sale doesn't pay, with that meeting, and takes ONLY the fee:
 * each line keeps its person, and its amount moves by exactly what the fee takes off it (or gives back, where the sale
 * paid another mentor before). Anything else Root would now decide differently is listed and left as it is.
 *
 *   --set <studentId>=<mentor email>   the close names this mentor (one with none, or the wrong one). Repeatable. The
 *                                      mentor's name is taken from another close that names them, else from the
 *                                      email; pass --name "<Name>" right after it to give it.
 *
 * Draw: a sale can be several courses on one invoice; Root is asked with the enrolment's courses, as the sweep does.
 * Only with COMMISSION_FROM_ROOT on. Reads and prints only, unless --write; --write saves the closes and sales as they
 * were to an undo file first (--undo <file> puts them back). Run it from the API folder on the server:
 *
 *   bun src/scripts/fixMeetingFee.ts --month 2026-11
 *   bun src/scripts/fixMeetingFee.ts --month 2026-11 --set <studentId>=<mentor email> --write
 *   bun src/scripts/fixMeetingFee.ts --undo <file>
 */
import "dotenv/config";
import mongoose from "mongoose";
import { readFileSync, writeFileSync } from "node:fs";
import { fromRoot, rootResolve } from "../services/rootCommission.js";
import { meetingInput } from "../services/commissionService.js";

const { EJSON } = mongoose.mongo.BSON;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const idOf = (v: unknown) => (v ? String((v as { _id?: unknown })._id ?? v) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;
const aed = (n: number) => `AED ${r2(n).toLocaleString("en-US")}`;
const ROLE: Record<string, string> = { sales: "Sales", tl: "TL", sm: "SM" };

type Line = { role: string; user: unknown; userName: string; amount: number; amountInr?: number; note?: string; mentorCut?: number };
type Mentor = { email: string; name?: string; amount: number; [k: string]: unknown };
type Resolved = { state: string; reason: string; lines: Line[]; mentor?: Mentor | null };
export type Resolver = (input: Parameters<typeof rootResolve>[0]) => Promise<Resolved>;
export type SetMentor = { student: string; email: string; name?: string };

/** The enrolment's courses that exist, in its order — as trackSales asks Root. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function coursesOf(student: any): Promise<string[]> {
  const ids = ((student.courses ?? []) as unknown[]).map(idOf).filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (!ids.length) return [];
  const found = await mongoose.connection.db!.collection("courses")
    .find({ _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } }, { projection: { _id: 1 } }).toArray();
  return ids.filter((id) => found.some((c) => String(c._id) === id));
}

/** A mentor's name as another close gave it; else what was passed; else the email's first part. */
async function mentorName(email: string, given?: string): Promise<string> {
  if (given?.trim()) return given.trim();
  const other = await mongoose.connection.db!.collection("students")
    .findOne({ "mentorMeeting.mentorEmail": email, "mentorMeeting.mentorName": { $nin: [null, ""] } }, { projection: { mentorMeeting: 1 } });
  return String(other?.mentorMeeting?.mentorName ?? "") || email.split("@")[0]!.toUpperCase();
}

export async function fixMeetingFees(o: { month: string; sets?: SetMentor[]; write: boolean; resolve?: Resolver; undoFile?: string }):
  Promise<{ lines: string[]; count: number; undoFile?: string }> {
  const resolve: Resolver = o.resolve ?? (rootResolve as unknown as Resolver);
  if (!o.resolve && !fromRoot()) throw new Error("COMMISSION_FROM_ROOT is off here: the meeting fee is Root's. Nothing was read.");
  if (!MONTH.test(o.month ?? "")) throw new Error(`--month is YYYY-MM, not "${o.month ?? ""}"`);
  const db = mongoose.connection.db!;
  const studentsCol = db.collection("students");
  const salesCol = db.collection("commissionsales");
  const out: string[] = [];

  // The closes to name a mentor on, checked before anything else.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const setOn = new Map<string, { before: any; meeting: Record<string, unknown> }>();
  for (const s of o.sets ?? []) {
    const email = s.email.trim().toLowerCase();
    if (!mongoose.Types.ObjectId.isValid(s.student)) throw new Error(`--set: "${s.student}" is not a student id`);
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error(`--set: "${s.email}" is not an email`);
    const before = await studentsCol.findOne({ _id: new mongoose.Types.ObjectId(s.student) });
    if (!before) throw new Error(`--set: no student ${s.student}`);
    setOn.set(s.student, { before, meeting: { mentorEmail: email, mentorName: await mentorName(email, s.name), checked: true } });
  }

  // The month's counted sales whose close names a mentor the sale doesn't pay (with the --set closes as they will be).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sales: any[] = await salesCol.find({ month: o.month, state: "counted" }).sort({ saleDate: 1 }).toArray();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const changes: Array<{ sale: any; student: any; set: Record<string, unknown>; meeting: Record<string, unknown>; named: boolean }> = [];
  let left = 0;
  for (const sale of sales) {
    const student = setOn.get(idOf(sale.student))?.before ?? await studentsCol.findOne({ _id: sale.student });
    if (!student) continue;
    const named = setOn.has(idOf(sale.student));
    const meeting = named ? setOn.get(idOf(sale.student))!.meeting : student.mentorMeeting;
    const m = meetingInput(meeting);
    if (!m) continue;
    if (String(sale.mentor?.email ?? "").toLowerCase() === m.mentorEmail && !named) continue;
    const head = `${sale.invoiceNumber || "no invoice"} · ${sale.studentName || student.name || "—"} · ${sale.courseName || "no course"} · ${sale.closerName || "no closer"}`;

    const courses = await coursesOf(student);
    if (!courses.length || courses[0] !== idOf(sale.course)) { out.push(`${head}: its courses are not the ones it was counted on — left as it is`); left++; continue; }
    const r = await resolve({ closer: idOf(student.assignedTo), team: idOf(student.team), courses, meeting: m });
    if (r.state !== "counted") { out.push(`${head}: Root would hold it now (${r.reason}) — left as it is`); left++; continue; }
    if (!r.mentor || !(num(r.mentor.amount) > 0)) { out.push(`${head}: Root gives no meeting fee on this course — left as it is`); left++; continue; }
    const was: Line[] = sale.lines ?? [];
    const key = (l: Line) => `${l.role}|${idOf(l.user)}`;
    if (was.length !== r.lines.length || was.some((x) => !r.lines.some((l) => key(l) === key(x)))) {
      out.push(`${head}: Root would now pay other people on its lines — left as it is`); left++; continue;
    }
    // Each line moves by the fee only: back to what it was before any earlier mentor's cut, less this one's.
    const moved: string[] = [];
    let other = false;
    const lines = was.map((x) => {
      const now = r.lines.find((l) => key(l) === key(x))!;
      const expected = r2(num(x.amount) + num(x.mentorCut) - num(now.mentorCut));
      if (r2(num(now.amount)) !== expected) other = true;
      if (r2(num(now.amount)) !== r2(num(x.amount))) moved.push(`${ROLE[x.role] ?? x.role} ${x.userName} ${aed(num(x.amount))} → ${aed(num(now.amount))}`);
      const { mentorCut: _c, ...rest } = x;
      return { ...rest, amount: r2(num(now.amount)), ...(num(now.mentorCut) > 0 ? { mentorCut: r2(num(now.mentorCut)) } : {}) };
    });
    if (other) { out.push(`${head}: Root's amounts for this course changed since it was counted, not only by the fee — left as it is`); left++; continue; }
    const was_ = sale.mentor?.email ? ` (instead of ${sale.mentor.name || sale.mentor.email} ${aed(num(sale.mentor.amount))})` : "";
    out.push(`${head}: mentor ${r.mentor.name || r.mentor.email} +${aed(num(r.mentor.amount))}${was_}${moved.length ? ` · ${moved.join(" · ")}` : ""}${named ? " · close now names this mentor" : ""}`);
    changes.push({ sale, student, set: { lines, mentor: r.mentor, meeting }, meeting, named });
  }

  // A --set close whose sale isn't a counted sale of the month: its close is still named, nothing else moves.
  for (const [id, s] of setOn) {
    if (changes.some((c) => idOf(c.student._id) === id)) continue;
    const sale = await salesCol.findOne({ student: s.before._id });
    out.push(`${s.before.name || id}: close names ${s.meeting.mentorName} — its sale is ${sale ? `${sale.state} in ${sale.month}` : "not counted yet"}; ${sale?.state === "counted" ? "left as it is (see above)" : "the sweep gives the fee once it counts"}`);
  }

  const count = changes.length;
  out.push("", `${o.month}: ${sales.length} counted sales · ${count} to give the meeting fee${left ? ` · ${left} left as they are` : ""}`);
  if (count) out.push("A month finance has approved already keeps what was approved; the CRM commission page shows the person as changed.");
  const setOnly = [...setOn.keys()].filter((id) => !changes.some((c) => idOf(c.student._id) === id));
  if (!o.write || (!count && !setOnly.length)) return { lines: out, count };

  const undoFile = o.undoFile ?? `fix-meeting-fee-undo-${o.month}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const saved = {
    students: [...setOn.values()].map((s) => s.before),
    sales: changes.map((c) => c.sale),
  };
  writeFileSync(undoFile, EJSON.stringify(saved, undefined, 2, { relaxed: false }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const back = EJSON.parse(readFileSync(undoFile, "utf8")) as any;
  if (back?.students?.length !== saved.students.length || back?.sales?.length !== saved.sales.length) throw new Error(`The undo file ${undoFile} didn't read back — nothing changed`);
  for (const [, s] of setOn) await studentsCol.updateOne({ _id: s.before._id }, { $set: { mentorMeeting: s.meeting } });
  for (const c of changes) await salesCol.updateOne({ _id: c.sale._id }, { $set: c.set });
  return { lines: [...out, "", "written"], count, undoFile };
}

/** Puts the closes and sales back as they were saved. */
export async function undoFixMeetingFees(file: string): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const saved = EJSON.parse(readFileSync(file, "utf8")) as { students: any[]; sales: any[] };
  const db = mongoose.connection.db!;
  for (const s of saved.students ?? []) await db.collection("students").replaceOne({ _id: s._id }, s);
  for (const s of saved.sales ?? []) await db.collection("commissionsales").replaceOne({ _id: s._id }, s);
  return (saved.students?.length ?? 0) + (saved.sales?.length ?? 0);
}

/** --set <id>=<email> [--name "<Name>"], repeatable. */
export function parseSets(argv: string[]): SetMentor[] {
  const sets: SetMentor[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== "--set") continue;
    const [student, email] = String(argv[i + 1] ?? "").split("=");
    if (!student || !email) throw new Error(`--set is <studentId>=<mentor email>, not "${argv[i + 1] ?? ""}"`);
    const name = argv[i + 2] === "--name" ? String(argv[i + 3] ?? "") : undefined;
    sets.push({ student, email, ...(name ? { name } : {}) });
  }
  return sets;
}

if (import.meta.main) {
  const argv = process.argv;
  const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? String(argv[i + 1] ?? "") : ""; };
  await mongoose.connect(process.env.MONGODB_URI!, { authSource: "admin" });
  try {
    if (arg("--undo")) console.log(`Put back ${await undoFixMeetingFees(arg("--undo"))} records from ${arg("--undo")}.`);
    else {
      const write = argv.includes("--write");
      const r = await fixMeetingFees({ month: arg("--month"), sets: parseSets(argv), write });
      for (const l of r.lines) console.log(l);
      if (r.undoFile) console.log(`\nUndo file: ${r.undoFile}`);
      if (!write) console.log("\nNothing written. To change them: the same command with --write.");
    }
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
  await mongoose.disconnect();
}
