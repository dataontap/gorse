export const STARTER_SCENARIOS: Array<{
  slug: string;
  title: string;
  description: string;
  role: "owner" | "admin" | "user" | "tester";
  featureArea: string;
  sortOrder: number;
  steps: Array<{ label: string; path: string; caption: string; dwellMs?: number; scroll?: number; hoverSelectors?: string[] }>;
}> = [
  {
    slug: "owner-portal-tour",
    title: "Owner portal tour",
    description: "High-level tour of the main Owner/Admin surfaces.",
    role: "owner",
    featureArea: "general",
    sortOrder: 10,
    steps: [
      { label: "Home", path: "/", caption: "The Owner home dashboard summarizes lines, activity, and alerts.", dwellMs: 7000, scroll: 700, hoverSelectors: ["nav a", "[data-testid='sidebar'] a"] },
      { label: "Admin hub", path: "/admin", caption: "The Admin hub lists every management tool in one place.", dwellMs: 7000, scroll: 600 },
      { label: "Activity dashboard", path: "/activity-dashboard", caption: "Real-time activity across the platform.", dwellMs: 7000, scroll: 700, hoverSelectors: ["[data-testid^='kpi']", "canvas", "svg"] },
    ],
  },
  {
    slug: "activate-a-line",
    title: "Activate a line",
    description: "Where an Owner/Admin reviews subscribers and manages line activation.",
    role: "owner",
    featureArea: "activation",
    sortOrder: 20,
    steps: [
      { label: "Users", path: "/admin/users", caption: "Open User Management to find the subscriber to activate.", dwellMs: 7000, scroll: 500, hoverSelectors: ["table tbody tr"] },
      { label: "Line management", path: "/admin/line-management", caption: "Line Management shows every provisioned line and its activation status.", dwellMs: 8000, scroll: 600, hoverSelectors: ["table tbody tr"] },
    ],
  },
  {
    slug: "create-service-template",
    title: "Create a service template",
    description: "Service template catalog management for plan building.",
    role: "owner",
    featureArea: "plans",
    sortOrder: 30,
    steps: [
      { label: "Service templates", path: "/admin/service-templates", caption: "The template catalog defines the building blocks for plans.", dwellMs: 8000, scroll: 500, hoverSelectors: ['button:has-text("New")', 'button:has-text("Create")', "table tbody tr"] },
      { label: "Business planning", path: "/admin/business-planning", caption: "Business Planning turns templates into sellable plans.", dwellMs: 8000, scroll: 600, hoverSelectors: ["table tbody tr"] },
    ],
  },
  {
    slug: "brand-management",
    title: "Manage brands",
    description: "Brand configuration used across activation and theming.",
    role: "owner",
    featureArea: "brand",
    sortOrder: 40,
    steps: [
      { label: "Brand management", path: "/admin/brand-management", caption: "Brands control theming and the Brand ID used for line activation.", dwellMs: 8000, scroll: 600, hoverSelectors: ["[data-testid^='brand']", "table tbody tr", "article"] },
    ],
  },
  {
    slug: "subscriber-plan-customization",
    title: "Subscriber plan customization",
    description: "The subscriber-facing plan browsing and customization flow (captured via role view — no real subscriber account is used).",
    role: "user",
    featureArea: "subscriber",
    sortOrder: 50,
    steps: [
      { label: "Subscriber home", path: "/", caption: "The subscriber home shows the active line and plan.", dwellMs: 7000, scroll: 500 },
      { label: "Plans", path: "/me/plans", caption: "Subscribers browse and customize available plans here.", dwellMs: 8000, scroll: 600, hoverSelectors: ["[data-testid^='plan']", "article", "button"] },
    ],
  },
];

