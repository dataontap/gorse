import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { apiRequest } from "@/lib/queryClient";
import type { User } from "@shared/schema";
import {
  Bell,
  CreditCard,
  TrendingUp,
  AlertTriangle,
  Lightbulb,
  DollarSign,
  CheckCheck,
  X,
  Loader2,
  Radio,
  ExternalLink,
  Smartphone,
  User as UserIcon,
  Settings,
  MapPin,
  LifeBuoy,
  ShieldCheck,
} from "lucide-react";
import { useLocation } from "wouter";

interface Notification {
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

const iconMap: Record<string, any> = {
  CreditCard,
  TrendingUp,
  AlertTriangle,
  Lightbulb,
  DollarSign,
  Radio,
  Smartphone,
  User: UserIcon,
  Settings,
  MapPin,
  LifeBuoy,
  ShieldCheck,
};

const categoryColors: Record<string, string> = {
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

function formatTimeAgo(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

export function NotificationCenter() {
  const [isOpen, setIsOpen] = useState(false);
  const [showBanner, setShowBanner] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();

  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
  });

  const { data: notifications = [], isLoading } = useQuery<Notification[]>({
    queryKey: ["/api/notifications"],
    refetchInterval: 30000,
    enabled: !!user,
  });

  const bannerNotifications = useMemo(() => {
    return notifications
      .filter(n => !n.isRead && !n.dismissedAt)
      .slice(0, 3);
  }, [notifications]);

  const { data: unreadData } = useQuery<{ count: number }>({
    queryKey: ["/api/notifications/unread-count"],
    refetchInterval: 15000,
    enabled: !!user,
  });

  const unreadCount = unreadData?.count || 0;

  const markReadMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("PATCH", `/api/notifications/${id}/read`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications/unread-count"] });
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/notifications/read-all");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications/unread-count"] });
    },
  });

  const dismissMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("POST", `/api/notifications/${id}/dismiss`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications/unread-count"] });
    },
  });

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        panelRef.current &&
        !panelRef.current.contains(event.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!isOpen) setShowBanner(false);
  }, [isOpen]);

  const getIcon = (iconName: string | null) => {
    if (!iconName) return <Bell className="h-4 w-4" />;
    const IconComponent = iconMap[iconName];
    return IconComponent ? <IconComponent className="h-4 w-4" /> : <Bell className="h-4 w-4" />;
  };

  return (
    <div className="relative">
      {/* Top Banner Notifications */}
      {showBanner && bannerNotifications.length > 0 && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] w-[90%] max-w-lg space-y-2 pointer-events-none">
          {bannerNotifications.map((notif) => (
            <div
              key={`banner-${notif.id}`}
              className={`pointer-events-auto flex items-start gap-3 p-4 rounded-xl border shadow-xl animate-in fade-in slide-in-from-top-4 duration-300 ${
                notif.category === "network_alert"
                  ? "bg-purple-50 border-purple-200 text-purple-900 dark:bg-purple-950/30 dark:border-purple-800"
                  : notif.category === "oxio_sync_alert"
                  ? "bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-800"
                  : notif.category === "usage_alert"
                  ? "bg-red-50 border-red-200 text-red-900 dark:bg-red-950/30 dark:border-red-800"
                  : notif.category === "bill_reminder"
                  ? "bg-orange-50 border-orange-200 text-orange-900 dark:bg-orange-950/30 dark:border-orange-800"
                  : "bg-blue-50 border-blue-200 text-blue-900 dark:bg-blue-950/30 dark:border-blue-800"
              }`}
            >
              <div className="shrink-0 mt-0.5">
                {getIcon(notif.icon)}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <p className="font-bold text-sm truncate">{notif.title}</p>
                  <Badge 
                    variant="outline" 
                    className="text-[10px] uppercase tracking-wider py-0 h-4 bg-background/50 dark:bg-black/20"
                  >
                    {notif.category.replace('_', ' ')}
                  </Badge>
                </div>
                <p className="text-xs opacity-90 line-clamp-2">{notif.message}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 -mt-1 -mr-1 hover:bg-black/5 dark:hover:bg-white/5"
                onClick={() => dismissMutation.mutate(notif.id)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {bannerNotifications.length > 0 && (
            <div className="flex justify-center">
              <Button 
                variant="ghost" 
                size="sm" 
                className="pointer-events-auto text-[10px] h-6 bg-black/5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10 rounded-full px-3"
                onClick={() => setShowBanner(false)}
              >
                Dismiss all banners
              </Button>
            </div>
          )}
        </div>
      )}

      <Button
        ref={buttonRef}
        variant="outline"
        size="icon"
        className="relative"
        onClick={() => {
          const next = !isOpen;
          setIsOpen(next);
          if (next) setShowBanner(true);
        }}
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 h-5 w-5 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </Button>

      {isOpen && (
        <div
          ref={panelRef}
          className="fixed inset-x-4 top-20 sm:absolute sm:inset-auto sm:right-0 md:[aside_&]:left-0 md:[aside_&]:right-auto sm:top-12 sm:w-[400px] max-h-[calc(100vh-120px)] sm:max-h-[500px] bg-background dark:bg-background rounded-lg shadow-2xl border z-[100] flex flex-col overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b bg-muted dark:bg-muted">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-muted-foreground" />
              <h3 className="font-semibold text-sm">Notifications</h3>
              {unreadCount > 0 && (
                <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-5">
                  {unreadCount} new
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-1">
              {unreadCount > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => markAllReadMutation.mutate()}
                  disabled={markAllReadMutation.isPending}
                >
                  <CheckCheck className="h-3 w-3 mr-1" />
                  Read all
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0"
                onClick={() => setIsOpen(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <Button variant="ghost" onClick={()=>{setIsOpen(false);setLocation('/me/notifications')}}>View history & message Dot</Button>
          <div className="overflow-y-auto flex-1">
            {isLoading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : notifications.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Bell className="h-10 w-10 mb-3 opacity-30" />
                <p className="text-sm font-medium">No notifications</p>
                <p className="text-xs">You're all caught up!</p>
              </div>
            ) : (
              <div>
                {notifications.map((notif) => {
                  const redirectUrl = notif.metadata?.redirectUrl;
                  return (
                  <div
                    key={notif.id}
                    className={`group px-4 py-3 border-b last:border-b-0 hover:bg-muted dark:hover:bg-muted transition-colors cursor-pointer ${
                      !notif.isRead ? "bg-blue-50/50 dark:bg-blue-900/10" : ""
                    }`}
                    onClick={() => {
                      if (!notif.isRead) markReadMutation.mutate(notif.id);
                      if (redirectUrl) {
                        setIsOpen(false);
                        setLocation(redirectUrl);
                      }
                    }}
                  >
                    <div className="flex gap-3">
                      <div
                        className={`shrink-0 mt-0.5 p-1.5 rounded-full ${
                          notif.category === "network_alert"
                            ? "bg-purple-100 text-purple-600 dark:bg-purple-900/30 dark:text-purple-400"
                            : notif.category === "oxio_sync_alert"
                            ? "bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400"
                            : notif.category === "bill_reminder"
                            ? "bg-orange-100 text-orange-600"
                            : notif.category === "usage_alert"
                            ? "bg-red-100 text-red-600"
                            : "bg-blue-100 text-blue-600"
                        }`}
                      >
                        {getIcon(notif.icon)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-0.5">
                              <span className="font-medium text-sm text-foreground truncate">
                                {notif.title}
                              </span>
                              {!notif.isRead && (
                                <span className="shrink-0 h-2 w-2 rounded-full bg-blue-500" />
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 mb-1">
                              <Badge
                                variant="outline"
                                className={`text-[9px] px-1 py-0 h-4 ${categoryColors[notif.category] || ""}`}
                              >
                                {categoryLabels[notif.category] || notif.category}
                              </Badge>
                              {(notif.category === "network_alert" || notif.category === "oxio_sync_alert") && notif.metadata?.severity && (
                                <Badge
                                  variant="outline"
                                  className={`text-[9px] px-1 py-0 h-4 ${
                                    notif.metadata.severity === "critical"
                                      ? "bg-red-100 text-red-700 border-red-200"
                                      : "bg-yellow-100 text-yellow-700 border-yellow-200"
                                  }`}
                                >
                                  {notif.metadata.severity}
                                </Badge>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            {redirectUrl && (
                              <ExternalLink className="h-3 w-3 text-muted-foreground opacity-0 group-hover:opacity-60" />
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 w-6 p-0 shrink-0 opacity-0 group-hover:opacity-100 hover:opacity-100"
                              onClick={(e) => {
                                e.stopPropagation();
                                dismissMutation.mutate(notif.id);
                              }}
                            >
                              <X className="h-3 w-3" />
                            </Button>
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground line-clamp-2 mt-1">
                          {notif.message}
                        </p>
                        <p className="text-[10px] text-muted-foreground mt-1.5">
                          {formatTimeAgo(notif.createdAt)}
                        </p>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
