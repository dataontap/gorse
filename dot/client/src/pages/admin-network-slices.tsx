import { useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  Plus,
  Pencil,
  Trash2,
  Loader2,
  Network,
  Wifi,
  Gauge,
  Link2,
  Users as UsersIcon,
} from "lucide-react";

import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";

import type {
  NetworkSlice,
  ApnCatalogEntry,
  QosProfile,
  Brand,
  Group,
  SliceApnBinding,
  SliceGroupBinding,
} from "@shared/schema";

type SliceWithBindings = NetworkSlice & {
  apnBindings: SliceApnBinding[];
  groupBindings: SliceGroupBinding[];
};

const SLICE_CATEGORIES = [
  { value: "eMBB", label: "eMBB — Enhanced Mobile Broadband", sst: 1 },
  { value: "URLLC", label: "URLLC — Ultra-Reliable Low-Latency", sst: 2 },
  { value: "mMTC", label: "mMTC — Massive IoT", sst: 3 },
  { value: "V2X", label: "V2X — Vehicle-to-Everything", sst: 4 },
  { value: "custom", label: "Custom", sst: 0 },
];

// 3GPP TS 23.501 standardized 5QI values (subset most operators care about).
const FIVE_QI_VALUES = [
  { value: 1, label: "5QI 1 — Conversational Voice (GBR)" },
  { value: 2, label: "5QI 2 — Conversational Video (GBR)" },
  { value: 3, label: "5QI 3 — Real-Time Gaming (GBR)" },
  { value: 4, label: "5QI 4 — Buffered Video (GBR)" },
  { value: 5, label: "5QI 5 — IMS Signaling (Non-GBR)" },
  { value: 6, label: "5QI 6 — Buffered Video (Non-GBR)" },
  { value: 7, label: "5QI 7 — Voice/Video/Interactive (Non-GBR)" },
  { value: 8, label: "5QI 8 — TCP-based (Non-GBR)" },
  { value: 9, label: "5QI 9 — Default Best-Effort (Non-GBR)" },
  { value: 65, label: "5QI 65 — Mission Critical Voice" },
  { value: 66, label: "5QI 66 — Non-MC Push-to-Talk" },
  { value: 67, label: "5QI 67 — MC Video" },
  { value: 69, label: "5QI 69 — MC Signaling (Non-GBR)" },
  { value: 70, label: "5QI 70 — MC Data (Non-GBR)" },
  { value: 75, label: "5QI 75 — V2X Messages (GBR)" },
  { value: 79, label: "5QI 79 — V2X (Non-GBR)" },
  { value: 80, label: "5QI 80 — Low-Latency eMBB (Non-GBR)" },
  { value: 82, label: "5QI 82 — Discrete Automation (Delay-Critical GBR)" },
  { value: 83, label: "5QI 83 — Discrete Automation" },
  { value: 84, label: "5QI 84 — Intelligent Transport" },
  { value: 85, label: "5QI 85 — Electricity Distribution" },
];

const PDP_TYPES = ["IPv4", "IPv6", "IPv4v6", "NonIP", "Ethernet"];
const APN_AUTH_TYPES = ["none", "PAP", "CHAP", "PAP_or_CHAP"];

function statusBadge(status: string | null | undefined) {
  if (status === "active") return <Badge className="bg-green-100 text-green-800 border-green-300">Active</Badge>;
  if (status === "draft") return <Badge variant="outline" className="text-amber-700 border-amber-300">Draft</Badge>;
  return <Badge variant="outline">{status ?? "—"}</Badge>;
}

