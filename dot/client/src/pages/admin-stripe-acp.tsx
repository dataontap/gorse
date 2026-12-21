import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { SiStripe } from "react-icons/si";
import { ArrowLeft, Save, ExternalLink, Lock, Cpu } from "lucide-react";
import { Link } from "wouter";
import { useState } from "react";

export default function AdminStripeACP() {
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
                <SiStripe className="h-6 w-6 text-[#635bff]" />
                Stripe ACP Configuration
              </h1>
              <p className="text-muted-foreground">Agentic Commerce Protocol Integration</p>
            </div>
          </div>
          <Button onClick={() => toast({ title: "Settings Saved", description: "Stripe ACP configuration has been updated." })}>
            <Save className="mr-2 h-4 w-4" />
            Save Changes
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <Card className="md:col-span-2">
            <CardHeader>
              <CardTitle>Agentic Checkout</CardTitle>
              <CardDescription>Configure Stripe Shared Payment Tokens (SPT)</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between p-4 border rounded-lg bg-background">
                <div className="space-y-0.5">
                  <Label>Enable Agentic Checkout</Label>
                  <p className="text-sm text-muted-foreground">Allow AI agents to complete checkouts using SPT</p>
                </div>
                <Switch checked={isEnabled} onCheckedChange={setIsEnabled} />
              </div>

              <div className="space-y-2">
                <Label>Checkout Secret Key</Label>
                <div className="relative">
                  <Input type="password" value="sk_agentic_test_51P..." readOnly />
                  <Lock className="absolute right-3 top-2.5 h-4 w-4 text-muted-foreground" />
                </div>
              </div>

              <div className="space-y-2">
                <Label>Webhook Endpoint</Label>
                <Input value="https://your-api.com/webhooks/stripe-acp" readOnly className="bg-muted" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Resources</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <a href="https://docs.stripe.com/agentic-commerce/protocol" target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm text-blue-600 hover:underline">
                <Cpu className="h-4 w-4" />
                Stripe ACP Docs
              </a>
              <a href="https://docs.stripe.com/agentic-commerce/concepts/shared-payment-tokens" target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm text-blue-600 hover:underline">
                <Lock className="h-4 w-4" />
                Shared Payment Tokens
              </a>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
