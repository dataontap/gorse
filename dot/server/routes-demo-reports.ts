// Task #575 — Demo report downloads.
//
// Admin-gated endpoints that render a demo/sample version of any report
// surface (BrandIQ canned reports & insight sections, BI monthly report,
// CDR export, coverage reporting) as a watermarked PDF or CSV. Content
// comes exclusively from shared/demo-reports.ts — no real database data.

import { Router } from "express";
import {
  DEMO_REPORT_WATERMARK,
  getDemoReportDefinition,
  type DemoReportDefinition,
} from "@shared/demo-reports";
import { requireAdmin } from "./middleware/auth";

const router = Router();
router.use(requireAdmin);

function csvEscape(v: string | number): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildDemoCsv(def: DemoReportDefinition): string {
  const lines: string[] = [];
  lines.push(`# ${DEMO_REPORT_WATERMARK}`);
  lines.push(`# ${def.title} — ${def.surface}`);
  lines.push(`# ${def.description}`);
  lines.push(`# What's possible: ${def.capabilities.join("; ")}`);
  lines.push(def.columns.map((c) => csvEscape(c.label)).join(","));
  for (const row of def.sampleRows) {
    lines.push(def.columns.map((c) => csvEscape(row[c.key] ?? "")).join(","));
  }
  return lines.join("\n") + "\n";
}

async function buildDemoPdf(def: DemoReportDefinition): Promise<Buffer> {
  const { PDFDocument, StandardFonts, rgb, degrees } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle(`${def.title} — Demo Report (Sample Data)`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

  const pageW = 792; // landscape letter so wide tables fit
  const pageH = 612;
  const left = 46;
  const right = pageW - 46;
  const maxW = right - left;

  let page = doc.addPage([pageW, pageH]);
  let y = pageH - 54;

  const stampWatermark = (p: typeof page) => {
    p.drawText("SAMPLE DATA", {
      x: pageW / 2 - 190,
      y: pageH / 2 - 60,
      size: 64,
      font: bold,
      color: rgb(0.93, 0.82, 0.94),
      rotate: degrees(24),
      opacity: 0.5,
    });
    p.drawText(DEMO_REPORT_WATERMARK, {
      x: left,
      y: 24,
      size: 8,
      font: italic,
      color: rgb(0.55, 0.3, 0.6),
    });
  };
  stampWatermark(page);

  const newPage = () => {
    page = doc.addPage([pageW, pageH]);
    y = pageH - 54;
    stampWatermark(page);
  };

  const wrap = (text: string, sz: number, f: typeof font, width = maxW): string[] => {
    const words = String(text).split(/\s+/);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const test = cur ? cur + " " + w : w;
      if (f.widthOfTextAtSize(test, sz) > width) {
        if (cur) lines.push(cur);
        cur = w;
      } else cur = test;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  };

  const drawText = (text: string, sz: number, f: typeof font, color = rgb(0.12, 0.12, 0.12), indent = 0) => {
    for (const ln of wrap(text, sz, f, maxW - indent)) {
      if (y - (sz + 4) < 44) newPage();
      page.drawText(ln, { x: left + indent, y, size: sz, font: f, color });
      y -= sz + 4;
    }
  };

  // Header
  drawText(def.title, 20, bold, rgb(0.55, 0.12, 0.6));
  y -= 2;
  drawText(`Demo Report — ${def.surface}`, 11, italic, rgb(0.4, 0.4, 0.4));
  y -= 6;
  drawText(def.description, 10, font);
  y -= 8;

  // Capabilities
  drawText("What's possible with this report", 13, bold);
  y -= 2;
  for (const cap of def.capabilities) drawText(`•  ${cap}`, 10, font, rgb(0.2, 0.2, 0.2), 8);
  y -= 8;

  // Field descriptions
  drawText("Report fields", 13, bold);
  y -= 2;
  for (const col of def.columns) {
    drawText(`${col.label} — ${col.description}`, 9.5, font, rgb(0.2, 0.2, 0.2), 8);
  }
  y -= 10;

  // Sample data table
  drawText("Sample data (fabricated)", 13, bold);
  y -= 4;
  const colCount = def.columns.length;
  const colW = maxW / colCount;
  const cell = (text: string, x: number, sz: number, f: typeof font) => {
    let s = String(text ?? "");
    while (s.length > 1 && f.widthOfTextAtSize(s, sz) > colW - 6) s = s.slice(0, -1);
    page.drawText(s, { x, y, size: sz, font: f, color: rgb(0.15, 0.15, 0.15) });
  };

  if (y - 16 < 44) newPage();
  def.columns.forEach((c, i) => cell(c.label, left + i * colW, 8, bold));
  y -= 12;
  page.drawLine({
    start: { x: left, y: y + 6 },
    end: { x: right, y: y + 6 },
    thickness: 0.7,
    color: rgb(0.6, 0.6, 0.6),
  });
  for (const row of def.sampleRows) {
    if (y - 12 < 44) {
      newPage();
      def.columns.forEach((c, i) => cell(c.label, left + i * colW, 8, bold));
      y -= 12;
    }
    def.columns.forEach((c, i) => cell(String(row[c.key] ?? ""), left + i * colW, 8, font));
    y -= 12;
  }

  const bytes = await doc.save();
  return Buffer.from(bytes);
}

router.get("/:key", async (req, res) => {
  try {
    const def = getDemoReportDefinition(req.params.key);
    if (!def) return res.status(404).json({ message: "Unknown demo report" });
    const format = String(req.query.format || "pdf").toLowerCase();
    const baseName = `demo-report-${def.key}`;
    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${baseName}.csv"`);
      return res.end(buildDemoCsv(def));
    }
    if (format === "pdf") {
      const buf = await buildDemoPdf(def);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${baseName}.pdf"`);
      return res.end(buf);
    }
    res.status(400).json({ message: "format must be pdf or csv" });
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "demo report failed" });
  }
});

export default router;
