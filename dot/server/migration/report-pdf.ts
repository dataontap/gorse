/**
 * Fixed-layout renderer for the migration project operational reference.
 *
 * A migration report normally has a stable twenty-page shape, with one page
 * per section. Cohort/source inventories are the deliberate exception:
 * bounded inventories can expand into compact continuation pages so every
 * inventory record remains visible. If any other section cannot fit its page,
 * rendering fails with a capacity error rather than silently dropping data.
 */

import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from "pdf-lib";
import type { MigrationProjectReport } from "./report-snapshot";

export const MIGRATION_REPORT_PDF_PAGE_COUNT = 20;

/**
 * Backend/snapshot capacity contract for this fixed layout.
 *
 * Character limits are an inexpensive early guard.  The renderer also checks
 * measured line counts, since a short string in a wide script can occupy more
 * space than a long ASCII string.  Keep these limits in step with the
 * snapshot/report API rather than relying on clipping or ellipses.
 */
export const MIGRATION_REPORT_PDF_LAYOUT_CAPACITY = Object.freeze({
  pageCount: MIGRATION_REPORT_PDF_PAGE_COUNT,
  maxSections: MIGRATION_REPORT_PDF_PAGE_COUNT,
  maxProjectNameCharacters: 160,
  maxProjectIdCharacters: 96,
  maxReportIdCharacters: 96,
  maxTemplateVersionCharacters: 64,
  maxTimestampCharacters: 96,
  maxSectionTitleCharacters: 180,
  maxSectionKickerCharacters: 120,
  maxSectionSummaryCharacters: 900,
  maxBulletsPerSection: 5,
  maxBulletCharacters: 360,
  maxRowsPerSection: 5,
  maxInventoryRows: 100,
  inventoryRowsPerPage: 50,
  inventoryColumns: 2,
  inventoryMinimumFontSize: 8,
  maxRowLabelCharacters: 140,
  maxRowValueCharacters: 640,
  maxFlowStepsPerSection: 8,
  maxFlowStepCharacters: 120,
  maxTitleLines: 2,
  maxKickerLines: 1,
  maxSummaryLines: 3,
  maxBulletLines: 2,
  maxFlowStepLines: 2,
  maxRowLabelLines: 1,
  maxRowValueLines: 2,
});

// Compatibility alias for backend collectors that use "capacity" terminology.
export const MIGRATION_REPORT_PDF_CAPACITY = MIGRATION_REPORT_PDF_LAYOUT_CAPACITY;

// A short alias is useful to callers that only need the page count.
export const REPORT_PDF_PAGE_COUNT = MIGRATION_REPORT_PDF_PAGE_COUNT;

const PAGE_WIDTH = 792;
const PAGE_HEIGHT = 612;
const MARGIN_LEFT = 42;
const MARGIN_RIGHT = 750;
const BODY_WIDTH = MARGIN_RIGHT - MARGIN_LEFT;

const COLORS = {
  navy: rgb(0.035, 0.105, 0.17),
  navyMid: rgb(0.075, 0.19, 0.27),
  teal: rgb(0.04, 0.62, 0.62),
  tealSoft: rgb(0.71, 0.91, 0.89),
  cyan: rgb(0.19, 0.76, 0.78),
  canvas: rgb(0.955, 0.972, 0.978),
  paper: rgb(1, 1, 1),
  ink: rgb(0.08, 0.14, 0.18),
  muted: rgb(0.34, 0.43, 0.47),
  hairline: rgb(0.82, 0.87, 0.88),
  paleTeal: rgb(0.91, 0.97, 0.965),
  paleNavy: rgb(0.91, 0.94, 0.955),
  white: rgb(1, 1, 1),
} as const;

type ReportSection = MigrationProjectReport["sections"][number];

type ValidatedSection = {
  title: string;
  kicker: string;
  summary: string;
  bullets: string[];
  rows: Array<[string, string]>;
  flow: string[];
};

type ValidatedReport = {
  reportId: string;
  templateVersion: string;
  generatedAt: string;
  dataAsOf: string;
  projectName: string;
  projectId: string;
  sections: ValidatedSection[];
};

type RenderPagePlan =
  | {
      kind: "section";
      section: ValidatedSection;
      sectionNumber: number;
      denseRowsContinuation: boolean;
      denseBulletsContinuation: boolean;
    }
  | {
      kind: "inventory";
      section: ValidatedSection;
      sectionNumber: number;
      rowStart: number;
      rowEnd: number;
      partNumber: number;
      partCount: number;
    }
  | {
      kind: "rows";
      section: ValidatedSection;
      sectionNumber: number;
      rowStart: number;
      rowEnd: number;
      partNumber: number;
      partCount: number;
    }
  | {
      kind: "bullets";
      section: ValidatedSection;
      sectionNumber: number;
    };

type Fonts = {
  regular: PDFFont;
  bold: PDFFont;
  oblique: PDFFont;
};

/**
 * Standard PDF fonts are WinAnsi, not Unicode fonts.  We retain every input
 * code point: normal WinAnsi characters are emitted directly, common
 * typographic symbols are made ASCII-readable, and anything else is rendered
 * as a visible U+XXXX token.  This avoids pdf-lib's encoding exception and,
 * importantly, never drops an operational value without a visible marker.
 */
function safePdfText(value: string, font: PDFFont): string {
  const replacements: Record<string, string> = {
    "\u00a0": " ",
    "\u2010": "-",
    "\u2011": "-",
    "\u2012": "-",
    "\u2013": "-",
    "\u2014": "--",
    "\u2018": "'",
    "\u2019": "'",
    "\u201a": "'",
    "\u201c": '"',
    "\u201d": '"',
    "\u201e": '"',
    "\u2026": "...",
    "\u2022": "*",
    "\u2023": ">",
    "\u2192": "->",
    "\u2190": "<-",
    "\u21d2": "=>",
    "\u21d0": "<=",
    "\u00d7": "x",
    "\u00b7": ".",
    "\u2212": "-",
    "\u2264": "<=",
    "\u2265": ">=",
    "\u2248": "~=",
    "\u00b0": " deg",
  };

  const normalized = value
    .normalize("NFKD")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/\n/g, " ");
  let output = "";

  for (const character of normalized) {
    if (/\p{M}/u.test(character)) {
      // NFKD leaves combining marks after decomposing accented Latin text.
      // The base character is retained, so removing only the mark is safe.
      continue;
    }
    const replacement = replacements[character] ?? character;
    for (const replacementCharacter of replacement) {
      if (replacementCharacter === " ") {
        output += " ";
        continue;
      }
      try {
        // encodeText is the authoritative capability check for the selected
        // standard font (and is safer than maintaining a second encoding map).
        font.encodeText(replacementCharacter);
        output += replacementCharacter;
      } catch {
        const codePoint = replacementCharacter.codePointAt(0) ?? 0;
        output += `<U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}>`;
      }
    }
  }

  return output.replace(/\s+/g, " ").trim();
}

function failCapacity(message: string): never {
  throw new Error(`Migration report PDF layout capacity exceeded: ${message}`);
}

function isInventorySection(title: string, sectionIndex = -1): boolean {
  // The snapshot deliberately uses stable human-readable section titles. The
  // broader match also keeps this renderer compatible with a future source
  // inventory title without coupling it to a database field. The current
  // backend contract reserves zero-based section index 3 for its compact
  // inventory, so retain that positional compatibility while it transitions.
  return /\binventory\b/i.test(title) || sectionIndex === 3;
}

