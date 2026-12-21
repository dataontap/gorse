import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  Globe, MapPin, Wifi, Signal, Phone, MessageSquare, Clock,
  ArrowUpRight, ArrowDownLeft, PhoneCall, PhoneIncoming, PhoneOutgoing,
  Radio, Database, Server, Activity, TicketPlus, ChevronRight,
  Smartphone, Router, Layers, Send, MessageCircle, AlertTriangle,
  Lightbulb, ExternalLink, Search,
  type LucideIcon
} from "lucide-react";
import { Link, useLocation } from "wouter";

interface SubscriberNetworkInfo {
  subscriberId: string;
  lastConnected: string;
  connectionStatus: "online" | "offline" | "roaming";
  currentNetwork: string;
  networkType: string;
  location: {
    country: string;
    countryCode: string;
    city: string;
    region: string;
    lat: number;
    lng: number;
    mcc: string;
    mnc: string;
  };
  homeNetwork: {
    operator: string;
    country: string;
    mcc: string;
    mnc: string;
  };
  roaming: boolean;
  signalStrength: number;
  cellId: string;
  lac: string;
  rac: string;
}

interface ConnectivityEvent {
  id: string;
  timestamp: string;
  eventType: "registration" | "attach" | "detach" | "handover" | "tau" | "paging" | "service_request" | "deregistration";
  description: string;
  networkType: string;
  cellId: string;
  location?: string;
  details?: string;
}

interface DataSession {
  id: string;
  startTime: string;
  endTime?: string;
  status: "active" | "closed";
  pgwAddress: string;
  sgwAddress: string;
  apn: string;
  ipv4Address: string;
  ipv6Address?: string;
  dataUsedMB: number;
  uplinkMB: number;
  downlinkMB: number;
  qci: number;
  bearerType: string;
  ratType: string;
}

interface CallEvent {
  id: string;
  timestamp: string;
  direction: "outgoing" | "incoming" | "missed";
  dialedNumber: string;
  otherParty: string;
  destinationCountry: string;
  destinationCountryCode: string;
  durationSeconds: number;
  accessType: "WiFi" | "4G" | "5G" | "VoLTE" | "3G";
  status: "completed" | "missed" | "failed" | "rejected" | "busy";
  callType: "voice" | "video";
  codec?: string;
}

interface MessageEvent {
  id: string;
  timestamp: string;
  direction: "sent" | "received";
  otherParty: string;
  destinationCountry: string;
  destinationCountryCode: string;
  messageType: "SMS" | "MMS" | "RCS";
  accessType: "WiFi" | "4G" | "5G" | "3G";
  status: "delivered" | "pending" | "failed" | "read";
  sizeBytesOrChars?: number;
}

interface SubscriberNetworkPanelProps {
  subscriberId: string;
  subscriberName: string;
}

function getCountryFlag(code: string): string {
  if (!code || code.length !== 2) return "🌍";
  const base = 0x1F1E6;
  return String.fromCodePoint(
    base + code.toUpperCase().charCodeAt(0) - 65,
    base + code.toUpperCase().charCodeAt(1) - 65
  );
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function ConnectionStatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    online: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
    offline: "bg-gray-100 text-gray-800 dark:bg-gray-950 dark:text-gray-300",
    roaming: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
  };
  return (
    <Badge className={`${colors[status] || ""} text-xs gap-1`}>
      <div className={`w-1.5 h-1.5 rounded-full ${status === "online" ? "bg-green-500 animate-pulse" : status === "roaming" ? "bg-blue-500 animate-pulse" : "bg-gray-400"}`} />
      {status}
    </Badge>
  );
}

function AccessTypeBadge({ type }: { type: string }) {
  const colors: Record<string, string> = {
    WiFi: "bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300",
    "4G": "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
    "5G": "bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300",
    VoLTE: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300",
    "3G": "bg-yellow-100 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-300",
  };
  const icons: Record<string, LucideIcon> = {
    WiFi: Wifi,
    "4G": Signal,
    "5G": Signal,
    VoLTE: Radio,
    "3G": Signal,
  };
  const Icon = icons[type] || Signal;
  return (
    <Badge className={`${colors[type] || "bg-gray-100 text-gray-800"} text-[10px] gap-1`}>
      <Icon className="h-3 w-3" />
      {type}
    </Badge>
  );
}

