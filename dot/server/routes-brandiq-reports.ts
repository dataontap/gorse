import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { BRANDIQ_REPORT_KEYS, REPORT_PERIODS, brandIqReportCatalogue, brandIqReportRegistry } from "@shared/report-registry";
import { requireAdmin } from "./middleware/auth";
import { getAggregateBrandIqReport } from "./brandiq-report-service";

export const brandIqReportsRouter = Router();
brandIqReportsRouter.use(requireAdmin);

const querySchema = z.object({
  period: z.enum(REPORT_PERIODS).default("month"),
  selection: z.string().optional(),
  timezone: z.string().min(1).max(100).default("UTC"),
  brandId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
});

function currentSelection(period: "day" | "month" | "year", timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return period === "year" ? value("year") : period === "month" ? `${value("year")}-${value("month")}` : `${value("year")}-${value("month")}-${value("day")}`;
}

brandIqReportsRouter.get("/catalogue", (_req, res) => {
  res.json({
    generatedFrom: "brandIqReportRegistry",
    reportCount: brandIqReportCatalogue.length,
    themes: [...new Set(brandIqReportCatalogue.map((report) => report.theme))],
    reports: brandIqReportCatalogue,
  });
});

brandIqReportsRouter.get("/catalogue.pdf", async (_req, res) => {
  try {
    const pdf = await buildReportCataloguePdf();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="brandiq-report-catalogue.pdf"');
    res.setHeader("Cache-Control", "private, no-store");
    res.end(pdf);
  } catch (error) {
    console.error("[brandiq-reports] catalogue PDF failed:", error);
    res.status(500).json({ message: "Failed to generate report catalogue" });
  }
});

brandIqReportsRouter.get("/:key", async (req: Request, res: Response) => {
  const key = z.enum(BRANDIQ_REPORT_KEYS).safeParse(req.params.key);
  const query = querySchema.safeParse(req.query);
  if (!key.success) return res.status(404).json({ message: "Unknown BrandIQ report" });
  if (!query.success) return res.status(400).json({ message: "Invalid report filters", errors: query.error.flatten() });
  try {
    // A tenant-bound admin can never widen scope using a query parameter.
    const userOrganizationId = (req.user as any)?.organizationId as string | undefined;
    if (userOrganizationId && query.data.organizationId && userOrganizationId !== query.data.organizationId) {
      return res.status(403).json({ message: "Organization is outside your authorized scope" });
    }
    const selection = query.data.selection ?? currentSelection(query.data.period, query.data.timezone);
    const report = await getAggregateBrandIqReport({
      key: key.data,
      period: query.data.period,
      selection,
      timezone: query.data.timezone,
      scope: {
        organizationId: userOrganizationId ?? query.data.organizationId,
        brandId: query.data.brandId,
      },
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(report);
  } catch (error: any) {
    const message = error?.message || "Failed to generate report";
    if (/outside the authorized organization scope/.test(message)) {
      return res.status(403).json({ message });
    }
    const clientError = /Invalid IANA|selection|authorized organization scope/.test(message);
    res.status(clientError ? 400 : 500).json({ message: clientError ? message : "Failed to generate report" });
  }
});

function pdfSafe(text: string): string {
  return text
    .replace(/[—–]/g, "-")
    .replace(/−/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, "");
}

export async function buildReportCataloguePdf(): Promise<Buffer> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle("BrandIQ Report Catalogue");
  doc.setSubject("Canonical BrandIQ report definitions");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = 612;
  const height = 792;
  const margin = 48;
  let page = doc.addPage([width, height]);
  let y = height - margin;

  const newPage = () => {
    page = doc.addPage([width, height]);
    y = height - margin;
    page.drawText("BrandIQ Report Catalogue", { x: margin, y: 24, size: 8, font: regular, color: rgb(0.45, 0.45, 0.45) });
  };
  const lines = (text: string, size: number, maxWidth = width - margin * 2) => {
    const result: string[] = [];
    let current = "";
    for (const word of pdfSafe(text).split(/\s+/)) {
      const candidate = current ? `${current} ${word}` : word;
      if (regular.widthOfTextAtSize(candidate, size) > maxWidth && current) {
        result.push(current);
        current = word;
      } else current = candidate;
    }
    if (current) result.push(current);
    return result;
  };
  const draw = (text: string, size = 9, isBold = false, color = rgb(0.15, 0.15, 0.15), indent = 0) => {
    for (const line of lines(text, size, width - margin * 2 - indent)) {
      if (y < 52) newPage();
      page.drawText(line, { x: margin + indent, y, size, font: isBold ? bold : regular, color });
      y -= size + 4;
    }
  };

  draw("BrandIQ Report Catalogue", 22, true, rgb(0.38, 0.08, 0.48));
  draw("Lifecycle, customer-experience, operational, and revenue reporting guide", 11);
  draw(`Generated from the canonical registry | ${brandIqReportCatalogue.length} reports`, 9);
  y -= 12;
  for (const theme of [...new Set(brandIqReportCatalogue.map((report) => report.theme))]) {
    draw(theme, 16, true, rgb(0.38, 0.08, 0.48));
    y -= 3;
    for (const report of brandIqReportCatalogue.filter((item) => item.theme === theme)) {
      draw(report.title, 12, true);
      draw(report.purpose, 9);
      draw(`Availability: ${report.availability} | Cadence: ${report.cadence} | Freshness: ${report.freshness}`, 8);
      draw(`Filters: ${report.filters.join("; ")}`, 8);
      draw(`Comparison: ${report.comparison}`, 8);
      draw(`Sources: ${report.sources.join("; ")}`, 8);
      draw(`Privacy: ${report.privacy}`, 8);
      draw("Fields and calculations", 9, true);
      for (const field of report.fields) {
        draw(`${field.label}: ${field.definition} Formula: ${field.formula}. Source: ${field.source}. Freshness: ${field.freshness}.`, 8, false, rgb(0.2, 0.2, 0.2), 10);
      }
      y -= 10;
    }
  }
  return Buffer.from(await doc.save());
}
