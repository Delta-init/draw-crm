"use client";
import { useCallback, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Sidebar } from "@/components/layout/Sidebar";
import { Header } from "@/components/layout/Header";
import { useAuthStore } from "@/lib/store/authStore";
import { navItems } from "@/components/layout/Sidebar";
import { CRM_MODULES } from "@/types";
import { useReminderNotifications } from "@/hooks/useReminderNotifications";
import { useSyncedCurrency } from "@/hooks/useSyncedCurrency";
import { CurrencyRedraw } from "@/components/shared/CurrencyRedraw";
import { useActivityHeartbeat } from "@/hooks/useActivityHeartbeat";
import { useActivityTracker } from "@/hooks/useActivityTracker";
import { RecentPageTracker } from "@/components/shared/CommandPalette";
import { SaleCelebration } from "@/components/shared/SaleCelebration";
import { RewardsPopup } from "@/components/rewards/RewardsPopup";
import { CallFlowProvider } from "@/components/calls/CallFlow";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, hasPermission } = useAuthStore();
  const router = useRouter();
  useReminderNotifications();
  // The currency they see amounts in, from their account — the same on every device (2026-10-15).
  useSyncedCurrency();
  // Every minute the app is open: whether anyone used it — the Activity page and idle alerts.
  useActivityHeartbeat();
  // The pages opened and the recordings listened to, for the Activity page's Timeline (2026-12-12).
  useActivityTracker();

  useEffect(() => {
    if (typeof window !== "undefined" && !isAuthenticated) {
      // alert("You are not authorized to access this page");
      router.replace("/login");

    }
  }, [isAuthenticated, router]);



  if (!isAuthenticated && typeof window !== "undefined") return null;

  const pathname = usePathname();

  // Whether this role may open a page. A path named after a permission module
  // needs that module's "view" (/leads/…, /settings). Other sidebar pages take
  // what their sidebar item names — /calls is Leads, /my-tracker is Tracker —
  // or nothing: My Enrolments is every role's. Mentors, My Tracker, Commission
  // and Leaderboard have rows on the Roles screen since 2026-10-07.
  const canOpen = (path: string) => {
    const segment = path.split("/")[1] ?? "";
    if ((CRM_MODULES as readonly string[]).includes(segment)) return hasPermission(segment, "view");
    const item = navItems.find((n) => n.href === `/${segment}`);
    if (item) return item.permModule === null || hasPermission(item.permModule, "view");
    return hasPermission(segment, "view");
  };

  const redirectPermisionPage = useCallback(() => {
    if (typeof window == "undefined") return;
    for (let i = 0; i < navItems.length; i++) {
      const item = navItems[i];
      if (canOpen(item.href)) {
        router.push(item.href);
        break;
      }
    }
  }, [hasPermission]);
  useEffect(() => {
    if (pathname == "/login" || pathname == "/profile") return;
    if (!canOpen(pathname)) {
      redirectPermisionPage();
    }
  }, [pathname]);

  return (
    <div className="flex h-dvh overflow-hidden bg-slate-200 dark:bg-background pwa-safe-top">
      <RecentPageTracker />
      <SaleCelebration />
      <RewardsPopup />
      <Sidebar />
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Every Call button's dialogs: 3CX or phone, the call window, "How did the call go?" */}
        <CallFlowProvider>
          <Header />
          <main className="flex-1 overflow-y-auto p-6"><CurrencyRedraw>{children}</CurrencyRedraw></main>
        </CallFlowProvider>
      </div>
    </div>
  );
}