function requireString(value: unknown, label: string, maxCharacters: number): string {
  if (typeof value !== "string") {
    throw new Error(`Migration report PDF input error: ${label} must be a string`);
  }
  if (value.length > maxCharacters) {
    failCapacity(`${label} has ${value.length} characters; maximum is ${maxCharacters}`);
  }
  return value;
}

function validateReport(report: MigrationProjectReport): ValidatedReport {
  if (!report || typeof report !== "object") {
    throw new Error("Migration report PDF input error: report must be an object");
  }

  const input = report as unknown as Record<string, unknown>;
  const sectionInput = input.sections;
  if (!Array.isArray(sectionInput)) {
    throw new Error("Migration report PDF input error: sections must be an array");
  }
  if (sectionInput.length > MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxSections) {
    failCapacity(
      `sections has ${sectionInput.length} entries; maximum is ${MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxSections}`,
    );
  }

  const sections: ValidatedSection[] = sectionInput.map((rawSection, index) => {
    if (!rawSection || typeof rawSection !== "object") {
      throw new Error(`Migration report PDF input error: sections[${index}] must be an object`);
    }
    const section = rawSection as Record<string, unknown>;
    const title = requireString(
      section.title,
      `sections[${index}].title`,
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxSectionTitleCharacters,
    );
    const inventorySection = isInventorySection(title, index);
    const bulletsValue = section.bullets;
    if (!Array.isArray(bulletsValue)) {
      throw new Error(`Migration report PDF input error: sections[${index}].bullets must be an array`);
    }
    if (bulletsValue.length > MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxBulletsPerSection) {
      failCapacity(
        `sections[${index}].bullets has ${bulletsValue.length} entries; maximum is ${MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxBulletsPerSection}`,
      );
    }
    const bullets = bulletsValue.map((bullet, bulletIndex) =>
      requireString(
        bullet,
        `sections[${index}].bullets[${bulletIndex}]`,
        MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxBulletCharacters,
      ),
    );

    const rowsValue = section.rows;
    if (rowsValue !== undefined && !Array.isArray(rowsValue)) {
      throw new Error(`Migration report PDF input error: sections[${index}].rows must be an array`);
    }
    const rowValues = (rowsValue ?? []) as unknown[];
    const maxRows = inventorySection
      ? MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxInventoryRows
      : MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxRowsPerSection;
    if (rowValues.length > maxRows) {
      failCapacity(
        `sections[${index}].rows has ${rowValues.length} entries; maximum is ${maxRows}`,
      );
    }
    const rows: Array<[string, string]> = rowValues.map((row, rowIndex) => {
      if (!Array.isArray(row) || row.length !== 2) {
        throw new Error(
          `Migration report PDF input error: sections[${index}].rows[${rowIndex}] must be a [label, value] tuple`,
        );
      }
      return [
        requireString(
          row[0],
          `sections[${index}].rows[${rowIndex}][0]`,
          MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxRowLabelCharacters,
        ),
        requireString(
          row[1],
          `sections[${index}].rows[${rowIndex}][1]`,
          MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxRowValueCharacters,
        ),
      ];
    });

    const flowValue = section.flow;
    if (flowValue !== undefined && !Array.isArray(flowValue)) {
      throw new Error(`Migration report PDF input error: sections[${index}].flow must be an array`);
    }
    const flowValues = (flowValue ?? []) as unknown[];
    if (flowValues.length > MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxFlowStepsPerSection) {
      failCapacity(
        `sections[${index}].flow has ${flowValues.length} steps; maximum is ${MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxFlowStepsPerSection}`,
      );
    }
    const flow = flowValues.map((step, stepIndex) =>
      requireString(
        step,
        `sections[${index}].flow[${stepIndex}]`,
        MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxFlowStepCharacters,
      ),
    );

    return {
      title,
      kicker: requireString(
        section.kicker,
        `sections[${index}].kicker`,
        MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxSectionKickerCharacters,
      ),
      summary: requireString(
        section.summary,
        `sections[${index}].summary`,
        MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxSectionSummaryCharacters,
      ),
      bullets,
      rows,
      flow,
    };
  });

  return {
    reportId: requireString(
      input.reportId,
      "reportId",
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxReportIdCharacters,
    ),
    templateVersion: requireString(
      input.templateVersion,
      "templateVersion",
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxTemplateVersionCharacters,
    ),
    generatedAt: requireString(
      input.generatedAt,
      "generatedAt",
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxTimestampCharacters,
    ),
    dataAsOf: requireString(
      input.dataAsOf,
      "dataAsOf",
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxTimestampCharacters,
    ),
    projectName: requireString(
      input.projectName,
      "projectName",
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxProjectNameCharacters,
    ),
    projectId: requireString(
      input.projectId,
      "projectId",
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxProjectIdCharacters,
    ),
    sections,
  };
}

function wrapText(
  value: string,
  font: PDFFont,
  size: number,
  width: number,
  maxLines: number,
  label: string,
): string[] {
  const text = safePdfText(value, font);
  if (!text) return [""];
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];

  const pushLine = (line: string) => {
    if (line) lines.push(line);
    if (lines.length > maxLines) {
      failCapacity(`${label} needs more than ${maxLines} lines at ${size}pt`);
    }
  };

  for (const word of words) {
    const current = lines.length > 0 ? lines[lines.length - 1] : "";
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) {
      if (lines.length === 0) lines.push(candidate);
      else lines[lines.length - 1] = candidate;
      continue;
    }

    if (current) {
      // The existing line is full; start this word on a new line.
      lines[lines.length - 1] = current;
    }

    let remainder = word;
    while (remainder) {
      let fragment = "";
      for (const character of remainder) {
        const next = fragment + character;
        if (font.widthOfTextAtSize(next, size) > width) break;
        fragment = next;
      }
      if (!fragment) {
        failCapacity(`${label} contains a token too wide for its column`);
      }
      remainder = remainder.slice(fragment.length);
      pushLine(fragment);
    }
  }

  // The loop above writes into the current last line for regular words.  A
  // single empty input was handled at the top; this protects against an
  // unexpected all-whitespace normalization without changing semantics.
  return lines.length ? lines : [""];
}

function drawWrappedText(
  page: PDFPage,
  value: string,
  options: {
    x: number;
    y: number;
    width: number;
    size: number;
    lineHeight: number;
    font: PDFFont;
    color: ReturnType<typeof rgb>;
    maxLines: number;
    label: string;
    align?: "left" | "center" | "right";
  },
): number {
  const lines = wrapText(
    value,
    options.font,
    options.size,
    options.width,
    options.maxLines,
    options.label,
  );
  lines.forEach((line, index) => {
    const lineWidth = options.font.widthOfTextAtSize(line, options.size);
    let x = options.x;
    if (options.align === "center") x = options.x + (options.width - lineWidth) / 2;
    if (options.align === "right") x = options.x + options.width - lineWidth;
    page.drawText(line, {
      x,
      y: options.y - index * options.lineHeight,
      size: options.size,
      font: options.font,
      color: options.color,
    });
  });
  return options.y - lines.length * options.lineHeight;
}

