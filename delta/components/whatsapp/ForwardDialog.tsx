"use client";

import { useMemo, useState } from "react";
import { Check, Loader2, Search, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { errMsg, useWhatsAppChats, useWhatsAppForward, type WAMessage } from "@/hooks/useWhatsApp";
import { WA_GREEN } from "./waUi";

/* ────────────────────────────────────────────────────────────────────────────
   Forward (2026-12-13, as in the Remote CRM): a message sent again from your
   own WhatsApp to other chats, as a person — never automatically.
──────────────────────────────────────────────────────────────────────────── */

const MAX_FORWARD = 10;
const preview = (m: WAMessage) => (m.media && /^(📷|🎥|🎵|🎤|🔖|📄) /.test(m.body) ? m.body : m.body || "File");

/**
 * Forward a message: pick up to 10 of your own chats (search by name, lead or number), or type a number, and it goes
 * from your WhatsApp to each — a photo or file with its caption, a voice note as a voice note.
 * `myId`: the WhatsApp you send from (yours, or the one shared with you) — its chats are listed.
 */
export function ForwardDialog({ message, myId, onClose }: { message: WAMessage | null; myId: string; onClose: () => void }) {
  const { data } = useWhatsAppChats(message ? myId : "");
  const forward = useWhatsAppForward();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const chats = useMemo(() => data?.chats ?? [], [data]);
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? chats.filter((c) => [c.name, c.whatsappName, c.phone, c.lead?.name].some((v) => String(v || "").toLowerCase().includes(needle)))
    : chats;
  const typedNumber = q.replace(/[^\d+]/g, "").replace(/^\+/, "");
  const canAddNumber = typedNumber.length >= 9 && !chats.some((c) => c.phone && c.phone.slice(-9) === typedNumber.slice(-9));
  const toggle = (chat: string) =>
    setPicked((p) => (p.includes(chat) ? p.filter((x) => x !== chat) : p.length >= MAX_FORWARD ? p : [...p, chat]));
  const close = () => { setPicked([]); setQ(""); onClose(); };
  const send = () => {
    if (!message || !picked.length) return;
    forward.mutate({ messageId: message.id, chats: picked }, {
      onSuccess: (r) => {
        const failed = r.results.filter((x) => !x.ok);
        const sent = r.results.length - failed.length;
        if (failed.length) toast.error(`Forwarded to ${sent}; not to ${failed.length}: ${failed[0]!.error ?? "failed"}`);
        else toast.success(`Forwarded to ${sent} chat${sent === 1 ? "" : "s"}`);
        close();
      },
      onError: (e) => toast.error(errMsg(e, "Not forwarded")),
    });
  };
  const nameOf = (chat: string) => {
    const c = chats.find((x) => x.chat === chat);
    return c ? c.lead?.name || c.name : `+${chat}`;
  };

  return (
    <Dialog open={!!message} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Forward</DialogTitle>
          <DialogDescription className="line-clamp-2 break-words">“{message ? preview(message) : ""}” — sent from your WhatsApp, up to {MAX_FORWARD} chats.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your chats, or type a number" className="pl-8" />
        </div>
        {picked.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {picked.map((c) => (
              <button key={c} type="button" onClick={() => toggle(c)} className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900 hover:bg-emerald-200 dark:bg-emerald-900/50 dark:text-emerald-100">
                {nameOf(c)} ×
              </button>
            ))}
          </div>
        )}
        <div className="max-h-72 space-y-0.5 overflow-y-auto rounded-md border">
          {canAddNumber && (
            <button type="button" onClick={() => { toggle(typedNumber); setQ(""); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted">
              <Send className="h-4 w-4 text-muted-foreground" /> Send to +{typedNumber}
            </button>
          )}
          {shown.length === 0 && !canAddNumber && <p className="p-4 text-center text-sm text-muted-foreground">No chats match</p>}
          {shown.map((c) => {
            const on = picked.includes(c.chat);
            return (
              <button key={c.chat} type="button" onClick={() => toggle(c.chat)} disabled={!on && picked.length >= MAX_FORWARD}
                className={cn("flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50", on && "bg-emerald-50 dark:bg-emerald-950/40")}>
                <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded border", on ? "border-emerald-600 bg-emerald-600 text-white" : "border-muted-foreground/40")}>
                  {on && <Check className="h-3 w-3" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{c.lead?.name || c.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{c.phone ? `+${c.phone}` : c.chat}{c.lead ? " · lead" : ""}</span>
                </span>
              </button>
            );
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={forward.isPending}>Cancel</Button>
          <Button onClick={send} disabled={!picked.length || forward.isPending} className="gap-1.5 text-white" style={{ backgroundColor: WA_GREEN }}>
            {forward.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Forward{picked.length ? ` to ${picked.length}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
