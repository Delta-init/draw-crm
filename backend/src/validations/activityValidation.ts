import { z } from "zod";
import { isAttendanceDay } from "../services/attendanceDayService.js";

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");
/** Query strings arrive as "" when a filter is cleared — that means "no filter". */
const optionalQuery = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === "" || v === undefined ? undefined : v), schema.optional());
const paging = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

// POST /activity/heartbeat — sent every minute by the web app
export const heartbeatSchema = z.object({ active: z.boolean() }).strict();

// GET /activity/people
export const peopleQuery = z.object({
  search: optionalQuery(z.string().trim().max(100)),
  teamId: optionalQuery(objectId),
});

// GET /activity/logins
export const loginEventsQuery = z
  .object({
    ...paging,
    userId: optionalQuery(objectId),
    kind: optionalQuery(z.enum(["login", "login_failed", "logout"])),
    from: optionalQuery(z.coerce.date()),
    to: optionalQuery(z.coerce.date()),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: "'from' must be before 'to'", path: ["from"] });

// GET /activity/idle
export const idleStretchesQuery = z.object({
  ...paging,
  userId: optionalQuery(objectId),
});

// GET /activity/attendance and GET /teams/:id/attendance — the HRMS's shift and the day's clock-ins (today if no day).
const attendanceDay = optionalQuery(z.string().trim().refine(isAttendanceDay, "day is a date (YYYY-MM-DD), no later than tomorrow"));
export const attendanceQuery = z.object({
  day: attendanceDay,
  teamId: optionalQuery(objectId),
  search: optionalQuery(z.string().trim().max(100)),
});
export const teamAttendanceQuery = z.object({ day: attendanceDay });

// GET /activity/time-spent — active time per person over a range of days (2026-12-16). Days in the working hours'
// time zone, "YYYY-MM-DD", at most a year apart (active minutes are kept a year).
const dayKey = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "a date (YYYY-MM-DD)");
export const timeSpentQuery = z
  .object({
    from: dayKey,
    to: dayKey,
    teamId: optionalQuery(objectId),
    search: optionalQuery(z.string().trim().max(100)),
  })
  .refine((q) => q.from <= q.to, { message: "'from' must be before 'to'", path: ["from"] })
  .refine((q) => Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`) <= 366 * 86_400_000, {
    message: "At most a year at a time",
    path: ["to"],
  });