function drawPanel(page: PDFPage, x: number, y: number, width: number, height: number): void {
  page.drawRectangle({
    x,
    y,
    width,
    height,
    color: COLORS.paper,
    borderColor: COLORS.hairline,
    borderWidth: 0.8,
  });
}

function drawHeader(
  page: PDFPage,
  report: ValidatedReport,
  pageNumber: number,
  pageCount: number,
  fonts: Fonts,
): void {
  page.drawRectangle({
    x: 0,
    y: 0,
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
    color: COLORS.canvas,
  });
  page.drawRectangle({
    x: 0,
    y: PAGE_HEIGHT - 112,
    width: PAGE_WIDTH,
    height: 112,
    color: COLORS.navy,
  });
  page.drawRectangle({
    x: 0,
    y: PAGE_HEIGHT - 112,
    width: PAGE_WIDTH,
    height: 5,
    color: COLORS.teal,
  });

  // A restrained control-room mark: no external logo/image dependency.
  page.drawRectangle({ x: 42, y: 569, width: 24, height: 24, color: COLORS.teal });
  page.drawCircle({ x: 54, y: 581, size: 7, color: COLORS.navy });
  page.drawCircle({ x: 54, y: 581, size: 2.5, color: COLORS.cyan });
  page.drawText("MIGRATION CONTROL", {
    x: 76,
    y: 583,
    size: 8.5,
    font: fonts.bold,
    color: COLORS.tealSoft,
  });
  page.drawText(`OPERATIONAL REFERENCE  /  ${safePdfText(report.templateVersion, fonts.regular)}`, {
    x: 76,
    y: 568,
    size: 7.5,
    font: fonts.regular,
    color: rgb(0.7, 0.78, 0.81),
  });

  const projectNameLines = wrapText(
    report.projectName,
    fonts.bold,
    18,
    480,
    2,
    "projectName in header",
  );
  projectNameLines.forEach((line, index) => {
    page.drawText(line, {
      x: MARGIN_LEFT,
      y: 547 - index * 21,
      size: 18,
      font: fonts.bold,
      color: COLORS.white,
    });
  });
  page.drawText("MIGRATION PROJECT", {
    x: MARGIN_LEFT,
    y: 511,
    size: 7.5,
    font: fonts.bold,
    color: COLORS.tealSoft,
  });

  const metadataX = 560;
  const metadata = [
    ["PROJECT ID", report.projectId],
    ["REPORT ID", report.reportId],
    ["DATA AS OF", report.dataAsOf],
    ["GENERATED", report.generatedAt],
  ] as const;
  metadata.forEach(([label, value], index) => {
    const y = 549 - index * 14;
    page.drawText(label, {
      x: metadataX,
      y,
      size: 6.3,
      font: fonts.bold,
      color: rgb(0.53, 0.67, 0.71),
    });
    const safeValue = safePdfText(value, fonts.regular);
    const valueWidth = fonts.regular.widthOfTextAtSize(safeValue, 7.2);
    if (valueWidth > 170) {
      failCapacity(`${label.toLowerCase()} is too wide for the header metadata column`);
    }
    page.drawText(safeValue, {
      x: PAGE_WIDTH - 42 - valueWidth,
      y,
      size: 7.2,
      font: fonts.regular,
      color: COLORS.white,
    });
  });

  // Page index is in the header as well as the required footer, making a
  // printed page easy to identify when separated from the report.
  page.drawText(`${String(pageNumber).padStart(2, "0")} / ${pageCount}`, {
    x: PAGE_WIDTH - 117,
    y: 579,
    size: 10,
    font: fonts.bold,
    color: COLORS.tealSoft,
  });
}

function drawFooter(
  page: PDFPage,
  report: ValidatedReport,
  pageNumber: number,
  pageCount: number,
  fonts: Fonts,
): void {
  page.drawLine({
    start: { x: MARGIN_LEFT, y: 40 },
    end: { x: MARGIN_RIGHT, y: 40 },
    thickness: 0.8,
    color: COLORS.hairline,
  });
  page.drawText("CONFIDENTIAL  /  INTERNAL OPERATIONAL REFERENCE", {
    x: MARGIN_LEFT,
    y: 24,
    size: 7,
    font: fonts.bold,
    color: COLORS.navyMid,
  });
  const generated = `GENERATED ${safePdfText(report.generatedAt, fonts.regular)}`;
  page.drawText(generated, {
    x: 310,
    y: 24,
    size: 7,
    font: fonts.regular,
    color: COLORS.muted,
  });
  const pageLabel = `REPORT ${safePdfText(report.reportId, fonts.regular)}  /  PAGE ${pageNumber}/${pageCount}`;
  const pageLabelWidth = fonts.regular.widthOfTextAtSize(pageLabel, 7);
  if (pageLabelWidth > 270) {
    failCapacity("report ID is too wide for the footer page label");
  }
  page.drawText(pageLabel, {
    x: MARGIN_RIGHT - pageLabelWidth,
    y: 24,
    size: 7,
    font: fonts.regular,
    color: COLORS.muted,
  });
}

function drawSummary(
  page: PDFPage,
  section: ValidatedSection,
  fonts: Fonts,
): void {
  const x = MARGIN_LEFT;
  const top = 391;
  const bottom = 315;
  drawPanel(page, x, bottom, BODY_WIDTH, top - bottom);
  page.drawRectangle({ x, y: bottom, width: 5, height: top - bottom, color: COLORS.teal });
  page.drawText("EXECUTIVE SIGNAL", {
    x: x + 20,
    y: 373,
    size: 7,
    font: fonts.bold,
    color: COLORS.teal,
  });
  const summaryBottom = drawWrappedText(page, section.summary || "No summary supplied for this section.", {
    x: x + 20,
    y: 356,
    width: BODY_WIDTH - 40,
    size: 10.5,
    lineHeight: 13.5,
    font: fonts.regular,
    color: COLORS.ink,
    maxLines: MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxSummaryLines,
    label: "section summary",
  });
  if (summaryBottom < bottom + 7) {
    failCapacity("section summary reaches the summary panel boundary");
  }
}

/**
 * Inventory sections use the full body as a two-column register.  A compact
 * row is intentionally kept to one line at 8pt: the backend's inventory
 * contract is alias/status/version/count, and a wrapped value would make a
 * 100-row register ambiguous.  Overflow is reported rather than clipped.
 */
