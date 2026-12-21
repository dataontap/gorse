import { applicationPool } from "@shared/db";
import { importExistingSiteLogos } from "../server/routes-system-branding";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectAndValidateLogoImage, MAX_SYSTEM_LOGO_BYTES } from "../server/routes-system-branding";
import { resolveSystemLogo, type SystemBrandingResponse } from "../client/src/components/SystemLogo";

const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const SAMPLE_WEBP = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from("WEBP", "ascii"),
  Buffer.from("VP8 ", "ascii"),
]);
const SAMPLE_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#111"/></svg>',
  "utf8",
);

describe("detectAndValidateLogoImage", () => {
  it("accepts valid PNG, JPEG, WebP, and safe SVG images", () => {
    assert.deepEqual(detectAndValidateLogoImage(SAMPLE_PNG, "image/png"), { ok: true, mimeType: "image/png" });
    assert.deepEqual(detectAndValidateLogoImage(SAMPLE_JPEG, "image/jpeg"), { ok: true, mimeType: "image/jpeg" });
    assert.deepEqual(detectAndValidateLogoImage(SAMPLE_WEBP, "image/webp"), { ok: true, mimeType: "image/webp" });
    assert.deepEqual(detectAndValidateLogoImage(SAMPLE_SVG, "image/svg+xml"), { ok: true, mimeType: "image/svg+xml" });
  });

  it("rejects empty files, oversized files, and non-image payloads", () => {
    const empty = detectAndValidateLogoImage(Buffer.alloc(0), "image/png");
    assert.equal(empty.ok, false);

    const huge = detectAndValidateLogoImage(Buffer.alloc(MAX_SYSTEM_LOGO_BYTES + 1, 0x41), "image/png");
    assert.equal(huge.ok, false);

    const fakePng = detectAndValidateLogoImage(Buffer.from("<html>not a png</html>", "utf8"), "image/png");
    assert.equal(fakePng.ok, false);
  });

  it("rejects SVGs with script tags, inline handlers, or javascript: URLs", () => {
    const scriptSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    assert.equal(detectAndValidateLogoImage(scriptSvg, "image/svg+xml").ok, false);

    const eventSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    assert.equal(detectAndValidateLogoImage(eventSvg, "image/svg+xml").ok, false);

    const jsHrefSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)">x</a></svg>');
    assert.equal(detectAndValidateLogoImage(jsHrefSvg, "image/svg+xml").ok, false);
  });
});

