import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useParams } from "wouter";
import { Wifi, Loader2, BatteryLow, Router as RouterIcon } from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { BroadbandDevice } from "@shared/schema";

type DeviceWithConfig = {
  device: BroadbandDevice;
  config: {
    ssid: string;
    wifiPassword: string | null;
    guestNetworkEnabled: boolean;
    parentalControls: any;
    qosProfile: string;
    updatedAt: string;
  } | null;
};

export default function BroadbandDeviceConfig() {
  const { id } = useParams<{ id: string }>();
  const { toast } = useToast();
  const [ssid, setSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [guestNetworkEnabled, setGuestNetworkEnabled] = useState(false);
  const [qosProfile, setQosProfile] = useState<string>("balanced");
  const [parentalControls, setParentalControls] = useState<string>("");

  const deviceQuery = useQuery<DeviceWithConfig>({
    queryKey: ["/api/v1/me/broadband/devices", id],
  });

  useEffect(() => {
    if (deviceQuery.data?.config) {
      setSsid(deviceQuery.data.config.ssid);
      setWifiPassword(deviceQuery.data.config.wifiPassword ?? "");
      setGuestNetworkEnabled(!!deviceQuery.data.config.guestNetworkEnabled);
      setQosProfile(deviceQuery.data.config.qosProfile ?? "balanced");
      setParentalControls(
        deviceQuery.data.config.parentalControls
          ? JSON.stringify(deviceQuery.data.config.parentalControls, null, 2)
          : "",
      );
    } else if (deviceQuery.data) {
      setSsid("Dot-Home");
    }
  }, [deviceQuery.data]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      let parentalParsed: any = undefined;
      if (parentalControls.trim()) {
        try {
          parentalParsed = JSON.parse(parentalControls);
        } catch {
          throw new Error("Parental controls must be valid JSON");
        }
      }
      const body: any = { ssid, guestNetworkEnabled, qosProfile };
      if (wifiPassword) body.wifiPassword = wifiPassword;
      if (parentalParsed !== undefined) body.parentalControls = parentalParsed;
      return apiRequest("PUT", `/api/v1/me/broadband/devices/${id}/config`, body);
    },
    onSuccess: () => {
      toast({ title: "Saved", description: "WiFi configuration applied to your gateway." });
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/broadband/devices", id] });
    },
    onError: (e: any) =>
      toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  const lowPowerMutation = useMutation({
    mutationFn: async (enabled: boolean) =>
      apiRequest("PUT", `/api/v1/me/broadband/devices/${id}/low-power`, { enabled }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/broadband/devices", id] });
    },
    onError: (e: any) =>
      toast({ title: "Could not toggle low-power", description: e.message, variant: "destructive" }),
  });

  const device = deviceQuery.data?.device;

  return (
    <SubscriberLayout>
      <div className="space-y-6 max-w-3xl">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-device-config">
            Gateway settings
          </h1>
          <p className="text-muted-foreground mt-1">
            WiFi network, guest access, parental controls, and quality of service.
          </p>
        </div>

        {deviceQuery.isLoading ? (
          <Skeleton className="h-72 w-full" />
        ) : !device ? (
          <Card>
            <CardContent className="pt-6 text-sm text-muted-foreground">
              Device not found.
            </CardContent>
          </Card>
        ) : (
          <>
            <Card data-testid="card-device-info">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <RouterIcon className="h-5 w-5 text-muted-foreground" />
                    <CardTitle className="text-base">{device.model}</CardTitle>
                  </div>
                  <span className="text-xs text-muted-foreground capitalize" data-testid="text-device-status">
                    {device.status.replace("_", " ")}
                  </span>
                </div>
                <CardDescription className="font-mono text-xs">
                  MAC {device.macAddress} · S/N {device.serialNumber} · FW {device.firmwareVersion}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <BatteryLow className="h-4 w-4 text-muted-foreground" />
                    <Label htmlFor="low-power" className="text-sm">
                      Low-power mode
                    </Label>
                  </div>
                  <Switch
                    id="low-power"
                    checked={!!device.lowPowerMode}
                    onCheckedChange={(v) => lowPowerMutation.mutate(v)}
                    data-testid="switch-low-power"
                  />
                </div>
              </CardContent>
            </Card>

            <Card data-testid="card-wifi-config">
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Wifi className="h-5 w-5 text-muted-foreground" />
                  <CardTitle className="text-base">WiFi network</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ssid">Network name (SSID)</Label>
                  <Input
                    id="ssid"
                    value={ssid}
                    onChange={(e) => setSsid(e.target.value)}
                    maxLength={32}
                    data-testid="input-ssid"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="wifi-password">WiFi password</Label>
                  <Input
                    id="wifi-password"
                    type="password"
                    value={wifiPassword}
                    onChange={(e) => setWifiPassword(e.target.value)}
                    placeholder="Leave blank to keep current"
                    data-testid="input-wifi-password"
                  />
                  <p className="text-xs text-muted-foreground">8–64 characters. Stored encrypted.</p>
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <Label htmlFor="guest" className="text-sm">
                      Guest network
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Separate WiFi for visitors with no LAN access.
                    </p>
                  </div>
                  <Switch
                    id="guest"
                    checked={guestNetworkEnabled}
                    onCheckedChange={setGuestNetworkEnabled}
                    data-testid="switch-guest-network"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="qos">Quality of Service profile</Label>
                  <Select value={qosProfile} onValueChange={setQosProfile}>
                    <SelectTrigger id="qos" data-testid="select-qos">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="balanced">Balanced</SelectItem>
                      <SelectItem value="gaming">Gaming (low latency)</SelectItem>
                      <SelectItem value="streaming">Streaming</SelectItem>
                      <SelectItem value="work">Work (video calls)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="parental">Parental controls (JSON)</Label>
                  <Textarea
                    id="parental"
                    rows={4}
                    placeholder={'{ "blockedCategories": ["adult"], "bedtime": "22:00" }'}
                    value={parentalControls}
                    onChange={(e) => setParentalControls(e.target.value)}
                    data-testid="textarea-parental-controls"
                  />
                </div>
                <Button
                  onClick={() => saveMutation.mutate()}
                  disabled={saveMutation.isPending}
                  data-testid="button-save-wifi"
                >
                  {saveMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save settings
                </Button>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </SubscriberLayout>
  );
}
