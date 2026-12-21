import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canAuthorPlans } from "../client/src/lib/plan-authoring";
import {
  createInitialMobileChromeScrollState,
  nextMobileChromeScrollState,
  MOBILE_CHROME_TRANSITION_LOCK_MS,
} from "../client/src/lib/mobile-chrome-scroll";
import {
  buildPendingPlanVersionValues,
  SUBSCRIBER_EDITABLE_PLAN_FIELDS,
} from "../server/plan-customization";
import type { Plan } from "@shared/schema";

function source(path: string): string {
  return readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
}

const HOME_SRC = source("client/src/pages/home.tsx");
const SUBSCRIBER_ROUTE_SRC = source("client/src/components/SubscriberRoute.tsx");
const CATALOG_SRC = source("client/src/pages/product-catalog.tsx");
const CREATE_PLAN_SRC = source("client/src/pages/create-plan.tsx");
const PLAN_WIZARD_SRC = source("client/src/hooks/use-plan-wizard.tsx");
const SAVE_TEMPLATE_SRC = source("client/src/components/plan-wizard/save-template-dialog.tsx");
const TEMPLATE_SELECTOR_SRC = source("client/src/components/plan-wizard/template-selector.tsx");
const SCHEMA_SRC = source("shared/schema.ts");

describe("Home plan navigation", () => {
  it("invalidates auth and role-scoped caches when Tester preview changes", () => {
    assert.match(HOME_SRC, /"agent"\s*\|\s*"user"\s*\|\s*"tester"/);
    assert.match(HOME_SRC, /apiRequest\("POST",\s*"\/api\/auth\/role-view",\s*\{\s*role\s*\}\)/);
    assert.match(HOME_SRC, /apiRequest\("DELETE",\s*"\/api\/auth\/role-view"\)/);
    const authInvalidations = HOME_SRC.match(
      /queryClient\.invalidateQueries\(\{\s*queryKey:\s*\["\/api\/auth\/user"\]\s*\},\s*\{\s*throwOnError: true\s*\}\)/g,
    );
    const globalInvalidations = HOME_SRC.match(/queryClient\.invalidateQueries\(\)/g);
    assert.ok((authInvalidations?.length ?? 0) >= 2);
    assert.ok((globalInvalidations?.length ?? 0) >= 2);
    assert.match(HOME_SRC, /effectiveRole === "user"\s*\|\|\s*effectiveRole === "tester"/);
    assert.match(HOME_SRC, /data-testid="button-home-role-preview-tester"/);
  });

  it("links My Plan directly to the absolute subscriber portal in the same tab", () => {
    const link = HOME_SRC.match(
      /<a[\s\S]*?href="https:\/\/oxionetwork\.com\/me"[\s\S]*?data-testid="button-home-my-plan"[\s\S]*?>/,
    );
    assert.ok(link, "Home must render the exact absolute My Plan link");
    assert.doesNotMatch(link[0], /\btarget=/, "My Plan must stay in the same tab");
    assert.doesNotMatch(HOME_SRC, /\/api\/my-plan/, "Home must not look up a plan before navigating");
  });

  it("keeps staff and partner default landings unchanged", () => {
    assert.match(HOME_SRC, /effectiveRole === "partner"[\s\S]*?setLocation\("\/partner"\)/);
    assert.match(HOME_SRC, /effectiveRole === "agent"[\s\S]*?setLocation\(user\.viewAsRole === "agent" \? "\/me" : "\/agent"\)/);
    assert.doesNotMatch(
      HOME_SRC,
      /effectiveRole === "(?:owner|admin)"[\s\S]*?setLocation\("\/me"\)/,
    );
  });

  it("allows every wireless self-service role through the client guard", () => {
    for (const role of ["user", "tester", "owner", "admin", "agent", "partner"]) {
      assert.match(
        SUBSCRIBER_ROUTE_SRC,
        new RegExp(`u\\.role === "${role}"`),
        `${role} must be allowed into /me`,
      );
    }
    assert.doesNotMatch(SUBSCRIBER_ROUTE_SRC, /u\.role === "curp"/);
  });

  it("does not expose plan creation or its disclaimer on Home", () => {
    assert.doesNotMatch(HOME_SRC, /home\.createPlan/);
    assert.doesNotMatch(HOME_SRC, /DisclaimerDialog/);
    assert.doesNotMatch(HOME_SRC, /setLocation\(["'`]\/create-plan/);
  });

  it("renders the AI Assistant immediately after the hero and before role preview", () => {
    const hero = HOME_SRC.indexOf('data-testid="card-home-hero"');
    const assistant = HOME_SRC.indexOf('data-testid="section-home-ai-assistant"');
    const rolePreview = HOME_SRC.indexOf('data-testid="card-home-role-preview"');
    assert.ok(hero >= 0 && assistant > hero && rolePreview > assistant);

    const betweenHeroAndAssistant = HOME_SRC.slice(hero, assistant);
    assert.doesNotMatch(
      betweenHeroAndAssistant,
      /data-testid="card-home-role-preview"/,
      "role preview must not appear before the assistant",
    );
  });

  it("localizes Product Catalog as the place to manage plans and templates", () => {
    for (const locale of ["en", "es", "fr"]) {
      const translations = source(`client/src/lib/translations/${locale}.ts`);
      assert.match(translations, /"home\.productCatalog":/);
      assert.match(translations, /"home\.productCatalogDesc":/);
    }
    assert.match(HOME_SRC, /t\("home\.productCatalog"\)/);
    assert.match(HOME_SRC, /t\("home\.productCatalogDesc"\)/);
  });
});

describe("Product Catalog plan creation entry point", () => {
  it("shows creation only to the established staff roles", () => {
    for (const role of ["owner", "admin", "agent"]) {
      assert.equal(canAuthorPlans(role), true, role);
    }
    for (const role of ["partner", "user", "curp", "", null, undefined]) {
      assert.equal(canAuthorPlans(role), false, String(role));
    }
    assert.match(CATALOG_SRC, /\{canCreatePlan\s*&&\s*\(/);
  });

  it("routes every catalog creation action through the disclaimer", () => {
    assert.doesNotMatch(CATALOG_SRC, /href="\/create-plan"/);
    assert.equal(
      (CATALOG_SRC.match(/setLocation\("\/create-plan"\)/g) || []).length,
      1,
      "only the disclaimer continuation may open a blank wizard",
    );
    assert.match(CATALOG_SRC, /<DisclaimerDialog[\s\S]*?onContinue=\{handleContinueToCreatePlan\}/);
    for (const testId of [
      "button-catalog-create-plan",
      "button-catalog-create-first-plan",
      "button-catalog-create-from-template-empty",
    ]) {
      assert.match(CATALOG_SRC, new RegExp(`data-testid="${testId}"`));
    }
  });

  it("keeps plans, both template collections, products, and existing actions", () => {
    for (const tab of ['value="plans"', 'value="my-templates"', 'value="global-templates"', 'value="products"']) {
      assert.match(CATALOG_SRC, new RegExp(tab));
    }
    assert.match(CATALOG_SRC, /handleViewPlan/);
    assert.match(CATALOG_SRC, /handleEditPlan/);
    assert.match(CATALOG_SRC, /handleUseTemplate/);
    assert.match(CATALOG_SRC, /productSections\.map/);
  });
});

describe("full plan and template preservation contracts", () => {
  it("loads and saves full-form objects for create, edit, fork, and template flows", () => {
    assert.match(CREATE_PLAN_SRC, /const planData = \{\s*\.\.\.existingPlan,/);
    assert.match(CREATE_PLAN_SRC, /const planData = \{\s*\.\.\.templateData\.planData,/);
    assert.match(PLAN_WIZARD_SRC, /const payload: any = \{ \.\.\.data \}/);
    assert.ok(
      (PLAN_WIZARD_SRC.match(/const cleanData = \{ \.\.\.data \}/g) || []).length >= 2,
      "save and fork must both submit the full form",
    );
    assert.match(SAVE_TEMPLATE_SRC, /const formData = form\.getValues\(\)/);
    assert.match(SAVE_TEMPLATE_SRC, /planData: formData/);
    assert.match(TEMPLATE_SELECTOR_SRC, /Object\.keys\(template\.planData\)/);
  });

  it("keeps Service Profile required in the shared plan contract", () => {
    assert.match(
      SCHEMA_SRC,
      /serviceProfileId:\s*z\.string\(\)\.min\(1,\s*"Service Profile is required for every plan"\)/,
    );
  });

  it("omits language and theme selectors from the plan wizard quick-links bar and keeps mobile single-row", () => {
    assert.doesNotMatch(CREATE_PLAN_SRC, /LanguageSelector/);
    assert.doesNotMatch(CREATE_PLAN_SRC, /ThemeToggle/);
    assert.doesNotMatch(CREATE_PLAN_SRC, /\b(?:Sun|Moon)\b/);
    assert.match(
      CREATE_PLAN_SRC,
      /data-testid="plan-wizard-quick-links"[\s\S]*?isMobile && "mt-0 grid grid-flow-col auto-cols-fr items-center gap-1 border-t-0 border-b border-border px-2 py-1\.5"/,
    );
    const quickLinksStart = CREATE_PLAN_SRC.indexOf('data-testid="plan-wizard-quick-links"');
    const quickLinksEnd = CREATE_PLAN_SRC.indexOf("return (", quickLinksStart);
    assert.ok(quickLinksStart >= 0 && quickLinksEnd > quickLinksStart, "quickLinksSection must exist");
    const quickLinksBlock = CREATE_PLAN_SRC.slice(quickLinksStart, quickLinksEnd);
    for (const label of [
      'aria-label="Back"',
      'aria-label="Download FCC Broadband Facts label"',
      'aria-label="Product Catalog"',
      'aria-label="Admin Dashboard"',
      'aria-label="Home"',
    ]) {
      assert.ok(quickLinksBlock.includes(label), `Quick links must keep ${label}`);
    }
    const mobileButtonResets = quickLinksBlock.match(/isMobile && "mb-0 justify-center px-0"/g) || [];
    assert.equal(mobileButtonResets.length, 5, "all five quick-link buttons must align cleanly on mobile");
  });

  it("orders mobile plan wizard rows as header -> quick links -> steps while preserving desktop sidebar order", () => {
    const mobileBranchStart = CREATE_PLAN_SRC.indexOf("{isMobile ? (");
    const desktopBranchStart = CREATE_PLAN_SRC.indexOf(") : (", mobileBranchStart);
    const mainContentStart = CREATE_PLAN_SRC.indexOf("{/* Main Content Area */}", desktopBranchStart);
    assert.ok(mobileBranchStart >= 0 && desktopBranchStart > mobileBranchStart && mainContentStart > desktopBranchStart);

    const mobileBranch = CREATE_PLAN_SRC.slice(mobileBranchStart, desktopBranchStart);
    const collapsibleIdx = mobileBranch.indexOf('data-testid="plan-wizard-mobile-collapsible"');
    const headerIdx = mobileBranch.indexOf("{headerSection}");
    const quickLinksIdx = mobileBranch.indexOf("{quickLinksSection}");
    const mobileStepsIdx = mobileBranch.indexOf('data-testid="plan-wizard-mobile-steps"');
    const stepNavIdx = mobileBranch.indexOf("{stepNavigationSection}");

    assert.ok(
      collapsibleIdx >= 0 &&
        headerIdx > collapsibleIdx &&
        quickLinksIdx > headerIdx &&
        mobileStepsIdx > quickLinksIdx &&
        stepNavIdx > mobileStepsIdx,
      "mobile must render header and quick links inside the collapsible container above the pinned step row",
    );

    const desktopBranch = CREATE_PLAN_SRC.slice(desktopBranchStart, mainContentStart);
    const desktopHeaderIdx = desktopBranch.indexOf("{headerSection}");
    const desktopStepIdx = desktopBranch.indexOf("{stepNavigationSection}");
    const desktopQuickLinksIdx = desktopBranch.indexOf("{quickLinksSection}");
    assert.ok(
      desktopHeaderIdx >= 0 &&
        desktopStepIdx > desktopHeaderIdx &&
        desktopQuickLinksIdx > desktopStepIdx,
      "desktop sidebar must keep header -> steps -> quick links order",
    );

    assert.match(CREATE_PLAN_SRC, /<SidebarInset[\s\S]*?ref=\{mainScrollRef\}[\s\S]*?onScroll=\{handleMainScroll\}/);
    assert.match(CREATE_PLAN_SRC, /\[isMobile,\s*wizard\.currentStep\]/);
  });

  it("collapses mobile header and icon bar on scroll down and expands cleanly without bounce-flicker", () => {
    let state = createInitialMobileChromeScrollState();
    const base = { scrollHeight: 1600, clientHeight: 600 };

    // Small downward jitter below threshold stays expanded
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 10, nowMs: 100 });
    assert.equal(state.collapsed, false);

    // Cumulative slow scroll down past threshold collapses chrome
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 30, nowMs: 150 });
    assert.equal(state.collapsed, false);
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 52, nowMs: 200 });
    assert.equal(state.collapsed, true);

    // Layout-shift negative scroll delta during transition lock does not bounce-expand
    state = nextMobileChromeScrollState(state, {
      ...base,
      scrollTop: 12,
      nowMs: 200 + MOBILE_CHROME_TRANSITION_LOCK_MS - 50,
    });
    assert.equal(state.collapsed, true);

    // Continued scrolling down updates anchor while staying collapsed
    const afterLock = 200 + MOBILE_CHROME_TRANSITION_LOCK_MS + 20;
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 240, nowMs: afterLock });
    assert.equal(state.collapsed, true);

    // Bottom rubber-band overscroll does not flicker
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 1030, nowMs: afterLock + 50 });
    assert.equal(state.collapsed, true);

    // Small upward jitter below expand threshold stays collapsed
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 992, nowMs: afterLock + 100 });
    assert.equal(state.collapsed, true);

    // Scrolling up past expand threshold re-expands smoothly
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 970, nowMs: afterLock + 150 });
    assert.equal(state.collapsed, false);

    // Collapse again, then returning to top after lock re-expands
    const t2 = afterLock + 150 + MOBILE_CHROME_TRANSITION_LOCK_MS + 20;
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 100, nowMs: t2 });
    state = nextMobileChromeScrollState(state, { ...base, scrollTop: 160, nowMs: t2 + 20 });
    assert.equal(state.collapsed, true);
    state = nextMobileChromeScrollState(state, {
      ...base,
      scrollTop: 0,
      nowMs: t2 + 20 + MOBILE_CHROME_TRANSITION_LOCK_MS + 10,
    });
    assert.equal(state.collapsed, false);
  });
});