describe("resolveSystemLogo", () => {
  const emptyLogos: SystemBrandingResponse["logos"] = {
    fullLight: null,
    fullDark: null,
    iconLight: null,
    iconDark: null,
  };

  const lightOnlyLogos: SystemBrandingResponse["logos"] = {
    fullLight: {
      url: "/api/system-branding/logo/full_light?v=aaa111",
      mimeType: "image/png",
      originalFilename: "acme-full.png",
      sizeBytes: 1234,
      updatedAt: "2026-12-15T00:00:00Z",
    },
    fullDark: null,
    iconLight: {
      url: "/api/system-branding/logo/icon_light?v=bbb222",
      mimeType: "image/png",
      originalFilename: "acme-icon.png",
      sizeBytes: 456,
      updatedAt: "2026-12-15T00:00:00Z",
    },
    iconDark: null,
  };

  const lightAndDarkLogos: SystemBrandingResponse["logos"] = {
    ...lightOnlyLogos,
    fullDark: {
      url: "/api/system-branding/logo/full_dark?v=ccc333",
      mimeType: "image/svg+xml",
      originalFilename: "acme-full-dark.svg",
      sizeBytes: 789,
      updatedAt: "2026-12-15T00:00:00Z",
    },
    iconDark: {
      url: "/api/system-branding/logo/icon_dark?v=ddd444",
      mimeType: "image/svg+xml",
      originalFilename: "acme-icon-dark.svg",
      sizeBytes: 321,
      updatedAt: "2026-12-15T00:00:00Z",
    },
  };

  it("shows Dot full logo and icon in Custom (default) theme across light and dark modes when unconfigured", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const variant of ["full", "icon"] as const) {
        const res = resolveSystemLogo("default", mode, variant, emptyLogos);
        assert.equal(res.visible, true);
        assert.equal(res.src, variant === "full" ? "/logo.svg" : "/favicon.png");
      }
    }
  });

  it("always shows default Dot logos in Brand (oxio) and Other (oxion) themes even when custom logos exist", () => {
    for (const brand of ["oxio", "oxion"] as const) {
      for (const mode of ["light", "dark"] as const) {
        const full = resolveSystemLogo(brand, mode, "full", lightAndDarkLogos);
        assert.deepEqual(full, { visible: true, src: "/logo.svg", alt: "Dot", isCustom: false });

        const icon = resolveSystemLogo(brand, mode, "icon", lightAndDarkLogos);
        assert.deepEqual(icon, { visible: true, src: "/favicon.png", alt: "Dot", isCustom: false });
      }
    }
  });

  it("falls back to light custom logos in dark mode when dark variants are not uploaded", () => {
    const fullDark = resolveSystemLogo("default", "dark", "full", lightOnlyLogos);
    assert.equal(fullDark.visible, true);
    assert.equal(fullDark.src, lightOnlyLogos.fullLight!.url);
    assert.equal(fullDark.isCustom, true);

    const iconDark = resolveSystemLogo("default", "dark", "icon", lightOnlyLogos);
    assert.equal(iconDark.visible, true);
    assert.equal(iconDark.src, lightOnlyLogos.iconLight!.url);
    assert.equal(iconDark.isCustom, true);
  });

  it("uses dedicated dark variants in dark mode when uploaded", () => {
    assert.equal(
      resolveSystemLogo("default", "light", "full", lightAndDarkLogos).src,
      lightAndDarkLogos.fullLight!.url,
    );
    assert.equal(
      resolveSystemLogo("default", "dark", "full", lightAndDarkLogos).src,
      lightAndDarkLogos.fullDark!.url,
    );
    assert.equal(
      resolveSystemLogo("default", "light", "icon", lightAndDarkLogos).src,
      lightAndDarkLogos.iconLight!.url,
    );
    assert.equal(
      resolveSystemLogo("default", "dark", "icon", lightAndDarkLogos).src,
      lightAndDarkLogos.iconDark!.url,
    );
  });
});

it("imports only on the selected site, preserving edits and permanent removal", async () => {
  const db = await applicationPool.connect();
  try {
    await db.query("BEGIN");
    await db.query(`CREATE TEMP TABLE system_branding_imports (name text PRIMARY KEY);
      CREATE TEMP TABLE system_branding_logos (slot text PRIMARY KEY, original_filename text,
        content bytea, mime_type text, size_bytes integer, sha256 text)`);
    const run = (id?: string) => importExistingSiteLogos(db, id, "site", "client/public");
    const files = async () => (await db.query("SELECT * FROM pg_temp.system_branding_logos ORDER BY slot")).rows;
    await run();
    await run("copy");
    assert.deepEqual(await files(), []);
    await run("site");
    const originals = await files();
    assert.deepEqual(originals.map(f => f.slot), ["full_light", "icon_light"]);
    for (const file of originals) {
      assert.deepEqual(file.content, await readFile(`client/public/${file.original_filename}`));
    }
    await db.query("UPDATE pg_temp.system_branding_logos SET original_filename='replacement.png' WHERE slot='icon_light'");
    await db.query("DELETE FROM pg_temp.system_branding_logos WHERE slot='full_light'");
    await run("site");
    assert.deepEqual((await files()).map(f => f.original_filename), ["replacement.png"]);
    await db.query("DELETE FROM pg_temp.system_branding_logos");
    await run("site");
    assert.deepEqual(await files(), []);
    // Even a partially configured site must not get a second brand mixed in.
    await db.query("DELETE FROM pg_temp.system_branding_imports");
    await db.query("INSERT INTO pg_temp.system_branding_logos (slot, original_filename) VALUES ('full_dark','mine.png')");
    await run("site");
    assert.deepEqual((await files()).map(f => f.original_filename), ["mine.png"]);
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
});