function drawInventoryPage(
  page: PDFPage,
  report: ValidatedReport,
  section: ValidatedSection,
  sectionNumber: number,
  pageNumber: number,
  pageCount: number,
  fonts: Fonts,
  rowStart: number,
  rowEnd: number,
  partNumber: number,
  partCount: number,
): void {
  drawHeader(page, report, pageNumber, pageCount, fonts);
  page.drawText(
    `SECTION ${String(sectionNumber).padStart(2, "0")}  /  INVENTORY REGISTER`,
    {
      x: MARGIN_LEFT,
      y: 486,
      size: 7,
      font: fonts.bold,
      color: COLORS.teal,
    },
  );
  const continuation = partNumber > 1 ? ` / CONTINUATION ${partNumber}` : "";
  const title = `${section.title}${continuation}`;
  const titleLines = wrapText(title, fonts.bold, 18, BODY_WIDTH, 2, "inventory title");
  titleLines.forEach((line, index) => {
    page.drawText(line, {
      x: MARGIN_LEFT,
      y: 462 - index * 20,
      size: 18,
      font: fonts.bold,
      color: COLORS.navy,
    });
  });
  page.drawText(
    `${section.kicker || "INVENTORY"}  /  ${rowStart + 1}-${rowEnd} OF ${section.rows.length}`,
    {
      x: MARGIN_LEFT,
      y: titleLines.length === 1 ? 440 : 420,
      size: 7.7,
      font: fonts.bold,
      color: COLORS.muted,
    },
  );
  page.drawLine({
    start: { x: MARGIN_LEFT, y: titleLines.length === 1 ? 429 : 409 },
    end: { x: MARGIN_LEFT + 44, y: titleLines.length === 1 ? 429 : 409 },
    thickness: 3,
    color: COLORS.teal,
  });

  // The first inventory page retains the prose and evidence notes from the
  // snapshot. Continuation pages use the extra vertical room for rows.
  const firstPage = partNumber === 1;
  const summaryTop = titleLines.length === 1 ? 420 : 400;
  const summaryBottom = firstPage ? summaryTop - 64 : summaryTop;
  if (firstPage) {
    drawPanel(page, MARGIN_LEFT, summaryBottom, BODY_WIDTH, summaryTop - summaryBottom);
    page.drawRectangle({
      x: MARGIN_LEFT,
      y: summaryBottom,
      width: 5,
      height: summaryTop - summaryBottom,
      color: COLORS.teal,
    });
    page.drawText("INVENTORY SIGNAL", {
      x: MARGIN_LEFT + 20,
      y: summaryTop - 18,
      size: 7,
      font: fonts.bold,
      color: COLORS.teal,
    });
    const summaryBottomText = drawWrappedText(page, section.summary || "No inventory summary supplied.", {
      x: MARGIN_LEFT + 20,
      y: summaryTop - 34,
      width: BODY_WIDTH - 40,
      size: 9.5,
      lineHeight: 11,
      font: fonts.regular,
      color: COLORS.ink,
      maxLines: 2,
      label: "inventory summary",
    });
    if (summaryBottomText < summaryBottom + 7) {
      failCapacity("inventory summary reaches the summary panel boundary");
    }
  }

  const notesTop = firstPage ? summaryBottom - 7 : summaryTop - 16;
  const notesHeight = firstPage ? 42 : 0;
  if (firstPage) {
    drawPanel(page, MARGIN_LEFT, notesTop - notesHeight, BODY_WIDTH, notesHeight);
    page.drawText("REGISTER NOTES", {
      x: MARGIN_LEFT + 15,
      y: notesTop - 15,
      size: 6.8,
      font: fonts.bold,
      color: COLORS.teal,
    });
    const notes = section.bullets.length
      ? section.bullets
      : ["No inventory notes supplied for this section."];
    notes.forEach((note, index) => {
      const column = index % 2;
      const row = Math.floor(index / 2);
      const noteWidth = BODY_WIDTH / 2 - 30;
      const noteX = MARGIN_LEFT + 28 + column * (BODY_WIDTH / 2);
      const noteY = notesTop - 26 - row * 8.2;
      const lines = wrapText(note, fonts.regular, 7.2, noteWidth, 1, `inventory note ${index + 1}`);
      page.drawCircle({
        x: noteX - 10,
        y: noteY + 1,
        size: 2.2,
        color: index % 2 === 0 ? COLORS.teal : COLORS.navyMid,
      });
      page.drawText(lines[0], {
        x: noteX,
        y: noteY,
        size: 7.2,
        font: fonts.regular,
        color: COLORS.ink,
      });
    });
  }

  const tableTop = firstPage
    ? notesTop - notesHeight - 8
    : summaryTop - 23;
  const tableBottom = 57;
  const tableHeight = tableTop - tableBottom;
  drawPanel(page, MARGIN_LEFT, tableBottom, BODY_WIDTH, tableHeight);
  page.drawText("ALIAS", {
    x: MARGIN_LEFT + 12,
    y: tableTop - 15,
    size: 7.2,
    font: fonts.bold,
    color: COLORS.teal,
  });
  page.drawText("STATUS / FROZEN VERSION / COUNT", {
    x: MARGIN_LEFT + 126,
    y: tableTop - 15,
    size: 7.2,
    font: fonts.bold,
    color: COLORS.muted,
  });
  page.drawText(
    partCount > 1
      ? "FORMAT NOTE: Complete inventory register expands the standard twenty-page report."
      : "Complete bounded inventory register",
    {
      x: MARGIN_RIGHT - 340,
      y: tableTop - 15,
      size: 6.2,
      font: fonts.oblique,
      color: COLORS.muted,
    },
  );
  page.drawLine({
    start: { x: MARGIN_LEFT + 10, y: tableTop - 22 },
    end: { x: MARGIN_RIGHT - 10, y: tableTop - 22 },
    thickness: 0.75,
    color: COLORS.hairline,
  });

  const tableWidth = BODY_WIDTH;
  const columnGap = 14;
  const columnWidth = (tableWidth - columnGap) / 2;
  const rowsPerColumn = Math.ceil((rowEnd - rowStart) / 2);
  const rowHeight = (tableHeight - 27) / Math.max(1, rowsPerColumn);
  const fontSize = MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.inventoryMinimumFontSize;
  if (fontSize < 8 || rowHeight < 8.3) {
    failCapacity("inventory rows cannot retain the minimum 8pt register type");
  }
  const leftX = MARGIN_LEFT;
  const rightX = MARGIN_LEFT + columnWidth + columnGap;
  for (let localIndex = 0; localIndex < rowEnd - rowStart; localIndex++) {
    const columnIndex = localIndex >= rowsPerColumn ? 1 : 0;
    const rowIndex = columnIndex === 0
      ? rowStart + localIndex
      : rowStart + rowsPerColumn + localIndex - rowsPerColumn;
    if (rowIndex >= rowEnd) continue;
    const rowX = columnIndex === 0 ? leftX : rightX;
    const rowY = tableTop - 31 - (columnIndex === 0 ? localIndex : localIndex - rowsPerColumn) * rowHeight;
    const [label, value] = section.rows[rowIndex];
    const labelWidth = columnWidth * 0.31;
    const valueWidth = columnWidth - labelWidth - 18;
    const labelLines = wrapText(label, fonts.bold, fontSize, labelWidth, 1, `inventory row ${rowIndex + 1} alias`);
    const valueLines = wrapText(value, fonts.regular, fontSize, valueWidth, 1, `inventory row ${rowIndex + 1} value`);
    page.drawText(labelLines[0], {
      x: rowX + 10,
      y: rowY,
      size: fontSize,
      font: fonts.bold,
      color: COLORS.navyMid,
    });
    page.drawText(valueLines[0], {
      x: rowX + 10 + labelWidth,
      y: rowY,
      size: fontSize,
      font: fonts.regular,
      color: COLORS.ink,
    });
    page.drawLine({
      start: { x: rowX + 10, y: rowY - 3.5 },
      end: { x: rowX + columnWidth - 10, y: rowY - 3.5 },
      thickness: 0.35,
      color: COLORS.hairline,
    });
  }
  drawFooter(page, report, pageNumber, pageCount, fonts);
}

