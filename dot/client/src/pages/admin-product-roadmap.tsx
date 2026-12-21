import { useState, useMemo, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Link } from "wouter";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import {
  ArrowLeft,
  Plus,
  Trash2,
  BarChart3,
  List,
  Database,
  Loader2,
  Calendar,
  ChevronDown,
  ChevronRight,
  Pencil,
  Check,
  X,
  Download,
} from "lucide-react";

interface RoadmapItem {
  id: number;
  sectionId: number;
  taskNumber: string;
  name: string;
  assignedTo: string | null;
  effortWeeks: number | null;
  startDate: string | null;
  endDate: string | null;
  progress: number;
}

interface RoadmapSection {
  id: number;
  sectionNumber: number;
  name: string;
  color: string;
  items: RoadmapItem[];
}

interface User {
  id: string;
  role: string;
}

const SECTION_COLORS = [
  "#3b82f6", "#8b5cf6", "#10b981", "#f59e0b", "#ef4444", "#06b6d4", "#ec4899",
  "#6366f1", "#14b8a6", "#f97316", "#84cc16", "#a855f7",
];

function getProgressColor(progress: number) {
  if (progress >= 100) return "bg-green-500";
  if (progress >= 50) return "bg-blue-500";
  if (progress > 0) return "bg-amber-500";
  return "bg-gray-300 dark:bg-gray-600";
}

function InlineDate({ value, onSave }: { value: string | null; onSave: (val: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value || "");

  if (editing) {
    return (
      <div className="flex items-center gap-1">
        <Input
          type="date"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="h-7 w-[140px] text-xs"
        />
        <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => { onSave(draft); setEditing(false); }}>
          <Check className="h-3 w-3 text-green-600" />
        </Button>
        <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setEditing(false)}>
          <X className="h-3 w-3 text-red-500" />
        </Button>
      </div>
    );
  }

  return (
    <button
      onClick={() => { setDraft(value || ""); setEditing(true); }}
      className="text-xs hover:bg-muted px-2 py-1 rounded cursor-pointer text-left min-w-[80px]"
      title="Click to edit date"
    >
      {value || "—"}
    </button>
  );
}

