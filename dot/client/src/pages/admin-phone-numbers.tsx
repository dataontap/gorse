import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Phone, Search, RefreshCw, Filter, Loader2, ArrowLeft } from "lucide-react";
import { Link } from "wouter";

export default function AdminPhoneNumberManagement() {
  const { toast } = useToast();
  const [stateFilter, setStateFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [npaSearch, setNpaSearch] = useState("");

  const { data, isLoading } = useQuery<any>({
    queryKey: ["/api/admin/phone-numbers", stateFilter, statusFilter, npaSearch],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (stateFilter !== "all") params.append("state", stateFilter);
      if (statusFilter !== "all") params.append("status", statusFilter);
      if (npaSearch) params.append("npa", npaSearch);
      const res = await apiRequest("GET", `/api/admin/phone-numbers?${params.toString()}`);
      return res.json();
    }
  });

  const seedMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/phone-numbers/seed", {});
      return res.json();
    },
    onSuccess: (data) => {
      toast({ title: "Inventory Seeded", description: data.message });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/phone-numbers"] });
    },
    onError: (error: any) => {
      toast({ title: "Seeding Failed", description: error.message, variant: "destructive" });
    }
  });

  const getStatusColor = (status: string) => {
    switch (status) {
      case "NeverUsed": return "bg-green-100 text-green-800";
      case "Active": return "bg-blue-100 text-blue-800";
      case "Suspended": return "bg-yellow-100 text-yellow-800";
      case "InRecycling": return "bg-purple-100 text-purple-800";
      default: return "bg-muted text-foreground";
    }
  };

  return (
    <div className="min-h-screen bg-muted dark:bg-background p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/admin">
              <Button variant="ghost" size="icon">
                <ArrowLeft className="h-5 w-5" />
              </Button>
            </Link>
            <div>
              <h1 className="text-3xl font-bold flex items-center gap-2">
                <Phone className="h-8 w-8 text-blue-600" />
                Phone Number Inventory
              </h1>
              <p className="text-muted-foreground">Manage and monitor MSISDN availability</p>
            </div>
          </div>
          <Button 
            onClick={() => seedMutation.mutate()} 
            disabled={seedMutation.isPending}
            className="bg-blue-600 hover:bg-blue-700"
          >
            {seedMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            {seedMutation.isPending ? "Refreshing..." : "Refresh"}
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Filters & Search</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-4">
            <div className="w-48">
              <Select value={stateFilter} onValueChange={setStateFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="All States" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All States</SelectItem>
                  <SelectItem value="CA">California</SelectItem>
                  <SelectItem value="TX">Texas</SelectItem>
                  <SelectItem value="NY">New York</SelectItem>
                  <SelectItem value="FL">Florida</SelectItem>
                  <SelectItem value="AL">Alabama</SelectItem>
                  <SelectItem value="AK">Alaska</SelectItem>
                  <SelectItem value="AZ">Arizona</SelectItem>
                  <SelectItem value="AR">Arkansas</SelectItem>
                  <SelectItem value="CO">Colorado</SelectItem>
                  <SelectItem value="CT">Connecticut</SelectItem>
                  <SelectItem value="GA">Georgia</SelectItem>
                  <SelectItem value="IL">Illinois</SelectItem>
                  <SelectItem value="WA">Washington</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="w-48">
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="NeverUsed">Never Used</SelectItem>
                  <SelectItem value="Active">Active</SelectItem>
                  <SelectItem value="Suspended">Suspended</SelectItem>
                  <SelectItem value="InRecycling">In Recycling</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1 max-w-sm relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input 
                placeholder="Search Area Code (NPA)..." 
                value={npaSearch}
                onChange={(e) => setNpaSearch(e.target.value)}
                className="pl-9"
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-muted dark:bg-muted border-b">
                    <th className="p-4 font-semibold">Phone Number</th>
                    <th className="p-4 font-semibold">NPA</th>
                    <th className="p-4 font-semibold">State</th>
                    <th className="p-4 font-semibold">Status</th>
                    <th className="p-4 font-semibold">Created At</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td colSpan={5} className="p-8 text-center">
                        <Loader2 className="h-8 w-8 animate-spin mx-auto text-blue-600" />
                      </td>
                    </tr>
                  ) : data?.numbers?.map((num: any) => (
                    <tr key={num.id} className="border-b hover:bg-muted dark:hover:bg-muted/50">
                      <td className="p-4 font-mono">{num.number}</td>
                      <td className="p-4">{num.npa}</td>
                      <td className="p-4">{num.stateCode}</td>
                      <td className="p-4">
                        <Badge variant="secondary" className={getStatusColor(num.status)}>
                          {num.status}
                        </Badge>
                      </td>
                      <td className="p-4 text-sm text-muted-foreground">
                        {new Date(num.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