function drawFlow(page: PDFPage, section: ValidatedSection, fonts: Fonts): void {
  if (section.flow.length === 0) return;
  const x = MARGIN_LEFT;
  const top = 303;
  const bottom = 207;
  drawPanel(page, x, bottom, BODY_WIDTH, top - bottom);
  page.drawText("CONTROL FLOW", {
    x: x + 20,
    y: 286,
    size: 7,
    font: fonts.bold,
    color: COLORS.teal,
  });
  page.drawText("EXECUTION PATH", {
    x: MARGIN_RIGHT - 103,
    y: 286,
    size: 6.7,
    font: fonts.bold,
    color: COLORS.muted,
  });

  if (section.flow.length === 0) {
    page.drawLine({
      start: { x: x + 22, y: 247 },
      end: { x: MARGIN_RIGHT - 22, y: 247 },
      thickness: 1,
      color: COLORS.hairline,
      dashArray: [3, 4],
    });
    page.drawCircle({ x: PAGE_WIDTH / 2, y: 247, size: 14, color: COLORS.paleTeal });
    page.drawText("--", {
      x: PAGE_WIDTH / 2 - 7,
      y: 244,
      size: 8,
      font: fonts.bold,
      color: COLORS.teal,
    });
    drawWrappedText(page, "No flow defined for this section.", {
      x: x + 20,
      y: 224,
      width: BODY_WIDTH - 40,
      size: 8,
      lineHeight: 10,
      font: fonts.oblique,
      color: COLORS.muted,
      maxLines: 1,
      label: "empty flow note",
      align: "center",
    });
    return;
  }

  const stepLeft = x + 12;
  const stepWidth = BODY_WIDTH - 24;
  const gap = 7;
  const boxWidth = (stepWidth - gap * (section.flow.length - 1)) / section.flow.length;
  const boxY = 224;
  const boxHeight = 45;
  section.flow.forEach((step, index) => {
    const boxX = stepLeft + index * (boxWidth + gap);
    if (index < section.flow.length - 1) {
      page.drawLine({
        start: { x: boxX + boxWidth, y: boxY + boxHeight / 2 },
        end: { x: boxX + boxWidth + gap, y: boxY + boxHeight / 2 },
        thickness: 1.4,
        color: COLORS.teal,
      });
      page.drawCircle({
        x: boxX + boxWidth + gap - 2,
        y: boxY + boxHeight / 2,
        size: 2.3,
        color: COLORS.teal,
      });
    }
    page.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxWidth,
      height: boxHeight,
      color: index % 2 === 0 ? COLORS.paleTeal : COLORS.paleNavy,
      borderColor: index % 2 === 0 ? COLORS.teal : COLORS.hairline,
      borderWidth: 0.8,
    });
    page.drawCircle({
      x: boxX + 11,
      y: boxY + boxHeight - 10,
      size: 5,
      color: index % 2 === 0 ? COLORS.teal : COLORS.navyMid,
    });
    page.drawText(String(index + 1).padStart(2, "0"), {
      x: boxX + 8,
      y: boxY + boxHeight - 12.5,
      size: 5.2,
      font: fonts.bold,
      color: COLORS.white,
    });
    drawWrappedText(page, step, {
      x: boxX + 8,
      y: boxY + 23,
      width: boxWidth - 16,
      size: 7.5,
      lineHeight: 9.2,
      font: fonts.bold,
      color: COLORS.navyMid,
      maxLines: MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxFlowStepLines,
      label: `flow step ${index + 1}`,
      align: "center",
    });
  });
}

function drawBullets(
  page: PDFPage,
  section: ValidatedSection,
  fonts: Fonts,
  denseBulletsContinuation = false,
): void {
  const x = MARGIN_LEFT;
  const top = section.flow.length === 0 ? 303 : 194;
  const bottom = 57;
  const width = section.rows.length === 0 ? BODY_WIDTH : 411;
  drawPanel(page, x, bottom, width, top - bottom);
  page.drawText("BULLET POINTS", {
    x: x + 15,
    y: top - 16,
    size: 7,
    font: fonts.bold,
    color: COLORS.teal,
  });
  if (denseBulletsContinuation) {
    drawWrappedText(
      page,
      "Complete control notes continue on the following detail page at readable full-width type.",
      {
        x: x + 15,
        y: top - 79,
        width: width - 30,
        size: 8,
        lineHeight: 10,
        font: fonts.oblique,
        color: COLORS.muted,
        maxLines: 2,
        label: `${section.title} dense bullets note`,
        align: "center",
      },
    );
    return;
  }

  const bullets = section.bullets.length
    ? section.bullets
    : ["No bullet points supplied for this section."];
  const bulletFontSize = section.rows.length === 0 && section.flow.length === 0 ? 9.2 : 8.6;
  const bulletLineHeight = section.rows.length === 0 && section.flow.length === 0 ? 11.7 : 10.3;
  const bulletLineLimit = section.rows.length === 0 && section.flow.length === 0
    ? 6
    : 4;
  let y = top - 34;
  bullets.forEach((bullet, index) => {
    const lines = wrapText(
      bullet,
      fonts.regular,
      bulletFontSize,
      width - 42,
      bulletLineLimit,
      `bullet ${index + 1}`,
    );
    const lineHeight = bulletLineHeight;
    const requiredBottom = y - lines.length * lineHeight;
    if (requiredBottom < bottom + 7) {
      failCapacity(`${section.title} bullet points require more vertical space than the bullet panel provides`);
    }
    page.drawCircle({
      x: x + 18,
      y: y - 3,
      size: 3,
      color: index % 2 === 0 ? COLORS.teal : COLORS.navyMid,
    });
    lines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: x + 30,
        y: y - lineIndex * lineHeight,
        size: bulletFontSize,
        font: fonts.regular,
        color: COLORS.ink,
      });
    });
    y -= lines.length * lineHeight + 5;
  });
}

