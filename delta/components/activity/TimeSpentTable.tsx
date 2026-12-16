"use client";

import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { CalendarRange, Hourglass } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/shared/ListStates";
import { cn } from "@/lib/utils";
import { listContainerVariants, listItemVariants } from "@/lib/animations";
import { useTimeSpent } from "@/hooks/useActivity";
import type { TimeSpentPerson } from "@/types/activity";

/*
 * The Activity page's Time spent tab (the user, 2026-12-16: "time spent per person by week and month"). The minutes
 * each person actually used the CRM — the same active minutes as the People tab's "Active today" — added up over this
 * or last week, this or last month, or any range. A week shows one column a day; anything longer, one column a week.
 * Weeks run Monday to Sunday.
 */

type Period = "this_week" | "last_week" | "this_month" | "last_month" | "custom";

const PERIODS: { key: Period; label: string }[] = [
  { key: "this_week", label: "This week" },
  { key: "last_week", label: "Last week" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "custom", label: "Pick dates" },
];

// ── Day maths on "YYYY-MM-DD" (UTC dates, so no clock or time zone gets in the way) ──
const toDate = (key: string) => new Date(`${key}T00:00:00Z`);
const toKey = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (key: string, n: number) => toKey(new Date(toDate(key).getTime() + n * 86_400_000));
/** Monday of the week the day is in. */
const mondayOf = (key: string) => addDays(key, -((toDate(key).getUTCDay() + 6) % 7));
const monthStart = (key: string) => `${key.slice(0, 7)}-01`;
const monthEnd = (key: string) => {
  const d = toDate(monthStart(key));
  return toKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
};
const daysBetween = (from: string, to: string) => Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000) + 1;
const dayLabel = (key: string) => toDate(key).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric" });
const shortDate = (key: string) => toDate(key).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });

function rangeOf(period: Period, today: string): { from: string; to: string } {
  switch (period) {
    case "this_week":
      return { from: mondayOf(today), to: today };
    case "last_week": {
      const from = addDays(mondayOf(today), -7);
      return { from, to: addDays(from, 6) };
    }
    case "this_month":
      return { from: monthStart(today), to: today };
    case "last_month": {
      const prev = addDays(monthStart(today), -1);
      return { from: monthStart(prev), to: monthEnd(prev) };
    }
    default:
      return { from: mondayOf(today), to: today };
  }
}

/** The table's columns: a day each for a week or less, otherwise a Monday-to-Sunday week each (cut to the range). */
function columnsOf(from: string, to: string): { key: string; label: string; days: string[] }[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  if (days.length <= 7) return days.map((d) => ({ key: d, label: dayLabel(d), days: [d] }));
  const weeks = new Map<string, string[]>();
  for (const d of days) {
    const w = mondayOf(d);
    weeks.set(w, [...(weeks.get(w) ?? []), d]);
  }
  return Array.from(weeks.values()).map((ds) => ({
    key: ds[0]!,
    label: ds.length === 1 ? shortDate(ds[0]!) : `${shortDate(ds[0]!)} – ${shortDate(ds[ds.length - 1]!)}`,
    days: ds,
  }));
}

