import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { checkPermission } from "../middleware/permissions.js";
import {
  heartbeatHandler,
  idleStretchesHandler,
  loginEventsHandler,
  peopleHandler,
  attendanceHandler,
  trackHandler,
  timelineHandler,
  timeSpentHandler,
} from "../controllers/activityController.js";

const router = Router();

// Everyone signed in reports their own activity.
router.post("/heartbeat", authenticate, heartbeatHandler);
// …and the pages they open and the recordings they listen to (2026-12-12).
router.post("/track", authenticate, trackHandler);

// The Activity page — the Super Admin, and any role given the Activity box.
router.get("/people", authenticate, checkPermission("activity", "view"), peopleHandler);
router.get("/logins", authenticate, checkPermission("activity", "view"), loginEventsHandler);
router.get("/idle", authenticate, checkPermission("activity", "view"), idleStretchesHandler);
// The Attendance tab: the HRMS's shift and the day's clock-ins and clock-outs.
router.get("/attendance", authenticate, checkPermission("activity", "view"), attendanceHandler);
// Time spent per person over a week, a month or any range (2026-12-16).
router.get("/time-spent", authenticate, checkPermission("activity", "view"), timeSpentHandler);
// One person's day, everything they did — the Super Admin only (checked in the handler).
router.get("/timeline", authenticate, timelineHandler);

export default router;
