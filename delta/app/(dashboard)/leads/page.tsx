"use client";
import { useState, useMemo, useEffect, useRef, useCallback, Suspense } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Plus, Search, Pencil, Trash2, Loader2, ChevronLeft, ChevronRight,
  X, Upload, FileText, ChevronDown, ExternalLink, AlertTriangle,
  CalendarDays, Filter, Tags, ArrowRightLeft, CheckSquare, Square,
  LayoutGrid, List, Columns3, GripVertical, Phone, History,
  ArrowUpDown, ArrowUp, ArrowDown, MessageCircle,
  Send,
} from "lucide-react";
import Link from "next/link";
import { TodayLeadsButton } from "@/components/leads/LeadsDateFilter";
import { ClickToCall } from "@/components/leads/ClickToCall";
import { MultiSelect } from "@/components/ui/multi-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
} from "@/components/ui/responsive-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { LeadDialog } from "@/components/leads/LeadDialog";
import { DeleteLeadDialog } from "@/components/leads/DeleteLeadDialog";
import { AssignLeadDialog } from "@/components/leads/AssignLeadDialog";
import { InlinePick, InlineText, InlineToggle } from "@/components/leads/InlineCell";
import { LeadWhatsAppCard } from "@/components/leads/LeadWhatsAppCard";
import { KanbanBoard } from "@/components/leads/KanbanBoard";
import { MoveToCrmDialog } from "@/components/leads/MoveToCrmDialog";
import { LOST_REASONS, LostReasonModal } from "@/components/leads/LostReasonModal";
import { useMayMoveToCrm } from "@/hooks/useCrmLeadMoves";
import { useLeads, useLeadSources, useUpdateLeadStatus, useBulkUpdateLeadStatus, useBulkDeleteLeads, useBulkAssignLeadsToTeam, useUpdateLead, useAssignLead } from "@/hooks/useLeads";
import type { UpdateLeadFormValues } from "@/lib/validations/leadSchema";
import { useAllCourses } from "@/hooks/useCourses";
import { useUsers } from "@/hooks/useUsers";
import { useTeams } from "@/hooks/useTeams";
import { useAuthStore } from "@/lib/store/authStore";
import { formatDate } from "@/lib/utils";
import { drawDate, drawRange } from "@/lib/drawDates";
import { useRouter, useSearchParams } from "next/navigation";
import type { Lead } from "@/types/lead";
import type { LeadStatus } from "@/lib/statusConfig";
import type { User } from "@/types";
import { INITIAL_RESPONSE_CONFIG, PRIMARY_CONCERN_CONFIG, FOLLOWUP_STRATEGY_CONFIG } from "@/lib/leadConfig";
import { CloseLeadDialog, CloseLeadsQueue } from "@/components/students/CloseLeadDialog";
import { toast } from "@/lib/toast";

// ─── Constants ────────────────────────────────────────────────────────────────

import { LEAD_STATUSES, STATUS_META } from "@/lib/statusConfig";

const THREECX_URL = "https://deltainstitutions.3cx.ae:5002";

const STATUS_OPTIONS: { value: LeadStatus | "all"; label: string }[] = [
  { value: "all", label: "All Status" },
  ...LEAD_STATUSES.map((s) => ({ value: s as LeadStatus, label: STATUS_META[s].label })),
];

const STATUS_COLORS: Record<LeadStatus, string> = Object.fromEntries(
  LEAD_STATUSES.map((s) => [s, STATUS_META[s].color]),
) as Record<LeadStatus, string>;

const STATUS_LABELS: Record<LeadStatus, string> = Object.fromEntries(
  LEAD_STATUSES.map((s) => [s, STATUS_META[s].label]),
) as Record<LeadStatus, string>;

// ─── Column definitions ───────────────────────────────────────────────────────

/** Columns turned on for everyone after people had saved their own choice of columns (2026-12-14). */
const COLUMNS_ADDED_ON = ["lostReason"];
interface ColumnDef { id: string; label: string; defaultVisible: boolean; alwaysVisible?: boolean }

const ALL_COLUMNS: ColumnDef[] = [
  { id: "name",                 label: "Name",               defaultVisible: true,  alwaysVisible: true  },
  { id: "contact",              label: "Contact",            defaultVisible: true,  alwaysVisible: true  },
  { id: "status",               label: "Status",             defaultVisible: true,  alwaysVisible: true  },
  { id: "source",               label: "Source",             defaultVisible: true  },
  { id: "course",               label: "Course",             defaultVisible: true  },
  { id: "team",                 label: "Team",               defaultVisible: true  },
  { id: "assignedTo",           label: "Assigned To",        defaultVisible: true  },
  { id: "assignedAt",           label: "Assigned At",        defaultVisible: false },
  { id: "reporter",             label: "Reporter",           defaultVisible: false },
  { id: "created",              label: "Created",            defaultVisible: false },
  { id: "lastFollowup",         label: "Last Followup",      defaultVisible: true  },
  { id: "calls",                label: "Calls (3CX)",        defaultVisible: true  },
  { id: "demo",                 label: "Demo",               defaultVisible: false },
  { id: "firstContactTime",     label: "First Contact",      defaultVisible: false },
  { id: "initialLeadResponse",  label: "Response",           defaultVisible: true  },
  { id: "primaryConcern",       label: "Concern",            defaultVisible: true  },
  { id: "followupStrategyType", label: "Strategy",           defaultVisible: true  },
  // 2026-12-14: the reason picked when the lead was marked lost (label from LOST_REASONS)
  { id: "lostReason",           label: "Lost Reason",        defaultVisible: true  },
];

/** Lost reason value → its label, e.g. "price_too_high" → "Price Too High". */
const LOST_REASON_LABELS: Record<string, string> = Object.fromEntries(LOST_REASONS.map((r) => [r.value, r.label]));

const DEFAULT_VISIBLE = new Set(ALL_COLUMNS.filter((c) => c.defaultVisible).map((c) => c.id));
/** This browser's last choice of Table or Kanban on the Leads page. */
const LEADS_VIEW_KEY = "crm_leads_view";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** A lead's calls through 3CX (counted from 3CX's calls, 2026-10-12): calls · connected · not connected. */
function CallCounts({ lead }: { lead: Lead }) {
  const total = lead.callCount ?? 0;
  if (!total) return <span className="text-xs text-muted-foreground/40">—</span>;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[11px] font-semibold tabular-nums"
      title={`${total} calls through 3CX — ${lead.callConnected ?? 0} connected, ${lead.callNotConnected ?? 0} not connected`}
    >
      <span className="text-sky-400">{total}</span>
      <span className="text-emerald-400">✓{lead.callConnected ?? 0}</span>
      <span className="text-orange-400">✗{lead.callNotConnected ?? 0}</span>
    </span>
  );
}

function StatusBadge({ status }: { status: LeadStatus }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_COLORS[status] ?? "bg-gray-500/15 text-gray-400 border-gray-500/30"}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

function getUserName(user: User | string | null | undefined): string {
  if (!user) return "Unassigned";
  if (typeof user === "object") return user.name;
  return user;
}

function getUserId(user: User | string | null | undefined): string {
  if (!user) return "";
  if (typeof user === "object") return user._id;
  return user;
}

// ─── Active filter pill ───────────────────────────────────────────────────────