export function fmtMinutes(total: number): string {
  const m = Math.max(0, Math.round(total));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r}m`;
  return r ? `${h}h ${r}m` : `${h}h`;
}

interface TimeSpentTableProps {
  /** Today in the CRM's working time zone, "YYYY-MM-DD". */
  today: string;
  search?: string;
  teamId?: string;
  enabled: boolean;
  onClearFilters: () => void;
}

export function TimeSpentTable({ today, search, teamId, enabled, onClearFilters }: TimeSpentTableProps) {
  const [period, setPeriod] = useState<Period>("this_week");
  const [custom, setCustom] = useState(() => rangeOf("this_week", today));
  const range = period === "custom" ? custom : rangeOf(period, today);

  const q = useTimeSpent({ ...range, search, teamId }, enabled);
  const items = q.data?.items ?? [];
  const columns = useMemo(() => columnsOf(range.from, range.to), [range.from, range.to]);
  const maxTotal = Math.max(1, ...items.map((i) => i.totalMinutes));
  const activePeople = items.filter((i) => i.totalMinutes > 0).length;
  const span = daysBetween(range.from, range.to);

  const setCustomDay = (which: "from" | "to", value: string) => {
    if (!value) return;
    setCustom((c) => {
      const next = { ...c, [which]: value };
      // Keep the range the right way round, and no longer than a year (what the server keeps).
      if (next.from > next.to) return { from: value, to: value };
      if (daysBetween(next.from, next.to) > 366) return which === "from" ? { from: value, to: addDays(value, 365) } : { from: addDays(value, -365), to: value };
      return next;
    });
  };

  const cell = (p: TimeSpentPerson, days: string[]) => days.reduce((a, d) => a + (p.perDay[d] ?? 0), 0);

  return (
    <div className="space-y-3">
      {/* ── Period ── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="-mx-1 max-w-full overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="inline-flex w-fit rounded-lg border border-border/60 bg-muted/40 p-0.5">
            {PERIODS.map((p) => (
              <motion.button
                key={p.key}
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={() => {
                  if (p.key === "custom") setCustom(range);
                  setPeriod(p.key);
                }}
                aria-pressed={period === p.key}
                className={cn(
                  "whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  period === p.key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                )}
              >
                {p.label}
              </motion.button>
            ))}
          </div>
        </div>
        {period === "custom" ? (
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Input type="date" value={custom.from} max={today} onChange={(e) => setCustomDay("from", e.target.value)} className="h-8 w-full sm:w-36" aria-label="From" />
            <span className="text-xs text-muted-foreground">to</span>
            <Input type="date" value={custom.to} max={today} onChange={(e) => setCustomDay("to", e.target.value)} className="h-8 w-full sm:w-36" aria-label="To" />
          </div>
        ) : (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <CalendarRange className="h-3.5 w-3.5" />
            {range.from === range.to ? shortDate(range.from) : `${shortDate(range.from)} – ${shortDate(range.to)}`} · {span} day{span === 1 ? "" : "s"}
          </span>
        )}
        {q.data && (
          <span className="text-xs text-muted-foreground sm:ml-auto">
            <span className="font-semibold text-foreground">{fmtMinutes(q.data.totalMinutes)}</span> in all · {activePeople} of {items.length}{" "}
            {items.length === 1 ? "person" : "people"} used the CRM
          </span>
        )}
      </div>

      <Card className="overflow-hidden border-border/50">
        <CardContent className="p-0">
          {q.isLoading ? (
            <TableSkeleton />
          ) : q.error ? (
            <ErrorState onRetry={() => q.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState
              icon={Hourglass}
              title="Nobody matches"
              text="Try clearing the search or the team."
              action={
                <Button size="sm" variant="outline" onClick={onClearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            <>
              {/* Desktop: a table, a column per day (a week) or per week (longer). */}
              <div className="hidden overflow-x-auto lg:block">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Person</th>
                      <th className="px-3 py-2.5 font-medium">Total</th>
                      <th className="px-3 py-2.5 text-right font-medium">Days active</th>
                      <th className="px-3 py-2.5 text-right font-medium">Per active day</th>
                      {columns.map((c) => (
                        <th key={c.key} className="whitespace-nowrap px-3 py-2.5 text-right font-medium">
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <motion.tbody variants={listContainerVariants} initial="hidden" animate="visible" className="divide-y divide-border/50">
                    {items.map((p) => (
                      <motion.tr key={p.id} variants={listItemVariants} className={cn("hover:bg-muted/30", !p.totalMinutes && "text-muted-foreground")}>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-foreground">{p.name}</div>
                          <div className="max-w-[16rem] truncate text-xs text-muted-foreground">
                            {[p.role, p.teams.join(", ")].filter(Boolean).join(" · ") || p.email}
                          </div>
                        </td>
                        <td className="min-w-[10rem] px-3 py-2.5">
                          <div className="font-mono text-sm font-semibold">{p.totalMinutes ? fmtMinutes(p.totalMinutes) : "—"}</div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <motion.div
                              className="h-full origin-left rounded-full bg-primary"
                              initial={{ scaleX: 0 }}
                              animate={{ scaleX: p.totalMinutes / maxTotal }}
                              transition={{ duration: 0.4 }}
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs">{p.daysActive || "—"}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs">{p.daysActive ? fmtMinutes(p.totalMinutes / p.daysActive) : "—"}</td>
                        {columns.map((c) => {
                          const m = cell(p, c.days);
                          return (
                            <td key={c.key} className={cn("px-3 py-2.5 text-right font-mono text-xs", !m && "text-muted-foreground/60")}>
                              {m ? fmtMinutes(m) : "—"}
                            </td>
                          );
                        })}
                      </motion.tr>
                    ))}
                  </motion.tbody>
                </table>
              </div>

              {/* Phone and tablet: a card each. */}
              <motion.div variants={listContainerVariants} initial="hidden" animate="visible" className="divide-y divide-border/50 lg:hidden">
                {items.map((p) => (
                  <motion.div key={p.id} variants={listItemVariants} className="space-y-2 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate font-medium">{p.name}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {[p.role, p.teams.join(", ")].filter(Boolean).join(" · ") || p.email}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-mono text-sm font-semibold">{p.totalMinutes ? fmtMinutes(p.totalMinutes) : "—"}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {p.daysActive ? `${p.daysActive} day${p.daysActive === 1 ? "" : "s"} · ${fmtMinutes(p.totalMinutes / p.daysActive)}/day` : "Not active"}
                        </div>
                      </div>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <motion.div
                        className="h-full origin-left rounded-full bg-primary"
                        initial={{ scaleX: 0 }}
                        animate={{ scaleX: p.totalMinutes / maxTotal }}
                        transition={{ duration: 0.4 }}
                      />
                    </div>
                    {p.totalMinutes > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {columns.map((c) => {
                          const m = cell(p, c.days);
                          return (
                            <span key={c.key} className={cn("rounded-md bg-muted/60 px-1.5 py-0.5 text-[11px]", !m && "text-muted-foreground/60")}>
                              {c.label}: <span className="font-mono">{m ? fmtMinutes(m) : "—"}</span>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </motion.div>
                ))}
              </motion.div>
            </>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        Minutes someone was using the CRM (the same as &ldquo;Active today&rdquo; on People), not their HRMS clock-in time. Days in{" "}
        {q.data?.timezone ?? "the CRM's time zone"}.
      </p>
    </div>
  );
}
