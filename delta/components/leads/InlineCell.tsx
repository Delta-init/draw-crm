"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Pencil, X } from "lucide-react";
import { motion } from "framer-motion";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/*
 * A Leads-table cell edited where it is (the user, 2026-12-13: "the leads table — we can edit everything from
 * there"): click, change, saved at once through the lead page's own save. Text cells keep Enter to save and Escape to
 * give up; pick cells save on pick. Nothing here lets a row's click open anything.
 */

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** Typed in the cell: name, email, phone, notes. */
export function InlineText({
  value, placeholder = "—", onSave, disabled, multiline, maxLength, className, inputType = "text",
}: {
  value: string | null | undefined;
  placeholder?: string;
  onSave: (next: string) => Promise<unknown> | void;
  disabled?: boolean;
  multiline?: boolean;
  maxLength?: number;
  className?: string;
  inputType?: "text" | "email" | "tel";
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => { if (!editing) setDraft(value ?? ""); }, [value, editing]);
  useEffect(() => { if (editing) ref.current?.focus(); }, [editing]);

  const save = async () => {
    const next = draft.trim();
    if (next === (value ?? "").trim()) { setEditing(false); return; }
    setSaving(true);
    try { await onSave(next); setEditing(false); } catch { /* the save says why; stay open to fix it */ } finally { setSaving(false); }
  };

  if (disabled) return <span className={cn("text-sm text-muted-foreground", !value && "text-muted-foreground/40", className)}>{value || placeholder}</span>;

  if (!editing) {
    return (
      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        onClick={(e) => { stop(e); setEditing(true); }}
        className={cn("group/ic -mx-1.5 inline-flex max-w-full items-center gap-1 rounded-md border border-dashed border-transparent px-1.5 py-0.5 text-left text-sm transition-colors hover:border-border hover:bg-muted/40", !value && "text-muted-foreground/40", className)}
        title="Click to edit"
      >
        <span className={cn(multiline ? "line-clamp-2" : "truncate")}>{value || placeholder}</span>
        <Pencil className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/ic:opacity-100" />
      </motion.button>
    );
  }

  const common = {
    ref, value: draft, maxLength,
    onChange: (e: React.ChangeEvent<HTMLInputElement & HTMLTextAreaElement>) => setDraft(e.target.value),
    onClick: stop,
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") { setDraft(value ?? ""); setEditing(false); }
      if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
    },
    className: "w-full min-w-[9rem] rounded-md border border-input bg-background px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring",
  };
  return (
    <div className="flex items-start gap-1" onClick={stop}>
      {multiline ? <textarea rows={3} {...common} /> : <input type={inputType} {...common} />}
      <button type="button" onClick={() => void save()} disabled={saving} className="rounded-md p-1 text-primary hover:bg-primary/10" aria-label="Save">
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
      </button>
      <button type="button" onClick={() => { setDraft(value ?? ""); setEditing(false); }} disabled={saving} className="rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label="Cancel">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** Picked from a list: source, course, team. `null` clears it when `clearable`. */
export function InlinePick({
  value, label, options, onPick, disabled, clearable, placeholder = "—", className,
}: {
  value: string | null | undefined;
  /** What the cell shows; defaults to the picked option's label. */
  label?: React.ReactNode;
  options: { value: string; label: string }[];
  onPick: (next: string | null) => void;
  disabled?: boolean;
  clearable?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const shown = label ?? options.find((o) => o.value === value)?.label ?? value;
  if (disabled) return <span className={cn("text-sm text-muted-foreground", !shown && "text-muted-foreground/40", className)}>{shown || placeholder}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          onClick={stop}
          className={cn("group/ip -mx-1.5 inline-flex max-w-full items-center gap-1 rounded-md border border-dashed border-transparent px-1.5 py-0.5 text-left text-sm text-muted-foreground transition-colors hover:border-border hover:bg-muted/40", !shown && "text-muted-foreground/40", className)}
          title="Click to change"
        >
          <span className="truncate">{shown || placeholder}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover/ip:opacity-100" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto" onClick={stop}>
        {clearable && <DropdownMenuItem onClick={() => onPick(null)} className="text-xs text-muted-foreground">— Clear —</DropdownMenuItem>}
        {options.map((o) => (
          <DropdownMenuItem key={o.value} onClick={() => o.value !== value && onPick(o.value)} className={cn("text-sm", o.value === value && "font-semibold")}>
            {o.label}
          </DropdownMenuItem>
        ))}
        {!options.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">Nothing to pick</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A yes/no switch: demo scheduled, demo attended. */
export function InlineToggle({ on, onLabel, offLabel, onChange, disabled, tone }: {
  on: boolean; onLabel: string; offLabel: string; onChange: (next: boolean) => void; disabled?: boolean; tone: string;
}) {
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.95 }}
      disabled={disabled}
      onClick={(e) => { stop(e); onChange(!on); }}
      title={disabled ? undefined : "Click to change"}
      className={cn("inline-flex w-fit items-center rounded-full px-2 py-0.5 text-[10px] font-medium transition-opacity", on ? tone : "bg-muted/40 text-muted-foreground/60", !disabled && "hover:opacity-80")}
    >
      {on ? onLabel : offLabel}
    </motion.button>
  );
}