function GanttChart({ sections }: { sections: RoadmapSection[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const ganttContainerRef = useRef<HTMLDivElement>(null);
  const [selectedDownloadSection, setSelectedDownloadSection] = useState<number | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);

  const downloadSectionAsImage = (sectionId: number) => {
    const section = sections.find(s => s.id === sectionId);
    if (!section) return;
    
    // Create a print-friendly window for the section's Gantt chart
    const printWindow = window.open('', '', 'width=1600,height=900');
    if (!printWindow) return;
    
    const itemsList = section.items
      .map(item => `
        <tr>
          <td>${item.taskNumber}</td>
          <td>${item.name.substring(0, 60)}</td>
          <td>${item.startDate || '—'}</td>
          <td>${item.endDate || '—'}</td>
          <td>${item.effortWeeks || '—'}</td>
          <td style="text-align: center; font-weight: bold;">${item.progress}%</td>
          <td><div class="progress-bar"><div class="progress-fill" style="width: ${item.progress}%; background-color: ${section.color};"></div></div></td>
        </tr>
      `)
      .join('');
    
    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="UTF-8">
          <title>Gantt Chart - ${section.name}</title>
          <style>
            * { margin: 0; padding: 0; box-sizing: border-box; }
            html, body { 
              width: 100%; 
              height: 100%;
              font-family: 'Segoe UI', Arial, sans-serif;
            }
            @page {
              size: A3 landscape;
              margin: 0.5cm;
            }
            body { 
              padding: 0.5cm;
              font-size: 10pt;
            }
            .container {
              width: 100%;
              page-break-inside: avoid;
            }
            .header {
              margin-bottom: 12px;
              page-break-inside: avoid;
            }
            .header h1 {
              font-size: 16pt;
              color: white;
              background-color: ${section.color};
              padding: 10px;
              margin: 0;
              border-radius: 4px;
            }
            .header p {
              font-size: 9pt;
              color: #666;
              margin-top: 4px;
            }
            table {
              width: 100%;
              border-collapse: collapse;
              font-size: 9pt;
              page-break-inside: avoid;
            }
            th {
              background-color: ${section.color};
              color: white;
              padding: 8px 6px;
              text-align: left;
              font-weight: 600;
              border: 1px solid #999;
            }
            td {
              padding: 6px;
              border: 1px solid #ddd;
              vertical-align: middle;
            }
            tr:nth-child(even) {
              background-color: #f9f9f9;
            }
            tr:hover {
              background-color: #f0f0f0;
            }
            .progress-bar {
              width: 100%;
              height: 16px;
              background-color: #e0e0e0;
              border-radius: 2px;
              overflow: hidden;
              border: 1px solid #999;
            }
            .progress-fill {
              height: 100%;
              opacity: 0.8;
              transition: width 0.3s ease;
            }
            .footer {
              font-size: 8pt;
              color: #999;
              text-align: right;
              margin-top: 12px;
              page-break-inside: avoid;
            }
            @media print {
              body { padding: 0.5cm; }
              table { font-size: 8.5pt; }
              th, td { padding: 5px 4px; }
              .progress-bar { height: 14px; }
            }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>📊 Section ${section.sectionNumber}: ${section.name}</h1>
              <p>Dot BSS/OSS Rollout 2026 Program | Total Items: ${section.items.length}</p>
            </div>
            <table>
              <thead>
                <tr>
                  <th style="width: 8%;">Task ID</th>
                  <th style="width: 38%;">Task Name</th>
                  <th style="width: 12%;">Start Date</th>
                  <th style="width: 12%;">End Date</th>
                  <th style="width: 8%;">Weeks</th>
                  <th style="width: 6%;">Progress</th>
                  <th style="width: 16%;">Progress</th>
                </tr>
              </thead>
              <tbody>
                ${itemsList}
              </tbody>
            </table>
            <div class="footer">
              <p>Generated on ${new Date().toLocaleString()} | Dot Admin</p>
            </div>
          </div>
          <script>
            window.onload = function() {
              setTimeout(function() {
                window.print();
              }, 100);
            }
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const { timelineStart, timelineEnd, weeks } = useMemo(() => {
    const start = new Date("2026-02-09");
    const end = new Date("2026-12-31");
    const weekList: Date[] = [];
    const cur = new Date(start);
    while (cur <= end) {
      weekList.push(new Date(cur));
      cur.setDate(cur.getDate() + 7);
    }
    return { timelineStart: start, timelineEnd: end, weeks: weekList };
  }, []);

  const totalDays = Math.ceil((timelineEnd.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24));
  const dayWidth = 4;
  const chartWidth = totalDays * dayWidth;
  const rowHeight = 28;
  const headerHeight = 60;

  const today = new Date();
  const todayOffset = Math.ceil((today.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24));

  const months = useMemo(() => {
    const ms: { label: string; startOffset: number; width: number }[] = [];
    const cur = new Date(timelineStart);
    cur.setDate(1);
    if (cur < timelineStart) cur.setMonth(cur.getMonth() + 1);

    while (cur <= timelineEnd) {
      const nextMonth = new Date(cur);
      nextMonth.setMonth(nextMonth.getMonth() + 1);
      const startOffset = Math.max(0, Math.ceil((cur.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24)));
      const endDay = Math.min(totalDays, Math.ceil((nextMonth.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24)));
      ms.push({
        label: cur.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
        startOffset,
        width: (endDay - startOffset) * dayWidth,
      });
      cur.setMonth(cur.getMonth() + 1);
    }
    return ms;
  }, [timelineStart, timelineEnd, totalDays, dayWidth]);

  useEffect(() => {
    if (scrollRef.current && todayOffset > 0) {
      scrollRef.current.scrollLeft = Math.max(0, todayOffset * dayWidth - 300);
    }
  }, [todayOffset, dayWidth]);

  let rowIndex = 0;
  const allRows: { section: RoadmapSection; item?: RoadmapItem; type: "section" | "item" }[] = [];
  sections.forEach((section) => {
    allRows.push({ section, type: "section" });
    section.items.forEach((item) => {
      allRows.push({ section, item, type: "item" });
    });
  });

  return (
    <div className="border rounded-lg overflow-hidden bg-background">
      <div className="flex relative">
        {/* Download Button */}
        <div className="absolute top-2 right-2 z-20">
          <div className="relative group">
            <Button
              size="sm"
              variant="outline"
              disabled={isDownloading}
              title="Download section as image"
              className="h-8 w-8 p-0"
            >
              <Download className="h-4 w-4" />
            </Button>
            {/* Dropdown Menu */}
            <div className="absolute right-0 mt-1 w-48 bg-background border rounded-md shadow-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all">
              <div className="p-2 space-y-1 max-h-64 overflow-y-auto">
                {sections.map((section) => (
                  <button
                    key={section.id}
                    onClick={() => downloadSectionAsImage(section.id)}
                    disabled={isDownloading}
                    className="w-full text-left px-3 py-2 text-sm rounded hover:bg-muted disabled:opacity-50"
                  >
                    <span className="font-medium">{section.sectionNumber}.</span> {section.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div ref={ganttContainerRef} className="flex w-full">
          <div className="w-[340px] min-w-[340px] border-r bg-muted/30">
            <div className="h-[60px] border-b flex items-end px-3 pb-2">
              <span className="text-xs font-semibold text-muted-foreground">TASK</span>
            </div>
          {allRows.map((row, i) => (
            <div
              key={i}
              className={`h-[${rowHeight}px] flex items-center px-3 border-b text-xs ${
                row.type === "section" ? "font-bold bg-muted/50" : ""
              }`}
              style={{ height: rowHeight }}
            >
              {row.type === "section" ? (
                <div className="flex items-center gap-2 truncate">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: row.section.color }} />
                  <span className="truncate">{row.section.sectionNumber}. {row.section.name}</span>
                </div>
              ) : (
                <span className="pl-4 truncate text-muted-foreground">
                  {row.item!.taskNumber} {row.item!.name}
                </span>
              )}
            </div>
          ))}
        </div>

        <div className="flex-1 overflow-x-auto" ref={scrollRef}>
          <div style={{ width: chartWidth, minWidth: chartWidth }}>
            <div className="h-[60px] border-b relative">
              {months.map((m, i) => (
                <div
                  key={i}
                  className="absolute top-0 h-[30px] flex items-center justify-center text-[10px] font-semibold border-r border-b text-muted-foreground bg-muted/20"
                  style={{ left: m.startOffset * dayWidth, width: m.width }}
                >
                  {m.label}
                </div>
              ))}
              {weeks.map((w, i) => {
                const offset = Math.ceil((w.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24));
                return (
                  <div
                    key={i}
                    className="absolute top-[30px] h-[30px] flex items-center justify-center text-[9px] text-muted-foreground border-r"
                    style={{ left: offset * dayWidth, width: 7 * dayWidth }}
                  >
                    W{i + 1}
                  </div>
                );
              })}
            </div>

            <div className="relative">
              {todayOffset > 0 && todayOffset < totalDays && (
                <div
                  className="absolute top-0 bottom-0 w-[2px] bg-red-500 z-10"
                  style={{ left: todayOffset * dayWidth }}
                  title={`Today: ${today.toLocaleDateString()}`}
                />
              )}

              {allRows.map((row, i) => {
                if (row.type === "section") {
                  return (
                    <div
                      key={i}
                      className="border-b bg-muted/20"
                      style={{ height: rowHeight }}
                    />
                  );
                }

                const item = row.item!;
                const start = item.startDate ? new Date(item.startDate) : null;
                const end = item.endDate ? new Date(item.endDate) : null;

                let barLeft = 0;
                let barWidth = 0;
                if (start && end) {
                  barLeft = Math.max(0, Math.ceil((start.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24))) * dayWidth;
                  const endOffset = Math.ceil((end.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24)) * dayWidth;
                  barWidth = Math.max(endOffset - barLeft, dayWidth * 3);
                } else if (start) {
                  barLeft = Math.max(0, Math.ceil((start.getTime() - timelineStart.getTime()) / (1000 * 60 * 60 * 24))) * dayWidth;
                  barWidth = dayWidth * 14;
                }

                return (
                  <div key={i} className="border-b relative" style={{ height: rowHeight }}>
                    {barWidth > 0 && (
                      <div
                        className="absolute top-[4px] rounded-sm overflow-hidden"
                        style={{
                          left: barLeft,
                          width: barWidth,
                          height: rowHeight - 8,
                          backgroundColor: row.section.color + "30",
                          border: `1px solid ${row.section.color}60`,
                        }}
                        title={`${item.taskNumber} ${item.name} (${item.progress}%)`}
                      >
                        <div
                          className="h-full rounded-sm"
                          style={{
                            width: `${item.progress}%`,
                            backgroundColor: row.section.color,
                            opacity: 0.7,
                          }}
                        />
                        {barWidth > 60 && (
                          <span className="absolute inset-0 flex items-center pl-1 text-[9px] font-medium truncate" style={{ color: row.section.color }}>
                            {item.progress}%
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}

export default function AdminProductRoadmap() {
  const { toast } = useToast();
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const [view, setView] = useState<"list" | "gantt">("list");
  const [collapsedSections, setCollapsedSections] = useState<Set<number>>(new Set());
  const [showAddItem, setShowAddItem] = useState(false);
  const [showAddSection, setShowAddSection] = useState(false);
  const [addItemSectionId, setAddItemSectionId] = useState<number | null>(null);
  const [newItemName, setNewItemName] = useState("");
  const [newItemAssignee, setNewItemAssignee] = useState("");
  const [newItemEffort, setNewItemEffort] = useState("");
  const [newItemStart, setNewItemStart] = useState("");
  const [newItemEnd, setNewItemEnd] = useState("");
  const [newSectionName, setNewSectionName] = useState("");
  const [newSectionNumber, setNewSectionNumber] = useState("");
  const [newSectionColor, setNewSectionColor] = useState(SECTION_COLORS[0]);

  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
  });

  const { data: sections = [], isLoading } = useQuery<RoadmapSection[]>({
    queryKey: ["/api/admin/roadmap"],
    enabled: !!user && user.role === "owner",
  });

  const seedMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/roadmap/seed"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roadmap"] });
      toast({ title: "Roadmap data seeded successfully" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const updateItemMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) =>
      apiRequest("PATCH", `/api/admin/roadmap/items/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roadmap"] });
    },
  });

  const addItemMutation = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/admin/roadmap/items", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roadmap"] });
      setShowAddItem(false);
      setNewItemName("");
      setNewItemAssignee("");
      setNewItemEffort("");
      setNewItemStart("");
      setNewItemEnd("");
      toast({ title: "Item added" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const addSectionMutation = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/admin/roadmap/sections", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roadmap"] });
      setShowAddSection(false);
      setNewSectionName("");
      setNewSectionNumber("");
      toast({ title: "Section added" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deleteItemMutation = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/admin/roadmap/items/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roadmap"] });
      toast({ title: "Item deleted" });
    },
  });

  const deleteSectionMutation = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/admin/roadmap/sections/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roadmap"] });
      toast({ title: "Section deleted" });
    },
  });

  const toggleSection = (id: number) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const getNextTaskNumber = (section: RoadmapSection) => {
    if (section.items.length === 0) {
      return `${section.sectionNumber}.01`;
    }
    const lastItem = section.items[section.items.length - 1];
    const parts = lastItem.taskNumber.split(".");
    const num = parseInt(parts[1] || "0") + 1;
    return `${section.sectionNumber}.${num.toString().padStart(2, "0")}`;
  };

  const handleAddItem = () => {
    if (!addItemSectionId || !newItemName) return;
    const section = sections.find((s) => s.id === addItemSectionId);
    if (!section) return;

    addItemMutation.mutate({
      sectionId: addItemSectionId,
      taskNumber: getNextTaskNumber(section),
      name: newItemName,
      assignedTo: newItemAssignee || null,
      effortWeeks: newItemEffort ? parseInt(newItemEffort) : null,
      startDate: newItemStart || null,
      endDate: newItemEnd || null,
      progress: 0,
    });
  };

  const handleAddSection = () => {
    if (!newSectionName || !newSectionNumber) return;
    addSectionMutation.mutate({
      sectionNumber: parseInt(newSectionNumber),
      name: newSectionName,
      color: newSectionColor,
    });
  };

  const totalItems = sections.reduce((sum, s) => sum + s.items.length, 0);
  const completedItems = sections.reduce(
    (sum, s) => sum + s.items.filter((i) => i.progress >= 100).length,
    0
  );
  const inProgressItems = sections.reduce(
    (sum, s) => sum + s.items.filter((i) => i.progress > 0 && i.progress < 100).length,
    0
  );
  const overallProgress =
    totalItems > 0
      ? Math.round(sections.reduce((sum, s) => sum + s.items.reduce((a, i) => a + i.progress, 0), 0) / totalItems)
      : 0;

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-background to-muted/30 p-6">
        <Skeleton className="h-10 w-64 mb-6" />
        <Skeleton className="h-[400px] w-full" />
      </div>
    );
  }

  if (!user || user.role !== "owner") {
    return (
      <div className="min-h-screen bg-gradient-to-br from-background to-muted/30 flex items-center justify-center p-6">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <CardTitle className="text-2xl">Access Restricted</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="text-center space-y-2">
              <div className="text-5xl mb-4">🔒</div>
              <p className="text-base text-muted-foreground">
                The Product Roadmap admin section is only available to workspace Owners.
              </p>
              <p className="text-sm text-muted-foreground mt-4">
                To gain access to this feature, please contact your workspace administrator to upgrade your role to Owner.
              </p>
            </div>
            <Button onClick={() => setLocation("/admin")} className="w-full">
              Back to Admin
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-background to-muted/30">
      <div className="border-b bg-background/80 backdrop-blur-sm sticky top-0 z-20">
        <div className="max-w-[1600px] mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/admin">
              <Button variant="ghost" size="icon">
                <ArrowLeft className="h-5 w-5" />
              </Button>
            </Link>
            <div>
              <h1 className="text-xl font-bold">{t("roadmap.title")}</h1>
              <p className="text-sm text-muted-foreground">Dot BSS/OSS Rollout 2026</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {sections.length === 0 && (
              <Button
                onClick={() => seedMutation.mutate()}
                disabled={seedMutation.isPending}
                className="bg-gradient-to-r from-blue-500 to-purple-500"
              >
                {seedMutation.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Database className="h-4 w-4 mr-2" />
                )}
                Load Roadmap Data
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setShowAddSection(true)}>
              <Plus className="h-4 w-4 mr-1" />
              Section
            </Button>
            <div className="flex bg-muted p-1 rounded-lg">
              <Button
                size="sm"
                variant={view === "list" ? "default" : "ghost"}
                onClick={() => setView("list")}
                className="h-8 text-xs"
              >
                <List className="h-3 w-3 mr-1" />
                List
              </Button>
              <Button
                size="sm"
                variant={view === "gantt" ? "default" : "ghost"}
                onClick={() => setView("gantt")}
                className="h-8 text-xs"
              >
                <BarChart3 className="h-3 w-3 mr-1" />
                Gantt
              </Button>
            </div>
            <LanguageSelector />
            <ThemeToggle />
          </div>
        </div>
      </div>

      <div className="max-w-[1600px] mx-auto px-6 py-6 space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              <div className="text-2xl font-bold">{sections.length}</div>
              <div className="text-xs text-muted-foreground">Sections</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              <div className="text-2xl font-bold">{totalItems}</div>
              <div className="text-xs text-muted-foreground">Total Items</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              <div className="text-2xl font-bold text-green-600">{completedItems}</div>
              <div className="text-xs text-muted-foreground">Completed</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              <div className="text-2xl font-bold text-amber-600">{inProgressItems}</div>
              <div className="text-xs text-muted-foreground">In Progress</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              <div className="text-2xl font-bold text-blue-600">{overallProgress}%</div>
              <div className="text-xs text-muted-foreground">Overall Progress</div>
              <Progress value={overallProgress} className="mt-2 h-1.5" />
            </CardContent>
          </Card>
        </div>

        {view === "gantt" && sections.length > 0 && <GanttChart sections={sections} />}

        {view === "list" && (
          <div className="space-y-4">
            {sections.map((section) => {
              const isCollapsed = collapsedSections.has(section.id);
              const sectionProgress =
                section.items.length > 0
                  ? Math.round(
                      section.items.reduce((sum, i) => sum + i.progress, 0) / section.items.length
                    )
                  : 0;

              return (
                <Card key={section.id} className="overflow-hidden">
                  <div
                    className="flex items-center justify-between px-4 py-3 cursor-pointer hover:bg-muted/30 transition-colors"
                    style={{ borderLeft: `4px solid ${section.color}` }}
                    onClick={() => toggleSection(section.id)}
                  >
                    <div className="flex items-center gap-3">
                      {isCollapsed ? (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      )}
                      <Badge
                        variant="outline"
                        className="text-white border-0 text-xs"
                        style={{ backgroundColor: section.color }}
                      >
                        {section.sectionNumber}
                      </Badge>
                      <span className="font-semibold text-sm">{section.name}</span>
                      <span className="text-xs text-muted-foreground">
                        ({section.items.length} items)
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-2 min-w-[120px]">
                        <Progress value={sectionProgress} className="h-1.5 w-20" />
                        <span className="text-xs text-muted-foreground">{sectionProgress}%</span>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAddItemSectionId(section.id);
                          setShowAddItem(true);
                        }}
                      >
                        <Plus className="h-3 w-3 mr-1" />
                        Add
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-red-500 hover:text-red-700"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (confirm(`Delete section "${section.name}" and all its items?`)) {
                            deleteSectionMutation.mutate(section.id);
                          }
                        }}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>

                  {!isCollapsed && (
                    <CardContent className="p-0">
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="bg-muted/40 border-t">
                              <th className="text-left px-4 py-2 font-medium text-muted-foreground w-[70px]">ID</th>
                              <th className="text-left px-4 py-2 font-medium text-muted-foreground">Task Name</th>
                              <th className="text-left px-4 py-2 font-medium text-muted-foreground w-[100px]">Assigned</th>
                              <th className="text-left px-4 py-2 font-medium text-muted-foreground w-[60px]">Effort</th>
                              <th className="text-left px-4 py-2 font-medium text-muted-foreground w-[130px]">Start Date</th>
                              <th className="text-left px-4 py-2 font-medium text-muted-foreground w-[130px]">End Date</th>
                              <th className="text-left px-4 py-2 font-medium text-muted-foreground w-[140px]">Progress</th>
                              <th className="w-[40px]"></th>
                            </tr>
                          </thead>
                          <tbody>
                            {section.items.map((item) => (
                              <tr
                                key={item.id}
                                className="border-t hover:bg-muted/20 transition-colors"
                              >
                                <td className="px-4 py-2 font-mono text-muted-foreground">
                                  {item.taskNumber}
                                </td>
                                <td className="px-4 py-2 font-medium">{item.name}</td>
                                <td className="px-4 py-2 text-muted-foreground">
                                  {item.assignedTo || "—"}
                                </td>
                                <td className="px-4 py-2 text-muted-foreground">
                                  {item.effortWeeks ? `${item.effortWeeks}w` : "—"}
                                </td>
                                <td className="px-4 py-2">
                                  <InlineDate
                                    value={item.startDate}
                                    onSave={(val) =>
                                      updateItemMutation.mutate({
                                        id: item.id,
                                        data: { startDate: val || null },
                                      })
                                    }
                                  />
                                </td>
                                <td className="px-4 py-2">
                                  <InlineDate
                                    value={item.endDate}
                                    onSave={(val) =>
                                      updateItemMutation.mutate({
                                        id: item.id,
                                        data: { endDate: val || null },
                                      })
                                    }
                                  />
                                </td>
                                <td className="px-4 py-2">
                                  <div className="flex items-center gap-2">
                                    <div className="flex-1">
                                      <div className="h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                                        <div
                                          className={`h-full rounded-full transition-all ${getProgressColor(item.progress)}`}
                                          style={{ width: `${item.progress}%` }}
                                        />
                                      </div>
                                    </div>
                                    <Select
                                      value={String(item.progress)}
                                      onValueChange={(val) =>
                                        updateItemMutation.mutate({
                                          id: item.id,
                                          data: { progress: parseInt(val) },
                                        })
                                      }
                                    >
                                      <SelectTrigger className="h-6 w-[60px] text-[10px]">
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        {[0, 10, 25, 50, 60, 75, 100].map((v) => (
                                          <SelectItem key={v} value={String(v)}>
                                            {v}%
                                          </SelectItem>
                                        ))}
                                      </SelectContent>
                                    </Select>
                                  </div>
                                </td>
                                <td className="px-2 py-2">
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-red-400 hover:text-red-600"
                                    onClick={() => deleteItemMutation.mutate(item.id)}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </Button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </CardContent>
                  )}
                </Card>
              );
            })}
          </div>
        )}

        {sections.length === 0 && (
          <Card className="py-16">
            <CardContent className="text-center space-y-4">
              <BarChart3 className="h-12 w-12 mx-auto text-muted-foreground/30" />
              <h3 className="text-lg font-semibold">No Roadmap Data</h3>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                Load the Dot BSS/OSS rollout plan to get started with the product roadmap.
              </p>
              <Button
                onClick={() => seedMutation.mutate()}
                disabled={seedMutation.isPending}
                className="bg-gradient-to-r from-blue-500 to-purple-500"
              >
                {seedMutation.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Database className="h-4 w-4 mr-2" />
                )}
                Load Roadmap Data
              </Button>
            </CardContent>
          </Card>
        )}
      </div>

      <Dialog open={showAddItem} onOpenChange={setShowAddItem}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Roadmap Item</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Section</Label>
              <Select
                value={addItemSectionId ? String(addItemSectionId) : ""}
                onValueChange={(val) => setAddItemSectionId(parseInt(val))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select section" />
                </SelectTrigger>
                <SelectContent>
                  {sections.map((s) => (
                    <SelectItem key={s.id} value={String(s.id)}>
                      {s.sectionNumber}. {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Task Name</Label>
              <Input
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                placeholder="Enter task name"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Assigned To</Label>
                <Input
                  value={newItemAssignee}
                  onChange={(e) => setNewItemAssignee(e.target.value)}
                  placeholder="Name"
                />
              </div>
              <div>
                <Label>Effort (weeks)</Label>
                <Input
                  type="number"
                  value={newItemEffort}
                  onChange={(e) => setNewItemEffort(e.target.value)}
                  placeholder="Weeks"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Start Date</Label>
                <Input
                  type="date"
                  value={newItemStart}
                  onChange={(e) => setNewItemStart(e.target.value)}
                />
              </div>
              <div>
                <Label>End Date</Label>
                <Input
                  type="date"
                  value={newItemEnd}
                  onChange={(e) => setNewItemEnd(e.target.value)}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddItem(false)}>
              Cancel
            </Button>
            <Button onClick={handleAddItem} disabled={addItemMutation.isPending || !newItemName}>
              {addItemMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Add Item
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showAddSection} onOpenChange={setShowAddSection}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add New Section</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Section Number</Label>
              <Input
                type="number"
                value={newSectionNumber}
                onChange={(e) => setNewSectionNumber(e.target.value)}
                placeholder="e.g. 8"
              />
            </div>
            <div>
              <Label>Section Name</Label>
              <Input
                value={newSectionName}
                onChange={(e) => setNewSectionName(e.target.value)}
                placeholder="e.g. NEW PROGRAM NAME"
              />
            </div>
            <div>
              <Label>Color</Label>
              <div className="flex gap-2 mt-2 flex-wrap">
                {SECTION_COLORS.map((c) => (
                  <button
                    key={c}
                    className={`w-8 h-8 rounded-full border-2 transition-transform ${
                      newSectionColor === c ? "border-foreground scale-110" : "border-transparent"
                    }`}
                    style={{ backgroundColor: c }}
                    onClick={() => setNewSectionColor(c)}
                  />
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddSection(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleAddSection}
              disabled={addSectionMutation.isPending || !newSectionName || !newSectionNumber}
            >
              {addSectionMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Add Section
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
