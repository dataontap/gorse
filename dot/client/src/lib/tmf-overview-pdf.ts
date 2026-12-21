import { PDFDocument, PDFName, PDFString, StandardFonts, rgb, type PDFPage } from "pdf-lib";
import { title, baseline, introduction, columns, mappings, sections, references } from "./tmf-overview-content";

/** Text-based, landscape PDF: no portal DOM, subscriber data or screenshots. */
export async function createTmfOverviewPdf(applicationOrigin?: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setSubject(baseline);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = 842, height = 595, margin = 32, bottom = 38;
  let page: PDFPage;
  let y = 0;
  function newPage() {
    page = doc.addPage([width, height]);
    y = height - margin;
    page.drawText(`${title} | TMF641 v4.1`, { x: margin, y, size: 9, font: bold });
    y -= 24;
  }
  function wrap(text: string, max: number, size: number, face = font): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split("\n")) {
      let line = "";
      for (const word of paragraph.split(/\s+/)) {
        if (line && face.widthOfTextAtSize(`${line} ${word}`, size) > max) {
          lines.push(line); line = "";
        }
        // URLs and any future long tokens must also fit their column.
        for (const char of (line ? " " : "") + word) {
          if (face.widthOfTextAtSize(line + char, size) > max) {
            lines.push(line); line = "";
          }
          line += char;
        }
      }
      lines.push(line);
    }
    return lines;
  }
  function paragraph(text: string, size = 11, heading = false, link?: string) {
    const face = heading ? bold : font;
    const lines = wrap(text, width - 2 * margin, size, face);
    if (heading && y - (lines.length * (size + 4) + 34) < bottom) newPage();
    for (const line of lines) {
      if (y - size < bottom) newPage();
      page.drawText(line, { x: margin, y, size, font: face });
      if (link) {
        const annotation = doc.context.register(doc.context.obj({
          Type: "Annot", Subtype: "Link",
          Rect: [margin, y - 2, margin + face.widthOfTextAtSize(line, size), y + size],
          Border: [0, 0, 0],
          A: { Type: "Action", S: "URI", URI: PDFString.of(link) },
        }));
        const annotations = page.node.Annots() ?? doc.context.obj([]);
        annotations.push(annotation);
        page.node.set(PDFName.of("Annots"), annotations);
      }
      y -= size + 4;
    }
    y -= 8;
  }
  newPage();
  paragraph(title, 22, true);
  paragraph(baseline, 12, true);
  introduction.forEach(text => paragraph(text));
  paragraph("Capability comparison", 15, true);
  const widths = [101, 111, 119, 119, 169, 159]; // exactly the printable width
  const size = 9, lineHeight = 12, padding = 6;
  function row(cells: string[], header = false) {
    const face = header ? bold : font;
    const lines = cells.map((text, i) => wrap(text, widths[i] - 2 * padding, size, face));
    const rowHeight = Math.max(...lines.map(value => value.length)) * lineHeight + padding * 2;
    let x = margin;
    cells.forEach((_, i) => {
      page.drawRectangle({ x, y: y - rowHeight, width: widths[i], height: rowHeight,
        color: header ? rgb(.9, .93, .97) : rgb(1, 1, 1), borderColor: rgb(.75, .79, .83), borderWidth: .5 });
      lines[i].forEach((text, index) => page.drawText(text, {
        x: x + padding, y: y - padding - size - index * lineHeight, size, font: face,
      }));
      x += widths[i];
    });
    y -= rowHeight;
  }
  const headerHeight = 48;
  if (y < bottom + headerHeight + 180) newPage();
  row(columns, true);
  for (const cells of mappings) {
    const rowHeight = Math.max(...cells.map((text, i) => wrap(text, widths[i] - 2 * padding, size).length)) * lineHeight + 2 * padding;
    if (y - rowHeight < bottom) { newPage(); row(columns, true); }
    row(cells);
  }
  newPage();
  for (const section of sections) {
    paragraph(section.title, 15, true);
    section.paragraphs.forEach(text => paragraph(text));
  }
  paragraph("References and existing API documentation", 15, true);
  paragraph("Relative platform links below refer to the same application where this overview was exported. They retain their existing access controls.", 10);
  references.forEach(ref => {
    const url = ref.url.startsWith("/") && applicationOrigin
      ? new URL(ref.url, applicationOrigin).href : ref.url;
    const required = wrap(ref.label, width - margin * 2, 10, bold).length * 14 +
      wrap(url, width - margin * 2, 10).length * 14 + 16;
    if (y - required < bottom) newPage();
    paragraph(ref.label, 10, true);
    paragraph(url, 10, false, url.startsWith("https://") || url.startsWith("http://") ? url : undefined);
  });
  doc.getPages().forEach((p, i, all) => p.drawText(`Page ${i + 1} of ${all.length}`, {
    x: margin, y: 18, size: 9, font,
  }));
  return doc.save();
}

export async function downloadTmfOverviewPdf(): Promise<void> {
  const bytes = await createTmfOverviewPdf(globalThis.location?.origin);
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
  const anchor = document.createElement("a");
  try {
    anchor.href = url;
    anchor.download = "tmf-api-overview-v4.1.pdf";
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // Give the browser time to start the download before releasing its backing data.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
