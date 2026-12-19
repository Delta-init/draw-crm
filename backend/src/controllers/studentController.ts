import type { Request, Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "../types/index.js";
import { StudentService } from "../services/studentService.js";
import { CourseChangeService } from "../services/courseChangeService.js";
import { sendSuccess, sendError } from "../utils/response.js";

const svc = new StudentService();
const courseChanges = new CourseChangeService();

export const createStudent = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    // Who closed it, for the lead's history when the close fills in its email.
    const student = await svc.createStudent(req.body, req.user?.userId);
    sendSuccess(res, "Student created", student, 201);
  } catch (err) { next(err); }
};

/**
 * Whether an email can be this client's, or another client here holds it (the
 * user, 2026-10-10: one email, one client — finance files an enrolment under
 * whoever has its email). Asked by the close dialog and the correction dialog
 * before they save; the close and the correction refuse it regardless.
 *
 * GET /api/v1/students/email-check?email=&leadId= | &studentId=[&name=&phone=]
 *   → { ok, takenBy?: { kind, name, code? }, message? }
 */
export const checkEmail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = req.query as Record<string, unknown>;
    const result = await svc.checkEmail({ email: q.email, leadId: q.leadId, studentId: q.studentId, name: q.name, phone: q.phone });
    sendSuccess(res, result.ok ? "Nobody else has this email" : result.message ?? "This email is someone else's", result);
  } catch (err) { next(err); }
};

/**
 * Take the payment receipt, before the enrolment that will carry it exists.
 *
 * Uploaded on its own rather than as part of the close, because the close
 * creates a student and hands it to finance in one go, and a multipart body
 * carrying both a file and the enrolment would have to be unpicked before
 * either could be validated. This returns a stored file; the close is then the
 * same JSON it always was, with the receipt named in it.
 *
 * Keyed under the lead, since that is what exists at the time.
 */
export const uploadPaymentReceipt = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const file = req.file;
    if (!file) return sendError(res, "No file was uploaded", 400);

    const { storageConfigured, uploadFile } = await import("../lib/storage.js");
    if (!storageConfigured()) {
      return sendError(res, "File storage is not configured, so a receipt cannot be taken", 503);
    }

    // The uploader's filename never becomes the key. It is theirs to choose,
    // and a key built from it could otherwise reach outside this prefix.
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    const leadId = String(req.params.leadId ?? "unfiled").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
    const uploaded = await uploadFile({
      key: `enrolment-receipts/${leadId}/${Date.now()}-${safe}`,
      buffer: file.buffer,
      mimeType: file.mimetype,
      originalName: file.originalname,
    });

    sendSuccess(res, "Receipt uploaded", {
      name: file.originalname.slice(0, 200),
      url: uploaded.url,
      key: uploaded.key,
      size: uploaded.size,
      mimeType: uploaded.mimeType,
    });
  } catch (err) { next(err); }
};

export const getStudents = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await svc.getStudents(req.query as Record<string, string>);
    res.json({ success: true, data: result.students, pagination: result.pagination });
  } catch (err) { next(err); }
};

export const getStudentById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const student = await svc.getStudentById(req.params.id);
    sendSuccess(res, "Student fetched", student);
  } catch (err) { next(err); }
};

export const getStudentByLeadId = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const student = await svc.getStudentByLeadId(req.params.leadId);
    sendSuccess(res, "Student fetched", student ?? null);
  } catch (err) { next(err); }
};

export const updateStudent = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const student = await svc.updateStudent(req.params.id, req.body);
    sendSuccess(res, "Student updated", student);
  } catch (err) { next(err); }
};

export const deleteStudent = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await svc.deleteStudent(req.params.id);
    sendSuccess(res, "Student deleted", { deleted: result });
  } catch (err) { next(err); }
};

// ── Enrolments, and what finance made of them ────────────────────────────────

/**
 * A counsellor's own enrolments, each with the state of its invoice.
 *
 * Until now the only way to learn what happened to that invoice — whether
 * anybody approved it, whether it was sent back, whether it was ever raised
 * at all — was a finance login and a different application. This is that
 * answer, on the side of the wall where the question gets asked.
 */
