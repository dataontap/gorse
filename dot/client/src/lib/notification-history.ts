import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "./queryClient";

export interface Notification {
  id: string;
  userId: string;
  category: string;
  title: string;
  message: string;
  icon: string | null;
  metadata: any;
  isRead: boolean;
  dismissedAt: string | null;
  createdAt: string;
}

export const categoryColors: Record<string, string> = {
  bill_reminder: "bg-orange-100 text-orange-700 border-orange-200",
  usage_alert: "bg-red-100 text-red-700 border-red-200",
  financial_tip: "bg-blue-100 text-blue-700 border-blue-200",
  network_alert: "bg-purple-100 text-purple-700 border-purple-200",
  oxio_sync_alert: "bg-amber-100 text-amber-700 border-amber-200",
  account_subscription: "bg-emerald-100 text-emerald-700 border-emerald-200",
  account_profile: "bg-slate-100 text-slate-700 border-slate-200",
  account_payment: "bg-indigo-100 text-indigo-700 border-indigo-200",
  account_support: "bg-cyan-100 text-cyan-700 border-cyan-200",
  account_line: "bg-teal-100 text-teal-700 border-teal-200",
};

export const categoryLabels: Record<string, string> = {
  bill_reminder: "Bill Reminder",
  usage_alert: "Usage Alert",
  financial_tip: "Financial Tip",
  network_alert: "Network Alert",
  oxio_sync_alert: "Dot Sync",
  account_subscription: "Subscription",
  account_profile: "Account",
  account_payment: "Payment",
  account_support: "Support",
  account_line: "Your Line",
};

export function useNotificationHistory(userId?: string) {
  return useQuery<Notification[]>({
    queryKey: ["/api/notifications", "history", userId],
    enabled: !!userId,
    queryFn: async ({ signal }) => {
      const response = await apiRequest("GET", "/api/notifications/history", undefined, { signal });
      const rows: Notification[] = await response.json();
      return rows.filter(row => row.userId === userId);
    },
    staleTime: 0,
    refetchInterval: 15000,
  });
}
