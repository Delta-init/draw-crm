"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { useQuery } from "@tanstack/react-query";
import { Download, FileText, Headphones, KeyRound, MousePointerClick, PencilLine, Search } from "lucide-react";
import api from "@/lib/axios";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/shared/ListStates";
import { listContainerVariants, listItemVariants } from "@/lib/animations";
import { cn } from "@/lib/utils";
import type { PersonActivity } from "@/types/activity";

/*
 * The Timeline (the user, 2026-12-12: "entire logs — what he is doing, hearing call recordings, page movements"): one
 * person's Dubai day, everything in order — pages opened and how long, recordings listened to, every save, delete and
 * export, every change to a lead, sign-ins. The Super Admin only (the server refuses anyone else).
 */
type Line = { at: string; kind: string; label: string; detail?: string; seconds?: number; target?: { type: string; id: string; name?: string } | null };
type Timeline = { day: string; lines: Line[]; totals: Record<string, number> };

const KINDS: Record<string, { label: string; icon: React.ElementType; tone: string }> = {
  page: { label: "Pages", icon: FileText, tone: "text-sky-500" },
  listen: { label: "Recordings", icon: Headphones, tone: "text-violet-500" },
  lead: { label: "Lead changes", icon: PencilLine, tone: "text-emerald-500" },
  action: { label: "Saves", icon: MousePointerClick, tone: "text-amber-500" },
  export: { label: "Exports", icon: Download, tone: "text-rose-500" },
  sign: { label: "Sign-ins", icon: KeyRound, tone: "text-muted-foreground" },
};
const ALL = "all";
const clock = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(iso));
const dur = (s?: number) => (s === undefined ? "" : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);

export function ActivityTimeline({ people, day, onDay, maxDay }: { people: PersonActivity[]; day: string; onDay: (d: string) => void; maxDay: string }) {
  const [userId, setUserId] = useState("");
  const [kind, setKind] = useState(ALL);
  const [q, setQ] = useState("");
  const tl = useQuery({
    queryKey: ["activity", "timeline", userId, day],
    queryFn: async () => (await api.get<{ data: Timeline }>("/activity/timeline", { params: { userId, day } })).data.data,
    enabled: !!userId,
    refetchInterval: 60_000,
  });
  const lines = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (tl.data?.lines ?? []).filter((l) => (kind === ALL || l.kind === kind)
      && (!needle || `${l.label} ${l.detail ?? ""} ${l.target?.name ?? ""}`.toLowerCase().includes(needle)));
  }, [tl.data, kind, q]);
  const t = tl.data?.totals ?? {};
  const sorted = [...people].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={userId} onValueChange={setUserId}>
          <SelectTrigger className="h-9 w-full sm:w-64"><SelectValue placeholder="Pick a person" /></SelectTrigger>
          <SelectContent>{sorted.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
        </Select>
        <Input type="date" value={day} max={maxDay} onChange={(e) => e.target.value && onDay(e.target.value)} className="h-9 w-full dark:[color-scheme:dark] sm:w-40" />
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="h-9 w-full sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Everything</SelectItem>
            {Object.entries(KINDS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Lead, page or action" className="h-9 pl-8" />
        </div>
      </div>

      {!userId ? (
        <EmptyState icon={Search} title="Pick a person" text="Their day, everything they did in the CRM: pages, recordings, saves, exports and lead changes." action={null} />
      ) : tl.isLoading ? (
        <TableSkeleton />
      ) : tl.isError ? (
        <ErrorState text={(tl.error as { response?: { data?: { message?: string } } })?.response?.data?.message ?? "The timeline didn't load"} onRetry={() => tl.refetch()} />
      ) : (
        <>
          <div className="flex flex-wrap gap-2 text-xs">
            {Object.entries(KINDS).map(([k, v]) => (
              <Badge key={k} variant="outline" className="gap-1.5"><v.icon className={cn("h-3.5 w-3.5", v.tone)} />{v.label} {t[k] ?? 0}</Badge>
            ))}
            <Badge variant="secondary">On pages {dur(t.pageSeconds ?? 0)}</Badge>
            <Badge variant="secondary">Listening {dur(t.listenSeconds ?? 0)}</Badge>
          </div>
          {!lines.length ? (
            <EmptyState icon={FileText} title="Nothing that day" text="No pages, recordings or changes for this person on this day." action={null} />
          ) : (
            <motion.ol variants={listContainerVariants} initial="hidden" animate="visible" className="divide-y divide-border/50 rounded-xl border border-border/50 bg-card">
              {lines.slice(0, 1500).map((l, i) => {
                const k = KINDS[l.kind] ?? KINDS.action!;
                return (
                  <motion.li key={`${l.at}-${i}`} variants={listItemVariants} className="flex items-start gap-3 px-4 py-2.5 text-sm">
                    <span className="w-16 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{clock(l.at)}</span>
                    <k.icon className={cn("mt-0.5 h-4 w-4 shrink-0", k.tone)} />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-foreground">
                        {l.label}
                        {l.target?.type === "lead" && (
                          <> · <Link href={`/leads/${l.target.id}`} className="text-primary hover:underline">{l.target.name || "the lead"}</Link></>
                        )}
                      </p>
                      {(l.detail || l.seconds !== undefined) && (
                        <p className="text-xs text-muted-foreground">{[l.kind === "lead" ? "" : l.detail, l.seconds !== undefined ? (l.kind === "listen" ? `listened ${dur(l.seconds)}` : `on screen ${dur(l.seconds)}`) : ""].filter(Boolean).join(" · ")}</p>
                      )}
                    </div>
                  </motion.li>
                );
              })}
            </motion.ol>
          )}
          {lines.length > 1500 && <p className="text-xs text-muted-foreground">Showing the first 1,500 — narrow it with the filters.</p>}
        </>
      )}
    </div>
  );
}
