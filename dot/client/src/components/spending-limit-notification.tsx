import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, X, DollarSign, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import type { User } from "@shared/schema";

interface UserSpending {
  id: string;
  userId: string;
  totalSimsOrdered: number;
  totalSpent: string;
  spendingLimit: string;
  limitNotificationDismissed: boolean;
  accountTier: string;
  accountBalance: string;
  showLimitNotification: boolean;
}

export function SpendingLimitNotification() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
  });

  const { data: spending, isLoading } = useQuery<UserSpending>({
    queryKey: ["/api/user/spending"],
    refetchInterval: 60000,
    enabled: !!user,
  });

  const dismissMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/user/spending/dismiss-notification");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/user/spending"] });
      toast({
        title: "Notification Dismissed",
        description: "The notification will reappear on your next login if the limit is still exceeded.",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to dismiss notification",
        variant: "destructive",
      });
    },
  });

  if (isLoading || !spending) return null;
  if (!spending.showLimitNotification) return null;

  const totalSpent = parseFloat(spending.totalSpent || "0");
  const spendingLimit = parseFloat(spending.spendingLimit || "1000");
  const percentUsed = Math.min((totalSpent / spendingLimit) * 100, 100);

  return (
    <Card className="fixed top-20 right-4 z-50 w-96 border-yellow-500 bg-yellow-50 dark:bg-yellow-900/20 shadow-lg animate-in slide-in-from-right">
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-yellow-600" />
            <h4 className="font-semibold text-yellow-800 dark:text-yellow-200">
              Spending Limit Reached
            </h4>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0"
            onClick={() => dismissMutation.mutate()}
            disabled={dismissMutation.isPending}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="mt-3 space-y-3">
          <p className="text-sm text-yellow-800 dark:text-yellow-200">
            You've reached your ${spendingLimit.toLocaleString()} monthly eSIM ordering limit. 
            Contact your administrator to increase your limit or upgrade to Enterprise tier.
          </p>

          <div className="space-y-1">
            <div className="flex justify-between text-xs text-yellow-700 dark:text-yellow-300">
              <span>Spent: ${totalSpent.toLocaleString()}</span>
              <span>Limit: ${spendingLimit.toLocaleString()}</span>
            </div>
            <Progress value={percentUsed} className="h-2 bg-yellow-200 [&>div]:bg-yellow-600" />
          </div>

          <div className="flex items-center gap-4 text-sm">
            <div className="flex items-center gap-1">
              <CreditCard className="h-4 w-4 text-yellow-600" />
              <span className="text-yellow-800 dark:text-yellow-200">
                {spending.totalSimsOrdered} SIMs ordered
              </span>
            </div>
            <div className="flex items-center gap-1">
              <DollarSign className="h-4 w-4 text-yellow-600" />
              <span className="text-yellow-800 dark:text-yellow-200">
                ${totalSpent.toLocaleString()} spent
              </span>
            </div>
          </div>

          <p className="text-xs text-yellow-600 dark:text-yellow-400 italic">
            This notification will reappear on your next login until resolved.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
