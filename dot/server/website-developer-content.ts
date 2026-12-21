// Deliberately authored public adapter. Never import internal API inventories,
// credentials, partner docs, repository README or tenant test records here.
export const publicDeveloperSections = [
  {
    slug: "about", title: "About", summary: "Build connected experiences with clear integration boundaries.",
    content: "Dot brings mobile connectivity into digital products. This public developer resource explains concepts and integration practices. Operational access is granted separately by your organization.\n\nPublic examples are illustrative, not authorization to provision services. Account, brand and environment permissions are verified inside the authenticated workspace.",
    accessPath: "/admin/developers",
  },
  {
    slug: "guide", title: "Guide", summary: "Understand the lifecycle before making your first request.",
    content: "Start with a defined customer journey: identify the account, select an eligible offer, request activation and observe its outcome. Keep customer consent and tenant authorization separate from technical API authentication.\n\nUse a sandbox for integration work. Treat timeouts as unknown outcomes, check status before retrying, and keep an audit trail. Never put credentials in browser code or source control.",
    accessPath: "/admin/developers",
  },
  {
    slug: "quickstart", title: "Quickstart", summary: "A safe, illustrative integration sequence.",
    content: "1. Request access from your organization administrator.\n2. Choose the approved sandbox environment.\n3. Store credentials in server-side secret storage.\n4. Verify the API contract and your brand scope.\n5. Exercise the agreed test cases before requesting production access.\n\nIllustrative placeholders only:\nBASE_URL=https://api.example.invalid\nAUTHORIZATION=Bearer YOUR_SANDBOX_TOKEN\nCUSTOMER_ID=EXAMPLE_CUSTOMER\n\nThese placeholders are not working credentials or a live endpoint. Full runnable workflows require sign-in and explicit access.",
    accessPath: "/admin/developers",
  },
  {
    slug: "swagger", title: "Swagger", summary: "Public reference is read-only and selectively published.",
    content: "OpenAPI describes request and response contracts. Public references contain only individually approved descriptions and examples. Any approved reference download appears below; the full internal route inventory is not part of this website.\n\nAnonymous execution and credential entry are disabled. Sign in with the required access to use the full reference.",
    accessPath: "/api-docs",
  },
  {
    slug: "oxio-api-specs", title: "Dot API Specs", summary: "Explore the integration domains without exposing private specifications.",
    content: "Dot integration domains include identity, connectivity lifecycle and usage information. Exact operations, credentials and environment-specific contracts are available only to authorized partners.\n\nA public subset, when approved, appears as reviewed reference content and downloads below. It is not a substitute for your partner agreement or the authenticated specification.",
    accessPath: "/admin/developers",
  },
  {
    slug: "tmf-api-overview", title: "TMF API Overview", summary: "Common telecom API concepts and responsibilities.",
    content: "TM Forum Open APIs provide shared telecom vocabulary. Product catalog concepts describe commercial offerings; service orders express fulfillment intent; inventory tracks established resources.\n\nIntegration boundaries matter: an external business system submits supported service-order requests through its approved gateway. Charging and subscriber-core systems remain downstream responsibilities, not public access points. Public examples must use placeholders rather than customer or network data.",
    accessPath: "/admin/developers",
  },
  {
    slug: "keys", title: "Keys", summary: "Credential types, environments and safe handling.",
    content: "API keys identify an integration. Bearer tokens authorize requests for a defined scope and lifetime. Client identifiers are paired with secrets only in approved server-side exchanges.\n\nKeep development, sandbox and production credentials separate. Rotate secrets according to your organization policy and revoke unused access. Example: YOUR_API_KEY is a dummy placeholder. No credential records, including masked keys, are published here.",
    accessPath: "/admin/developers",
  },
  {
    slug: "tests", title: "Tests", summary: "A generic integration test catalog.",
    content: "Use this read-only checklist to plan your tests:\n- Authentication rejects missing or expired credentials.\n- Tenant authorization rejects cross-brand access.\n- Input validation rejects malformed requests.\n- Duplicate submissions do not duplicate chargeable operations.\n- Timeouts retain an unknown-outcome state until reconciled.\n- Webhook receivers verify identity and reject replays.\n- Customer data stays out of logs and public responses.\n\nTenant test results, tester notes and writable checklists require authenticated access.",
    accessPath: "/admin/developers",
  },
  {
    slug: "api-audit", title: "API Audit", summary: "A public contract-review framework, not an internal route inventory.",
    content: "Public contract matrix:\nIdentity: verify authentication and scope.\nLifecycle: document input, state transitions and recovery.\nUsage: document measurement period and freshness.\nNotifications: document receiver verification and retry behavior.\n\nThis matrix describes review topics, not measured endpoint coverage. Internal source paths, authorization inventories and audit exports are restricted. Reviewed coverage reports may be explicitly published below.",
    accessPath: "/admin/developers",
  },
  {
    slug: "code-deployments", title: "Code & Deployments", summary: "Reviewed commit activity and release information.",
    content: "The activity view uses an explicitly approved 12-week snapshot of real commit activity, with public pseudonyms. Counts describe commits, not productivity or verified publishing. Snapshot time and completeness are shown with the data.\n\nRecent activity, release notes, graph/branch summaries, README summaries and repository links are published only after separate editorial review. No raw commit messages, private branch names or repository README are automatically copied. Tag- or commit-based release events must be labeled inferred; they do not prove a successful production deployment.",
    accessPath: "/admin/developers",
  },
  {
    slug: "oxio-integration", title: "Dot Integration", summary: "How integration responsibilities fit together.",
    content: "A client application talks to its authorized backend. The backend verifies user and brand scope, then invokes an approved provider adapter. Provider responses and verified events update local lifecycle state.\n\nKeep retries and reconciliation inside the operational workspace with audit evidence. Subscriber records, configuration, errors, repair, rebind and backfill controls are never public website functions.",
    accessPath: "/admin/developers",
  },
  {
    slug: "launch-checks", title: "Launch Checks", summary: "A planning framework, not launch certification.",
    content: "Review identity and access, contract compatibility, consent and data protection, failure recovery, observability, support ownership and rollback plans before launch.\n\nA checklist is a planning aid. Local checked boxes do not certify readiness, enforce a release gate or prove a deployment succeeded. Production approval requires your organization's independent evidence and authorized decision.",
    accessPath: "/admin/developers",
  },
];
