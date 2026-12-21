import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { useLanguage } from "@/components/LanguageProvider";

export function DeveloperReadme() {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const preview = useQuery<{ content: string; truncated?: boolean; totalLines?: number }>({
    queryKey: ["/api/admin/git-activity/readme"],
  });
  const full = useQuery<{ content: string }>({
    queryKey: ["/api/admin/git-activity/readme/full"], enabled: open,
  });
  const body = (query: typeof full) => query.isError
    ? <p role="alert">Could not load the README. <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></p>
    : query.isLoading ? <p role="status">Loading README…</p>
    : query.data?.content ? <MarkdownRenderer content={query.data.content} />
    : <p>{t("developers.codeDeployments.noReadme")}</p>;
  return <Card className="border-t-4 border-t-primary">
    <CardHeader className="flex flex-wrap items-start justify-between gap-3 sm:flex-row">
      <div>
        <CardTitle className="flex items-center gap-2"><BookOpen className="h-5 w-5 text-primary" />TaaS platform README</CardTitle>
        <CardDescription>{t("developers.codeDeployments.readmeSpotlightDesc")}</CardDescription>
      </div>
      <Button onClick={() => setOpen(true)} data-testid="button-view-full-readme"><FileText className="mr-2 h-4 w-4" />{t("developers.codeDeployments.viewFullReadme")}</Button>
    </CardHeader>
    <CardContent>
      <div aria-label="README preview" role="region" tabIndex={0} className="max-h-64 overflow-auto" data-testid="readme-spotlight">
        {body(preview)}
        {preview.data?.truncated && <p className="text-xs text-muted-foreground">{t("developers.codeDeployments.showingTopLines", { total: preview.data.totalLines ?? 0 })}</p>}
      </div>
    </CardContent>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[85vh] w-[calc(100%-2rem)] max-w-4xl overflow-auto">
      <DialogHeader><DialogTitle>TaaS platform README</DialogTitle></DialogHeader>{body(full)}
    </DialogContent></Dialog>
  </Card>;
}
