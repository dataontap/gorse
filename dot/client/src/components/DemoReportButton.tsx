// Task #575 — Reusable "Demo Report" download button.
//
// A small, recognizable control that appears next to every report surface.
// Offers the same demo report as a watermarked PDF or CSV, downloaded from
// the admin-gated /api/demo-reports/:key endpoint.

import { useState } from "react";
import { FileBadge, FileText, FileSpreadsheet, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";

export function DemoReportButton({
  reportKey,
  size = "sm",
  variant = "outline",
  label = "Demo report",
  className,
}: {
  reportKey: string;
  size?: "sm" | "default" | "icon";
  variant?: "outline" | "ghost" | "secondary";
  label?: string;
  className?: string;
}) {
  const { toast } = useToast();
  const [downloading, setDownloading] = useState<"pdf" | "csv" | null>(null);

  const download = async (format: "pdf" | "csv") => {
    setDownloading(format);
    try {
      const res = await fetch(`/api/demo-reports/${reportKey}?format=${format}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `demo-report-${reportKey}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      toast({
        title: "Demo report download failed",
        description: e?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDownloading(null);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size={size}
          variant={variant}
          className={className}
          disabled={downloading !== null}
          data-testid={`button-demo-report-${reportKey}`}
        >
          {downloading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <FileBadge className="h-4 w-4 text-fuchsia-600" />
          )}
          {size !== "icon" && <span className="ml-1.5">{label}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Sample data — see what this report contains
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => download("pdf")}
          data-testid={`menu-demo-report-${reportKey}-pdf`}
        >
          <FileText className="h-4 w-4 mr-2" /> Download PDF
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => download("csv")}
          data-testid={`menu-demo-report-${reportKey}-csv`}
        >
          <FileSpreadsheet className="h-4 w-4 mr-2" /> Download CSV
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
