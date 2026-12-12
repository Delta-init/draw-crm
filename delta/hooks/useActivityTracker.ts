"use client";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { API_URL } from "@/lib/apiUrl";
import { useAuthStore } from "@/lib/store/authStore";
import { getViewAs } from "@/lib/impersonation";

/*
 * The activity log's website half (the user, 2026-12-12: "page movements … when hearing call recordings"): each page
 * opened and how long it was on screen, and each recording listened to and for how long — queued, then sent every
 * 30 seconds and when the tab is hidden or closed. The server writes saves, deletes and exports itself.
 */
type Tracked =
  | { kind: "page"; path: string; title?: string; at: string; seconds: number }
  | { kind: "listen"; callId: string; part?: number; at: string; seconds: number };

const queue: Tracked[] = [];

function flush(): void {
  if (!queue.length || typeof window === "undefined") return;
  const token = useAuthStore.getState().accessToken;
  // A super admin viewing as someone is not that person: nothing is sent.
  if (!token || getViewAs()) { queue.length = 0; return; }
  const events = queue.splice(0, 50);
  // keepalive: it still goes when the tab is closing.
  void fetch(`${API_URL}/activity/track`, {
    method: "POST", keepalive: true,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ events }),
  }).catch(() => undefined);
}

/** A recording listened to: from the player, once it stops (paused, ended, or closed). */
export function trackListen(callId: string, part: number, seconds: number, startedAt: Date): void {
  if (seconds < 1) return;
  queue.push({ kind: "listen", callId, part, at: startedAt.toISOString(), seconds: Math.round(seconds) });
}

/** Mounted once, in the dashboard layout: each page and the seconds it was on screen. */
export function useActivityTracker(): void {
  const pathname = usePathname();
  const page = useRef<{ path: string; at: Date; visibleMs: number; shownSince: number | null } | null>(null);

  // Close the page that was open and queue it.
  const closePage = () => {
    const p = page.current;
    if (!p) return;
    const ms = p.visibleMs + (p.shownSince ? Date.now() - p.shownSince : 0);
    page.current = null;
    // Under a second: a redirect, or the page opened twice by React in development — not a visit.
    if (ms < 1000) return;
    queue.push({ kind: "page", path: p.path, at: p.at.toISOString(), seconds: Math.round(ms / 1000) });
  };

  useEffect(() => {
    if (!pathname) return;
    closePage();
    page.current = { path: pathname, at: new Date(), visibleMs: 0, shownSince: document.visibilityState === "visible" ? Date.now() : null };
  }, [pathname]);

  useEffect(() => {
    const onVisibility = () => {
      const p = page.current;
      if (document.visibilityState === "hidden") {
        if (p?.shownSince) { p.visibleMs += Date.now() - p.shownSince; p.shownSince = null; }
        flush();
      } else if (p && !p.shownSince) p.shownSince = Date.now();
    };
    const onLeave = () => { closePage(); flush(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onLeave);
    const timer = setInterval(flush, 30_000);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onLeave);
    };
  }, []);
}
