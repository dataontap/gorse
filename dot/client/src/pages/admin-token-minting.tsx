import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ArrowLeft, Coins, Wallet, Loader2, Settings2 } from "lucide-react";
import { Link } from "wouter";

export default function AdminTokenMinting() {
  const { toast } = useToast();
  const [addresses, setAddresses] = useState("");
  const [showConfig, setShowConfig] = useState(false);
  const [configForm, setConfigForm] = useState({
    tokenName: "",
    tokenSymbol: "",
    contractAddress: "",
    totalSupply: "",
    remaining: "",
    foundersMinted: ""
  });

  const { data: stats, isLoading: statsLoading } = useQuery<any>({
    queryKey: ["/api/admin/token-stats"],
  });

  useEffect(() => {
    if (stats) {
      setConfigForm({
        tokenName: stats.tokenName || "",
        tokenSymbol: stats.tokenSymbol || "",
        contractAddress: stats.contractAddress || "",
        totalSupply: stats.totalSupply || "",
        remaining: stats.remaining || "",
        foundersMinted: stats.foundersMinted || ""
      });
    }
  }, [stats]);

  const configMutation = useMutation({
    mutationFn: async (data: typeof configForm) => {
      const res = await apiRequest("POST", "/api/admin/token-config", data);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Configuration Saved", description: "Token configuration has been updated." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/token-stats"] });
      setShowConfig(false);
    },
    onError: (error: any) => {
      toast({ title: "Save Failed", description: error.message, variant: "destructive" });
    },
  });

  const mintMutation = useMutation({
    mutationFn: async (addressList: string[]) => {
      const res = await apiRequest("POST", "/api/admin/mint-tokens", { addresses: addressList });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Tokens Minted", description: "Tokens have been minted successfully." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/token-stats"] });
      setAddresses("");
    },
    onError: (error: any) => {
      toast({ title: "Minting Failed", description: error.message, variant: "destructive" });
    },
  });

  const handleMint = () => {
    const addressList = addresses.split("\n").map(a => a.trim()).filter(a => /^0x[a-fA-F0-9]{40}$/.test(a));
    if (addressList.length === 0) {
      toast({ title: "Invalid Input", description: "Please enter valid Ethereum addresses.", variant: "destructive" });
      return;
    }
    mintMutation.mutate(addressList);
  };

  const addressCount = addresses.split("\n").map(a => a.trim()).filter(a => /^0x[a-fA-F0-9]{40}$/.test(a)).length;

  return (
    <div className="min-h-screen bg-background text-foreground p-8">
      <div className="max-w-5xl mx-auto space-y-8">
        <div className="flex items-center justify-between bg-orange-600 p-6 rounded-lg shadow-lg">
          <div className="flex items-center gap-4">
            <div className="bg-background/20 p-3 rounded-full">
              <Coins className="w-8 h-8 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-bold">{stats?.tokenName || "Token"} Management</h1>
              <p className="text-orange-100">Configure and mint {stats?.tokenSymbol || "ERC-20"} tokens on Ethereum</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button 
              variant="secondary" 
              size="sm" 
              onClick={() => setShowConfig(!showConfig)}
              className="bg-background/10 hover:bg-background/20 text-white border-white/20"
            >
              <Settings2 className="w-4 h-4 mr-2" />
              {showConfig ? "Hide Config" : "Contract Config"}
            </Button>
            <Link href="/admin">
              <Button variant="secondary" size="sm" className="bg-background/10 hover:bg-background/20 text-white border-white/20">
                <ArrowLeft className="w-4 h-4 mr-2" />
                Back
              </Button>
            </Link>
          </div>
        </div>

        {showConfig && (
          <Card className="bg-background text-foreground border-none shadow-xl">
            <CardHeader>
              <CardTitle className="text-xl font-bold flex items-center gap-2">
                <Settings2 className="w-5 h-5 text-orange-600" />
                ERC-20 Contract Configuration
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Token Name</Label>
                <Input 
                  value={configForm.tokenName} 
                  onChange={e => setConfigForm(prev => ({...prev, tokenName: e.target.value}))}
                  placeholder="e.g. My Custom Token"
                />
              </div>
              <div className="space-y-2">
                <Label>Token Symbol</Label>
                <Input 
                  value={configForm.tokenSymbol} 
                  onChange={e => setConfigForm(prev => ({...prev, tokenSymbol: e.target.value}))}
                  placeholder="e.g. MCT"
                />
              </div>
              <div className="space-y-2 md:col-span-2">
                <Label>Contract Address</Label>
                <Input 
                  value={configForm.contractAddress} 
                  onChange={e => setConfigForm(prev => ({...prev, contractAddress: e.target.value}))}
                  placeholder="0x..."
                  className="font-mono"
                />
              </div>
              <div className="space-y-2">
                <Label>Total Supply</Label>
                <Input 
                  value={configForm.totalSupply} 
                  onChange={e => setConfigForm(prev => ({...prev, totalSupply: e.target.value}))}
                  placeholder="1,000,000"
                />
              </div>
              <div className="space-y-2">
                <Label>Remaining Mintable</Label>
                <Input 
                  value={configForm.remaining} 
                  onChange={e => setConfigForm(prev => ({...prev, remaining: e.target.value}))}
                  placeholder="450,000"
                />
              </div>
              <div className="space-y-2">
                <Label>Founders Minted</Label>
                <Input 
                  value={configForm.foundersMinted} 
                  onChange={e => setConfigForm(prev => ({...prev, foundersMinted: e.target.value}))}
                  placeholder="550,000"
                />
              </div>
              <div className="md:col-span-2 pt-4">
                <Button 
                  onClick={() => configMutation.mutate(configForm)}
                  disabled={configMutation.isPending}
                  className="w-full bg-orange-600 hover:bg-orange-700 text-white"
                >
                  {configMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                  Save Configuration
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Card className="bg-background/5 border-white/10 text-white">
            <CardHeader className="pb-2">
              <CardDescription className="text-muted-foreground text-center">Total Supply</CardDescription>
              <CardTitle className="text-2xl font-bold text-center">
                {statsLoading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : stats?.totalSupply || "--"}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card className="bg-background/5 border-white/10 text-white">
            <CardHeader className="pb-2">
              <CardDescription className="text-muted-foreground text-center">Remaining Mintable</CardDescription>
              <CardTitle className="text-2xl font-bold text-center text-orange-400">
                {statsLoading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : stats?.remaining || "--"}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card className="bg-background/5 border-white/10 text-white">
            <CardHeader className="pb-2">
              <CardDescription className="text-muted-foreground text-center">Founders Minted</CardDescription>
              <CardTitle className="text-2xl font-bold text-center text-orange-400">
                {statsLoading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : stats?.foundersMinted || "--"}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card className="bg-background/5 border-white/10 text-white">
            <CardHeader className="pb-2">
              <CardDescription className="text-muted-foreground text-center">Contract</CardDescription>
              <CardTitle className="text-sm font-mono text-center truncate px-2 text-muted-foreground">
                {statsLoading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : stats?.contractAddress || "--"}
              </CardTitle>
            </CardHeader>
          </Card>
        </div>

        <Card className="bg-background text-foreground border-none shadow-xl">
          <CardHeader>
            <CardTitle className="text-xl font-bold flex items-center gap-2">
              <Wallet className="w-5 h-5 text-orange-600" />
              Batch Ethereum Wallet Creator
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              Enter one Ethereum address per line. Maximum 100 addresses per batch.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <Textarea
              value={addresses}
              onChange={(e) => setAddresses(e.target.value)}
              placeholder="0x1234567890abcdef1234567890abcdef12345678&#10;0xabcdef1234567890abcdef1234567890abcdef12&#10;..."
              className="font-mono min-h-[300px] bg-muted border-border"
            />
            <div className="flex items-center justify-between pt-4 border-t">
              <div className="flex items-center gap-2">
                <span className="text-orange-600 font-bold text-xl">{addressCount} addresses</span>
                <span className="text-muted-foreground">= {addressCount * 1000} {stats?.tokenSymbol || "Tokens"}</span>
              </div>
              <Button 
                onClick={handleMint}
                disabled={mintMutation.isPending || addressCount === 0}
                className="bg-orange-400 hover:bg-orange-500 text-foreground font-bold h-12 px-8 rounded-lg flex items-center gap-2 transition-all active:scale-95"
              >
                {mintMutation.isPending ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Wallet className="w-5 h-5" />
                )}
                Mint Founder Tokens
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