function DirectionBadge({ direction }: { direction: string }) {
  if (direction === "outgoing" || direction === "sent") {
    return (
      <Badge variant="outline" className="text-[10px] gap-1 text-orange-700 border-orange-300 bg-orange-50 dark:bg-orange-950/30 dark:text-orange-300">
        <ArrowUpRight className="h-3 w-3" />
        {direction === "outgoing" ? "Outgoing" : "Sent"}
      </Badge>
    );
  }
  if (direction === "incoming" || direction === "received") {
    return (
      <Badge variant="outline" className="text-[10px] gap-1 text-green-700 border-green-300 bg-green-50 dark:bg-green-950/30 dark:text-green-300">
        <ArrowDownLeft className="h-3 w-3" />
        {direction === "incoming" ? "Incoming" : "Received"}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px] gap-1 text-red-700 border-red-300 bg-red-50 dark:bg-red-950/30 dark:text-red-300">
      <PhoneCall className="h-3 w-3" />
      Missed
    </Badge>
  );
}

function LocationMapVisualization({ location }: { location: SubscriberNetworkInfo["location"] }) {
  return (
    <div className="relative w-full h-48 bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-950/20 dark:to-cyan-950/20 rounded-xl border overflow-hidden">
      <div className="absolute inset-0 opacity-10">
        <svg viewBox="0 0 800 400" className="w-full h-full">
          <path d="M100,200 Q200,100 300,180 T500,150 T700,200" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.3"/>
          <path d="M50,250 Q150,180 250,220 T450,200 T650,250" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.3"/>
          <path d="M150,300 Q250,220 350,280 T550,260 T750,300" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.3"/>
          {[100,200,300,400,500,600,700].map(x => (
            <line key={`v${x}`} x1={x} y1="0" x2={x} y2="400" stroke="currentColor" strokeWidth="0.5" opacity="0.1"/>
          ))}
          {[100,200,300].map(y => (
            <line key={`h${y}`} x1="0" y1={y} x2="800" y2={y} stroke="currentColor" strokeWidth="0.5" opacity="0.1"/>
          ))}
        </svg>
      </div>
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="text-center">
          <div className="relative inline-block">
            <div className="w-4 h-4 bg-red-500 rounded-full animate-ping absolute inset-0 opacity-30" />
            <div className="w-4 h-4 bg-red-500 rounded-full relative z-10 border-2 border-white shadow-lg" />
          </div>
          <div className="mt-3 bg-white/90 dark:bg-gray-900/90 backdrop-blur-sm rounded-lg px-4 py-2 shadow-lg border">
            <div className="text-sm font-semibold flex items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 text-red-500" />
              {location.city}, {location.region}
            </div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {getCountryFlag(location.countryCode)} {location.country} · MCC: {location.mcc} / MNC: {location.mnc}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              {location.lat.toFixed(4)}°N, {location.lng.toFixed(4)}°W
            </div>
          </div>
        </div>
      </div>
      <div className="absolute top-3 right-3 bg-white/80 dark:bg-gray-900/80 rounded-md px-2 py-1 text-[10px] text-muted-foreground border">
        {getCountryFlag(location.countryCode)} {location.countryCode}
      </div>
    </div>
  );
}