export const getMyEnrolments = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);
    // Every role sees its own sales; everyone's ("mine=false") only a role that
    // may see students — the same rule the Students page goes by.
    const role = req.user?.role;
    const seesEveryone = !!role && (
      (role.isSystemRole && role.roleName === "Super Admin") || role.permissions?.students?.view === true
    );
    const result = await svc.listEnrolments({
      ...(req.query as Record<string, string>),
      ...(seesEveryone ? {} : { mine: "true" }),
      userId,
    });
    res.json({
      success: true,
      data: result.rows,
      counts: result.counts,
      pagination: result.pagination,
    });
  } catch (err) { next(err); }
};

/**
 * The closing book, a day at a time.
 *
 * GET /api/students/closings/daily?dateFrom=&dateTo=&team=&user=&mine=true
 *
 * `mine=true` narrows it to the caller, which is what a counsellor wants and
 * what a manager does not — so it is asked for rather than assumed, unlike the
 * enrolments list, whose screen is called "My Enrolments" and means it.
 */
export const getDailyClosings = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const q = req.query as Record<string, string>;
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);

    const data = await svc.listDailyClosings({
      dateFrom: q.dateFrom?.trim() || undefined,
      dateTo: q.dateTo?.trim() || undefined,
      team: q.team?.trim() || undefined,
      user: q.mine === "true" ? userId : q.user?.trim() || undefined,
    }, { userId, role: req.user?.role });
    sendSuccess(res, "Daily closings fetched successfully", data);
  } catch (err) { next(err); }
};

/**
 * One enrolment, for its own page: its five steps with who did each and when,
 * and its commission as the viewer may see it. The closer, or anyone who may
 * view students.
 *
 * GET /api/v1/students/enrolments/:id
 */
export const getEnrolment = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);
    const enrolment = await svc.getEnrolment(req.params.id, { userId, role: req.user?.role as never });
    sendSuccess(res, "Enrolment fetched", enrolment);
  } catch (err) { next(err); }
};

/** POST /api/v1/students/enrolments/:id/lms — finance asked to make the LMS account now (2026-12-19). */
export const sendEnrolmentToLms = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);
    const result = await svc.sendToLms(req.params.id, { userId, role: req.user?.role as never });
    sendSuccess(res, result.message, { sent: true });
  } catch (err) { next(err); }
};

/**
 * Send this enrolment to finance, or send it again.
 *
 * The queue row is upserted with $setOnInsert, so a row that already exists
 * keeps the payload it was created with — the snapshot of the sale. This
 * resets the schedule instead, which is what "try again now" means for one
 * that failed or is waiting on a backoff, and it builds a fresh payload for
 * one that was sent back — see requestInvoice's own doc comment.
 */
export const requestInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await svc.requestInvoice(req.params.id);
    if (!result.queued) return sendError(res, result.message, 409);
    sendSuccess(res, result.message, { queued: true });
  } catch (err) { next(err); }
};

/**
 * What the correction form starts from: the enrolment, whether finance has it
 * sent back and why, the money the lead holds of its own, and — for whoever
 * may move a sale — the counsellors and teams.
 *
 * GET /api/v1/students/:id/correction
 */
export const getCorrection = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);
    const data = await svc.getCorrection(req.params.id, { userId, role: req.user?.role });
    sendSuccess(res, "Correction fetched", data);
  } catch (err) { next(err); }
};

/**
 * Correct an enrolment finance sent back — everything the close took — and
 * send it to finance again, in one step.
 *
 * PUT /api/v1/students/:id/correction
 */
export const correctEnrolment = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);
    const result = await svc.correctEnrolment(req.params.id, req.body ?? {}, { userId, role: req.user?.role });
    sendSuccess(res, result.message, result.student);
  } catch (err) { next(err); }
};

/**
 * What the Change course dialog starts from (2026-11-23): whether a change can be asked now and why not, the course,
 * fee and paid amount, the invoice as finance has it, and every change asked for so far.
 *
 * GET /api/v1/students/:id/course-change
 */
export const getCourseChange = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);
    sendSuccess(res, "Course change fetched", await courseChanges.info({ userId, role: req.user?.role }, req.params.id));
  } catch (err) { next(err); }
};

/**
 * Ask finance to change the course of an enrolment it approved (2026-11-23) — it waits in finance's Approvals.
 *
 * POST /api/v1/students/:id/course-change  { courseId, fee, reason, key? }  →  the request, pending
 */
export const requestCourseChange = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendError(res, "Not authenticated", 401);
    const change = await courseChanges.request({ userId, role: req.user?.role }, req.params.id, req.body ?? {});
    sendSuccess(res, "Sent to finance — it changes once finance approves it", change, 201);
  } catch (err) { next(err); }
};