export default function AdminNetworkSlices() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("slices");

  // ----- Data queries -----
  const slicesQ = useQuery<SliceWithBindings[]>({
    queryKey: ["/api/admin/network-slices"],
  });
  const apnsQ = useQuery<ApnCatalogEntry[]>({
    queryKey: ["/api/admin/apn-catalog"],
  });
  const qosQ = useQuery<QosProfile[]>({
    queryKey: ["/api/admin/qos-profiles"],
  });
  const brandsQ = useQuery<Brand[]>({ queryKey: ["/api/admin/brands"] });
  const groupsQ = useQuery<Group[]>({ queryKey: ["/api/crm/groups"] });

  // ----- Slice dialog -----
  const [sliceDialogOpen, setSliceDialogOpen] = useState(false);
  const [editingSlice, setEditingSlice] = useState<NetworkSlice | null>(null);
  const [sliceForm, setSliceForm] = useState({
    brandId: "",
    slug: "",
    name: "",
    description: "",
    sst: 1,
    sd: "",
    category: "eMBB" as "eMBB" | "URLLC" | "mMTC" | "V2X" | "custom",
    defaultQosProfileId: "",
    slaLatencyMs: "",
    slaJitterMs: "",
    slaPacketLossPct: "",
    slaUptimePct: "",
    status: "active",
  });

  function openSliceDialog(slice?: NetworkSlice) {
    if (slice) {
      setEditingSlice(slice);
      setSliceForm({
        brandId: slice.brandId ?? "",
        slug: slice.slug,
        name: slice.name,
        description: slice.description ?? "",
        sst: slice.sst,
        sd: slice.sd ?? "",
        category: (slice.category ?? "eMBB") as any,
        defaultQosProfileId: slice.defaultQosProfileId ?? "",
        slaLatencyMs: slice.slaLatencyMs?.toString() ?? "",
        slaJitterMs: slice.slaJitterMs?.toString() ?? "",
        slaPacketLossPct: slice.slaPacketLossPct ?? "",
        slaUptimePct: slice.slaUptimePct ?? "",
        status: slice.status ?? "active",
      });
    } else {
      setEditingSlice(null);
      setSliceForm({
        brandId: "",
        slug: "",
        name: "",
        description: "",
        sst: 1,
        sd: "",
        category: "eMBB",
        defaultQosProfileId: "",
        slaLatencyMs: "",
        slaJitterMs: "",
        slaPacketLossPct: "",
        slaUptimePct: "",
        status: "active",
      });
    }
    setSliceDialogOpen(true);
  }

  const saveSlice = useMutation({
    mutationFn: async () => {
      const body = {
        brandId: sliceForm.brandId || null,
        slug: sliceForm.slug.trim().toLowerCase(),
        name: sliceForm.name.trim(),
        description: sliceForm.description.trim() || null,
        sst: Number(sliceForm.sst),
        sd: sliceForm.sd.trim() || null,
        category: sliceForm.category,
        defaultQosProfileId: sliceForm.defaultQosProfileId || null,
        slaLatencyMs: sliceForm.slaLatencyMs ? Number(sliceForm.slaLatencyMs) : null,
        slaJitterMs: sliceForm.slaJitterMs ? Number(sliceForm.slaJitterMs) : null,
        slaPacketLossPct: sliceForm.slaPacketLossPct || null,
        slaUptimePct: sliceForm.slaUptimePct || null,
        status: sliceForm.status,
      };
      const url = editingSlice
        ? `/api/admin/network-slices/${editingSlice.id}`
        : "/api/admin/network-slices";
      const method = editingSlice ? "PUT" : "POST";
      const res = await apiRequest(method, url, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: editingSlice ? "Slice updated" : "Slice created" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/network-slices"] });
      setSliceDialogOpen(false);
    },
    onError: (e: any) => {
      toast({
        title: "Save failed",
        description: e?.message ?? "Could not save slice",
        variant: "destructive",
      });
    },
  });

  const deleteSlice = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/admin/network-slices/${id}`);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Slice deleted" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/network-slices"] });
    },
  });

  // ----- APN dialog -----
  const [apnDialogOpen, setApnDialogOpen] = useState(false);
  const [editingApn, setEditingApn] = useState<ApnCatalogEntry | null>(null);
  const [apnForm, setApnForm] = useState({
    brandId: "",
    apnName: "",
    displayName: "",
    description: "",
    pdpType: "IPv4v6",
    authType: "none",
    isPrivate: false,
    mtu: "",
    status: "active",
  });
  function openApnDialog(apn?: ApnCatalogEntry) {
    if (apn) {
      setEditingApn(apn);
      setApnForm({
        brandId: apn.brandId ?? "",
        apnName: apn.apnName,
        displayName: apn.displayName ?? "",
        description: apn.description ?? "",
        pdpType: apn.pdpType ?? "IPv4v6",
        authType: apn.authType ?? "none",
        isPrivate: !!apn.isPrivate,
        mtu: apn.mtu?.toString() ?? "",
        status: apn.status ?? "active",
      });
    } else {
      setEditingApn(null);
      setApnForm({
        brandId: "",
        apnName: "",
        displayName: "",
        description: "",
        pdpType: "IPv4v6",
        authType: "none",
        isPrivate: false,
        mtu: "",
        status: "active",
      });
    }
    setApnDialogOpen(true);
  }
  const saveApn = useMutation({
    mutationFn: async () => {
      const body = {
        brandId: apnForm.brandId || null,
        apnName: apnForm.apnName.trim(),
        displayName: apnForm.displayName.trim() || null,
        description: apnForm.description.trim() || null,
        pdpType: apnForm.pdpType,
        authType: apnForm.authType,
        isPrivate: apnForm.isPrivate,
        mtu: apnForm.mtu ? Number(apnForm.mtu) : null,
        status: apnForm.status,
      };
      const url = editingApn
        ? `/api/admin/apn-catalog/${editingApn.id}`
        : "/api/admin/apn-catalog";
      const method = editingApn ? "PUT" : "POST";
      const res = await apiRequest(method, url, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: editingApn ? "APN updated" : "APN created" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/apn-catalog"] });
      setApnDialogOpen(false);
    },
    onError: (e: any) => {
      toast({ title: "Save failed", description: e?.message, variant: "destructive" });
    },
  });
  const deleteApn = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/admin/apn-catalog/${id}`);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "APN deleted" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/apn-catalog"] });
    },
  });

  // ----- QoS dialog -----
  const [qosDialogOpen, setQosDialogOpen] = useState(false);
  const [editingQos, setEditingQos] = useState<QosProfile | null>(null);
  const [qosForm, setQosForm] = useState({
    brandId: "",
    name: "",
    description: "",
    fiveQi: 9,
    arp: 8,
    gbrUlKbps: "",
    gbrDlKbps: "",
    mbrUlKbps: "",
    mbrDlKbps: "",
    latencyMs: "",
    packetErrorRate: "",
    status: "active",
  });
  function openQosDialog(q?: QosProfile) {
    if (q) {
      setEditingQos(q);
      setQosForm({
        brandId: q.brandId ?? "",
        name: q.name,
        description: q.description ?? "",
        fiveQi: q.fiveQi,
        arp: q.arp ?? 8,
        gbrUlKbps: q.gbrUlKbps?.toString() ?? "",
        gbrDlKbps: q.gbrDlKbps?.toString() ?? "",
        mbrUlKbps: q.mbrUlKbps?.toString() ?? "",
        mbrDlKbps: q.mbrDlKbps?.toString() ?? "",
        latencyMs: q.latencyMs?.toString() ?? "",
        packetErrorRate: q.packetErrorRate ?? "",
        status: q.status ?? "active",
      });
    } else {
      setEditingQos(null);
      setQosForm({
        brandId: "",
        name: "",
        description: "",
        fiveQi: 9,
        arp: 8,
        gbrUlKbps: "",
        gbrDlKbps: "",
        mbrUlKbps: "",
        mbrDlKbps: "",
        latencyMs: "",
        packetErrorRate: "",
        status: "active",
      });
    }
    setQosDialogOpen(true);
  }
  const saveQos = useMutation({
    mutationFn: async () => {
      const body = {
        brandId: qosForm.brandId || null,
        name: qosForm.name.trim(),
        description: qosForm.description.trim() || null,
        fiveQi: Number(qosForm.fiveQi),
        arp: Number(qosForm.arp),
        gbrUlKbps: qosForm.gbrUlKbps ? Number(qosForm.gbrUlKbps) : null,
        gbrDlKbps: qosForm.gbrDlKbps ? Number(qosForm.gbrDlKbps) : null,
        mbrUlKbps: qosForm.mbrUlKbps ? Number(qosForm.mbrUlKbps) : null,
        mbrDlKbps: qosForm.mbrDlKbps ? Number(qosForm.mbrDlKbps) : null,
        latencyMs: qosForm.latencyMs ? Number(qosForm.latencyMs) : null,
        packetErrorRate: qosForm.packetErrorRate.trim() || null,
        status: qosForm.status,
      };
      const url = editingQos
        ? `/api/admin/qos-profiles/${editingQos.id}`
        : "/api/admin/qos-profiles";
      const method = editingQos ? "PUT" : "POST";
      const res = await apiRequest(method, url, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: editingQos ? "QoS profile updated" : "QoS profile created" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/qos-profiles"] });
      setQosDialogOpen(false);
    },
    onError: (e: any) => {
      toast({ title: "Save failed", description: e?.message, variant: "destructive" });
    },
  });
  const deleteQos = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/admin/qos-profiles/${id}`);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "QoS profile deleted" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/qos-profiles"] });
    },
  });

  // ----- Slice bindings (APN + Group) inline editor -----
  const [bindingsSliceId, setBindingsSliceId] = useState<string | null>(null);
  const [selectedApnId, setSelectedApnId] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [selectedBindingQosId, setSelectedBindingQosId] = useState("");
  const [bindingDefault, setBindingDefault] = useState(false);

  const bindingsSlice = (slicesQ.data ?? []).find((s) => s.id === bindingsSliceId) ?? null;

  const addApnBinding = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/network-slices/${bindingsSliceId}/apn-bindings`, {
        apnId: selectedApnId,
        qosProfileId: selectedBindingQosId || null,
        isDefaultApn: bindingDefault,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/network-slices"] });
      setSelectedApnId("");
      setSelectedBindingQosId("");
      setBindingDefault(false);
    },
    onError: (e: any) =>
      toast({ title: "Bind APN failed", description: e?.message, variant: "destructive" }),
  });
  const removeApnBinding = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/admin/slice-apn-bindings/${id}`);
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/admin/network-slices"] }),
  });

  const addGroupBinding = useMutation({
    mutationFn: async () => {
      const res = await apiRequest(
        "POST",
        `/api/admin/network-slices/${bindingsSliceId}/group-bindings`,
        { groupId: selectedGroupId },
      );
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/network-slices"] });
      setSelectedGroupId("");
    },
    onError: (e: any) =>
      toast({ title: "Bind group failed", description: e?.message, variant: "destructive" }),
  });
  const removeGroupBinding = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/admin/slice-group-bindings/${id}`);
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/admin/network-slices"] }),
  });

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <Link href="/admin">
              <Button variant="ghost" size="sm" className="mb-2">
                <ArrowLeft className="h-4 w-4 mr-1" /> Back to Admin
              </Button>
            </Link>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Network className="h-6 w-6 text-cyan-600" />
              Network Slices &amp; Private APN Configuration
            </h1>
            <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
              Catalog of 3GPP network slices, APN/DNN definitions, and QoS profiles. Plans
              reference these via dropdown; group bindings restrict access. Catalog only —
              no core-network push.
            </p>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="grid w-full grid-cols-3 max-w-2xl">
            <TabsTrigger value="slices" className="flex items-center gap-2">
              <Network className="h-4 w-4" /> Slices
            </TabsTrigger>
            <TabsTrigger value="apns" className="flex items-center gap-2">
              <Wifi className="h-4 w-4" /> APN / DNN Catalog
            </TabsTrigger>
            <TabsTrigger value="qos" className="flex items-center gap-2">
              <Gauge className="h-4 w-4" /> QoS Profiles
            </TabsTrigger>
          </TabsList>

          {/* ===================== SLICES ===================== */}
          <TabsContent value="slices">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Network Slices</CardTitle>
                  <CardDescription>
                    Each slice has an SST/SD identifier, optional SLA targets, and bindings to
                    APNs and groups.
                  </CardDescription>
                </div>
                <Button onClick={() => openSliceDialog()} data-testid="button-new-slice">
                  <Plus className="h-4 w-4 mr-1" /> New Slice
                </Button>
              </CardHeader>
              <CardContent>
                {slicesQ.isLoading ? (
                  <Skeleton className="h-32 w-full" />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>SST/SD</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>SLA Latency</TableHead>
                        <TableHead>Bindings</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(slicesQ.data ?? []).map((s) => (
                        <TableRow key={s.id} data-testid={`row-slice-${s.slug}`}>
                          <TableCell>
                            <div className="font-medium">{s.name}</div>
                            <div className="text-xs text-muted-foreground">{s.slug}</div>
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {s.sst}
                            {s.sd ? ` / 0x${s.sd}` : ""}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{s.category}</Badge>
                          </TableCell>
                          <TableCell className="text-xs">
                            {s.slaLatencyMs ? `${s.slaLatencyMs} ms` : "—"}
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="flex items-center gap-2">
                              <Badge variant="secondary" className="text-xs">
                                <Wifi className="h-3 w-3 mr-1" /> {s.apnBindings.length}
                              </Badge>
                              <Badge variant="secondary" className="text-xs">
                                <UsersIcon className="h-3 w-3 mr-1" /> {s.groupBindings.length}
                              </Badge>
                            </div>
                          </TableCell>
                          <TableCell>{statusBadge(s.status)}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => setBindingsSliceId(s.id)}
                              data-testid={`button-bindings-${s.slug}`}
                              title="Bindings"
                            >
                              <Link2 className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => openSliceDialog(s)}
                              data-testid={`button-edit-slice-${s.slug}`}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => {
                                if (confirm(`Delete slice "${s.name}"?`)) deleteSlice.mutate(s.id);
                              }}
                              data-testid={`button-delete-slice-${s.slug}`}
                            >
                              <Trash2 className="h-4 w-4 text-red-500" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {(slicesQ.data ?? []).length === 0 && (
                        <TableRow>
                          <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                            No slices yet — create one or run the seed.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ===================== APNs ===================== */}
          <TabsContent value="apns">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>APN / DNN Catalog</CardTitle>
                  <CardDescription>
                    Public and private APN/DNN definitions available across the platform or scoped
                    to a single brand.
                  </CardDescription>
                </div>
                <Button onClick={() => openApnDialog()} data-testid="button-new-apn">
                  <Plus className="h-4 w-4 mr-1" /> New APN
                </Button>
              </CardHeader>
              <CardContent>
                {apnsQ.isLoading ? (
                  <Skeleton className="h-32 w-full" />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>APN Name</TableHead>
                        <TableHead>Display</TableHead>
                        <TableHead>PDP Type</TableHead>
                        <TableHead>Private</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(apnsQ.data ?? []).map((a) => (
                        <TableRow key={a.id} data-testid={`row-apn-${a.apnName}`}>
                          <TableCell className="font-mono">{a.apnName}</TableCell>
                          <TableCell>{a.displayName ?? "—"}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{a.pdpType}</Badge>
                          </TableCell>
                          <TableCell>
                            {a.isPrivate ? (
                              <Badge className="bg-amber-100 text-amber-800 border-amber-300">
                                Private
                              </Badge>
                            ) : (
                              <Badge variant="outline">Public</Badge>
                            )}
                          </TableCell>
                          <TableCell>{statusBadge(a.status)}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => openApnDialog(a)}
                              data-testid={`button-edit-apn-${a.apnName}`}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => {
                                if (confirm(`Delete APN "${a.apnName}"?`)) deleteApn.mutate(a.id);
                              }}
                              data-testid={`button-delete-apn-${a.apnName}`}
                            >
                              <Trash2 className="h-4 w-4 text-red-500" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {(apnsQ.data ?? []).length === 0 && (
                        <TableRow>
                          <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                            No APNs yet.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ===================== QoS ===================== */}
          <TabsContent value="qos">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>QoS Profiles</CardTitle>
                  <CardDescription>
                    5QI / ARP / GBR-MBR profiles. Slices reference a default profile; bindings can
                    override per-APN.
                  </CardDescription>
                </div>
                <Button onClick={() => openQosDialog()} data-testid="button-new-qos">
                  <Plus className="h-4 w-4 mr-1" /> New QoS Profile
                </Button>
              </CardHeader>
              <CardContent>
                {qosQ.isLoading ? (
                  <Skeleton className="h-32 w-full" />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>5QI</TableHead>
                        <TableHead>ARP</TableHead>
                        <TableHead>GBR (UL/DL)</TableHead>
                        <TableHead>MBR (UL/DL)</TableHead>
                        <TableHead>Latency</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(qosQ.data ?? []).map((q) => (
                        <TableRow key={q.id} data-testid={`row-qos-${q.id}`}>
                          <TableCell className="font-medium">{q.name}</TableCell>
                          <TableCell>{q.fiveQi}</TableCell>
                          <TableCell>{q.arp ?? "—"}</TableCell>
                          <TableCell className="text-xs">
                            {q.gbrUlKbps ?? "—"} / {q.gbrDlKbps ?? "—"}
                          </TableCell>
                          <TableCell className="text-xs">
                            {q.mbrUlKbps ?? "—"} / {q.mbrDlKbps ?? "—"}
                          </TableCell>
                          <TableCell className="text-xs">
                            {q.latencyMs ? `${q.latencyMs} ms` : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button variant="ghost" size="icon" onClick={() => openQosDialog(q)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => {
                                if (confirm(`Delete QoS profile "${q.name}"?`))
                                  deleteQos.mutate(q.id);
                              }}
                            >
                              <Trash2 className="h-4 w-4 text-red-500" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {(qosQ.data ?? []).length === 0 && (
                        <TableRow>
                          <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                            No QoS profiles yet.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* ===================== Slice Dialog ===================== */}
      <Dialog open={sliceDialogOpen} onOpenChange={setSliceDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingSlice ? "Edit Slice" : "Create Slice"}</DialogTitle>
            <DialogDescription>
              Configure 3GPP S-NSSAI (SST/SD), category, and optional SLA targets.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <Label>Brand (leave empty for catalog-wide)</Label>
              <Select
                value={sliceForm.brandId || "_catalog"}
                onValueChange={(v) =>
                  setSliceForm((f) => ({ ...f, brandId: v === "_catalog" ? "" : v }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_catalog">Catalog-wide (all brands)</SelectItem>
                  {(brandsQ.data ?? []).map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Slug</Label>
              <Input
                value={sliceForm.slug}
                onChange={(e) => setSliceForm((f) => ({ ...f, slug: e.target.value }))}
                placeholder="embb-default"
                data-testid="input-slice-slug"
              />
            </div>
            <div>
              <Label>Name</Label>
              <Input
                value={sliceForm.name}
                onChange={(e) => setSliceForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="eMBB Default"
                data-testid="input-slice-name"
              />
            </div>
            <div className="col-span-2">
              <Label>Description</Label>
              <Textarea
                value={sliceForm.description}
                onChange={(e) => setSliceForm((f) => ({ ...f, description: e.target.value }))}
                rows={2}
              />
            </div>
            <div>
              <Label>Category</Label>
              <Select
                value={sliceForm.category}
                onValueChange={(v) => {
                  const cat = SLICE_CATEGORIES.find((c) => c.value === v);
                  setSliceForm((f) => ({
                    ...f,
                    category: v as any,
                    sst: cat && cat.sst > 0 ? cat.sst : f.sst,
                  }));
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SLICE_CATEGORIES.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>SST (0–255)</Label>
              <Input
                type="number"
                min={0}
                max={255}
                value={sliceForm.sst}
                onChange={(e) => setSliceForm((f) => ({ ...f, sst: Number(e.target.value) }))}
              />
            </div>
            <div>
              <Label>SD (6-char hex, optional)</Label>
              <Input
                value={sliceForm.sd}
                maxLength={6}
                onChange={(e) =>
                  setSliceForm((f) => ({ ...f, sd: e.target.value.toLowerCase() }))
                }
                placeholder="000001"
                className="font-mono"
              />
            </div>
            <div>
              <Label>Default QoS Profile</Label>
              <Select
                value={sliceForm.defaultQosProfileId || "_none"}
                onValueChange={(v) =>
                  setSliceForm((f) => ({
                    ...f,
                    defaultQosProfileId: v === "_none" ? "" : v,
                  }))
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select profile" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">None</SelectItem>
                  {(qosQ.data ?? []).map((q) => (
                    <SelectItem key={q.id} value={q.id}>
                      {q.name} (5QI {q.fiveQi})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>SLA Latency (ms)</Label>
              <Input
                type="number"
                value={sliceForm.slaLatencyMs}
                onChange={(e) =>
                  setSliceForm((f) => ({ ...f, slaLatencyMs: e.target.value }))
                }
              />
            </div>
            <div>
              <Label>SLA Jitter (ms)</Label>
              <Input
                type="number"
                value={sliceForm.slaJitterMs}
                onChange={(e) => setSliceForm((f) => ({ ...f, slaJitterMs: e.target.value }))}
              />
            </div>
            <div>
              <Label>SLA Packet Loss %</Label>
              <Input
                value={sliceForm.slaPacketLossPct}
                onChange={(e) =>
                  setSliceForm((f) => ({ ...f, slaPacketLossPct: e.target.value }))
                }
                placeholder="0.500"
              />
            </div>
            <div>
              <Label>SLA Uptime %</Label>
              <Input
                value={sliceForm.slaUptimePct}
                onChange={(e) => setSliceForm((f) => ({ ...f, slaUptimePct: e.target.value }))}
                placeholder="99.999"
              />
            </div>
            <div>
              <Label>Status</Label>
              <Select
                value={sliceForm.status}
                onValueChange={(v) => setSliceForm((f) => ({ ...f, status: v }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="draft">Draft</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSliceDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => saveSlice.mutate()} disabled={saveSlice.isPending}>
              {saveSlice.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================== APN Dialog ===================== */}
      <Dialog open={apnDialogOpen} onOpenChange={setApnDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingApn ? "Edit APN" : "Create APN"}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <Label>Brand (empty = catalog-wide)</Label>
              <Select
                value={apnForm.brandId || "_catalog"}
                onValueChange={(v) =>
                  setApnForm((f) => ({ ...f, brandId: v === "_catalog" ? "" : v }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_catalog">Catalog-wide</SelectItem>
                  {(brandsQ.data ?? []).map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>APN Name</Label>
              <Input
                value={apnForm.apnName}
                onChange={(e) => setApnForm((f) => ({ ...f, apnName: e.target.value }))}
                placeholder="internet"
                data-testid="input-apn-name"
              />
            </div>
            <div>
              <Label>Display Name</Label>
              <Input
                value={apnForm.displayName}
                onChange={(e) => setApnForm((f) => ({ ...f, displayName: e.target.value }))}
              />
            </div>
            <div>
              <Label>PDP Type</Label>
              <Select
                value={apnForm.pdpType}
                onValueChange={(v) => setApnForm((f) => ({ ...f, pdpType: v }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PDP_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Auth Type</Label>
              <Select
                value={apnForm.authType}
                onValueChange={(v) => setApnForm((f) => ({ ...f, authType: v }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {APN_AUTH_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2">
              <Label>Description</Label>
              <Textarea
                value={apnForm.description}
                onChange={(e) => setApnForm((f) => ({ ...f, description: e.target.value }))}
                rows={2}
              />
            </div>
            <div className="flex items-center gap-3">
              <Switch
                checked={apnForm.isPrivate}
                onCheckedChange={(v) => setApnForm((f) => ({ ...f, isPrivate: v }))}
              />
              <Label>Private APN</Label>
            </div>
            <div>
              <Label>MTU (optional)</Label>
              <Input
                type="number"
                value={apnForm.mtu}
                onChange={(e) => setApnForm((f) => ({ ...f, mtu: e.target.value }))}
                placeholder="1500"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setApnDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => saveApn.mutate()} disabled={saveApn.isPending}>
              {saveApn.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================== QoS Dialog ===================== */}
      <Dialog open={qosDialogOpen} onOpenChange={setQosDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingQos ? "Edit QoS Profile" : "Create QoS Profile"}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <Label>Brand (empty = catalog-wide)</Label>
              <Select
                value={qosForm.brandId || "_catalog"}
                onValueChange={(v) =>
                  setQosForm((f) => ({ ...f, brandId: v === "_catalog" ? "" : v }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_catalog">Catalog-wide</SelectItem>
                  {(brandsQ.data ?? []).map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2">
              <Label>Name</Label>
              <Input
                value={qosForm.name}
                onChange={(e) => setQosForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <Label>5QI</Label>
              <Select
                value={qosForm.fiveQi.toString()}
                onValueChange={(v) => setQosForm((f) => ({ ...f, fiveQi: Number(v) }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIVE_QI_VALUES.map((q) => (
                    <SelectItem key={q.value} value={q.value.toString()}>
                      {q.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>ARP (1-15)</Label>
              <Input
                type="number"
                min={1}
                max={15}
                value={qosForm.arp}
                onChange={(e) => setQosForm((f) => ({ ...f, arp: Number(e.target.value) }))}
              />
            </div>
            <div>
              <Label>GBR Uplink (kbps)</Label>
              <Input
                type="number"
                value={qosForm.gbrUlKbps}
                onChange={(e) => setQosForm((f) => ({ ...f, gbrUlKbps: e.target.value }))}
              />
            </div>
            <div>
              <Label>GBR Downlink (kbps)</Label>
              <Input
                type="number"
                value={qosForm.gbrDlKbps}
                onChange={(e) => setQosForm((f) => ({ ...f, gbrDlKbps: e.target.value }))}
              />
            </div>
            <div>
              <Label>MBR Uplink (kbps)</Label>
              <Input
                type="number"
                value={qosForm.mbrUlKbps}
                onChange={(e) => setQosForm((f) => ({ ...f, mbrUlKbps: e.target.value }))}
              />
            </div>
            <div>
              <Label>MBR Downlink (kbps)</Label>
              <Input
                type="number"
                value={qosForm.mbrDlKbps}
                onChange={(e) => setQosForm((f) => ({ ...f, mbrDlKbps: e.target.value }))}
              />
            </div>
            <div>
              <Label>Latency (ms)</Label>
              <Input
                type="number"
                value={qosForm.latencyMs}
                onChange={(e) => setQosForm((f) => ({ ...f, latencyMs: e.target.value }))}
              />
            </div>
            <div>
              <Label>Packet Error Rate</Label>
              <Input
                value={qosForm.packetErrorRate}
                onChange={(e) => setQosForm((f) => ({ ...f, packetErrorRate: e.target.value }))}
                placeholder="10^-6"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setQosDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => saveQos.mutate()} disabled={saveQos.isPending}>
              {saveQos.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================== Bindings Dialog ===================== */}
      <Dialog
        open={!!bindingsSliceId}
        onOpenChange={(o) => !o && setBindingsSliceId(null)}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Slice Bindings — {bindingsSlice?.name}</DialogTitle>
            <DialogDescription>
              Bind APNs and groups to this slice. Group bindings restrict which subscribers can be
              placed on plans that reference this slice.
            </DialogDescription>
          </DialogHeader>
          {bindingsSlice && (
            <div className="space-y-6">
              <section>
                <h3 className="text-sm font-semibold mb-2 flex items-center gap-2">
                  <Wifi className="h-4 w-4" /> APN Bindings
                </h3>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>APN</TableHead>
                      <TableHead>QoS Override</TableHead>
                      <TableHead>Default</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {bindingsSlice.apnBindings.map((b) => {
                      const apn = (apnsQ.data ?? []).find((a) => a.id === b.apnId);
                      const qos = (qosQ.data ?? []).find((q) => q.id === b.qosProfileId);
                      return (
                        <TableRow key={b.id}>
                          <TableCell className="font-mono text-xs">{apn?.apnName ?? b.apnId}</TableCell>
                          <TableCell className="text-xs">
                            {qos ? `${qos.name} (5QI ${qos.fiveQi})` : "—"}
                          </TableCell>
                          <TableCell>
                            {b.isDefaultApn ? (
                              <Badge className="bg-blue-100 text-blue-800">Default</Badge>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => removeApnBinding.mutate(b.id)}
                            >
                              <Trash2 className="h-4 w-4 text-red-500" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <div className="grid grid-cols-4 gap-2 mt-2">
                  <Select value={selectedApnId} onValueChange={setSelectedApnId}>
                    <SelectTrigger>
                      <SelectValue placeholder="Pick APN" />
                    </SelectTrigger>
                    <SelectContent>
                      {(apnsQ.data ?? []).map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.apnName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={selectedBindingQosId} onValueChange={setSelectedBindingQosId}>
                    <SelectTrigger>
                      <SelectValue placeholder="QoS override (opt)" />
                    </SelectTrigger>
                    <SelectContent>
                      {(qosQ.data ?? []).map((q) => (
                        <SelectItem key={q.id} value={q.id}>
                          {q.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="flex items-center gap-2">
                    <Switch checked={bindingDefault} onCheckedChange={setBindingDefault} />
                    <Label className="text-xs">Default</Label>
                  </div>
                  <Button
                    onClick={() => addApnBinding.mutate()}
                    disabled={!selectedApnId || addApnBinding.isPending}
                  >
                    <Plus className="h-4 w-4 mr-1" /> Bind
                  </Button>
                </div>
              </section>

              <section>
                <h3 className="text-sm font-semibold mb-2 flex items-center gap-2">
                  <UsersIcon className="h-4 w-4" /> Group Bindings (access control)
                </h3>
                <p className="text-xs text-muted-foreground mb-2">
                  When at least one group is bound, only members of those groups may subscribe to
                  plans referencing this slice. Empty list = open to all groups.
                </p>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Group</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {bindingsSlice.groupBindings.map((b) => {
                      const g = (groupsQ.data ?? []).find((x) => x.id === b.groupId);
                      return (
                        <TableRow key={b.id}>
                          <TableCell>{g?.name ?? b.groupId}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => removeGroupBinding.mutate(b.id)}
                            >
                              <Trash2 className="h-4 w-4 text-red-500" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <Select value={selectedGroupId} onValueChange={setSelectedGroupId}>
                    <SelectTrigger>
                      <SelectValue placeholder="Pick group" />
                    </SelectTrigger>
                    <SelectContent>
                      {(groupsQ.data ?? []).map((g) => (
                        <SelectItem key={g.id} value={g.id}>
                          {g.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    onClick={() => addGroupBinding.mutate()}
                    disabled={!selectedGroupId || addGroupBinding.isPending}
                  >
                    <Plus className="h-4 w-4 mr-1" /> Bind Group
                  </Button>
                </div>
              </section>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
