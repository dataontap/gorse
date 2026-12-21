import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PDFDocument, PDFDict, PDFName, PDFString } from "pdf-lib";
import { TmfApiOverview } from "../client/src/components/tmf-api-overview";
import { title, baseline, introduction, columns, mappings, sections, references } from "../client/src/lib/tmf-overview-content";
import { createTmfOverviewPdf, downloadTmfOverviewPdf } from "../client/src/lib/tmf-overview-pdf";

test("overview renders all mappings, caveats, baseline and protected/official references", () => {
  const html = renderToStaticMarkup(React.createElement(TmfApiOverview));
  for (const id of ["641", "620", "622", "633", "638", "639", "640"]) assert.match(html, new RegExp(`TMF${id}`));
  assert.match(html, /Export PDF/);
  assert.match(html, /Selected baseline: TMF641 v4.1/);
  assert.match(html, /Neither establishes standards conformance/);
  assert.match(html, /owner-only/);
  assert.match(html, /OCS and HSS are downstream/);
  assert.match(html, /role="region"/);
  assert.match(html, /tabindex="0"/);
  assert.equal(mappings.length, 7);
  assert.ok(mappings.every(row => row.length === columns.length));
  for (const section of sections) assert.ok(html.includes(section.title));
  for (const ref of references) assert.ok(html.includes(`href="${ref.url}"`));
  assert.ok(references.some(ref => ref.url.endsWith("TMF641/v4.1")));
  assert.ok(references.some(ref => ref.url.endsWith("TMF641/v5.0")));
});

test("tab uses existing portal controls without changing default or access wrapper", () => {
  const portal = readFileSync("client/src/pages/admin-developers.tsx", "utf8");
  const app = readFileSync("client/src/App.tsx", "utf8");
  assert.match(portal, /useState\("api-reference"\)/);
  assert.match(portal, /TabsTrigger value="tmf-overview"[^>]*data-testid="tab-tmf-overview"/);
  assert.match(portal, /TabsContent value="tmf-overview">\s*<TmfApiOverview/);
  assert.match(app, /path="\/admin\/developers">\s*<AdminRoute>\s*<AdminDevelopers/);
});

test("PDF uses shared content and produces paginated landscape document", async () => {
  const bytes = await createTmfOverviewPdf();
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getTitle(), title);
  assert.equal(pdf.getSubject(), baseline);
  assert.ok(pdf.getPageCount() >= 4);
  for (const page of pdf.getPages()) assert.deepEqual(page.getSize(), { width: 842, height: 595 });
  const source = readFileSync("client/src/lib/tmf-overview-pdf.ts", "utf8");
  for (const shared of ["introduction", "mappings", "sections", "references"]) assert.ok(source.includes(shared));
  assert.ok(introduction.length > 0);
  // Retain an ignored sample for text/layout and visual inspection.
  mkdirSync("generated-artifacts/tmf-overview", { recursive: true });
  writeFileSync("generated-artifacts/tmf-overview/overview.pdf", bytes);
});

test("PDF reference annotations preserve versions and resolve protected links to the exporting app", async () => {
  const pdf = await PDFDocument.load(await createTmfOverviewPdf("https://example.invalid"));
  const links: string[] = [];
  for (const page of pdf.getPages()) {
    for (const annotation of page.node.Annots()?.asArray() ?? []) {
      const action = pdf.context.lookup(annotation, PDFDict).lookup(PDFName.of("A"), PDFDict);
      links.push(action.lookup(PDFName.of("URI"), PDFString).decodeText());
    }
  }
  for (const ref of references) {
    assert.ok(links.includes(new URL(ref.url, "https://example.invalid").href));
  }
});

test("download creates PDF blob, clicks named download and cleans up", async () => {
  let clicked = false, removed = false;
  const anchor = { href: "", download: "", click() { clicked = true; }, remove() { removed = true; } };
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => anchor, body: { appendChild() {} } },
  });
  const revoke = mock.method(URL, "revokeObjectURL", () => {});
  const create = mock.method(URL, "createObjectURL", (blob: Blob) => {
    assert.equal(blob.type, "application/pdf");
    assert.ok(blob.size > 1000);
    return "blob:tmf-test";
  });
  const timer = mock.method(globalThis, "setTimeout", ((callback: () => void) => { callback(); return 0; }) as any);
  try {
    await downloadTmfOverviewPdf();
    assert.equal(anchor.download, "tmf-api-overview-v4.1.pdf");
    assert.equal(anchor.href, "blob:tmf-test");
    assert.ok(clicked && removed);
    assert.equal(revoke.mock.callCount(), 1);
  } finally {
    create.mock.restore(); revoke.mock.restore(); timer.mock.restore();
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