function FilterPill({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
      {label}
      <button onClick={onRemove} className="ml-0.5 hover:text-primary/60 transition-colors">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

function LeadsPageContent() {
  const { hasPermission, user } = useAuthStore();
  const router = useRouter();
  const searchParams = useSearchParams();

  // ── Filter state — all initialised from URL params ───────────────────────────
  const [search, setSearch] = useState(() => searchParams.get("q") ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState(() => searchParams.get("q") ?? "");
  const [page, setPage] = useState(() => Number(searchParams.get("page") ?? "1"));
  const [limit, setLimit] = useState(() => Number(searchParams.get("limit") ?? "10"));
  const [status, setStatus] = useState<string>(() => searchParams.get("status") ?? "all");
  const [assignedTo, setAssignedTo] = useState<string>(() => searchParams.get("assignedTo") ?? "all");
  const [reporter, setReporter] = useState<string>(() => searchParams.get("reporter") ?? "all");
  const [dateFrom, setDateFrom] = useState<string>(() => searchParams.get("from") ?? "");
  const [dateTo, setDateTo] = useState<string>(() => searchParams.get("to") ?? "");
  const [courseId, setCourseId] = useState<string>(() => searchParams.get("course") ?? "all");
  const [teamId, setTeamId] = useState<string>(() => searchParams.get("team") ?? "all");
  const [demoScheduled, setDemoScheduled] = useState<string>(() => searchParams.get("demoScheduled") ?? "all");
  const [demoAttended, setDemoAttended] = useState<string>(() => searchParams.get("demoAttended") ?? "all");
  const [followupFrom, setFollowupFrom] = useState<string>(() => searchParams.get("followupFrom") ?? "");
  const [followupTo, setFollowupTo] = useState<string>(() => searchParams.get("followupTo") ?? "");
  // "all", or one or more sources joined by commas (picked several at once since 2026-11-12).
  const [source, setSource] = useState<string>(() => searchParams.get("source") ?? "all");
  const pickedSources = source === "all" ? [] : source.split(",").filter(Boolean);
  // 2026-12-14: one of LOST_REASONS, or "all" — works on its own (the API shows lost leads with that reason)
  const [lostReason, setLostReason] = useState<string>(() => searchParams.get("lostReason") ?? "all");
  const [sortBy, setSortBy] = useState<string>(() => searchParams.get("sortBy") ?? "createdAt");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">(() => (searchParams.get("sortOrder") as "asc" | "desc") ?? "desc");
  const [showFilters, setShowFilters] = useState(() => {
    // Auto-open filters panel if any filter param is present in URL
    const sp = searchParams;
    return !!(sp.get("status") || sp.get("assignedTo") || sp.get("reporter") || sp.get("course") || sp.get("team") || sp.get("from") || sp.get("to") || sp.get("demoScheduled") || sp.get("demoAttended") || sp.get("followupFrom") || sp.get("source") || sp.get("lostReason"));
  });

  // ── View mode — synced to ?view= URL param ────────────────────────────────────
  // Table or Kanban: a link's ?view= wins, else what this browser last chose (the owner, 2026-10-07).
  const [viewMode, setViewMode] = useState<"table" | "kanban">(() => {
    const v = searchParams.get("view");
    if (v === "kanban" || v === "table") return v;
    if (typeof window === "undefined") return "table";
    try { return localStorage.getItem(LEADS_VIEW_KEY) === "kanban" ? "kanban" : "table"; } catch { return "table"; }
  });

  const [visibleColumns, setVisibleColumns] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return DEFAULT_VISIBLE;
    try {
      const saved = localStorage.getItem("crm_leads_columns");
      if (saved) {
        const set = new Set(JSON.parse(saved) as string[]);
        // Columns switched on for everyone since (Lost Reason, 2026-12-14): added once to a saved choice, after
        // that it is theirs to turn off.
        const done = new Set(JSON.parse(localStorage.getItem("crm_leads_columns_added") ?? "[]") as string[]);
        const fresh = COLUMNS_ADDED_ON.filter((id) => !done.has(id));
        if (fresh.length) {
          fresh.forEach((id) => set.add(id));
          localStorage.setItem("crm_leads_columns", JSON.stringify(Array.from(set)));
          localStorage.setItem("crm_leads_columns_added", JSON.stringify([...Array.from(done), ...fresh]));
        }
        return set;
      }
    } catch { /* ignore */ }
    return DEFAULT_VISIBLE;
  });

  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    if (typeof window === "undefined") return ALL_COLUMNS.map((c) => c.id);
    try {
      const saved = localStorage.getItem("crm_leads_column_order");
      if (saved) {
        const parsed = JSON.parse(saved) as string[];
        // Merge: keep saved order, append any new columns not yet in saved
        const savedSet = new Set(parsed);
        const all = ALL_COLUMNS.map((c) => c.id);
        const merged = [...parsed.filter((id) => all.includes(id)), ...all.filter((id) => !savedSet.has(id))];
        return merged;
      }
    } catch { /* ignore */ }
    return ALL_COLUMNS.map((c) => c.id);
  });

  // Drag state for column reordering (uses refs to avoid re-renders during drag)
  const dragColId = useRef<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  function onColDragStart(id: string) {
    dragColId.current = id;
  }

  function onColDragOver(e: React.DragEvent, id: string) {
    e.preventDefault();
    if (dragColId.current && dragColId.current !== id) setDragOverId(id);
  }

  function onColDrop(e: React.DragEvent, targetId: string) {
    e.preventDefault();
    const sourceId = dragColId.current;
    if (!sourceId || sourceId === targetId) { setDragOverId(null); return; }
    setColumnOrder((prev) => {
      const next = [...prev];
      const from = next.indexOf(sourceId);
      const to   = next.indexOf(targetId);
      if (from === -1 || to === -1) return prev;
      next.splice(from, 1);
      next.splice(to, 0, sourceId);
      try { localStorage.setItem("crm_leads_column_order", JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    dragColId.current = null;
    setDragOverId(null);
  }

  function onColDragEnd() {
    dragColId.current = null;
    setDragOverId(null);
  }

  function toggleColumn(id: string) {
    setVisibleColumns((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      try { localStorage.setItem("crm_leads_columns", JSON.stringify(Array.from(next))); } catch { /* ignore */ }
      return next;
    });
  }

  // Ordered list of columns to render (respects both order and visibility)
  const orderedColumns = columnOrder
    .map((id) => ALL_COLUMNS.find((c) => c.id === id))
    .filter(Boolean) as typeof ALL_COLUMNS;

  const col = (id: string) => visibleColumns.has(id);

  // ── Column header renderer ────────────────────────────────────────────────────
  function renderColHeader(colId: string) {
    if (colId === "name")   return <th key="name"   className="px-4 py-3 text-left">Name</th>;
    if (colId === "status") return <th key="status" className="px-4 py-3 text-left">Status</th>;
    if (!col(colId)) return null;
    const labelMap: Record<string, { label: string; cls: string }> = {
      contact:              { label: "Contact",       cls: "px-4 py-3 text-left" },
      source:               { label: "Source",        cls: "px-4 py-3 text-left hidden md:table-cell" },
      course:               { label: "Course",        cls: "px-4 py-3 text-left hidden lg:table-cell" },
      team:                 { label: "Team",          cls: "px-4 py-3 text-left hidden lg:table-cell" },
      assignedTo:           { label: "Assigned To",   cls: "px-4 py-3 text-left hidden lg:table-cell" },
      assignedAt:           { label: "Assigned At",   cls: "px-4 py-3 text-left hidden xl:table-cell" },
      reporter:             { label: "Reporter",      cls: "px-4 py-3 text-left hidden xl:table-cell" },
      created:              { label: "Created",       cls: "px-4 py-3 text-left hidden xl:table-cell" },
      lastFollowup:         { label: "Last Followup", cls: "px-4 py-3 text-left hidden lg:table-cell" },
      calls:                { label: "Calls",         cls: "px-4 py-3 text-left hidden lg:table-cell" },
      demo:                 { label: "Demo",          cls: "px-4 py-3 text-left hidden lg:table-cell" },
      firstContactTime:     { label: "First Contact", cls: "px-4 py-3 text-left hidden xl:table-cell" },
      initialLeadResponse:  { label: "Response",      cls: "px-4 py-3 text-left hidden lg:table-cell" },
      primaryConcern:       { label: "Concern",       cls: "px-4 py-3 text-left hidden lg:table-cell" },
      followupStrategyType: { label: "Strategy",      cls: "px-4 py-3 text-left hidden lg:table-cell" },
      lostReason:           { label: "Lost Reason",   cls: "px-4 py-3 text-left hidden lg:table-cell" },
    };
    const h = labelMap[colId];
    if (!h) return null;
    return <th key={colId} className={h.cls}>{h.label}</th>;
  }

  // ── Editing in the table (2026-12-13) — the same rule as the Status drop-down: your own leads, or any as a
  // super admin / team leader, and only with leads:edit (the server checks it again).
  function mayEdit(l: Lead) {
    return canEdit && (isAdmin || getUserId(l.assignedTo as User | string | null) === user?._id);
  }
  function saveField(l: Lead, data: UpdateLeadFormValues) {
    return updateLeadAsync({ id: l._id, data });
  }

  // ── Column cell renderer ──────────────────────────────────────────────────────
  function renderColCell(colId: string, lead: Lead) {
    if (colId === "name") return (
      <td key="name" className="px-4 py-4">
        <InlineText value={lead.name} disabled={!mayEdit(lead)} maxLength={100} className="font-medium" placeholder="No name"
          onSave={(v) => { if (!v) { toast.error("Name is required"); throw new Error("empty"); } return saveField(lead, { name: v }); }} />
      </td>
    );
    if (colId === "status") return (
      <td key="status" className="px-4 py-4">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={getUserId(lead.assignedTo as User | string | null) !== user?._id && !isAdmin}
            asChild
          >
            <button className="flex items-center gap-1 group/status">
              <StatusBadge status={lead.status} />
              <ChevronDown className="h-3 w-3 text-muted-foreground opacity-0 group-hover/status:opacity-100 transition-opacity" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {(Object.keys(STATUS_LABELS) as LeadStatus[]).map((s) => (
              <DropdownMenuItem key={s} onClick={() => handleStatusChange(lead, s)} className={lead.status === s ? "font-semibold" : ""}>
                <StatusBadge status={s} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </td>
    );
    if (!col(colId)) return null;
    switch (colId) {
      case "contact": return (
        <td key="contact" className="px-4 py-4">
          <div className="space-y-0.5">
            <InlineText value={lead.email} disabled={!mayEdit(lead)} inputType="email" placeholder="Add email" className="text-muted-foreground"
              onSave={(v) => saveField(lead, { email: v })} />
            <div className="flex items-center gap-1.5">
              <InlineText value={lead.phone} disabled={!mayEdit(lead)} inputType="tel" maxLength={20} placeholder="Add phone" className="text-xs text-muted-foreground/80"
                onSave={(v) => { if (!v) { toast.error("Phone is required"); throw new Error("empty"); } return saveField(lead, { phone: v }); }} />
              {lead.phone && mayChat && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  onClick={(e) => { e.stopPropagation(); setChatLead(lead); }}
                  title="Open their WhatsApp chat here"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-green-500/40 px-1.5 py-0.5 text-[11px] font-medium text-green-600 transition-colors hover:bg-green-500/10 dark:text-green-400"
                >
                  <MessageCircle className="h-3 w-3 fill-green-500/20" />Chat
                </motion.button>
              )}
            </div>
          </div>
        </td>
      );
      case "source": return (
        <td key="source" className="px-4 py-4 hidden md:table-cell">
          <InlinePick value={lead.source} disabled={!mayEdit(lead)} className="capitalize"
            options={Array.from(new Set([...allSources, ...(lead.source ? [lead.source] : [])])).map((x) => ({ value: x, label: x }))}
            onPick={(v) => void saveField(lead, { source: v ?? "" }).catch(() => {})} />
        </td>
      );
      case "course": return (
        <td key="course" className="px-4 py-4 hidden lg:table-cell">
          {/* One pick for the course; a lead with several courses keeps the lead page's editor (picking here would drop the rest). */}
          <InlinePick
            value={lead.courses?.[0] ? (typeof lead.courses[0] === "object" ? lead.courses[0]._id : lead.courses[0]) : null}
            label={lead.courses?.length ? lead.courses.map((c) => (typeof c === "object" && c !== null ? c.name : c)).join(", ") : undefined}
            disabled={!mayEdit(lead) || (lead.courses?.length ?? 0) > 1} clearable placeholder="Select course"
            options={allCourses.map((c) => ({ value: c._id, label: c.name }))}
            onPick={(v) => void saveField(lead, { courses: v ? [v] : [] }).catch(() => {})} />
        </td>
      );
      case "team": return (
        <td key="team" className="px-4 py-4 hidden lg:table-cell">
          <InlinePick
            value={lead.team ? (typeof lead.team === "object" ? lead.team._id : lead.team) : null}
            label={lead.team ? <span className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">{typeof lead.team === "object" ? lead.team.name : lead.team}</span> : undefined}
            disabled={!isSuperAdmin || !canEdit}
            options={(teamsData?.data ?? []).map((t) => ({ value: t._id, label: t.name }))}
            onPick={(v) => v && bulkAssignTeam.mutate({ leadIds: [lead._id], teamId: v })} />
        </td>
      );
      case "assignedTo": return (
        <td key="assignedTo" className="px-4 py-4 hidden lg:table-cell">
          <InlinePick
            value={getUserId(lead.assignedTo as User | string | null) || null}
            label={getUserName(lead.assignedTo as User | string | null)}
            disabled={!isSuperAdmin || !canEdit}
            options={allUsers.map((u) => ({ value: u._id, label: u.name }))}
            onPick={(v) => v && assignLeadTo({ id: lead._id, userId: v })} />
        </td>
      );
      case "assignedAt": return (
        <td key="assignedAt" className="px-4 py-4 hidden xl:table-cell">
          {lead.assignedAt ? (
            <div className="space-y-0.5">
              <p className="text-xs text-muted-foreground">{new Date(lead.assignedAt).toLocaleDateString("en-AE", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", year: "numeric" })}</p>
              <p className="text-[11px] text-muted-foreground/60">{new Date(lead.assignedAt).toLocaleTimeString("en-AE", { timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit", hour12: true })} GST</p>
            </div>
          ) : <span className="text-xs text-muted-foreground/40">—</span>}
        </td>
      );
      case "reporter": return (
        <td key="reporter" className="px-4 py-4 hidden xl:table-cell">
          <span className="text-sm text-muted-foreground">{getUserName(lead.reporter as User | string | null)}</span>
        </td>
      );
      case "created": return (
        <td key="created" className="px-4 py-4 hidden xl:table-cell">
          <span className="text-sm text-muted-foreground">{formatDate(lead.createdAt)}</span>
        </td>
      );
      case "lastFollowup": return (
        <td key="lastFollowup" className="px-4 py-4 hidden lg:table-cell">
          {lead.lastFollowupDate
            ? <span className="text-xs text-muted-foreground">{new Date(lead.lastFollowupDate).toLocaleDateString("en-AE", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", year: "numeric" })}</span>
            : <span className="text-xs text-muted-foreground/40">—</span>}
        </td>
      );
      case "calls": return (
        <td key="calls" className="px-4 py-4 hidden lg:table-cell">
          <CallCounts lead={lead} />
        </td>
      );
      case "demo": return (
        <td key="demo" className="px-4 py-4 hidden lg:table-cell">
          <div className="flex flex-col gap-1">
            <InlineToggle on={!!lead.demoScheduled} onLabel="✓ Scheduled" offLabel="Not scheduled" tone="bg-violet-500/10 text-violet-400"
              disabled={!mayEdit(lead)} onChange={(v) => void saveField(lead, v ? { demoScheduled: true } : { demoScheduled: false, demoAttended: false }).catch(() => {})} />
            {lead.demoScheduled && (
              <InlineToggle on={!!lead.demoAttended} onLabel="✓ Attended" offLabel="Not attended" tone="bg-green-500/10 text-green-400"
                disabled={!mayEdit(lead)} onChange={(v) => void saveField(lead, { demoAttended: v }).catch(() => {})} />
            )}
          </div>
        </td>
      );
      case "firstContactTime": return (
        <td key="firstContactTime" className="px-4 py-4 hidden xl:table-cell">
          {lead.firstContactTime
            ? <span className="text-xs text-muted-foreground">{new Date(lead.firstContactTime).toLocaleString("en-AE", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true })}</span>
            : <span className="text-xs text-muted-foreground/40">—</span>}
        </td>
      );
      case "initialLeadResponse": return (
        <td key="initialLeadResponse" className="px-4 py-4 hidden lg:table-cell">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-1 group/ilr">
                {lead.initialLeadResponse ? (() => { const c = INITIAL_RESPONSE_CONFIG.find((x) => x.value === lead.initialLeadResponse); return c ? <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${c.bg} ${c.color} ${c.border}`}>{c.label}</span> : <span className="text-xs text-muted-foreground/40">—</span>; })() : <span className="text-xs text-muted-foreground/40">—</span>}
                <ChevronDown className="h-3 w-3 text-muted-foreground opacity-0 group-hover/ilr:opacity-100 transition-opacity" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => updateLeadField({ id: lead._id, data: { initialLeadResponse: null } as never })} className="text-xs text-muted-foreground">— Clear —</DropdownMenuItem>
              {INITIAL_RESPONSE_CONFIG.map((opt) => <DropdownMenuItem key={opt.value} onClick={() => updateLeadField({ id: lead._id, data: { initialLeadResponse: opt.value } as never })} className={`text-xs ${opt.color} ${lead.initialLeadResponse === opt.value ? "font-semibold" : ""}`}>{opt.label}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        </td>
      );
      case "primaryConcern": return (
        <td key="primaryConcern" className="px-4 py-4 hidden lg:table-cell">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-1 group/pc">
                {lead.primaryConcern ? (() => { const c = PRIMARY_CONCERN_CONFIG.find((x) => x.value === lead.primaryConcern); return c ? <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${c.bg} ${c.color} ${c.border}`}>{c.label}</span> : <span className="text-xs text-muted-foreground/40">—</span>; })() : <span className="text-xs text-muted-foreground/40">—</span>}
                <ChevronDown className="h-3 w-3 text-muted-foreground opacity-0 group-hover/pc:opacity-100 transition-opacity" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => updateLeadField({ id: lead._id, data: { primaryConcern: null } as never })} className="text-xs text-muted-foreground">— Clear —</DropdownMenuItem>
              {PRIMARY_CONCERN_CONFIG.map((opt) => <DropdownMenuItem key={opt.value} onClick={() => updateLeadField({ id: lead._id, data: { primaryConcern: opt.value } as never })} className={`text-xs ${opt.color} ${lead.primaryConcern === opt.value ? "font-semibold" : ""}`}>{opt.label}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        </td>
      );
      case "followupStrategyType": return (
        <td key="followupStrategyType" className="px-4 py-4 hidden lg:table-cell">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-1 group/fst">
                {lead.followupStrategyType ? (() => { const c = FOLLOWUP_STRATEGY_CONFIG.find((x) => x.value === lead.followupStrategyType); return c ? <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${c.bg} ${c.color} ${c.border}`}>{c.label}</span> : <span className="text-xs text-muted-foreground/40">—</span>; })() : <span className="text-xs text-muted-foreground/40">—</span>}
                <ChevronDown className="h-3 w-3 text-muted-foreground opacity-0 group-hover/fst:opacity-100 transition-opacity" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => updateLeadField({ id: lead._id, data: { followupStrategyType: null } as never })} className="text-xs text-muted-foreground">— Clear —</DropdownMenuItem>
              {FOLLOWUP_STRATEGY_CONFIG.map((opt) => <DropdownMenuItem key={opt.value} onClick={() => updateLeadField({ id: lead._id, data: { followupStrategyType: opt.value } as never })} className={`text-xs ${opt.color} ${lead.followupStrategyType === opt.value ? "font-semibold" : ""}`}>{opt.label}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        </td>
      );
      // 2026-12-14: only a lost lead has a reason; anything else (and an old lost lead) shows a muted dash
      case "lostReason": return (
        <td key="lostReason" className="px-4 py-4 hidden lg:table-cell">
          {lead.status === "lost" && lead.lostReason
            ? <span className="text-xs whitespace-nowrap">{LOST_REASON_LABELS[lead.lostReason] ?? lead.lostReason}</span>
            : <span className="text-xs text-muted-foreground/40">—</span>}
        </td>
      );
      default: return null;
    }
  }

  function changeViewMode(mode: "table" | "kanban") {
    setViewMode(mode);
    try { localStorage.setItem(LEADS_VIEW_KEY, mode); } catch { /* ignore */ }
  }

  // ── Sync all filter state → URL ───────────────────────────────────────────────
  useEffect(() => {
    const params = new URLSearchParams();
    if (viewMode !== "table") params.set("view", viewMode);
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (page > 1) params.set("page", String(page));
    if (limit !== 10) params.set("limit", String(limit));
    if (status !== "all") params.set("status", status);
    if (assignedTo !== "all") params.set("assignedTo", assignedTo);
    if (reporter !== "all") params.set("reporter", reporter);
    if (courseId !== "all") params.set("course", courseId);
    if (teamId !== "all") params.set("team", teamId);
    if (source !== "all") params.set("source", source);
    if (lostReason !== "all") params.set("lostReason", lostReason); // 2026-12-14
    if (dateFrom) params.set("from", dateFrom);
    if (dateTo) params.set("to", dateTo);
    if (demoScheduled !== "all") params.set("demoScheduled", demoScheduled);
    if (demoAttended !== "all") params.set("demoAttended", demoAttended);
    if (followupFrom) params.set("followupFrom", followupFrom);
    if (followupTo) params.set("followupTo", followupTo);
    if (sortBy !== "createdAt") params.set("sortBy", sortBy);
    if (sortOrder !== "desc") params.set("sortOrder", sortOrder);
    router.replace(`?${params.toString()}`, { scroll: false });
  }, [viewMode, debouncedSearch, page, limit, status, assignedTo, reporter, courseId, teamId, source, lostReason, dateFrom, dateTo, demoScheduled, demoAttended, followupFrom, followupTo, sortBy, sortOrder]);

  // ── Dialog state ─────────────────────────────────────────────────────────────
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);

  // ── Bulk selection state ──────────────────────────────────────────────────────
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkStatusOpen, setBulkStatusOpen] = useState(false);
  const [bulkTeamOpen, setBulkTeamOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  // Move the picked leads to another CRM (2026-11-19) — Super Admins, the Sales Manager, team leaders.
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [bulkMoved, setBulkMoved] = useState(false);
  const { data: mayMove = false } = useMayMoveToCrm();
  const [bulkStatus, setBulkStatus] = useState<LeadStatus>("followup");
  const [bulkTeamId, setBulkTeamId] = useState<string>("");

  const bulkUpdateStatus = useBulkUpdateLeadStatus();
  const bulkDeleteLeads = useBulkDeleteLeads();
  const bulkAssignTeam = useBulkAssignLeadsToTeam();

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { mutate: updateStatus, mutateAsync: updateStatusAsync, isPending: updateStatusPending } = useUpdateLeadStatus();
  const { mutate: updateLeadField, mutateAsync: updateLeadAsync } = useUpdateLead();
  const { mutate: assignLeadTo } = useAssignLead();
  // The lead whose WhatsApp is open over the table (2026-12-13: the WhatsApp button opens our chat as a pop-up).
  const [chatLead, setChatLead] = useState<Lead | null>(null);

  // Clear selection when page/filters change
  useEffect(() => { setSelectedIds(new Set()); }, [page, debouncedSearch, status, assignedTo, reporter, dateFrom, dateTo, courseId, teamId, source, demoScheduled, demoAttended, followupFrom, followupTo]);

  const toggleId = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const allPageIds = useMemo(() => [], []); // filled after leads load
  const toggleAll = useCallback((ids: string[]) => {
    setSelectedIds((prev) => {
      if (ids.every((id) => prev.has(id))) return new Set();
      return new Set(ids);
    });
  }, []);

  function handleSearchChange(val: string) {
    setSearch(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedSearch(val);
      setPage(1);
    }, 400);
  }

  // Reset page when any filter changes
  function applyFilter(setter: (v: string) => void, value: string) {
    setter(value);
    setPage(1);
  }

  function applySort(by: string, order: "asc" | "desc") {
    setSortBy(by);
    setSortOrder(order);
    setPage(1);
  }

  function todayISO() { return drawDate(); }   // Draw's today, whatever the browser's clock
  const isTodayActive = dateFrom === todayISO() && dateTo === todayISO();
  function applyToday() {
    const today = todayISO();
    if (isTodayActive) { setDateFrom(""); setDateTo(""); }
    else { setDateFrom(today); setDateTo(today); }
    setPage(1);
  }

  const filters = useMemo(() => ({
    page,
    limit,
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
    ...(status !== "all" ? { status } : {}),
    ...(assignedTo !== "all" ? { assignedTo } : {}),
    ...(reporter !== "all" ? { reporter } : {}),
    ...(courseId !== "all" ? { course: courseId } : {}),
    ...(teamId !== "all" ? { team: teamId } : {}),
    ...(source !== "all" ? { source } : {}),
    ...(lostReason !== "all" ? { lostReason } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
    ...(demoScheduled !== "all" ? { demoScheduled } : {}),
    ...(demoAttended !== "all" ? { demoAttended } : {}),
    ...(followupFrom ? { followupFrom } : {}),
    ...(followupTo ? { followupTo } : {}),
    sortBy,
    sortOrder,
  }), [page, limit, debouncedSearch, status, assignedTo, reporter, courseId, teamId, source, lostReason, dateFrom, dateTo, demoScheduled, demoAttended, followupFrom, followupTo, sortBy, sortOrder]);

  const { data, isLoading, isFetching } = useLeads(filters);
  const { data: usersData } = useUsers({ status: "active", limit: "200" });
  const { data: teamsData } = useTeams({ status: "active", limit: 100 });
  const { data: allCourses = [] } = useAllCourses();
  const { data: allSources = [] } = useLeadSources();

  const leads = data?.data ?? [];
  const pagination = data?.pagination;
  const allUsers = usersData?.data ?? [];

  // ── Permissions & role detection ──────────────────────────────────────────────
  const canCreate = hasPermission("leads", "create");
  const canEdit = hasPermission("leads", "edit");
  const canDelete = hasPermission("leads", "delete");
  // WhatsApp chat pop-up from the list (2026-12-13): for those who may read WhatsApp, like the lead page's card.
  const mayChat = hasPermission("whatsapp", "view");
  const isSuperAdmin =
    user?.role?.isSystemRole === true && user?.role?.roleName === "Super Admin";

  // Detect if current user is a leader of any team (by checking team data)
  const myLeaderTeam = teamsData?.data?.find((t) =>
    t.leaders?.some((l) => (typeof l === "object" ? l._id : l) === user?._id),
  ) ?? null;

  const isTeamLeader = !!myLeaderTeam;
  // "Admin-level" = can see people-based filters
  const isAdmin = isSuperAdmin || isTeamLeader;

  // For Assigned To filter: super admin sees all users; team leader sees their team members; else empty
  const filterableUsers = isSuperAdmin
    ? allUsers
    : isTeamLeader && myLeaderTeam
      ? (myLeaderTeam.members ?? []).filter((m): m is typeof allUsers[0] => typeof m === "object")
      : [];

  // Reporter filter only makes sense for super admin
  const showReporterFilter = isSuperAdmin;

  // ── Active filter detection ───────────────────────────────────────────────────
  const activeFilterCount = [
    status !== "all",
    assignedTo !== "all",
    reporter !== "all",
    courseId !== "all",
    teamId !== "all",
    source !== "all",
    lostReason !== "all",
    !!dateFrom,
    !!dateTo,
    demoScheduled !== "all",
    demoAttended !== "all",
    !!followupFrom,
    !!followupTo,
    !!debouncedSearch,
  ].filter(Boolean).length;

  const hasActiveFilters = activeFilterCount > 0;

  function clearAllFilters() {
    setStatus("all");
    setAssignedTo("all");
    setReporter("all");
    setCourseId("all");
    setTeamId("all");
    setSource("all");
    setLostReason("all");
    setDateFrom("");
    setDateTo("");
    setDemoScheduled("all");
    setDemoAttended("all");
    setFollowupFrom("");
    setFollowupTo("");
    setSearch("");
    setDebouncedSearch("");
    setPage(1);
  }

  // ── Student modal state ───────────────────────────────────────────────────────
  const [studentModalLead, setStudentModalLead] = useState<Lead | null>(null);
  const [pendingStatus,    setPendingStatus]    = useState<{ lead: Lead; status: LeadStatus } | null>(null);
  // Lost reason modals (2026-12-14): one lead, or the selected leads at once
  const [lostModalLead,     setLostModalLead]     = useState<Lead | null>(null);
  const [bulkLostModalOpen, setBulkLostModalOpen] = useState(false);
  /** Leads chosen to close together: their enrolments open one after another. */
  const [closeQueue, setCloseQueue] = useState<string[] | null>(null);

  // ── Handlers ──────────────────────────────────────────────────────────────────
  const handleCreate = () => { setSelectedLead(null); setDialogOpen(true); };
  const handleEdit = (l: Lead) => { setSelectedLead(l); setDialogOpen(true); };
  const handleDelete = (l: Lead) => { setSelectedLead(l); setDeleteOpen(true); };
  const handleAssign = (l: Lead) => { setSelectedLead(l); setAssignOpen(true); };

  function handleStatusChange(l: Lead, s: LeadStatus) {
    if (s === "closed") {
      // Check for existing student handled inside the modal via hook
      setPendingStatus({ lead: l, status: s });
      setStudentModalLead(l);
    } else if (s === "lost") {
      // A reason is required to mark a lead lost (2026-12-14)
      setLostModalLead(l);
    } else {
      updateStatus({ id: l._id, status: s });
    }
  }

  // ── Active filter label helpers ───────────────────────────────────────────────
  function userName(id: string) {
    return allUsers.find((u) => u._id === id)?.name ?? id;
  }

  return (
    <div className="space-y-6">
      {/* ── Page Header ────────────────────────────────────────────────────────── */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div>
          <div className="flex items-center gap-2">
            <FileText className="h-6 w-6 text-primary" />
            <h2 className="text-2xl font-bold">Leads Management</h2>
          </div>
          <p className="text-muted-foreground text-sm mt-0.5">
            Track and manage all your sales leads
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canCreate && (
            <>
              <Button variant="outline" onClick={() => router.push("/leads/upload-legacy")} className="gap-2">
                <History className="h-4 w-4" />
                <span className="hidden sm:inline">Import Old Leads</span>
              </Button>
              <Button variant="outline" onClick={() => router.push("/leads/upload")} className="gap-2">
                <Upload className="h-4 w-4" />
                <span className="hidden sm:inline">Upload Leads</span>
              </Button>
              <Button onClick={handleCreate} className="gap-2">
                <Plus className="h-4 w-4" />
                <span className="hidden sm:inline">Add Lead</span>
              </Button>
            </>
          )}
        </div>
      </motion.div>

      {/* ── Filters + Table ────────────────────────────────────────────────────── */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05 }}
      >
        <Card className="border-border/50">
          <CardHeader className="pb-3 space-y-3">

            {/* Row 1 — Search + toggle filter button */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {/* Search */}
              <div className="relative w-full sm:max-w-sm">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search by name, email, phone…"
                  className="pl-9"
                  value={search}
                  onChange={(e) => handleSearchChange(e.target.value)}
                />
                {search && (
                  <button
                    onClick={() => { if (debounceRef.current) clearTimeout(debounceRef.current); setSearch(""); setDebouncedSearch(""); setPage(1); }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Right side — Today + filter toggle + view toggle + clear */}
              <div className="flex items-center gap-2 flex-wrap">
                <TodayLeadsButton active={isTodayActive} onClick={applyToday} />
                <Button
                  variant={showFilters ? "secondary" : "outline"}
                  size="sm"
                  className="gap-2 relative"
                  onClick={() => setShowFilters((v) => !v)}
                >
                  <Filter className="h-3.5 w-3.5" />
                  Filters
                  {activeFilterCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
                      {activeFilterCount}
                    </span>
                  )}
                </Button>

                {/* Sort */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="gap-2">
                      <ArrowUpDown className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Sort</span>
                      {sortBy !== "createdAt" || sortOrder !== "desc" ? (
                        <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                      ) : null}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <div className="px-2 py-1.5">
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Sort by</p>
                    </div>
                    <DropdownMenuSeparator />
                    {[
                      { label: "Created Date",       value: "createdAt" },
                      { label: "Last Follow-up Date", value: "lastFollowupDate" },
                    ].map((opt) => (
                      <div key={opt.value}>
                        <DropdownMenuItem
                          className={`text-xs flex items-center justify-between ${sortBy === opt.value && sortOrder === "desc" ? "text-primary" : ""}`}
                          onClick={() => applySort(opt.value, "desc")}
                        >
                          <span>{opt.label} — Newest</span>
                          {sortBy === opt.value && sortOrder === "desc" && <ArrowDown className="h-3 w-3 text-primary" />}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className={`text-xs flex items-center justify-between ${sortBy === opt.value && sortOrder === "asc" ? "text-primary" : ""}`}
                          onClick={() => applySort(opt.value, "asc")}
                        >
                          <span>{opt.label} — Oldest</span>
                          {sortBy === opt.value && sortOrder === "asc" && <ArrowUp className="h-3 w-3 text-primary" />}
                        </DropdownMenuItem>
                      </div>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                {/* Column visibility + reorder */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="gap-2">
                      <Columns3 className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Columns</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={(e) => e.preventDefault()}>
                    <div className="px-2 py-1.5">
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Columns</p>
                      <p className="text-[10px] text-muted-foreground/60 mt-0.5">Toggle · Drag to reorder</p>
                    </div>
                    <DropdownMenuSeparator />
                    <div className="py-1">
                      {orderedColumns.filter((c) => !c.alwaysVisible).map((c) => (
                        <div
                          key={c.id}
                          draggable
                          onDragStart={() => onColDragStart(c.id)}
                          onDragOver={(e) => onColDragOver(e, c.id)}
                          onDrop={(e) => onColDrop(e, c.id)}
                          onDragEnd={onColDragEnd}
                          className={`flex items-center gap-2 px-2 py-1.5 rounded mx-1 cursor-grab active:cursor-grabbing transition-colors select-none ${
                            dragOverId === c.id
                              ? "bg-primary/15 border border-primary/40"
                              : "hover:bg-muted/60"
                          }`}
                        >
                          <GripVertical className="h-3.5 w-3.5 text-muted-foreground/40 shrink-0" />
                          <span
                            className="flex-1 text-sm cursor-pointer"
                            onClick={(e) => { e.stopPropagation(); toggleColumn(c.id); }}
                          >
                            {c.label}
                          </span>
                          <div
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer ${col(c.id) ? "bg-primary border-primary" : "border-border"}`}
                            onClick={(e) => { e.stopPropagation(); toggleColumn(c.id); }}
                          >
                            {col(c.id) && <svg className="h-2.5 w-2.5 text-primary-foreground" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24"><path d="M5 13l4 4L19 7" /></svg>}
                          </div>
                        </div>
                      ))}
                    </div>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={(e) => {
                        e.preventDefault();
                        const defaultOrder = ALL_COLUMNS.map((c) => c.id);
                        setColumnOrder(defaultOrder);
                        setVisibleColumns(new Set(DEFAULT_VISIBLE));
                        try {
                          localStorage.setItem("crm_leads_columns", JSON.stringify(Array.from(DEFAULT_VISIBLE)));
                          localStorage.setItem("crm_leads_column_order", JSON.stringify(defaultOrder));
                        } catch { /* ignore */ }
                      }}
                      className="text-xs text-muted-foreground"
                    >
                      Reset to default
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                {/* View mode toggle */}
                <div className="flex items-center rounded-lg border border-border/60 bg-muted/30 p-0.5 gap-0.5">
                  <motion.button
                    whileTap={{ scale: 0.93 }}
                    onClick={() => changeViewMode("table")}
                    title="Table view"
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-all ${viewMode === "table"
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                      }`}
                  >
                    <List className="h-3.5 w-3.5" />
                  </motion.button>
                  <motion.button
                    whileTap={{ scale: 0.93 }}
                    onClick={() => changeViewMode("kanban")}
                    title="Kanban view"
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-all ${viewMode === "kanban"
                        ? "bg-background text-primary shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                      }`}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </motion.button>
                </div>

                {hasActiveFilters && (
                  <Button variant="ghost" size="sm" onClick={clearAllFilters} className="gap-1.5 text-muted-foreground hover:text-foreground">
                    <X className="h-3.5 w-3.5" />
                    Clear all
                  </Button>
                )}
              </div>
            </div>

            {/* Row 2 — Expandable filter panel */}
            <AnimatePresence initial={false}>
              {showFilters && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.2, ease: "easeInOut" }}
                  className="overflow-hidden"
                >
                  <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-4">

                    {/* Status */}
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">Status</p>
                      <Select value={status} onValueChange={(v) => applyFilter(setStatus, v)}>
                        <SelectTrigger className="h-9 text-sm">
                          <SelectValue placeholder="All Status" />
                        </SelectTrigger>
                        <SelectContent>
                          {STATUS_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Assigned To — only visible to admins/team leaders */}
                    {isAdmin && filterableUsers.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-xs font-medium text-muted-foreground">Assigned To</p>
                        <Select value={assignedTo} onValueChange={(v) => applyFilter(setAssignedTo, v)}>
                          <SelectTrigger className="h-9 text-sm">
                            <SelectValue placeholder="All Members" />
                          </SelectTrigger>
                          <SelectContent className="max-h-60">
                            <SelectItem value="all">All Members</SelectItem>
                            {filterableUsers.map((u) => (
                              <SelectItem key={u._id} value={u._id}>{u.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {/* Reporter — only visible to super admins */}
                    {showReporterFilter && (
                      <div className="space-y-1">
                        <p className="text-xs font-medium text-muted-foreground">Reporter</p>
                        <Select value={reporter} onValueChange={(v) => applyFilter(setReporter, v)}>
                          <SelectTrigger className="h-9 text-sm">
                            <SelectValue placeholder="All Reporters" />
                          </SelectTrigger>
                          <SelectContent className="max-h-60">
                            <SelectItem value="all">All Reporters</SelectItem>
                            {allUsers.map((u) => (
                              <SelectItem key={u._id} value={u._id}>{u.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {/* Course */}
                    {allCourses.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-xs font-medium text-muted-foreground">Course</p>
                        <Select value={courseId} onValueChange={(v) => applyFilter(setCourseId, v)}>
                          <SelectTrigger className="h-9 text-sm">
                            <SelectValue placeholder="All Courses" />
                          </SelectTrigger>
                          <SelectContent className="max-h-60">
                            <SelectItem value="all">All Courses</SelectItem>
                            {allCourses.map((c) => (
                              <SelectItem key={c._id} value={c._id}>{c.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}


                    {/* Demo Scheduled */}
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">Demo Scheduled</p>
                      <Select value={demoScheduled} onValueChange={(v) => applyFilter(setDemoScheduled, v)}>
                        <SelectTrigger className="h-9 text-sm">
                          <SelectValue placeholder="Any" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">Any</SelectItem>
                          <SelectItem value="true">Yes</SelectItem>
                          <SelectItem value="false">No</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Demo Attended */}
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">Demo Attended</p>
                      <Select value={demoAttended} onValueChange={(v) => applyFilter(setDemoAttended, v)}>
                        <SelectTrigger className="h-9 text-sm">
                          <SelectValue placeholder="Any" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">Any</SelectItem>
                          <SelectItem value="true">Yes</SelectItem>
                          <SelectItem value="false">No</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Team — only visible to super admins */}
                    {isSuperAdmin && (teamsData?.data?.length ?? 0) > 0 && (
                      <div className="space-y-1">
                        <p className="text-xs font-medium text-muted-foreground">Team</p>
                        <Select value={teamId} onValueChange={(v) => applyFilter(setTeamId, v)}>
                          <SelectTrigger className="h-9 text-sm">
                            <SelectValue placeholder="All Teams" />
                          </SelectTrigger>
                          <SelectContent className="max-h-60">
                            <SelectItem value="all">All Teams</SelectItem>
                            {(teamsData?.data ?? []).map((t) => (
                              <SelectItem key={t._id} value={t._id}>{t.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {/* Source */}
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">Source</p>
                      {/* Several at once, with a search (2026-11-12): leads with any of them */}
                      <MultiSelect
                        options={allSources.map((s) => ({ value: s, label: s }))}
                        selected={pickedSources}
                        onChange={(v) => applyFilter(setSource, v.length ? v.join(",") : "all")}
                        placeholder="All Sources"
                        searchPlaceholder="Find a source…"
                        emptyText="No source matches"
                        className="min-h-9 py-1.5"
                      />
                    </div>

                    {/* Lost reason — works on its own (2026-12-14): only a lost lead carries
                        one, so picking a reason shows lost leads with that reason whatever
                        the status filter says (the API sets status = lost when it's given). */}
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">Lost Reason</p>
                      <Select value={lostReason} onValueChange={(v) => applyFilter(setLostReason, v)}>
                        <SelectTrigger className="h-9 text-sm">
                          <SelectValue placeholder="All Reasons" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Reasons</SelectItem>
                          {LOST_REASONS.map((r) => (
                            <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2 ">
                      <p className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                        <CalendarDays className="h-3 w-3" />
                        Last Follow-up Date
                      </p>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="date"
                          value={followupFrom}
                          max={followupTo || undefined}
                          onChange={(e) => { setFollowupFrom(e.target.value); setPage(1); }}
                          className="h-9 text-xs px-2 flex-1 [color-scheme:dark]"
                        />
                        <span className="text-xs text-muted-foreground shrink-0">to</span>
                        <Input
                          type="date"
                          value={followupTo}
                          min={followupFrom || undefined}
                          onChange={(e) => { setFollowupTo(e.target.value); setPage(1); }}
                          className="h-9 text-xs px-2 flex-1 [color-scheme:dark]"
                        />
                      </div>
                    </div>
                    {/* Date Range */}
                    <div className="space-y-2 md:translate-x-20">
                      <p className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                        <CalendarDays className="h-3 w-3" />
                        Date Range (Created)
                      </p>
                      {/* Quick period buttons */}
                      <div className="flex flex-wrap gap-1.5">
                        {(["today", "week", "month", "year"] as const).map((p) => {
                          const labels = { today: "Today", week: "This Week", month: "This Month", year: "This Year" };
                          // On Draw's calendar, whatever the browser's clock (lib/drawDates.ts).
                          const r = drawRange(p);
                          const range = { f: r.from, t: r.to };
                          const isActive = dateFrom === range.f && dateTo === range.t;
                          return (
                            <button
                              key={p}
                              type="button"
                              onClick={() => { if (isActive) { setDateFrom(""); setDateTo(""); } else { setDateFrom(range.f); setDateTo(range.t); } setPage(1); }}
                              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-all ${isActive ? "bg-primary text-primary-foreground shadow-sm" : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"}`}
                            >
                              {labels[p]}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="date"
                          value={dateFrom}
                          max={dateTo || undefined}
                          onChange={(e) => { setDateFrom(e.target.value); setPage(1); }}
                          className="h-9 text-sm px-2 flex-1 [color-scheme:dark]"
                        />
                        <span className="text-xs text-muted-foreground shrink-0">to</span>
                        <Input
                          type="date"
                          value={dateTo}
                          min={dateFrom || undefined}
                          onChange={(e) => { setDateTo(e.target.value); setPage(1); }}
                          className="h-9 text-sm px-2 flex-1 [color-scheme:dark]"
                        />
                      </div>
                    </div>


                    {/* Last Follow-up Date Range */}

                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Row 3 — Active filter pills */}
            {hasActiveFilters && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex flex-wrap items-center gap-1.5"
              >
                {debouncedSearch && (
                  <FilterPill label={`Search: "${debouncedSearch}"`} onRemove={() => { setSearch(""); setDebouncedSearch(""); setPage(1); }} />
                )}
                {status !== "all" && (
                  <FilterPill label={`Status: ${STATUS_LABELS[status as LeadStatus]}`} onRemove={() => applyFilter(setStatus, "all")} />
                )}
                {assignedTo !== "all" && (
                  <FilterPill label={`Assigned: ${userName(assignedTo)}`} onRemove={() => applyFilter(setAssignedTo, "all")} />
                )}
                {reporter !== "all" && (
                  <FilterPill label={`Reporter: ${userName(reporter)}`} onRemove={() => applyFilter(setReporter, "all")} />
                )}
                {courseId !== "all" && (
                  <FilterPill
                    label={`Course: ${allCourses.find((c) => c._id === courseId)?.name ?? courseId}`}
                    onRemove={() => applyFilter(setCourseId, "all")}
                  />
                )}
                {teamId !== "all" && (
                  <FilterPill
                    label={`Team: ${teamsData?.data?.find((t) => t._id === teamId)?.name ?? teamId}`}
                    onRemove={() => applyFilter(setTeamId, "all")}
                  />
                )}
                {pickedSources.map((s) => (
                  <FilterPill
                    key={`source-${s}`}
                    label={`Source: ${s}`}
                    onRemove={() => applyFilter(setSource, pickedSources.filter((x) => x !== s).join(",") || "all")}
                  />
                ))}
                {lostReason !== "all" && (
                  <FilterPill
                    label={`Lost reason: ${LOST_REASON_LABELS[lostReason] ?? lostReason}`}
                    onRemove={() => applyFilter(setLostReason, "all")}
                  />
                )}
                {dateFrom && (
                  <FilterPill label={`From: ${dateFrom}`} onRemove={() => { setDateFrom(""); setPage(1); }} />
                )}
                {dateTo && (
                  <FilterPill label={`To: ${dateTo}`} onRemove={() => { setDateTo(""); setPage(1); }} />
                )}
                {followupFrom && (
                  <FilterPill label={`Followup From: ${followupFrom}`} onRemove={() => { setFollowupFrom(""); setPage(1); }} />
                )}
                {followupTo && (
                  <FilterPill label={`Followup To: ${followupTo}`} onRemove={() => { setFollowupTo(""); setPage(1); }} />
                )}
                {demoScheduled !== "all" && (
                  <FilterPill label={`Demo Scheduled: ${demoScheduled === "true" ? "Yes" : "No"}`} onRemove={() => applyFilter(setDemoScheduled, "all")} />
                )}
                {demoAttended !== "all" && (
                  <FilterPill label={`Demo Attended: ${demoAttended === "true" ? "Yes" : "No"}`} onRemove={() => applyFilter(setDemoAttended, "all")} />
                )}
              </motion.div>
            )}
          </CardHeader>

          {/* ── Kanban Board ───────────────────────────────────────────────────── */}
          {viewMode === "kanban" && (
            <CardContent className="px-3 sm:px-4 pt-4 pb-3 overflow-hidden">
              <KanbanBoard
                filters={{
                  ...(debouncedSearch ? { search: debouncedSearch } : {}),
                  ...(status !== "all" ? { status } : {}),
                  ...(assignedTo !== "all" ? { assignedTo } : {}),
                  ...(reporter !== "all" ? { reporter } : {}),
                  ...(courseId !== "all" ? { course: courseId } : {}),
                  ...(teamId !== "all" ? { team: teamId } : {}),
                  ...(source !== "all" ? { source } : {}),
                  ...(lostReason !== "all" ? { lostReason } : {}),
                  ...(dateFrom ? { dateFrom } : {}),
                  ...(dateTo ? { dateTo } : {}),
                }}
                canEdit={canEdit}
              />
            </CardContent>
          )}

          {/* ── Table ──────────────────────────────────────────────────────────── */}
          {viewMode === "table" && (
            <CardContent className="p-0">
              {isLoading ? (
                <div className="flex items-center justify-center py-20">
                  <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
              ) : leads.length === 0 ? (
                <div className="py-20 text-center">
                  <FileText className="mx-auto h-12 w-12 text-muted-foreground/30 mb-3" />
                  <p className="text-muted-foreground font-medium">No leads found</p>
                  <p className="text-sm text-muted-foreground/60 mt-1">
                    {hasActiveFilters ? "Try adjusting your filters" : "Create your first lead to get started"}
                  </p>
                  {canCreate && !hasActiveFilters && (
                    <Button variant="outline" className="mt-4" onClick={handleCreate}>
                      <Plus className="h-4 w-4 mr-1" /> Create first lead
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {/* ── Mobile card list (< sm) ─────────────────────────────────── */}
                  <div className="sm:hidden divide-y divide-border">
                    {/* Select-all row */}
                    <div className="flex items-center gap-3 px-4 py-2.5 bg-muted/20">
                      <Checkbox
                        checked={leads.length > 0 && leads.every((l) => selectedIds.has(l._id))}
                        onCheckedChange={() => toggleAll(leads.map((l) => l._id))}
                        aria-label="Select all"
                      />
                      <span className="text-xs text-muted-foreground font-medium">Select all on this page</span>
                    </div>
                    <AnimatePresence>
                      {leads.map((lead, i) => (
                        <motion.div
                          key={lead._id}
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0 }}
                          transition={{ delay: i * 0.025 }}
                          className={`px-4 py-3 transition-colors ${selectedIds.has(lead._id) ? "bg-primary/5" : ""}`}
                        >
                          <div className="flex items-start gap-3">
                            <Checkbox
                              checked={selectedIds.has(lead._id)}
                              onCheckedChange={() => toggleId(lead._id)}
                              onClick={(e) => e.stopPropagation()}
                              aria-label="Select lead"
                              className="mt-0.5 shrink-0"
                            />
                            <div className="flex-1 min-w-0">
                              {/* Name + status */}
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <p className="font-medium text-sm truncate">{lead.name}</p>
                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    disabled={getUserId(lead.assignedTo as User | string | null) !== user?._id && !isAdmin}
                                    asChild
                                  >
                                    <button className="flex items-center gap-0.5 shrink-0">
                                      <StatusBadge status={lead.status} />
                                      <ChevronDown className="h-3 w-3 text-muted-foreground" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    {(Object.keys(STATUS_LABELS) as LeadStatus[]).map((s) => (
                                      <DropdownMenuItem
                                        key={s}
                                        onClick={() => handleStatusChange(lead, s)}
                                        className={lead.status === s ? "font-semibold" : ""}
                                      >
                                        <StatusBadge status={s} />
                                      </DropdownMenuItem>
                                    ))}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                              {/* Contact */}
                              {lead.email && <p className="text-xs text-muted-foreground mt-0.5 truncate">{lead.email}</p>}
                              {lead.phone && <p className="text-xs text-muted-foreground/70">{lead.phone}</p>}
                              {/* Meta row */}
                              <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1.5">
                                {lead.team && (
                                  <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                                    {typeof lead.team === "object" ? lead.team.name : lead.team}
                                  </span>
                                )}
                                {lead.assignedTo && (
                                  <span className="text-[11px] text-muted-foreground">
                                    {getUserName(lead.assignedTo as User | string | null)}
                                    {lead.assignedAt && (
                                      <span className="ml-1 text-muted-foreground/50">
                                        · {new Date(lead.assignedAt).toLocaleString("en-AE", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true })}
                                      </span>
                                    )}
                                  </span>
                                )}
                                {lead.source && (
                                  <span className="text-[11px] text-muted-foreground/60 capitalize">{lead.source}</span>
                                )}
                              </div>
                              {/* Demo / Followup row */}
                              <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1">
                                {lead.lastFollowupDate && (
                                  <span className="text-[11px] text-muted-foreground">
                                    Followup: {new Date(lead.lastFollowupDate).toLocaleDateString("en-AE", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", year: "numeric" })}
                                  </span>
                                )}
                                {(lead.callCount ?? 0) > 0 && <CallCounts lead={lead} />}
                                {lead.demoScheduled && (
                                  <span className="inline-flex items-center rounded-full bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-400">Demo Scheduled</span>
                                )}
                                {lead.demoAttended && (
                                  <span className="inline-flex items-center rounded-full bg-green-500/10 px-2 py-0.5 text-[11px] font-medium text-green-400">Demo Attended</span>
                                )}
                              </div>
                            </div>
                            {/* Actions */}
                            <div className="flex items-center gap-0.5 shrink-0">
                              {lead.phone && (
                                <ClickToCall
                                  phoneNumber={lead.phone}
                                  leadId={lead._id}
                                  leadName={lead.name}
                                />
                              )}
                              {lead.phone && mayChat && (
                                <motion.button
                                  type="button"
                                  whileTap={{ scale: 0.92 }}
                                  onClick={(e) => { e.stopPropagation(); setChatLead(lead); }}
                                  title="WhatsApp chat"
                                  aria-label={`WhatsApp chat with ${lead.name}`}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-green-600 transition-colors hover:bg-green-500/10 dark:text-green-400"
                                >
                                  <MessageCircle className="h-4 w-4 fill-green-500/20" />
                                </motion.button>
                              )}
                              <Link href={`/leads/${lead._id}`}>
                                <Button variant="ghost" size="icon" className="h-8 w-8 text-primary" title="View">
                                  <ExternalLink className="h-4 w-4" />
                                </Button>
                              </Link>
                              {canEdit && (
                                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => handleEdit(lead)} title="Edit">
                                  <Pencil className="h-4 w-4" />
                                </Button>
                              )}
                              {canDelete && (
                                <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => handleDelete(lead)} title="Delete">
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              )}
                            </div>
                          </div>
                        </motion.div>
                      ))}
                    </AnimatePresence>
                  </div>

                  {/* ── Desktop table (≥ sm) ────────────────────────────────────── */}
                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border bg-muted/30 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          <th className="pl-4 pr-2 py-3 w-10">
                            <Checkbox
                              checked={leads.length > 0 && leads.every((l) => selectedIds.has(l._id))}
                              onCheckedChange={() => toggleAll(leads.map((l) => l._id))}
                              aria-label="Select all"
                            />
                          </th>
                          {orderedColumns.map((c) => renderColHeader(c.id))}
                          <th className="px-4 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        <AnimatePresence>
                          {leads.map((lead, i) => (
                            <motion.tr
                              key={lead._id}
                              initial={{ opacity: 0, x: -8 }}
                              animate={{ opacity: 1, x: 0 }}
                              exit={{ opacity: 0, x: 8 }}
                              transition={{ delay: i * 0.025 }}
                              className={`group hover:bg-muted/20 transition-colors ${selectedIds.has(lead._id) ? "bg-primary/5" : ""}`}
                            >
                              <td className="pl-4 pr-2 py-4">
                                <Checkbox
                                  checked={selectedIds.has(lead._id)}
                                  onCheckedChange={() => toggleId(lead._id)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label="Select lead"
                                />
                              </td>
                              {orderedColumns.map((c) => renderColCell(c.id, lead))}

                              <td className="px-4 py-4">
                                <div className="flex items-center justify-end gap-1">
                                  {lead.phone && (
                                    <ClickToCall
                                      phoneNumber={lead.phone}
                                      leadId={lead._id}
                                      leadName={lead.name}
                                      className="md:opacity-0 group-hover:opacity-100"
                                    />
                                  )}
                                  <Link href={`/leads/${lead._id}`}>
                                    <Button
                                      variant="ghost" size="icon"
                                      className="h-8 w-8 md:opacity-0 group-hover:opacity-100 transition-opacity text-primary hover:text-primary"
                                      title="View Detail"
                                    >
                                      <ExternalLink className="h-4 w-4" />
                                    </Button>
                                  </Link>
                                  {canEdit && (
                                    <Button
                                      variant="ghost" size="icon"
                                      className="h-8 w-8 md:opacity-0 group-hover:opacity-100 transition-opacity"
                                      onClick={() => handleEdit(lead)}
                                      title="Edit"
                                    >
                                      <Pencil className="h-4 w-4" />
                                    </Button>
                                  )}
                                  {canDelete && (
                                    <Button
                                      variant="ghost" size="icon"
                                      className="h-8 w-8 md:opacity-0 group-hover:opacity-100 transition-opacity text-destructive hover:text-destructive"
                                      onClick={() => handleDelete(lead)}
                                      title="Delete"
                                    >
                                      <Trash2 className="h-4 w-4" />
                                    </Button>
                                  )}
                                </div>
                              </td>
                            </motion.tr>
                          ))}
                        </AnimatePresence>
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {/* ── Pagination ──────────────────────────────────────────────────── */}
              {pagination && pagination.totalPages >= 1 && (
                <div className="flex items-center justify-between border-t border-border px-4 sm:px-6 py-3 sm:py-4 gap-2 flex-wrap">
                  <div className="flex items-center gap-3">
                    <p className="text-xs sm:text-sm text-muted-foreground">
                      {pagination.total === 0 ? "No leads" : (
                        <>
                          <span className="hidden sm:inline">Showing </span>
                          <span className="font-medium text-foreground">
                            {(pagination.page - 1) * pagination.limit + 1}–
                            {Math.min(pagination.page * pagination.limit, pagination.total)}
                          </span>
                          <span className="hidden sm:inline"> of </span>
                          <span className="sm:hidden"> / </span>
                          <span className="font-medium text-foreground">{pagination.total}</span>
                          <span className="hidden sm:inline"> leads</span>
                        </>
                      )}
                    </p>
                    <Select value={String(limit)} onValueChange={(v) => { setLimit(Number(v)); setPage(1); }}>
                      <SelectTrigger className="h-7 w-[70px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[10, 25, 50, 100, 200, 300].map((n) => (
                          <SelectItem key={n} value={String(n)} className="text-xs">{n} / page</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {pagination.totalPages > 1 && (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline" size="icon" className="h-8 w-8"
                        disabled={!pagination.hasPrevPage || isFetching}
                        onClick={() => setPage((p) => p - 1)}
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </Button>
                      <span className="text-sm font-medium">
                        {pagination.page} / {pagination.totalPages}
                      </span>
                      <Button
                        variant="outline" size="icon" className="h-8 w-8"
                        disabled={!pagination.hasNextPage || isFetching}
                        onClick={() => setPage((p) => p + 1)}
                      >
                        <ChevronRight className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          )}
        </Card>
      </motion.div>

      {/* ── Dialogs ────────────────────────────────────────────────────────────── */}
      <LeadDialog open={dialogOpen} onOpenChange={setDialogOpen} lead={selectedLead} />
      <MoveToCrmDialog
        open={bulkMoveOpen}
        onOpenChange={(o) => {
          setBulkMoveOpen(o);
          // Closed after a move: the moved ones have left the list, so the selection goes too.
          if (!o && bulkMoved) { setSelectedIds(new Set()); setBulkMoved(false); }
        }}
        leadIds={Array.from(selectedIds)}
        label={`${selectedIds.size} lead${selectedIds.size === 1 ? "" : "s"}`}
        onDone={(r) => { if (r.moved.length) setBulkMoved(true); }}
      />
      <DeleteLeadDialog open={deleteOpen} onOpenChange={setDeleteOpen} lead={selectedLead} />
      <AssignLeadDialog open={assignOpen} onOpenChange={setAssignOpen} lead={selectedLead} />
      {chatLead && (
        <LeadWhatsAppCard key={chatLead._id} leadId={chatLead._id}
          popup={{ open: true, onOpenChange: (o) => { if (!o) setChatLead(null); }, title: chatLead.name }} />
      )}

      {/* ── Bulk: Change Status ───────────────────────────────────────────────── */}
      <ResponsiveDialog open={bulkStatusOpen} onOpenChange={setBulkStatusOpen}>
        <ResponsiveDialogContent desktopClassName="max-w-sm">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle className="flex items-center gap-2">
              <Tags className="h-4 w-4 text-primary" />
              Change Status
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Updating status for{" "}
              <span className="font-semibold text-foreground">{selectedIds.size}</span> lead(s)
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>

          <div className="px-4 sm:px-0 py-2 space-y-3">
            <Select value={bulkStatus} onValueChange={(v) => setBulkStatus(v as LeadStatus)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(STATUS_LABELS) as LeadStatus[]).map((s) => (
                  <SelectItem key={s} value={s}>{STATUS_LABELS[s]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <ResponsiveDialogFooter>
            <Button variant="outline" size="sm" onClick={() => setBulkStatusOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={bulkUpdateStatus.isPending}
              onClick={() => {
                if (bulkStatus === "closed") {
                  // Closed only through each lead's enrolment, one after another.
                  setBulkStatusOpen(false);
                  setCloseQueue(Array.from(selectedIds));
                  return;
                }
                if (bulkStatus === "lost") {
                  // A reason is required to mark leads lost (2026-12-14)
                  setBulkStatusOpen(false);
                  setBulkLostModalOpen(true);
                  return;
                }
                bulkUpdateStatus.mutate(
                  { leadIds: Array.from(selectedIds), status: bulkStatus },
                  { onSuccess: () => { setBulkStatusOpen(false); setSelectedIds(new Set()); } },
                );
              }}
            >
              {bulkUpdateStatus.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              Apply
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      {/* ── Bulk: Assign to Team ──────────────────────────────────────────────── */}
      <ResponsiveDialog open={bulkTeamOpen} onOpenChange={setBulkTeamOpen}>
        <ResponsiveDialogContent desktopClassName="max-w-sm">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle className="flex items-center gap-2">
              <ArrowRightLeft className="h-4 w-4 text-primary" />
              Assign to Team
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Assigning{" "}
              <span className="font-semibold text-foreground">{selectedIds.size}</span> lead(s) to a team.
              Current member assignment will be cleared.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>

          <div className="px-4 sm:px-0 py-2 space-y-3">
            <Select value={bulkTeamId} onValueChange={setBulkTeamId}>
              <SelectTrigger>
                <SelectValue placeholder="Select a team" />
              </SelectTrigger>
              <SelectContent>
                {(teamsData?.data ?? []).map((t) => (
                  <SelectItem key={t._id} value={t._id}>{t.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <ResponsiveDialogFooter>
            <Button variant="outline" size="sm" onClick={() => setBulkTeamOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!bulkTeamId || bulkAssignTeam.isPending}
              onClick={() => {
                if (!bulkTeamId) return;
                bulkAssignTeam.mutate(
                  { leadIds: Array.from(selectedIds), teamId: bulkTeamId },
                  { onSuccess: () => { setBulkTeamOpen(false); setSelectedIds(new Set()); setBulkTeamId(""); } },
                );
              }}
            >
              {bulkAssignTeam.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              Assign
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      {/* ── Bulk: Delete confirm ──────────────────────────────────────────────── */}
      <ResponsiveDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <ResponsiveDialogContent desktopClassName="max-w-sm">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-4 w-4" />
              Delete {selectedIds.size} Lead(s)?
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              This permanently deletes the selected leads and all their notes and activity logs.
              This action <span className="font-semibold text-foreground">cannot be undone</span>.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>

          <ResponsiveDialogFooter>
            <Button variant="outline" size="sm" onClick={() => setBulkDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={bulkDeleteLeads.isPending}
              onClick={() => {
                bulkDeleteLeads.mutate(Array.from(selectedIds), {
                  onSuccess: () => { setBulkDeleteOpen(false); setSelectedIds(new Set()); },
                });
              }}
            >
              {bulkDeleteLeads.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              Delete
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      {/* ── Floating Bulk Action Bar ─────────────────────────────────────────── */}
      <AnimatePresence>
        {selectedIds.size > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 40 }}
            transition={{ type: "spring", stiffness: 300, damping: 28 }}
            className="fixed bottom-4 sm:bottom-6 left-1/4 sm:left-1/2 z-50 -translate-x-1/2  sm:w-auto max-w-lg"
          >
            <div className="flex items-center gap-1 sm:gap-2 rounded-2xl border border-border/60 bg-card/95 backdrop-blur-md shadow-2xl px-3 sm:px-4 py-2.5 sm:py-3">
              <div className="flex items-center gap-1.5 pr-2.5 sm:pr-3 border-r border-border shrink-0">
                <CheckSquare className="h-4 w-4 text-primary" />
                <span className="text-xs sm:text-sm font-semibold text-foreground whitespace-nowrap">
                  {selectedIds.size}
                  <span className="hidden sm:inline"> selected</span>
                </span>
              </div>

              {/* Change Status */}
              {canEdit && (
                <Button
                  variant="ghost" size="sm"
                  className="gap-1 h-8 text-xs px-2 sm:px-3 text-foreground hover:bg-muted"
                  onClick={() => setBulkStatusOpen(true)}
                >
                  <Tags className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">Status</span>
                </Button>
              )}

              {/* Assign to Team */}
              {(isSuperAdmin || isTeamLeader) && (
                <Button
                  variant="ghost" size="sm"
                  className="gap-1 h-8 text-xs px-2 sm:px-3 text-foreground hover:bg-muted"
                  onClick={() => setBulkTeamOpen(true)}
                >
                  <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">Assign Team</span>
                </Button>
              )}

              {/* Move to another CRM */}
              {mayMove && (
                <Button
                  variant="ghost" size="sm"
                  className="gap-1 h-8 text-xs px-2 sm:px-3 text-foreground hover:bg-muted"
                  onClick={() => setBulkMoveOpen(true)}
                >
                  <Send className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">Move to CRM</span>
                </Button>
              )}

              {/* Delete */}
              {canDelete && (
                <Button
                  variant="ghost" size="sm"
                  className="gap-1 h-8 text-xs px-2 sm:px-3 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setBulkDeleteOpen(true)}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">Delete</span>
                </Button>
              )}

              {/* Clear */}
              <div className="pl-2 border-l border-border">
                <Button
                  variant="ghost" size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-foreground"
                  onClick={() => setSelectedIds(new Set())}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Create Student Modal ──────────────────────────────────────────────── */}
      {/* Dismissing is not closing: ✕ or Escape leaves the lead's status alone.
          A lead already enrolled shows its enrolment rather than being closed
          silently behind the dialog. */}
      {studentModalLead && (
        <CloseLeadDialog
          key={studentModalLead._id}
          lead={studentModalLead}
          onClose={() => { setStudentModalLead(null); setPendingStatus(null); }}
          onClosed={() => {
            if (pendingStatus) updateStatus({ id: pendingStatus.lead._id, status: pendingStatus.status });
            setStudentModalLead(null);
            setPendingStatus(null);
          }}
        />
      )}

      {/* ── Lost reason: one lead (2026-12-14) ──────────────────────────────── */}
      <LostReasonModal
        open={!!lostModalLead}
        leadName={lostModalLead?.name}
        loading={updateStatusPending}
        onConfirm={(reason, notes) => {
          if (!lostModalLead) return;
          updateStatus(
            { id: lostModalLead._id, status: "lost", lostReason: reason, lostNotes: notes || undefined },
            { onSettled: () => setLostModalLead(null) },
          );
        }}
        onCancel={() => setLostModalLead(null)}
      />

      {/* ── Lost reason: the selected leads (2026-12-14) ────────────────────── */}
      <LostReasonModal
        open={bulkLostModalOpen}
        leadName={`${selectedIds.size} lead(s)`}
        loading={bulkUpdateStatus.isPending}
        onConfirm={(reason, notes) => {
          bulkUpdateStatus.mutate(
            { leadIds: Array.from(selectedIds), status: "lost", lostReason: reason, lostNotes: notes || undefined },
            {
              onSuccess: () => setSelectedIds(new Set()),
              onSettled: () => setBulkLostModalOpen(false),
            },
          );
        }}
        onCancel={() => setBulkLostModalOpen(false)}
      />

      {/* ── Several leads closed at once: an enrolment each ─────────────────── */}
      {closeQueue && (
        <CloseLeadsQueue
          leadIds={closeQueue}
          markClosed={(id) => updateStatusAsync({ id, status: "closed" })}
          onDone={({ closed, skipped }) => {
            setCloseQueue(null);
            setSelectedIds(new Set());
            if (skipped) toast.info(`${closed} closed · ${skipped} left as they were — no enrolment saved`);
          }}
        />
      )}
    </div>
  );
}

export default function LeadsPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center py-32">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    }>
      <LeadsPageContent />
    </Suspense>
  );
}

