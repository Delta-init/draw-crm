"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowLeft, Coins, GraduationCap, ListChecks, Loader2, Pencil, Send, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { fmtFee, academyOf } from "@/lib/academy";
import { AcademyBadge } from "@/components/students/AcademyBadge";
import { aed, inr, ROLE_LABEL, STATE_LABEL, monthLabel } from "@/lib/commission";
import { useAuthStore } from "@/lib/store/authStore";
import { useEnrolment, useRequestInvoice, useSendToLms, sendBackState, uaeTime } from "@/hooks/useEnrolments";
import { CorrectEnrolmentDialog } from "@/components/students/CorrectEnrolmentDialog";
import type { EnrolmentDetail } from "@/types/student";
import { EnrolmentStepsList } from "@/components/students/EnrolmentSteps";
import type { Course } from "@/types/course";

/**
 * One enrolment: the five steps after the close — finance approved, LMS
 * account, CS assigned, onboarded, MT5 bonus — with who did each and when, and
 * what it earns in commission (counted once finance approves it — 2026-10-26). Opened from a
 * My Enrolments card. The closer sees their own; anyone who may view students,
 * any.
 */
export default function EnrolmentPage() {
  const { id } = useParams<{ id: string }>();
  const { data: e, isLoading, isError, error } = useEnrolment(id);
  const sendToLms = useSendToLms();

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mx-auto flex max-w-3xl flex-col gap-5 pb-6">
      <Link href="/enrolments" className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> My Enrolments
      </Link>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
      ) : isError || !e ? (
        <div className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/5 p-4 text-sm text-red-700 dark:text-red-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {(error as { response?: { data?: { message?: string } } })?.response?.data?.message ?? "Couldn't load this enrolment."}
        </div>
      ) : (
        <>
          <Header e={e} />
          <section className="rounded-xl border border-border/50 bg-card p-5">
            <p className="mb-4 flex items-center gap-2 text-sm font-semibold text-foreground">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary"><ListChecks className="h-4 w-4" /></span>
              After the close
            </p>
            <EnrolmentStepsList steps={e.steps} onSendLms={() => sendToLms.mutate(e._id)} sending={sendToLms.isPending} />
          </section>
          <CommissionCard e={e} />
        </>
      )}
    </motion.div>
  );
}

function Header({ e }: { e: EnrolmentDetail }) {
  // Draw sells several courses on one enrolment.
  const courses = (e.courses ?? []).filter((c): c is Course => !!c && typeof c === "object");
  const closer = e.assignedTo && typeof e.assignedTo === "object" ? (e.assignedTo as { name?: string }).name : null;
  const invoice = e.invoice?.invoiceNumber || e.handover?.invoiceNumber;
  const { sentBack, resending, sentAgain, reason } = sendBackState(e);
  const h = e.handover;
  // Correcting and sending again stay with Students → edit here, as on My Enrolments.
  const { hasPermission } = useAuthStore();
  const mayAct = hasPermission("students", "edit");
  const resend = useRequestInvoice();
  const [correcting, setCorrecting] = useState(false);
  return (
    <section className="rounded-xl border border-border/50 bg-card p-5">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10">
          <GraduationCap className="h-5 w-5 text-primary" />
        </div>
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 text-lg font-bold text-foreground">{e.name} <AcademyBadge academy={e.academy} /></h1>
          <p className="text-xs text-muted-foreground">
            {[e.enrollmentNumber, courses.length ? courses.map((c) => c.name).join(" + ") : "No course", fmtFee(e.totalFee, academyOf(e.academy)), invoice ? `Invoice ${invoice}` : "", closer ? `Closed by ${closer}` : "",
              e.enrollmentDate ? `Enrolled ${new Date(e.enrollmentDate).toLocaleDateString("en-AE", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Dubai" })}` : ""]
              .filter(Boolean).join(" · ")}
          </p>
        </div>
      </div>

      {/* Sent back: why, and the two ways on — correct it, or send it again as it stands. */}
      {sentBack && (
        <div className="mt-4 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2.5">
          <p className="flex min-w-0 items-start gap-1.5 text-xs text-red-700 dark:text-red-300">
            <Undo2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Sent back{reason ? `: ${reason}` : " — no reason was given"}
          </p>
          {mayAct && (
            <div className="flex shrink-0 gap-2">
              <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => setCorrecting(true)}>
                <Pencil className="h-3 w-3" /> Correct it
              </Button>
              <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={() => resend.mutate(e._id)} disabled={resend.isPending}>
                {resend.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />} Send again
              </Button>
            </div>
          )}
        </div>
      )}
      {(resending || sentAgain) && h?.resentAt && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-sky-600 dark:text-sky-400">
          {resending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          Sent again {uaeTime(h.resentAt)}
          {(h.resends ?? 0) > 1 ? ` · ${h.resends} times` : ""}
          {resending ? " — on its way to finance" : e.invoice?.approval === "pending" ? " — waiting for approval" : ""}
        </p>
      )}
      {correcting && <CorrectEnrolmentDialog studentId={e._id} open onClose={() => setCorrecting(false)} />}
    </section>
  );
}

const COMMISSION_TONE = {
  progress: "border-amber-500/20 bg-amber-500/5 text-amber-700 dark:text-amber-400",
  waiting: "border-amber-500/20 bg-amber-500/5 text-amber-700 dark:text-amber-400",
  counted: "border-green-500/20 bg-green-500/5 text-green-700 dark:text-green-400",
  excluded: "border-border/60 bg-muted/30 text-muted-foreground",
  reversed: "border-red-500/20 bg-red-500/5 text-red-700 dark:text-red-400",
} as const;

function CommissionCard({ e }: { e: EnrolmentDetail }) {
  const c = e.commission;
  return (
    <section className="rounded-xl border border-border/50 bg-card p-5">
      <p className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary"><Coins className="h-4 w-4" /></span>
        Commission
      </p>
      {!c ? (
        <p className="text-xs text-muted-foreground">
          Counted once every step above is done — for sales closed from 1 October 2026.
        </p>
      ) : (
        <div className={cn("rounded-lg border p-3 text-xs", COMMISSION_TONE[c.state])}>
          <p className="font-semibold">
            {STATE_LABEL[c.state]}{c.state === "counted" && c.month ? ` in ${monthLabel(c.month)}` : ""}
          </p>
          {c.reason && <p className="mt-0.5">{c.reason}</p>}
          {c.lines.length > 0 && (
            <ul className="mt-2 space-y-1 text-foreground">
              {c.lines.map((l) => (
                <li key={`${l.role}-${l.userName}`} className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{ROLE_LABEL[l.role]} · {l.userName}{l.note ? ` — ${l.note}` : ""}</span>
                  <span className="text-right">
                    <span className="font-semibold tabular-nums">{aed(l.earned ?? l.amount)}</span>
                    {/* Paid in rupees, earned in rupees (2026-11-13); before full payment, what the rupee part would pay. */}
                    {(l.earnedInr ?? 0) > 0 ? (
                      <span className="block text-[11px] font-semibold tabular-nums text-amber-600 dark:text-amber-400">+ {inr(l.earnedInr ?? 0)}</span>
                    ) : (l.amountInr ?? 0) > 0 ? (
                      <span className="block text-[11px] tabular-nums text-muted-foreground">{inr(l.amountInr ?? 0)} on a part paid in rupees</span>
                    ) : null}
                    {(l.balance ?? 0) > 0 && (
                      <span className="block text-[11px] tabular-nums text-amber-600 dark:text-amber-400">
                        +{aed(l.balance ?? 0)} once paid in full
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
