import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { requestMigrationReport } from "@/lib/migration-report-download";

export function MigrationReportDownload({ projectId, projectName }: { projectId: string; projectName: string }) {
  const { toast } = useToast();
  const { data: user } = useQuery<{ role: string; viewAsRole?: string | null }>({
    queryKey: ["/api/auth/user"], retry: false,
  });
  const generate = useMutation({
    mutationFn: () => requestMigrationReport(projectId),
    onSuccess: ({ blob, filename }) => {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      toast({ title: "Project report generated", description: "Your private, timestamped PDF is downloading. It is a snapshot, not a migration approval." });
    },
    onError: (error) => toast({
      title: "Report could not be generated",
      description: error instanceof Error ? error.message : "Please try again.",
      variant: "destructive",
    }),
  });
  if (!user || (user.viewAsRole ?? user.role) !== "owner") return null;
  return (
    <div className="space-y-1.5">
      <Button
        variant="outline" size="sm"
        disabled={generate.isPending}
        onClick={() => generate.mutate()}
        aria-label={`Generate project report (PDF) for ${projectName}`}
        data-testid={`migration-report-${projectId}`}
      >
        {generate.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />}
        {generate.isPending ? "Generating project report…" : "Generate project report (PDF)"}
      </Button>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {generate.isPending ? "Reading current project status and preparing the private PDF…" : "Current cohorts, evidence, decisions and safeguards · Timestamped · Owner only"}
      </p>
    </div>
  );
}