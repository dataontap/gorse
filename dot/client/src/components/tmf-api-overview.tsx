import React, { useRef, useState } from "react";
import { BookOpen, Download, ExternalLink, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  title,
  baseline,
  introduction,
  columns,
  mappings,
  sections,
  references,
} from "@/lib/tmf-overview-content";

export function TmfApiOverview() {
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportInProgress = useRef(false);

  async function handleExport() {
    if (exportInProgress.current) return;
    exportInProgress.current = true;
    setIsExporting(true);
    setExportError(null);
    try {
      const { downloadTmfOverviewPdf } = await import("@/lib/tmf-overview-pdf");
      await downloadTmfOverviewPdf();
    } catch {
      setExportError("The PDF could not be exported. Please try Export PDF again.");
    } finally {
      exportInProgress.current = false;
      setIsExporting(false);
    }
  }

  return (
    <Card className="mx-auto min-w-0 max-w-5xl" data-testid="tmf-api-overview">
      <CardHeader className="gap-4 border-b">
        <div className="flex flex-col items-start justify-between gap-4 sm:flex-row">
          <CardTitle className="flex items-start gap-2 leading-snug">
            <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-indigo-500" aria-hidden="true" />
            <span>{title}</span>
          </CardTitle>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={handleExport}
            disabled={isExporting}
            aria-busy={isExporting}
            data-testid="export-tmf-pdf"
          >
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            {isExporting ? "Preparing PDF…" : "Export PDF"}
          </Button>
        </div>
        {exportError && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {exportError}
          </p>
        )}
        <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-3">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" aria-hidden="true" />
          <p className="text-sm leading-relaxed text-muted-foreground">{baseline}</p>
        </div>
      </CardHeader>
      <CardContent className="space-y-8 pt-6">
        <div className="max-w-3xl space-y-3">
          {introduction.map((paragraph, index) => (
            <p key={index} className="text-sm leading-7 text-muted-foreground">{paragraph}</p>
          ))}
        </div>

        <section aria-labelledby="tmf-comparison-heading" className="min-w-0 space-y-3">
          <div>
            <h3 id="tmf-comparison-heading" className="font-semibold text-foreground">Capability comparison</h3>
            <p id="tmf-comparison-help" className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Compare provider functionality with the relevant standards context. On smaller screens, focus the table and use the arrow keys to scroll.
            </p>
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="tmf-comparison-heading"
            aria-describedby="tmf-comparison-help"
            className="overflow-x-auto rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <table className="w-full min-w-[1080px] table-fixed border-collapse text-left text-sm">
              <caption className="sr-only">Provider functionality and TMF standards comparison</caption>
              <thead className="bg-muted/50">
                <tr className="border-b">
                  {columns.map((column, index) => (
                    <th key={index} scope="col" className="p-3 align-top text-xs font-semibold leading-5 text-foreground">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {mappings.map((row, rowIndex) => (
                  <tr key={rowIndex} className="border-b last:border-0 hover:bg-muted/30">
                    {row.map((cell, cellIndex) => cellIndex === 0 ? (
                      <th key={cellIndex} scope="row" className="break-words p-3 align-top font-medium leading-6 text-foreground">
                        {cell}
                      </th>
                    ) : (
                      <td key={cellIndex} className="break-words p-3 align-top leading-6 text-muted-foreground">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <div className="max-w-3xl space-y-8">
          {sections.map((section, sectionIndex) => (
            <section key={sectionIndex} aria-labelledby={`tmf-section-${sectionIndex}`} className="space-y-3">
              <h3 id={`tmf-section-${sectionIndex}`} className="font-semibold text-foreground">{section.title}</h3>
              {section.paragraphs.map((paragraph, index) => (
                <p key={index} className="text-sm leading-7 text-muted-foreground">{paragraph}</p>
              ))}
            </section>
          ))}
          <section aria-labelledby="tmf-references-heading" className="space-y-3 border-t pt-6">
            <h3 id="tmf-references-heading" className="font-semibold text-foreground">References</h3>
            <ul className="space-y-3">
              {references.map((reference, index) => {
                const external = /^https?:\/\//i.test(reference.url);
                return (
                  <li key={index}>
                    <a
                      href={reference.url}
                      target={external ? "_blank" : undefined}
                      rel={external ? "noopener noreferrer" : undefined}
                      className="inline-flex items-start gap-2 rounded-sm text-sm leading-6 text-primary underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {reference.label}
                      {external && <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0" aria-label="Opens in a new tab" />}
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </CardContent>
    </Card>
  );
}