function ConnectivityTimeline({ events }: { events: ConnectivityEvent[] }) {
  const eventIcons: Record<string, LucideIcon> = {
    registration: Radio,
    attach: Signal,
    detach: AlertTriangle,
    handover: ArrowUpRight,
    tau: Layers,
    paging: Phone,
    service_request: Activity,
    deregistration: AlertTriangle,
  };
  const eventColors: Record<string, string> = {
    registration: "bg-green-500",
    attach: "bg-blue-500",
    detach: "bg-red-500",
    handover: "bg-purple-500",
    tau: "bg-cyan-500",
    paging: "bg-yellow-500",
    service_request: "bg-indigo-500",
    deregistration: "bg-red-600",
  };

  return (
    <div className="space-y-0 relative">
      <div className="absolute left-[15px] top-2 bottom-2 w-px bg-border" />
      {events.map((event, i) => {
        const Icon = eventIcons[event.eventType] || Activity;
        return (
          <div key={event.id} className="flex gap-3 py-2 relative">
            <div className={`w-8 h-8 rounded-full ${eventColors[event.eventType] || "bg-gray-500"} flex items-center justify-center shrink-0 z-10 shadow-sm`}>
              <Icon className="h-3.5 w-3.5 text-white" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium">{event.description}</span>
                <Badge variant="outline" className="text-[10px]">{event.networkType}</Badge>
              </div>
              <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground flex-wrap">
                <span className="flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {new Date(event.timestamp).toLocaleString()}
                </span>
                <span>Cell: {event.cellId}</span>
                {event.location && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{event.location}</span>}
              </div>
              {event.details && <div className="text-xs text-muted-foreground mt-1 bg-muted/50 rounded px-2 py-1">{event.details}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DataSessionsPanel({ sessions }: { sessions: DataSession[] }) {
  return (
    <div className="space-y-3">
      {sessions.map((session) => (
        <div key={session.id} className={`border rounded-lg p-4 ${session.status === "active" ? "border-green-200 bg-green-50/30 dark:bg-green-950/10" : "border-border"}`}>
          <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-blue-500" />
              <span className="font-medium text-sm">APN: {session.apn}</span>
              <Badge variant={session.status === "active" ? "default" : "secondary"} className="text-[10px]">
                {session.status === "active" && <div className="w-1.5 h-1.5 rounded-full bg-white animate-pulse mr-1" />}
                {session.status}
              </Badge>
            </div>
            <Badge variant="outline" className="text-[10px]">{session.ratType}</Badge>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <span className="text-muted-foreground block">P-GW</span>
              <span className="font-mono">{session.pgwAddress}</span>
            </div>
            <div>
              <span className="text-muted-foreground block">S-GW</span>
              <span className="font-mono">{session.sgwAddress}</span>
            </div>
            <div>
              <span className="text-muted-foreground block">IPv4</span>
              <span className="font-mono">{session.ipv4Address}</span>
            </div>
            <div>
              <span className="text-muted-foreground block">Bearer / QCI</span>
              <span>{session.bearerType} / QCI-{session.qci}</span>
            </div>
          </div>

          <div className="mt-3 pt-3 border-t flex items-center gap-4 text-xs flex-wrap">
            <div className="flex items-center gap-1.5">
              <Database className="h-3.5 w-3.5 text-blue-500" />
              <span className="font-semibold">{session.dataUsedMB.toFixed(1)} MB</span>
              <span className="text-muted-foreground">total</span>
            </div>
            <div className="flex items-center gap-1">
              <ArrowUpRight className="h-3 w-3 text-orange-500" />
              <span>{session.uplinkMB.toFixed(1)} MB ↑</span>
            </div>
            <div className="flex items-center gap-1">
              <ArrowDownLeft className="h-3 w-3 text-green-500" />
              <span>{session.downlinkMB.toFixed(1)} MB ↓</span>
            </div>
            <div className="text-muted-foreground ml-auto">
              {new Date(session.startTime).toLocaleString()}
              {session.endTime ? ` → ${new Date(session.endTime).toLocaleString()}` : " → Active"}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function CallEventsPanel({ calls }: { calls: CallEvent[] }) {
  return (
    <div className="space-y-2">
      {calls.map((call) => (
        <div key={call.id} className="flex items-center gap-3 p-3 border rounded-lg hover:bg-muted/30 transition-colors">
          <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
            call.direction === "outgoing" ? "bg-orange-100 dark:bg-orange-950" :
            call.direction === "incoming" ? "bg-green-100 dark:bg-green-950" :
            "bg-red-100 dark:bg-red-950"
          }`}>
            {call.direction === "outgoing" ? <PhoneOutgoing className="h-4 w-4 text-orange-600" /> :
             call.direction === "incoming" ? <PhoneIncoming className="h-4 w-4 text-green-600" /> :
             <PhoneCall className="h-4 w-4 text-red-600" />}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-sm font-medium">{call.dialedNumber}</span>
              <DirectionBadge direction={call.direction} />
              <AccessTypeBadge type={call.accessType} />
              {call.status !== "completed" && (
                <Badge variant="outline" className={`text-[10px] ${
                  call.status === "failed" || call.status === "rejected" ? "text-red-600 border-red-300" :
                  call.status === "busy" ? "text-yellow-600 border-yellow-300" : ""
                }`}>{call.status}</Badge>
              )}
            </div>
            <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
              <span className="flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {new Date(call.timestamp).toLocaleString()}
              </span>
              <span className="flex items-center gap-1">
                {getCountryFlag(call.destinationCountryCode)} {call.destinationCountry}
              </span>
              {call.durationSeconds > 0 && (
                <span>{formatDuration(call.durationSeconds)}</span>
              )}
              {call.callType === "video" && (
                <Badge variant="outline" className="text-[10px]">Video</Badge>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function MessageEventsPanel({ messages }: { messages: MessageEvent[] }) {
  return (
    <div className="space-y-2">
      {messages.map((msg) => (
        <div key={msg.id} className="flex items-center gap-3 p-3 border rounded-lg hover:bg-muted/30 transition-colors">
          <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
            msg.direction === "sent" ? "bg-orange-100 dark:bg-orange-950" : "bg-green-100 dark:bg-green-950"
          }`}>
            {msg.direction === "sent" ? <Send className="h-4 w-4 text-orange-600" /> : <MessageCircle className="h-4 w-4 text-green-600" />}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-sm font-medium">{msg.otherParty}</span>
              <DirectionBadge direction={msg.direction} />
              <AccessTypeBadge type={msg.accessType} />
              <Badge variant="outline" className="text-[10px]">{msg.messageType}</Badge>
              {msg.status === "failed" && (
                <Badge variant="outline" className="text-[10px] text-red-600 border-red-300">Failed</Badge>
              )}
              {msg.status === "pending" && (
                <Badge variant="outline" className="text-[10px] text-yellow-600 border-yellow-300">Pending</Badge>
              )}
            </div>
            <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
              <span className="flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {new Date(msg.timestamp).toLocaleString()}
              </span>
              <span className="flex items-center gap-1">
                {getCountryFlag(msg.destinationCountryCode)} {msg.destinationCountry}
              </span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function SubscriberNetworkPanel({ subscriberId, subscriberName }: SubscriberNetworkPanelProps) {
  const [activeTab, setActiveTab] = useState("overview");
  const [showTicketDialog, setShowTicketDialog] = useState(false);
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketDescription, setTicketDescription] = useState("");
  const [ticketPriority, setTicketPriority] = useState("medium");
  const [ticketCategory, setTicketCategory] = useState("network");
  const { toast } = useToast();

  const { data: networkInfo, isLoading: networkLoading } = useQuery<SubscriberNetworkInfo>({
    queryKey: ["/api/wnoc/subscriber", subscriberId, "network-info"],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/subscriber/${subscriberId}/network-info`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
  });

  const { data: connectivityEvents = [], isLoading: eventsLoading } = useQuery<ConnectivityEvent[]>({
    queryKey: ["/api/wnoc/subscriber", subscriberId, "connectivity-events"],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/subscriber/${subscriberId}/connectivity-events`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
  });

  const { data: dataSessions = [], isLoading: sessionsLoading } = useQuery<DataSession[]>({
    queryKey: ["/api/wnoc/subscriber", subscriberId, "data-sessions"],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/subscriber/${subscriberId}/data-sessions`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
  });

  const { data: callEvents = [], isLoading: callsLoading } = useQuery<CallEvent[]>({
    queryKey: ["/api/wnoc/subscriber", subscriberId, "call-events"],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/subscriber/${subscriberId}/call-events`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
  });

  const { data: messageEvents = [], isLoading: messagesLoading } = useQuery<MessageEvent[]>({
    queryKey: ["/api/wnoc/subscriber", subscriberId, "message-events"],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/subscriber/${subscriberId}/message-events`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
  });

  const createTicketMutation = useMutation({
    mutationFn: async (data: { subject: string; description: string; priority: string; category: string }) => {
      const res = await apiRequest("POST", `/api/wnoc/subscriber/${subscriberId}/create-ticket`, data);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Ticket Created", description: "Support ticket has been created successfully." });
      setShowTicketDialog(false);
      setTicketSubject("");
      setTicketDescription("");
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to create ticket.", variant: "destructive" });
    },
  });

  if (networkLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe className="h-5 w-5 text-primary" />
            Network Investigation — {subscriberName}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Skeleton className="h-48 w-full" />
          <div className="grid grid-cols-2 gap-4">
            {[1,2,3,4].map(i => <Skeleton key={i} className="h-20" />)}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Globe className="h-5 w-5 text-primary" />
                Network Investigation
              </CardTitle>
              <CardDescription>Subscriber network activity, sessions, and communication events for {subscriberName}</CardDescription>
            </div>
            <div className="flex gap-2 flex-wrap">
              <StartInvestigationButton
                subscriberId={subscriberId}
                subscriberName={subscriberName}
                networkInfo={networkInfo}
                connectivityEvents={connectivityEvents}
                dataSessions={dataSessions}
                callEvents={callEvents}
                messageEvents={messageEvents}
              />
              <Button onClick={() => {
                setTicketSubject(`Network Investigation — ${subscriberName}`);
                setTicketDescription(`Subscriber ID: ${subscriberId}\nInvestigation initiated from WNOC dashboard.\n\nFindings:\n`);
                setShowTicketDialog(true);
              }} variant="outline" size="sm" className="gap-1.5">
                <TicketPlus className="h-4 w-4" />
                Create Ticket
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="w-full justify-start flex-wrap h-auto gap-1 bg-muted/50 p-1">
              <TabsTrigger value="overview" className="text-xs gap-1"><Globe className="h-3.5 w-3.5" />Overview</TabsTrigger>
              <TabsTrigger value="timeline" className="text-xs gap-1"><Activity className="h-3.5 w-3.5" />Timeline</TabsTrigger>
              <TabsTrigger value="data" className="text-xs gap-1"><Database className="h-3.5 w-3.5" />Data Sessions</TabsTrigger>
              <TabsTrigger value="calls" className="text-xs gap-1"><Phone className="h-3.5 w-3.5" />Calls ({callEvents.length})</TabsTrigger>
              <TabsTrigger value="messages" className="text-xs gap-1"><MessageSquare className="h-3.5 w-3.5" />Messages ({messageEvents.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="mt-4 space-y-4">
              {networkInfo && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="border rounded-lg p-3">
                      <div className="text-xs text-muted-foreground mb-1">Connection Status</div>
                      <ConnectionStatusBadge status={networkInfo.connectionStatus} />
                    </div>
                    <div className="border rounded-lg p-3">
                      <div className="text-xs text-muted-foreground mb-1">Last Connected</div>
                      <div className="text-sm font-medium">{timeAgo(networkInfo.lastConnected)}</div>
                      <div className="text-[10px] text-muted-foreground">{new Date(networkInfo.lastConnected).toLocaleString()}</div>
                    </div>
                    <div className="border rounded-lg p-3">
                      <div className="text-xs text-muted-foreground mb-1">Network</div>
                      <div className="text-sm font-medium">{networkInfo.currentNetwork}</div>
                      <div className="text-[10px] text-muted-foreground">{networkInfo.networkType}</div>
                    </div>
                    <div className="border rounded-lg p-3">
                      <div className="text-xs text-muted-foreground mb-1">Signal Strength</div>
                      <div className="flex items-center gap-2">
                        <div className="text-sm font-medium">{networkInfo.signalStrength} dBm</div>
                        <div className="flex gap-0.5">
                          {[1,2,3,4,5].map(bar => (
                            <div key={bar} className={`w-1.5 rounded-sm ${
                              bar <= Math.ceil((networkInfo.signalStrength + 120) / 20)
                                ? "bg-green-500" : "bg-gray-200 dark:bg-gray-700"
                            }`} style={{ height: `${bar * 4 + 4}px` }} />
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <LocationMapVisualization location={networkInfo.location} />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="border rounded-lg p-4">
                      <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
                        <MapPin className="h-4 w-4 text-red-500" />
                        Current Location
                      </h4>
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between"><span className="text-muted-foreground">Country</span><span>{getCountryFlag(networkInfo.location.countryCode)} {networkInfo.location.country}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">City</span><span>{networkInfo.location.city}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Region</span><span>{networkInfo.location.region}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Cell ID</span><span className="font-mono text-xs">{networkInfo.cellId}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">LAC / RAC</span><span className="font-mono text-xs">{networkInfo.lac} / {networkInfo.rac}</span></div>
                      </div>
                    </div>

                    <div className="border rounded-lg p-4">
                      <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
                        <Radio className="h-4 w-4 text-blue-500" />
                        Home Network
                      </h4>
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between"><span className="text-muted-foreground">Operator</span><span>{networkInfo.homeNetwork.operator}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Country</span><span>{networkInfo.homeNetwork.country}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">MCC / MNC</span><span className="font-mono text-xs">{networkInfo.homeNetwork.mcc} / {networkInfo.homeNetwork.mnc}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Roaming</span>
                          <Badge variant={networkInfo.roaming ? "default" : "secondary"} className="text-[10px]">
                            {networkInfo.roaming ? "Yes — Roaming" : "No — Home"}
                          </Badge>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </TabsContent>

            <TabsContent value="timeline" className="mt-4">
              <Card className="border-dashed">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Activity className="h-4 w-4 text-primary" />
                    Connectivity Events
                  </CardTitle>
                  <CardDescription className="text-xs">Network registration, attach, handover, and signaling events</CardDescription>
                </CardHeader>
                <CardContent>
                  {eventsLoading ? (
                    <div className="space-y-3">{[1,2,3,4].map(i => <Skeleton key={i} className="h-16" />)}</div>
                  ) : connectivityEvents.length > 0 ? (
                    <ConnectivityTimeline events={connectivityEvents} />
                  ) : (
                    <div className="py-8 text-center text-sm text-muted-foreground">No connectivity events recorded</div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="data" className="mt-4">
              <Card className="border-dashed">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Server className="h-4 w-4 text-blue-500" />
                    Packet Data Gateway Sessions
                  </CardTitle>
                  <CardDescription className="text-xs">PGW/SGW sessions, APN configurations, and data usage</CardDescription>
                </CardHeader>
                <CardContent>
                  {sessionsLoading ? (
                    <div className="space-y-3">{[1,2].map(i => <Skeleton key={i} className="h-32" />)}</div>
                  ) : dataSessions.length > 0 ? (
                    <DataSessionsPanel sessions={dataSessions} />
                  ) : (
                    <div className="py-8 text-center text-sm text-muted-foreground">No active data sessions</div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="calls" className="mt-4">
              <Card className="border-dashed">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Phone className="h-4 w-4 text-green-500" />
                    Voice Call Events
                  </CardTitle>
                  <CardDescription className="text-xs">Dialed numbers, direction, destination country, and access type (WiFi/4G)</CardDescription>
                </CardHeader>
                <CardContent>
                  {callsLoading ? (
                    <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-16" />)}</div>
                  ) : callEvents.length > 0 ? (
                    <CallEventsPanel calls={callEvents} />
                  ) : (
                    <div className="py-8 text-center text-sm text-muted-foreground">No call events recorded</div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="messages" className="mt-4">
              <Card className="border-dashed">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-purple-500" />
                    Messaging Events
                  </CardTitle>
                  <CardDescription className="text-xs">SMS, MMS, and RCS messages with direction, destination, and delivery status</CardDescription>
                </CardHeader>
                <CardContent>
                  {messagesLoading ? (
                    <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-16" />)}</div>
                  ) : messageEvents.length > 0 ? (
                    <MessageEventsPanel messages={messageEvents} />
                  ) : (
                    <div className="py-8 text-center text-sm text-muted-foreground">No messaging events recorded</div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      <RelatedRetrospectivesSection
        subscriberId={subscriberId}
        networkInfo={networkInfo}
        connectivityEvents={connectivityEvents}
      />

      <Dialog open={showTicketDialog} onOpenChange={setShowTicketDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TicketPlus className="h-5 w-5 text-primary" />
              Create Investigation Ticket
            </DialogTitle>
            <DialogDescription>
              Create a support or engineering ticket for subscriber {subscriberName}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Subject</Label>
              <Input value={ticketSubject} onChange={e => setTicketSubject(e.target.value)} placeholder="Ticket subject" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Priority</Label>
                <Select value={ticketPriority} onValueChange={setTicketPriority}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="critical">Critical</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Category</Label>
                <Select value={ticketCategory} onValueChange={setTicketCategory}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="network">Network Issue</SelectItem>
                    <SelectItem value="connectivity">Connectivity</SelectItem>
                    <SelectItem value="data">Data Session</SelectItem>
                    <SelectItem value="voice">Voice Quality</SelectItem>
                    <SelectItem value="billing">Billing</SelectItem>
                    <SelectItem value="device">Device</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={ticketDescription} onChange={e => setTicketDescription(e.target.value)} placeholder="Describe the issue..." rows={5} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowTicketDialog(false)}>Cancel</Button>
            <Button onClick={() => createTicketMutation.mutate({ subject: ticketSubject, description: ticketDescription, priority: ticketPriority, category: ticketCategory })} disabled={!ticketSubject.trim() || createTicketMutation.isPending}>
              {createTicketMutation.isPending ? "Creating..." : "Create Ticket"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function StartInvestigationButton({
  subscriberId,
  subscriberName,
  networkInfo,
  connectivityEvents,
  dataSessions,
  callEvents,
  messageEvents,
}: {
  subscriberId: string;
  subscriberName: string;
  networkInfo?: SubscriberNetworkInfo;
  connectivityEvents?: unknown[];
  dataSessions?: unknown[];
  callEvents?: unknown[];
  messageEvents?: unknown[];
}) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const mutation = useMutation({
    mutationFn: async () => {
      const tags: string[] = [];
      if (networkInfo?.connectionStatus) tags.push(networkInfo.connectionStatus);
      if (networkInfo?.networkType) tags.push(networkInfo.networkType.toLowerCase());
      if (networkInfo?.roaming) tags.push("roaming");
      // Freeze the exact view the operator is looking at right now.
      const initialSnapshot = {
        subscriberId,
        capturedAt: new Date().toISOString(),
        user: null,
        networkInfo: networkInfo ?? null,
        connectivityEvents: connectivityEvents ?? [],
        dataSessions: dataSessions ?? [],
        callEvents: callEvents ?? [],
        messageEvents: messageEvents ?? [],
        alerts: { count: 0, items: [] },
      };
      const body = {
        title: `Network investigation — ${subscriberName}`,
        severity: "medium",
        subscriberId,
        subscriberLabel: subscriberName,
        summary: `Investigation started from WNOC subscriber panel for ${subscriberName}.`,
        actualBehavior: networkInfo
          ? `Connection ${networkInfo.connectionStatus} on ${networkInfo.currentNetwork} (${networkInfo.networkType}) in ${networkInfo.location?.city}, ${networkInfo.location?.country}`
          : undefined,
        environment: networkInfo
          ? `Network: ${networkInfo.currentNetwork} (${networkInfo.networkType})\nLocation: ${networkInfo.location?.city}, ${networkInfo.location?.country}\nRoaming: ${networkInfo.roaming ? "yes" : "no"}\nSignal: ${networkInfo.signalStrength} dBm\nCell: ${networkInfo.cellId}`
          : undefined,
        tags,
        initialSnapshot,
      };
      const res = await apiRequest("POST", "/api/investigations", body);
      return res.json();
    },
    onSuccess: (created: { id: string }) => {
      toast({ title: "Investigation started" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations"] });
      navigate(`/admin/investigations/${created.id}`);
    },
    onError: (err: any) =>
      toast({ title: "Failed to start investigation", description: err?.message, variant: "destructive" }),
  });
  return (
    <Button
      onClick={() => mutation.mutate()}
      disabled={mutation.isPending}
      variant="default"
      size="sm"
      className="gap-1.5"
      data-testid="button-start-investigation"
    >
      <Search className="h-4 w-4" />
      {mutation.isPending ? "Starting..." : "Start investigation"}
    </Button>
  );
}

interface RelatedRetro {
  id: string;
  sourceType: string;
  sourceLabel: string | null;
  title: string;
  eureka: string | null;
  rootCause: string | null;
  tags: string[] | null;
  createdAt: string;
}

function RelatedRetrospectivesSection({
  subscriberId,
  networkInfo,
  connectivityEvents,
}: {
  subscriberId: string;
  networkInfo?: SubscriberNetworkInfo;
  connectivityEvents?: ConnectivityEvent[];
}) {
  const { tags, keywords, queryString } = useMemo(() => {
    const tagSet = new Set<string>();
    const kwSet = new Set<string>();
    if (networkInfo) {
      if (networkInfo.connectionStatus) tagSet.add(networkInfo.connectionStatus);
      if (networkInfo.networkType) tagSet.add(networkInfo.networkType.toLowerCase());
      if (networkInfo.roaming) tagSet.add("roaming");
      if (networkInfo.location?.countryCode) tagSet.add(networkInfo.location.countryCode.toLowerCase());
      if (networkInfo.currentNetwork) kwSet.add(networkInfo.currentNetwork);
      if (networkInfo.homeNetwork?.operator) kwSet.add(networkInfo.homeNetwork.operator);
      if (networkInfo.location?.country) kwSet.add(networkInfo.location.country);
    }
    if (Array.isArray(connectivityEvents)) {
      for (const ev of connectivityEvents.slice(0, 12)) {
        if (ev.eventType) tagSet.add(ev.eventType);
        if (ev.networkType) tagSet.add(ev.networkType.toLowerCase());
      }
    }
    const tags = Array.from(tagSet).slice(0, 8);
    const keywords = Array.from(kwSet).slice(0, 5);
    const params = new URLSearchParams();
    params.set("limit", "5");
    if (tags.length > 0) params.set("tags", tags.join(","));
    if (keywords.length > 0) params.set("keywords", keywords.join(","));
    return { tags, keywords, queryString: params.toString() };
  }, [networkInfo, connectivityEvents]);

  const { data, isLoading } = useQuery<{ retrospectives: RelatedRetro[] }>({
    queryKey: ["/api/retrospectives/related", { subscriberId, tags, keywords }],
    queryFn: async () => {
      const res = await fetch(`/api/retrospectives/related?${queryString}`, { credentials: "include" });
      if (!res.ok) return { retrospectives: [] };
      return res.json();
    },
  });

  if (isLoading) {
    return (
      <Card className="border-dashed">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-amber-500" />
            Related Past Incidents
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Skeleton className="h-20 w-full" />
        </CardContent>
      </Card>
    );
  }

  const retros = data?.retrospectives ?? [];
  if (retros.length === 0) return null;

  return (
    <Card className="border-amber-200 dark:border-amber-900/50" data-testid="card-related-retros">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-amber-500" />
            Related Past Incidents & Lessons
          </CardTitle>
          <Link href="/admin/retrospectives">
            <Button variant="ghost" size="sm" className="h-7 text-xs">
              View all <ExternalLink className="h-3 w-3 ml-1" />
            </Button>
          </Link>
        </div>
        <CardDescription className="text-xs">
          Recent operations retrospectives that may apply to this subscriber's symptoms
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {retros.map((r) => (
          <div
            key={r.id}
            className="border rounded-lg p-2.5 bg-amber-50/40 dark:bg-amber-950/10"
            data-testid={`related-retro-${r.id}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Badge variant="outline" className="text-[10px]">{r.sourceType}</Badge>
                  {r.sourceLabel && (
                    <Badge variant="outline" className="font-mono text-[10px]">{r.sourceLabel}</Badge>
                  )}
                </div>
                <p className="font-medium text-sm mt-1">{r.title}</p>
                {r.eureka && (
                  <p className="text-xs text-amber-800 dark:text-amber-300 mt-1 flex gap-1">
                    <Lightbulb className="h-3 w-3 shrink-0 mt-0.5" />
                    <span>{r.eureka}</span>
                  </p>
                )}
                {!r.eureka && r.rootCause && (
                  <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{r.rootCause}</p>
                )}
                {r.tags && r.tags.length > 0 && (
                  <div className="flex gap-1 flex-wrap mt-1.5">
                    {r.tags.slice(0, 5).map((t) => (
                      <Badge key={t} variant="secondary" className="text-[9px] px-1 py-0">
                        {t}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
