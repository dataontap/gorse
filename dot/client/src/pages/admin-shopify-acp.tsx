import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { SiShopify } from "react-icons/si";
import { ArrowLeft, Save, ExternalLink, Shield, Zap } from "lucide-react";
import { Link } from "wouter";
import { useState } from "react";

export default function AdminShopifyACP() {
  const { toast } = useToast();
  const [isEnabled, setIsEnabled] = useState(false);

  return (
    <div className="min-h-screen bg-muted/50 p-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/admin">
              <Button variant="ghost" size="icon">
                <ArrowLeft className="h-5 w-5" />
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <SiShopify className="h-6 w-6 text-[#96bf48]" />
                Shopify ACP Configuration
              </h1>
              <p className="text-muted-foreground">Universal Commerce Protocol (UCP) Integration</p>
            </div>
          </div>
          <Button onClick={() => toast({ title: "Settings Saved", description: "Shopify ACP configuration has been updated." })}>
            <Save className="mr-2 h-4 w-4" />
            Save Changes
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <Card className="md:col-span-2">
            <CardHeader>
              <CardTitle>Protocol Settings</CardTitle>
              <CardDescription>Configure your Agentic Commerce Protocol endpoints</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between p-4 border rounded-lg bg-background">
                <div className="space-y-0.5">
                  <Label>Enable Agentic Commerce</Label>
                  <p className="text-sm text-muted-foreground">Allow AI agents to discover and interact with your store</p>
                </div>
                <Switch checked={isEnabled} onCheckedChange={setIsEnabled} />
              </div>

              <div className="space-y-2">
                <Label>UCP Well-Known Endpoint</Label>
                <div className="flex gap-2">
                  <Input value="https://your-store.com/.well-known/ucp" readOnly className="bg-muted" />
                  <Button variant="outline" size="icon">
                    <ExternalLink className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label>Service Namespace</Label>
                <Input placeholder="com.yourstore.shopping" defaultValue="dev.ucp.shopping" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Quick Links</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <a href="https://ucp.dev/specification/overview/" target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm text-blue-600 hover:underline">
                <Zap className="h-4 w-4" />
                UCP Specification
              </a>
              <a href="https://ucp.dev/specification/overview/#namespace-governance" target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm text-blue-600 hover:underline">
                <Shield className="h-4 w-4" />
                Namespace Governance
              </a>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
