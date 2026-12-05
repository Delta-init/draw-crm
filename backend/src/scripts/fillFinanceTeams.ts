/**
 * Fills in, in finance, the team of every enrolment this CRM sent before it said its team (the user, 2026-12-05:
 * "team wise report in finance, for all CRMs"). Each enrolment gets the team kept on the sale, else its lead's, by
 * name; one with no team is left out (finance shows it as this CRM's "no team"). Only the team changes in finance.
 *
 * Reads and prints only, unless --apply. Running it again gives the same result. Run it from the API folder on the
 * server once this CRM's API is deployed:
 *
 *   bun src/scripts/fillFinanceTeams.ts            (what it would send)
 *   bun src/scripts/fillFinanceTeams.ts --apply    (send it)
 */
import "dotenv/config";
import mongoose from "mongoose";
import { academyOf } from "../types/index.js";
import { financeOrgOf, sendEnrolmentTeams } from "../services/financeClient.js";

const apply = process.argv.includes("--apply");
const uri = process.env.MONGODB_URI ?? "";
if (!uri) { console.error("MONGODB_URI is not set."); process.exit(1); }
await mongoose.connect(uri, { authSource: "admin" });
const db = mongoose.connection.db!;

const teams = new Map((await db.collection("teams").find({}, { projection: { name: 1 } }).toArray()).map((t) => [String(t._id), String(t.name ?? "").trim().slice(0, 80)]));
const students = await db.collection("students").find({}, { projection: { leadId: 1, team: 1, academy: 1 } }).toArray();
const leadTeam = new Map((await db.collection("leads").find({ _id: { $in: students.filter((s) => !s.team).map((s) => s.leadId).filter(Boolean) } }, { projection: { team: 1 } }).toArray()).map((l) => [String(l._id), l.team]));

// By finance organization, each enrolment with its team.
const byOrg = new Map<string, { externalId: string; team: string }[]>();
const count = new Map<string, number>();
let noTeam = 0, noOrg = 0;
for (const s of students) {
  const teamId = s.team ?? leadTeam.get(String(s.leadId));
  const team = teamId ? teams.get(String(teamId)) ?? "" : "";
  if (!team) { noTeam++; continue; }
  count.set(team, (count.get(team) ?? 0) + 1);
  const org = financeOrgOf(academyOf(s.academy));
  if (!org) { noOrg++; continue; }
  const list = byOrg.get(org) ?? [];
  list.push({ externalId: String(s._id), team });
  byOrg.set(org, list);
}
console.log(`${students.length} enrolments: ${[...count].map(([t, n]) => `${t} ${n}`).join(", ") || "none with a team"}; no team ${noTeam}${noOrg ? `; no finance organization set up for ${noOrg}` : ""}.`);

if (!apply) {
  console.log("Nothing sent. Run again with --apply to fill these teams in finance.");
} else {
  for (const [org, items] of byOrg) {
    const total = { updated: 0, unchanged: 0, notFound: 0 };
    for (let i = 0; i < items.length; i += 500) {
      const r = await sendEnrolmentTeams(items.slice(i, i + 500), org);
      total.updated += r.updated; total.unchanged += r.unchanged; total.notFound += r.notFound;
    }
    console.log(`Finance organization …${org.slice(-4)}: ${total.updated} filled in, ${total.unchanged} already had it, ${total.notFound} not in finance (not sent there, or another organization's).`);
  }
}
await mongoose.disconnect();
process.exit(0);
