import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Globe, TrendingUp, Users, Clock, Award, Phone, MessageSquare, MapPin, DollarSign, Home, HelpCircle } from "lucide-react";
import { BusinessKpisSection, type BusinessKpiPeriod } from "@/components/BusinessKpisSection";
import { formatDistanceToNow } from "date-fns";
import { useEffect, useState, useRef } from "react";
import { useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { useIsPartnerView } from "@/hooks/use-partner-view";
import confetti from "canvas-confetti";

interface RecentPlan {
  id: string;
  name: string;
  description: string;
  status: string;
  generalDataAmount: number | null;
  voiceMinutes: number | null;
  smsCount: number | null;
  roamingCountries: any;
  homeCountries: any; // Added for Home countries
  price: string;
  currency: string;
  createdAt: Date;
  userId: string;
  userName: string;
  userEmail: string;
  profileImage: string | null;
}

interface UserStat {
  userId: string;
  userName: string;
  userEmail: string;
  profileImage: string | null;
  planCount: number;
  totalDataGB: number;
}

export default function ActivityDashboard() {
  const [, setLocation] = useLocation();
  // Demo data controls wipe plans platform-wide — never expose them to partners.
  const isPartner = useIsPartnerView();
  const [recentPlans, setRecentPlans] = useState<RecentPlan[]>([]);
  const [userStats, setUserStats] = useState<UserStat[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [newPlanId, setNewPlanId] = useState<string | null>(null);
  // Period selector. "1h" / "24h" drive the live activity feed (legacy
  // `?minutes=` endpoints). "7d" / "30d" are added for Task #211 so the
  // Business KPIs section has meaningful windows; the legacy widgets fall
  // back to 24h for those longer ranges since the live feed is intended for
  // short timeframes.
  const [timePeriod, setTimePeriod] = useState<BusinessKpiPeriod>("1h");
  const [selectedBrandId, setSelectedBrandId] = useState<string>("all");
  const periodToMinutes = (p: typeof timePeriod) => (p === "1h" ? 60 : 1440);
  const periodLabel = (p: typeof timePeriod) =>
    p === "1h" ? "hour" : p === "24h" ? "24 hours" : p === "7d" ? "7 days" : "30 days";
  const [selectedPlan, setSelectedPlan] = useState<RecentPlan | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const { toast } = useToast();

  // Initial data fetch
  const legacyMinutes = periodToMinutes(timePeriod);
  const { data: initialPlans, isLoading: plansLoading } = useQuery<RecentPlan[]>({
    queryKey: ["/api/activity/recent-plans", legacyMinutes],
    queryFn: async () => {
      const response = await fetch(`/api/activity/recent-plans?minutes=${legacyMinutes}`);
      if (!response.ok) throw new Error('Failed to fetch recent plans');
      return response.json();
    },
  });

  const { data: initialStats, isLoading: statsLoading } = useQuery<UserStat[]>({
    queryKey: ["/api/activity/stats", legacyMinutes],
    queryFn: async () => {
      const response = await fetch(`/api/activity/stats?minutes=${legacyMinutes}`);
      if (!response.ok) throw new Error('Failed to fetch user stats');
      return response.json();
    },
  });

  // Set initial data
  useEffect(() => {
    if (initialPlans) setRecentPlans(initialPlans);
  }, [initialPlans]);

  useEffect(() => {
    if (initialStats) setUserStats(initialStats);
  }, [initialStats]);

  // WebSocket connection
  useEffect(() => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      console.log("WebSocket connected");
      setIsConnected(true);
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);

        if (message.type === "plan_created") {
          const newPlan = message.data;

          // Only show deployed plans
          if (newPlan.status !== 'active' && newPlan.status !== 'deployed') {
            return; // Skip draft plans
          }

          // Check if plan already exists to prevent duplicates
          setRecentPlans((prev) => {
            const exists = prev.some((p) => p.id === newPlan.id);
            if (exists) {
              return prev; // Skip if already exists
            }
            return [newPlan, ...prev];
          });

          setNewPlanId(newPlan.id);

          // Trigger confetti celebration
          confetti({
            particleCount: 100,
            spread: 70,
            origin: { y: 0.6 },
            colors: ['#9333ea', '#ec4899', '#f472b6', '#a855f7']
          });

          // Show celebration toast
          toast({
            title: "🎉 New Plan Created!",
            description: `${newPlan.userName} just created "${newPlan.name}"`,
          });

          // Clear the new plan highlight after animation
          setTimeout(() => setNewPlanId(null), 2000);
        } else if (message.type === "stats_updated") {
          setUserStats(message.data);
        }
      } catch (error) {
        console.error("Error parsing WebSocket message:", error);
      }
    };

    ws.onerror = (error) => {
      console.error("WebSocket error:", error);
      setIsConnected(false);
    };

    ws.onclose = () => {
      console.log("WebSocket disconnected");
      setIsConnected(false);
    };

    return () => {
      ws.close();
    };
  }, [toast]);

  const getCountryFlags = (countries: any) => {
    if (!countries || !Array.isArray(countries)) return [];
    return countries.slice(0, 3); // Show first 3 countries
  };

  // Helper function to format time, replacing formatDistanceToNow and ensuring correct usage
  const formatTimeAgo = (date: Date) => {
    return formatDistanceToNow(new Date(date), { addSuffix: true });
  };


  return (
    <div className="min-h-screen bg-gradient-to-br from-purple-50 to-pink-50 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {/* Role-aware: partners go back to /partner, everyone else to /admin */}
            <AdminBackLink variant="outline" />
            <div className="p-3 bg-gradient-to-br from-purple-500 to-pink-500 rounded-lg">
              <TrendingUp className="h-6 w-6 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-3xl font-bold text-foreground">Activity Dashboard</h1>
                <HelpCircle 
                  className="h-5 w-5 text-purple-500 cursor-pointer hover:text-purple-700 transition-colors" 
                  onClick={() => {
                    const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                    if (pill) pill.click();
                    setTimeout(() => {
                      const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                      if (textarea) {
                        textarea.value = "What does the Activity Dashboard track and how is the leaderboard calculated?";
                        const event = new Event('input', { bubbles: true });
                        textarea.dispatchEvent(event);
                      }
                    }, 500);
                  }}
                />
              </div>
              <p className="text-sm text-muted-foreground">
                Live updates from the last {periodLabel(timePeriod)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            {/* Time Period Controls */}
            <div className="flex items-center gap-1 bg-background dark:bg-muted rounded-lg p-1 border">
              {(["1h", "24h", "7d", "30d"] as const).map((p) => (
                <Button
                  key={p}
                  variant={timePeriod === p ? "default" : "ghost"}
                  size="sm"
                  onClick={() => setTimePeriod(p)}
                  className="text-xs"
                  data-testid={`button-period-${p}`}
                >
                  {p === "1h" ? "1 Hour" : p === "24h" ? "24 Hours" : p === "7d" ? "7 Days" : "30 Days"}
                </Button>
              ))}
            </div>

            {/* Connection Status */}
            <div className={`flex items-center gap-2 px-3 py-1 rounded-full ${isConnected ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
              <div className={`h-2 w-2 rounded-full ${isConnected ? 'bg-green-500 animate-pulse' : 'bg-red-500 animate-pulse'}`} />
              <span className="text-xs font-medium">
                {isConnected ? 'LIVE' : 'OFFLINE'}
              </span>
            </div>
          </div>
        </div>

        {/* Business KPIs (Task #211) */}
        <BusinessKpisSection
          period={timePeriod}
          onPeriodChange={setTimePeriod}
          brandId={selectedBrandId}
          onBrandChange={setSelectedBrandId}
        />

        {/* Stats Overview */}
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Recent Plans</CardTitle>
              <Clock className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold" data-testid="text-recent-plans-count">
                {recentPlans?.length || 0}
              </div>
              <p className="text-xs text-muted-foreground">
                Created in the last {periodLabel(timePeriod)}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Active Users</CardTitle>
              <Users className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold" data-testid="text-active-users-count">
                {userStats?.length || 0}
              </div>
              <p className="text-xs text-muted-foreground">Contributing users</p>
            </CardContent>
          </Card>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          {/* Recent Plans */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Clock className="h-5 w-5" />
                Recent Plans
              </CardTitle>
              <CardDescription>
                Plans created in the last {periodLabel(timePeriod)}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {plansLoading ? (
                <p className="text-sm text-muted-foreground">Loading...</p>
              ) : recentPlans && recentPlans.length > 0 ? (
                recentPlans.map((plan) => (
                  <Card
                    key={plan.id}
                    onClick={() => setSelectedPlan(plan)}
                    className={`border-l-4 border-l-purple-500 transition-all duration-500 cursor-pointer hover:shadow-lg ${
                      newPlanId === plan.id
                        ? 'animate-in slide-in-from-top-5 scale-in-95 bg-gradient-to-r from-purple-50 to-pink-50'
                        : ''
                    }`}
                    data-testid={`card-plan-${plan.id}`}>
                    <CardContent className="p-4">
                      <div className="flex items-start gap-3">
                        <div className="flex items-center gap-3">
                          <Avatar className="h-10 w-10">
                            <AvatarImage src={plan.profileImage || undefined} alt={plan.userName} />
                            <AvatarFallback>{plan.userName?.charAt(0) || 'U'}</AvatarFallback>
                          </Avatar>
                          <div className="text-left">
                            <p className="text-sm font-medium">{plan.userName}</p>
                            <p className="text-xs text-muted-foreground">{formatDistanceToNow(new Date(plan.createdAt), { addSuffix: true })}</p>
                          </div>
                        </div>
                        <div className="space-y-1 flex-1">
                          <div className="flex items-center gap-2">
                            <h3 className="font-semibold" data-testid={`text-plan-name-${plan.id}`}>{plan.name}</h3>
                            <Badge variant="default">
                              deployed
                            </Badge>
                          </div>
                          {plan.description && (
                            <p className="text-sm text-muted-foreground">{plan.description}</p>
                          )}
                          <div className="flex items-center gap-4 text-xs text-muted-foreground">
                            {plan.roamingCountries && getCountryFlags(plan.roamingCountries).length > 0 && (
                              <span className="flex items-center gap-1">
                                🌍 {getCountryFlags(plan.roamingCountries).length} countries
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No plans created in the last {periodLabel(timePeriod)}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Leaderboard */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Award className="h-5 w-5 text-yellow-500" />
                Leaderboard
              </CardTitle>
              <CardDescription>Top contributors by plan count in the last {periodLabel(timePeriod)}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {statsLoading ? (
                <p className="text-sm text-muted-foreground">Loading...</p>
              ) : userStats && userStats.length > 0 ? (
                userStats.map((user, index) => (
                  <div
                    key={user.userId}
                    className="flex items-center justify-between p-3 rounded-lg bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950 dark:to-pink-950 transition-all duration-300 hover:scale-[1.02]"
                    data-testid={`leaderboard-user-${index}`}
                    style={{
                      animation: `fadeIn 0.5s ease-out ${index * 0.1}s both`
                    }}
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex items-center justify-center w-8 h-8 rounded-full bg-gradient-to-br from-purple-500 to-pink-500 text-white font-bold text-sm">
                        {index + 1}
                      </div>
                      <Avatar className="h-10 w-10">
                        <AvatarImage src={user.profileImage || undefined} />
                        <AvatarFallback>{user.userName?.charAt(0) || 'U'}</AvatarFallback>
                      </Avatar>
                      <div>
                        <p className="font-semibold text-sm" data-testid={`text-user-name-${index}`}>
                          {user.userName}
                        </p>
                        <p className="text-xs text-muted-foreground">{user.userEmail}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-lg text-purple-600" data-testid={`text-plan-count-${index}`}>
                        {user.planCount}
                      </p>
                      <p className="text-xs text-muted-foreground">plans created</p>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">No user activity yet</p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Admin Reset Button - Only show for demo purposes (hidden for partners) */}
        {!isPartner && (
        <div className="mt-6 p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
          <h3 className="text-sm font-medium text-yellow-800 mb-2">Demo Admin Controls</h3>
          <div className="flex gap-2">
            <Button
              variant="destructive"
              size="sm"
              onClick={async () => {
                if (confirm('This will delete all plans from the last 24 hours. Are you sure?')) {
                  try {
                    const response = await fetch('/api/admin/reset-demo-data', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ hours: 24 }),
                    });
                    const result = await response.json();
                    toast({
                      title: "Demo Data Reset",
                      description: result.message || 'Demo data reset successfully',
                    });
                    // Refresh the data instead of full page reload
                    setTimeout(() => window.location.reload(), 1000);
                  } catch (error) {
                    toast({
                      title: "Error",
                      description: "Failed to reset demo data",
                      variant: "destructive",
                    });
                  }
                }
              }}
              className="text-xs"
            >
              Reset Demo Data (24h)
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                if (confirm('This will delete all plans from the last hour. Are you sure?')) {
                  try {
                    const response = await fetch('/api/admin/reset-demo-data', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ hours: 1 }),
                    });
                    const result = await response.json();
                    toast({
                      title: "Demo Data Reset",
                      description: result.message || 'Demo data reset successfully',
                    });
                    setTimeout(() => window.location.reload(), 1000);
                  } catch (error) {
                    toast({
                      title: "Error",
                      description: "Failed to reset demo data",
                      variant: "destructive",
                    });
                  }
                }
              }}
              className="text-xs"
            >
              Reset Demo Data (1h)
            </Button>
          </div>
        </div>
        )}
      </div>

      {/* Plan Detail Modal */}
      <Dialog open={selectedPlan !== null} onOpenChange={(open) => !open && setSelectedPlan(null)}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          {selectedPlan && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {selectedPlan.name}
                  <Badge variant="default">
                    deployed
                  </Badge>
                </DialogTitle>
              </DialogHeader>

              <div className="space-y-4">
                {/* User Info */}
                <div className="flex items-center gap-3 p-3 bg-muted dark:bg-muted rounded-lg">
                  <Avatar className="h-12 w-12">
                    <AvatarImage src={selectedPlan.profileImage || undefined} alt={selectedPlan.userName} />
                    <AvatarFallback>{selectedPlan.userName?.charAt(0) || 'U'}</AvatarFallback>
                  </Avatar>
                  <div>
                    <p className="font-semibold">{selectedPlan.userName}</p>
                    <p className="text-sm text-muted-foreground">{selectedPlan.userEmail}</p>
                    <p className="text-xs text-muted-foreground">
                      Created {formatDistanceToNow(new Date(selectedPlan.createdAt), { addSuffix: true })}
                    </p>
                  </div>
                </div>

                {/* Description */}
                {selectedPlan.description && (
                  <div>
                    <h3 className="font-semibold text-sm mb-1">Description</h3>
                    <p className="text-sm text-muted-foreground">{selectedPlan.description}</p>
                  </div>
                )}

                {/* Data & Services Summary */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  {/* Data */}
                  <div className="p-4 bg-gradient-to-br from-blue-50 to-blue-100 dark:from-blue-900 dark:to-blue-800 rounded-lg">
                    <div className="flex items-center gap-2 mb-1">
                      <Globe className="h-4 w-4 text-blue-600 dark:text-blue-300" />
                      <span className="text-xs font-medium text-blue-600 dark:text-blue-300">Data</span>
                    </div>
                    <p className="text-2xl font-bold text-blue-900 dark:text-blue-100">
                      {selectedPlan.generalDataAmount || 'Unlimited'}
                    </p>
                    {selectedPlan.generalDataAmount && (
                      <p className="text-xs text-blue-700 dark:text-blue-300">GB</p>
                    )}
                  </div>

                  {/* Voice */}
                  <div className="p-4 bg-gradient-to-br from-green-50 to-green-100 dark:from-green-900 dark:to-green-800 rounded-lg">
                    <div className="flex items-center gap-2 mb-1">
                      <Phone className="h-4 w-4 text-green-600 dark:text-green-300" />
                      <span className="text-xs font-medium text-green-600 dark:text-green-300">Voice</span>
                    </div>
                    <p className="text-2xl font-bold text-green-900 dark:text-green-100">
                      {selectedPlan.voiceMinutes || 'Unlimited'}
                    </p>
                    {selectedPlan.voiceMinutes && (
                      <p className="text-xs text-green-700 dark:text-green-300">minutes</p>
                    )}
                  </div>

                  {/* SMS */}
                  <div className="p-4 bg-gradient-to-br from-purple-50 to-purple-100 dark:from-purple-900 dark:to-purple-800 rounded-lg">
                    <div className="flex items-center gap-2 mb-1">
                      <MessageSquare className="h-4 w-4 text-purple-600 dark:text-purple-300" />
                      <span className="text-xs font-medium text-purple-600 dark:text-purple-300">SMS</span>
                    </div>
                    <p className="text-2xl font-bold text-purple-900 dark:text-purple-100">
                      {selectedPlan.smsCount || 'Unlimited'}
                    </p>
                    {selectedPlan.smsCount && (
                      <p className="text-xs text-purple-700 dark:text-purple-300">messages</p>
                    )}
                  </div>

                  {/* Price */}
                  <div className="p-4 bg-gradient-to-br from-orange-50 to-orange-100 dark:from-orange-900 dark:to-orange-800 rounded-lg">
                    <div className="flex items-center gap-2 mb-1">
                      <DollarSign className="h-4 w-4 text-orange-600 dark:text-orange-300" />
                      <span className="text-xs font-medium text-orange-600 dark:text-orange-300">Price</span>
                    </div>
                    <p className="text-2xl font-bold text-orange-900 dark:text-orange-100">
                      {selectedPlan.price}
                    </p>
                    <p className="text-xs text-orange-700 dark:text-orange-300">{selectedPlan.currency}</p>
                  </div>
                </div>

                {/* Home Countries */}
                {selectedPlan.homeCountries && Array.isArray(selectedPlan.homeCountries) && selectedPlan.homeCountries.length > 0 && (
                  <div className="p-4 bg-gradient-to-r from-green-50 to-blue-50 dark:from-purple-950 dark:to-pink-950 rounded-lg">
                    <div className="flex items-center gap-2 mb-2">
                      <Home className="h-4 w-4 text-green-600" />
                      <span className="font-semibold text-sm">Home Countries</span>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {selectedPlan.homeCountries.length} countries included
                    </p>
                  </div>
                )}

                {/* Roaming Countries */}
                {selectedPlan.roamingCountries && Array.isArray(selectedPlan.roamingCountries) && selectedPlan.roamingCountries.length > 0 && (
                  <div className="p-4 bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950 dark:to-pink-950 rounded-lg">
                    <div className="flex items-center gap-2 mb-2">
                      <MapPin className="h-4 w-4 text-purple-600" />
                      <span className="font-semibold text-sm">Roaming Countries</span>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {selectedPlan.roamingCountries.length} countries included
                    </p>
                  </div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