function drawRows(
  page: PDFPage,
  section: ValidatedSection,
  fonts: Fonts,
  denseRowsContinuation = false,
): void {
  if (section.rows.length === 0) return;
  const x = 465;
  const top = 194;
  const bottom = 57;
  const width = MARGIN_RIGHT - x;
  drawPanel(page, x, bottom, width, top - bottom);
  page.drawText("DATA ROWS", {
    x: x + 15,
    y: 178,
    size: 7,
    font: fonts.bold,
    color: COLORS.teal,
  });
  page.drawText("REFERENCE VALUES", {
    x: MARGIN_RIGHT - 108,
    y: 178,
    size: 6.4,
    font: fonts.bold,
    color: COLORS.muted,
  });

  if (denseRowsContinuation) {
    page.drawLine({
      start: { x: x + 15, y: 126 },
      end: { x: MARGIN_RIGHT - 15, y: 126 },
      thickness: 1,
      color: COLORS.hairline,
      dashArray: [3, 4],
    });
    drawWrappedText(page, "Complete data rows continue on the following detail page at readable full-width type.", {
      x: x + 15,
      y: 115,
      width: width - 30,
      size: 8,
      lineHeight: 10,
      font: fonts.oblique,
      color: COLORS.muted,
      maxLines: 2,
      label: `${section.title} dense rows note`,
      align: "center",
    });
    return;
  }

  if (section.rows.length === 0) {
    page.drawLine({
      start: { x: x + 15, y: 126 },
      end: { x: MARGIN_RIGHT - 15, y: 126 },
      thickness: 1,
      color: COLORS.hairline,
      dashArray: [3, 4],
    });
    drawWrappedText(page, "No data rows supplied for this section.", {
      x: x + 15,
      y: 115,
      width: width - 30,
      size: 8,
      lineHeight: 10,
      font: fonts.oblique,
      color: COLORS.muted,
      maxLines: 2,
      label: "empty rows note",
      align: "center",
    });
    return;
  }

  let y = 160;
  const labelWidth = 90;
  const valueX = x + 111;
  const valueWidth = width - 126;
  section.rows.forEach(([label, value], index) => {
    const labelLines = wrapText(
      label,
      fonts.bold,
      7.8,
      labelWidth,
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxRowLabelLines,
      `${section.title} row ${index + 1} label`,
    );
    const valueLines = wrapText(
      value,
      fonts.regular,
      8.4,
      valueWidth,
      MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxRowValueLines,
      `${section.title} row ${index + 1} value`,
    );
    const rowHeight = Math.max(labelLines.length * 9.2, valueLines.length * 10.1, 14);
    if (y - rowHeight < bottom + 7) {
      failCapacity(`data rows require more vertical space than the data panel provides`);
    }
    labelLines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: x + 15,
        y: y - lineIndex * 9.2,
        size: 7.8,
        font: fonts.bold,
        color: COLORS.muted,
      });
    });
    valueLines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: valueX,
        y: y - lineIndex * 10.1,
        size: 8.4,
        font: fonts.regular,
        color: COLORS.ink,
      });
    });
    page.drawLine({
      start: { x: x + 15, y: y - rowHeight - 3 },
      end: { x: MARGIN_RIGHT - 15, y: y - rowHeight - 3 },
      thickness: 0.55,
      color: COLORS.hairline,
    });
    y -= rowHeight + 3;
  });
}

function drawDenseRowsPage(
  page: PDFPage,
  report: ValidatedReport,
  section: ValidatedSection,
  sectionNumber: number,
  pageNumber: number,
  pageCount: number,
  fonts: Fonts,
  rowStart: number,
  rowEnd: number,
  partNumber: number,
  partCount: number,
): void {
  drawHeader(page, report, pageNumber, pageCount, fonts);
  page.drawText(
    `SECTION ${String(sectionNumber).padStart(2, "0")}  /  DATA DETAIL`,
    {
      x: MARGIN_LEFT,
      y: 486,
      size: 7,
      font: fonts.bold,
      color: COLORS.teal,
    },
  );
  const title = `${section.title} / complete data rows${partCount > 1 ? ` / part ${partNumber} of ${partCount}` : ""}`;
  const titleLines = wrapText(title, fonts.bold, 20, BODY_WIDTH, 2, `${section.title} detail title`);
  titleLines.forEach((line, index) => {
    page.drawText(line, {
      x: MARGIN_LEFT,
      y: 462 - index * 22,
      size: 20,
      font: fonts.bold,
      color: COLORS.navy,
    });
  });
  page.drawText(
    "FULL-WIDTH REFERENCE VALUES  /  CONTINUATION FOR READABILITY",
    {
      x: MARGIN_LEFT,
      y: titleLines.length === 1 ? 437 : 415,
      size: 7.2,
      font: fonts.bold,
      color: COLORS.muted,
    },
  );
  page.drawLine({
    start: { x: MARGIN_LEFT, y: titleLines.length === 1 ? 426 : 404 },
    end: { x: MARGIN_LEFT + 44, y: titleLines.length === 1 ? 426 : 404 },
    thickness: 3,
    color: COLORS.teal,
  });

  const tableTop = titleLines.length === 1 ? 402 : 380;
  const tableBottom = 57;
  const tableHeight = tableTop - tableBottom;
  drawPanel(page, MARGIN_LEFT, tableBottom, BODY_WIDTH, tableHeight);
  page.drawText("FIELD / ALIAS", {
    x: MARGIN_LEFT + 14,
    y: tableTop - 18,
    size: 8,
    font: fonts.bold,
    color: COLORS.teal,
  });
  page.drawText("COMPLETE REFERENCE VALUE", {
    x: MARGIN_LEFT + 170,
    y: tableTop - 18,
    size: 8,
    font: fonts.bold,
    color: COLORS.muted,
  });
  page.drawLine({
    start: { x: MARGIN_LEFT + 12, y: tableTop - 26 },
    end: { x: MARGIN_RIGHT - 12, y: tableTop - 26 },
    thickness: 0.8,
    color: COLORS.hairline,
  });

  let y = tableTop - 42;
  const labelX = MARGIN_LEFT + 14;
  const labelWidth = 140;
  const valueX = MARGIN_LEFT + 170;
  const valueWidth = BODY_WIDTH - 184;
  section.rows.slice(rowStart, rowEnd).forEach(([label, value], index) => {
    const labelLines = wrapText(
      label,
      fonts.bold,
      9,
      labelWidth,
      2,
      `${section.title} detail row ${index + 1} label`,
    );
    const valueLines = wrapText(
      value,
      fonts.regular,
      9.2,
      valueWidth,
      8,
      `${section.title} detail row ${index + 1} value`,
    );
    const rowHeight = Math.max(labelLines.length * 11, valueLines.length * 11, 20);
    if (y - rowHeight < tableBottom + 8) {
      failCapacity(`${section.title} detail rows require another continuation page`);
    }
    labelLines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: labelX,
        y: y - lineIndex * 11,
        size: 9,
        font: fonts.bold,
        color: COLORS.navyMid,
      });
    });
    valueLines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: valueX,
        y: y - lineIndex * 11,
        size: 9.2,
        font: fonts.regular,
        color: COLORS.ink,
      });
    });
    page.drawLine({
      start: { x: MARGIN_LEFT + 12, y: y - rowHeight - 4 },
      end: { x: MARGIN_RIGHT - 12, y: y - rowHeight - 4 },
      thickness: 0.45,
      color: COLORS.hairline,
    });
    y -= rowHeight + 8;
  });
  drawFooter(page, report, pageNumber, pageCount, fonts);
}