describe("subscriber customization preservation", () => {
  it("copies non-editable parent configuration and applies only whitelisted overrides", () => {
    const parent = {
      id: "parent-plan",
      userId: "staff-user",
      status: "active",
      version: 7,
      sessionUid: "parent-session",
      createdAt: new Date("2026-08-01T00:00:00Z"),
      updatedAt: new Date("2026-08-02T00:00:00Z"),
      serviceProfileId: "service-profile-1",
      enableAdvancedCallRouting: false,
      advancedCallRoutingEndpoint: "sip:original@example.test",
      iddAfterCallEmail: "idd@example.test",
      enableIdd: true,
      networkSlice: "enterprise-low-latency",
      networkSliceId: 42,
      apnConfig: "enterprise.apn",
      networkSteeringConfig: {
        Mexico: { enabled: true, carrierPriorities: { telcel: "primary" } },
      },
      price: "88.50",
      taxIncluded: true,
      generalDataAmount: "75",
      voiceMinutes: "1200",
    } as unknown as Plan;

    const child = buildPendingPlanVersionValues(
      parent,
      "subscriber-user",
      {
        enableRoaming: true,
        roamingCountries: ["Mexico"],
        enableAdvancedCallRouting: true,
        advancedCallRoutingEndpoint: "sip:subscriber@example.test",
        serviceProfileId: "malicious-profile",
        iddAfterCallEmail: "attacker@example.test",
        networkSlice: "malicious-slice",
        price: "0.00",
      },
      "Subscriber update",
      "pending-child",
    );

    assert.equal(child.id, "pending-child");
    assert.equal(child.userId, "subscriber-user");
    assert.equal(child.parentPlanId, parent.id);
    assert.equal(child.status, "pending");
    assert.equal(child.version, 8);
    assert.equal(child.sessionUid, null);
    assert.equal(child.enableRoaming, true);
    assert.deepEqual(child.roamingCountries, ["Mexico"]);
    assert.equal(child.enableAdvancedCallRouting, true);
    assert.equal(child.advancedCallRoutingEndpoint, "sip:subscriber@example.test");

    for (const field of [
      "serviceProfileId",
      "iddAfterCallEmail",
      "enableIdd",
      "networkSlice",
      "networkSliceId",
      "apnConfig",
      "networkSteeringConfig",
      "price",
      "taxIncluded",
      "generalDataAmount",
      "voiceMinutes",
    ] as const) {
      assert.deepEqual(child[field], parent[field], `${field} must be copied from the parent`);
    }
    assert.equal(parent.advancedCallRoutingEndpoint, "sip:original@example.test");
  });

  it("does not accidentally expand the subscriber-editable field set", () => {
    for (const protectedField of [
      "serviceProfileId",
      "iddAfterCallEmail",
      "enableIdd",
      "networkSlice",
      "networkSliceId",
      "apnConfig",
      "networkSteeringConfig",
      "price",
      "taxIncluded",
    ]) {
      assert.equal(SUBSCRIBER_EDITABLE_PLAN_FIELDS.includes(protectedField), false, protectedField);
    }
  });
});