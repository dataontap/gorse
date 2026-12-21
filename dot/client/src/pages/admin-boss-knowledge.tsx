import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { BookOpen, LockKeyhole, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AdminBackLink } from "@/components/AdminBackLink";

type BossKnowledgeDocument = {
  id: string;
  title: string;
  sourceType: string;
  vendor: string;
  topics: string[];
  summary: string;
  sensitivity: "owner-only";
};

export default function AdminBossKnowledge() {
  const { data, isLoading, isError } = useQuery<{ data: BossKnowledgeDocument[] }>({
    queryKey: ["/api/admin/boss-knowledge"],
    queryFn: async () => {
      const response = await fetch("/api/admin/boss-knowledge", { credentials: "include" });
      if (!response.ok) throw new Error("Unable to load owner-only BOSS references");
      return response.json();
    },
  });

  const documents = data?.data ?? [];

  return (
    <div className="container mx-auto max-w-6xl p-4 md:p-8 space-y-6">
      <AdminBackLink />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground mb-2">
            <Link href="/admin" className="hover:text-foreground">Admin</Link>
            <span>/</span>
            <span>BOSS</span>
          </div>
          <h1 className="text-3xl font-bold tracking-tight">BOSS &amp; Kloudville references</h1>
          <p className="mt-2 text-muted-foreground max-w-2xl">
            A sanitized index of the uploaded BSS/OSS migration and provisioning material.
            Source files remain in controlled storage and are never published as public assets.
          </p>
        </div>
        <Badge variant="outline" className="gap-1.5 border-amber-300 text-amber-800 dark:text-amber-300">
          <LockKeyhole className="h-3.5 w-3.5" /> Owner only
        </Badge>
      </div>

      <Alert>
        <ShieldCheck className="h-4 w-4" />
        <AlertTitle>Restricted documentation</AlertTitle>
        <AlertDescription>
          This section is not part of the general Knowledge Base. It exposes metadata and
          sanitized summaries only—never credentials, subscriber data, raw examples, or source downloads.
        </AlertDescription>
      </Alert>

      {isLoading && <p className="text-sm text-muted-foreground">Loading references…</p>}
      {isError && <p className="text-sm text-destructive">The owner-only references could not be loaded.</p>}
      {!isLoading && !isError && (
        <div className="grid gap-4 md:grid-cols-2">
          {documents.map((document) => (
            <Card key={document.id} data-testid={`boss-reference-${document.id}`}>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <BookOpen className="h-5 w-5 text-blue-600" />
                    <CardTitle className="text-lg">{document.title}</CardTitle>
                  </div>
                  <Badge variant="secondary">{document.vendor}</Badge>
                </div>
                <CardDescription>{document.summary}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {document.topics.map((topic) => <Badge key={topic} variant="outline">{topic}</Badge>)}
                </div>
                <p className="text-xs text-muted-foreground">
                  {document.sourceType.replaceAll("-", " ")} · controlled source · owner-only
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}