function drawDenseBulletsPage(
  page: PDFPage,
  report: ValidatedReport,
  section: ValidatedSection,
  sectionNumber: number,
  pageNumber: number,
  pageCount: number,
  fonts: Fonts,
): void {
  drawHeader(page, report, pageNumber, pageCount, fonts);
  page.drawText(
    `SECTION ${String(sectionNumber).padStart(2, "0")}  /  CONTROL DETAIL`,
    {
      x: MARGIN_LEFT,
      y: 486,
      size: 7,
      font: fonts.bold,
      color: COLORS.teal,
    },
  );
  const title = `${section.title} / complete control notes`;
  const titleLines = wrapText(title, fonts.bold, 20, BODY_WIDTH, 2, `${section.title} bullet detail title`);
  titleLines.forEach((line, index) => {
    page.drawText(line, {
      x: MARGIN_LEFT,
      y: 462 - index * 22,
      size: 20,
      font: fonts.bold,
      color: COLORS.navy,
    });
  });
  page.drawText(
    "FULL-WIDTH CONTROL NOTES  /  CONTINUATION FOR READABILITY",
    {
      x: MARGIN_LEFT,
      y: titleLines.length === 1 ? 437 : 415,
      size: 7.2,
      font: fonts.bold,
      color: COLORS.muted,
    },
  );
  const tableTop = titleLines.length === 1 ? 402 : 380;
  const tableBottom = 57;
  const tableHeight = tableTop - tableBottom;
  drawPanel(page, MARGIN_LEFT, tableBottom, BODY_WIDTH, tableHeight);
  let y = tableTop - 28;
  section.bullets.forEach((bullet, index) => {
    const lines = wrapText(
      bullet,
      fonts.regular,
      9.5,
      BODY_WIDTH - 46,
      6,
      `${section.title} control detail ${index + 1}`,
    );
    const rowHeight = lines.length * 11.5;
    if (y - rowHeight < tableBottom + 12) {
      failCapacity(`${section.title} control notes require another continuation page`);
    }
    page.drawCircle({
      x: MARGIN_LEFT + 20,
      y: y - 4,
      size: 3,
      color: index % 2 === 0 ? COLORS.teal : COLORS.navyMid,
    });
    lines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: MARGIN_LEFT + 34,
        y: y - lineIndex * 11.5,
        size: 9.5,
        font: fonts.regular,
        color: COLORS.ink,
      });
    });
    y -= rowHeight + 10;
  });
  drawFooter(page, report, pageNumber, pageCount, fonts);
}

function drawFlexibleDenseContent(
  page: PDFPage,
  section: ValidatedSection,
  fonts: Fonts,
): void {
  const x = MARGIN_LEFT;
  const top = 194;
  const bottom = 57;
  const width = BODY_WIDTH;
  drawPanel(page, x, bottom, width, top - bottom);
  page.drawText("CONTROL NOTES / COMPACT DATA REGISTER", {
    x: x + 15,
    y: 178,
    size: 7,
    font: fonts.bold,
    color: COLORS.teal,
  });
  const dataText = section.rows.length
    ? `DATA: ${section.rows.map(([label, value]) => `${label} = ${value}`).join("  ·  ")}`
    : "";
  const dataLines = dataText
    ? wrapText(dataText, fonts.regular, 6.8, width - 30, 3, `${section.title} compact data`)
    : [];
  dataLines.forEach((line, index) => {
    page.drawText(line, {
      x: x + 15,
      y: 163 - index * 8.5,
      size: 6.8,
      font: fonts.regular,
      color: COLORS.muted,
    });
  });
  const bulletTop = 151 - dataLines.length * 8.5;
  page.drawLine({
    start: { x: x + 15, y: bulletTop + 7 },
    end: { x: x + width - 15, y: bulletTop + 7 },
    thickness: 0.6,
    color: COLORS.hairline,
  });
  let y = bulletTop - 7;
  section.bullets.forEach((bullet, index) => {
    const lines = wrapText(
      bullet,
      fonts.regular,
      8.2,
      width - 46,
      4,
      `${section.title} compact bullet ${index + 1}`,
    );
    const lineHeight = 9.5;
    if (y - lines.length * lineHeight < bottom + 8) {
      failCapacity(`${section.title} compact content requires a continuation page`);
    }
    page.drawCircle({
      x: x + 18,
      y: y - 3,
      size: 2.8,
      color: index % 2 === 0 ? COLORS.teal : COLORS.navyMid,
    });
    lines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: x + 30,
        y: y - lineIndex * lineHeight,
        size: 8.2,
        font: fonts.regular,
        color: COLORS.ink,
      });
    });
    y -= lines.length * lineHeight + 4;
  });
}

function flexibleDenseFits(section: ValidatedSection, fonts: Fonts): boolean {
  if (
    section.rows.length === 0 ||
    !section.rows.every(([, value]) => value.length <= 100)
  ) return false;
  const dataText = `DATA: ${section.rows.map(([label, value]) => `${label} = ${value}`).join("  ·  ")}`;
  let dataLines: string[];
  try {
    dataLines = wrapText(dataText, fonts.regular, 6.8, BODY_WIDTH - 30, 3, `${section.title} compact data`);
  } catch {
    return false;
  }
  let y = 151 - dataLines.length * 8.5 - 7;
  for (const [index, bullet] of section.bullets.entries()) {
    let lines: string[];
    try {
      lines = wrapText(bullet, fonts.regular, 8.2, BODY_WIDTH - 46, 4, `${section.title} compact bullet ${index + 1}`);
    } catch {
      return false;
    }
    if (y - lines.length * 9.5 < 57 + 8) return false;
    y -= lines.length * 9.5 + 4;
  }
  return true;
}

function drawSectionPage(
  page: PDFPage,
  report: ValidatedReport,
  section: ValidatedSection,
  sectionNumber: number,
  pageNumber: number,
  pageCount: number,
  fonts: Fonts,
  denseRowsContinuation = false,
  denseBulletsContinuation = false,
): void {
  drawHeader(page, report, pageNumber, pageCount, fonts);
  page.drawText(
    `SECTION ${String(sectionNumber).padStart(2, "0")}  /  ${pageCount}`,
    {
      x: MARGIN_LEFT,
      y: 480,
      size: 7,
      font: fonts.bold,
      color: COLORS.teal,
    },
  );

  const kicker = section.kicker || "OPERATIONAL WORKSTREAM";
  const kickerLines = wrapText(
    kicker.toUpperCase(),
    fonts.bold,
    8.3,
    BODY_WIDTH,
    MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxKickerLines,
    "section kicker",
  );
  kickerLines.forEach((line, index) => {
    page.drawText(line, {
      x: MARGIN_LEFT,
      y: 465 - index * 10,
      size: 8.3,
      font: fonts.bold,
      color: COLORS.muted,
    });
  });

  const titleLines = wrapText(
    section.title || "Untitled operational section",
    fonts.bold,
    23,
    BODY_WIDTH,
    MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxTitleLines,
    "section title",
  );
  titleLines.forEach((line, index) => {
    page.drawText(line, {
      x: MARGIN_LEFT,
      y: 446 - index * 25,
      size: 23,
      font: fonts.bold,
      color: COLORS.navy,
    });
  });
  page.drawLine({
    start: { x: MARGIN_LEFT, y: 405 },
    end: { x: MARGIN_LEFT + 44, y: 405 },
    thickness: 3,
    color: COLORS.teal,
  });

  drawSummary(page, section, fonts);
  drawFlow(page, section, fonts);
  const flexibleDenseContent = needsDenseBullets(section, fonts) &&
    flexibleDenseFits(section, fonts);
  if (flexibleDenseContent) {
    drawFlexibleDenseContent(page, section, fonts);
  } else {
    drawBullets(page, section, fonts, denseBulletsContinuation);
    drawRows(page, section, fonts, denseRowsContinuation);
  }
  drawFooter(page, report, pageNumber, pageCount, fonts);
}

function emptySection(sectionNumber: number): ValidatedSection {
  return {
    kicker: "RESERVED REFERENCE PAGE",
    title: `Operational reference page ${String(sectionNumber).padStart(2, "0")}`,
    summary: "This page is reserved for a migration project section. No section data was supplied.",
    bullets: [],
    rows: [],
    flow: [],
  };
}

function needsDenseRows(section: ValidatedSection, fonts: Fonts): boolean {
  if (!section.rows.length) return false;
  const labelWidth = 90;
  const valueWidth = 159;
  return section.rows.some(([label, value], index) => {
    try {
      wrapText(label, fonts.bold, 7.8, labelWidth, 1, `${section.title} row ${index + 1} label`);
      wrapText(value, fonts.regular, 8.4, valueWidth, 2, `${section.title} row ${index + 1} value`);
      return false;
    } catch {
      return true;
    }
  });
}

function needsDenseBullets(section: ValidatedSection, fonts: Fonts): boolean {
  if (!section.bullets.length) return false;
  let requiredHeight = 0;
  const bulletWidth = section.rows.length === 0 ? BODY_WIDTH - 42 : 369;
  const fullHeight = section.flow.length === 0 && section.rows.length === 0;
  const bulletFontSize = fullHeight ? 9.2 : 8.6;
  const bulletLineHeight = fullHeight ? 11.7 : 10.3;
  const availableHeight = section.flow.length === 0
    ? 303 - (57 + 7)
    : 160 - (57 + 7);
  return section.bullets.some((bullet, index) => {
    try {
      const lines = wrapText(
        bullet,
        fonts.regular,
        bulletFontSize,
        bulletWidth,
        4,
        `${section.title} bullet ${index + 1}`,
      );
      requiredHeight += lines.length * bulletLineHeight + 5;
      return requiredHeight > availableHeight;
    } catch {
      return true;
    }
  });
}

function denseRowChunks(
  section: ValidatedSection,
  fonts: Fonts,
): Array<{ rowStart: number; rowEnd: number }> {
  const chunks: Array<{ rowStart: number; rowEnd: number }> = [];
  const tableHeight = 323;
  let rowStart = 0;
  let usedHeight = 0;
  section.rows.forEach(([label, value], index) => {
    const labelLines = wrapText(
      label,
      fonts.bold,
      9,
      140,
      2,
      `${section.title} detail row ${index + 1} label`,
    );
    const valueLines = wrapText(
      value,
      fonts.regular,
      9.2,
      BODY_WIDTH - 184,
      8,
      `${section.title} detail row ${index + 1} value`,
    );
    const rowHeight = Math.max(labelLines.length * 11, valueLines.length * 11, 20) + 8;
    if (usedHeight > 0 && usedHeight + rowHeight > tableHeight) {
      chunks.push({ rowStart, rowEnd: index });
      rowStart = index;
      usedHeight = 0;
    }
    usedHeight += rowHeight;
  });
  if (rowStart < section.rows.length) {
    chunks.push({ rowStart, rowEnd: section.rows.length });
  }
  return chunks.length ? chunks : [{ rowStart: 0, rowEnd: 0 }];
}

function buildRenderPlan(report: ValidatedReport, fonts: Fonts): RenderPagePlan[] {
  const plan: RenderPagePlan[] = [];
  report.sections.forEach((section, index) => {
    const sectionNumber = index + 1;
    if (
      isInventorySection(section.title, index) &&
      section.rows.length > MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.maxRowsPerSection
    ) {
      const partCount = Math.ceil(
        section.rows.length / MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.inventoryRowsPerPage,
      );
      for (let part = 0; part < partCount; part++) {
        const rowStart = part * MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.inventoryRowsPerPage;
        plan.push({
          kind: "inventory",
          section,
          sectionNumber,
          rowStart,
          rowEnd: Math.min(
            section.rows.length,
            rowStart + MIGRATION_REPORT_PDF_LAYOUT_CAPACITY.inventoryRowsPerPage,
          ),
          partNumber: part + 1,
          partCount,
        });
      }
      return;
    }
    const denseRows = needsDenseRows(section, fonts);
    const denseBullets = needsDenseBullets(section, fonts);
    const flexibleDenseContent = denseBullets && flexibleDenseFits(section, fonts);
    const denseRowsContinuation = denseRows && !flexibleDenseContent;
    const denseBulletsContinuation = denseBullets && !flexibleDenseContent;
    plan.push({
      kind: "section",
      section,
      sectionNumber,
      denseRowsContinuation,
      denseBulletsContinuation,
    });
    if (denseRowsContinuation) {
      const chunks = denseRowChunks(section, fonts);
      chunks.forEach((chunk, chunkIndex) => {
        plan.push({
          kind: "rows",
          section,
          sectionNumber,
          ...chunk,
          partNumber: chunkIndex + 1,
          partCount: chunks.length,
        });
      });
    }
    if (denseBulletsContinuation) {
      plan.push({ kind: "bullets", section, sectionNumber });
    }
  });
  return plan;
}

/**
 * Render a migration project report as twenty pages in the normal case.
 * Complete inventories may add compact continuation pages; those pages carry
 * an explicit format note and use the actual total in every page marker.
 */
export async function renderMigrationProjectReport(
  report: MigrationProjectReport,
): Promise<Buffer> {
  const validated = validateReport(report);
  const document = await PDFDocument.create();
  document.setTitle(`Migration Project Report — ${validated.projectName}`);
  document.setAuthor("Migration Control");
  document.setSubject(`Operational reference report ${validated.reportId}`);
  document.setKeywords(["migration", "operational reference", validated.reportId]);
  document.setProducer("Migration Control / pdf-lib");

  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const oblique = await document.embedFont(StandardFonts.HelveticaOblique);
  const fonts: Fonts = { regular, bold, oblique };

  const renderPlan = buildRenderPlan(validated, fonts);
  const totalPages = Math.max(MIGRATION_REPORT_PDF_PAGE_COUNT, renderPlan.length);
  while (renderPlan.length < totalPages) {
    renderPlan.push({
      kind: "section",
      section: emptySection(renderPlan.length + 1),
      sectionNumber: renderPlan.length + 1,
      denseRowsContinuation: false,
      denseBulletsContinuation: false,
    });
  }
  renderPlan.forEach((pagePlan, pageIndex) => {
    const page = document.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    const pageNumber = pageIndex + 1;
    if (pagePlan.kind === "inventory") {
      drawInventoryPage(
        page,
        validated,
        pagePlan.section,
        pagePlan.sectionNumber,
        pageNumber,
        totalPages,
        fonts,
        pagePlan.rowStart,
        pagePlan.rowEnd,
        pagePlan.partNumber,
        pagePlan.partCount,
      );
      return;
    }
    if (pagePlan.kind === "rows") {
      drawDenseRowsPage(
        page,
        validated,
        pagePlan.section,
        pagePlan.sectionNumber,
        pageNumber,
        totalPages,
        fonts,
        pagePlan.rowStart,
        pagePlan.rowEnd,
        pagePlan.partNumber,
        pagePlan.partCount,
      );
      return;
    }
    if (pagePlan.kind === "bullets") {
      drawDenseBulletsPage(
        page,
        validated,
        pagePlan.section,
        pagePlan.sectionNumber,
        pageNumber,
        totalPages,
        fonts,
      );
      return;
    }
    drawSectionPage(
      page,
      validated,
      pagePlan.section,
      pagePlan.sectionNumber,
      pageNumber,
      totalPages,
      fonts,
      pagePlan.denseRowsContinuation,
      pagePlan.denseBulletsContinuation,
    );
  });

  const bytes = await document.save();
  return Buffer.from(bytes);
}

export default renderMigrationProjectReport;