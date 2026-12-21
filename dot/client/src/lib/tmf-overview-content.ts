/** Public standards summaries and sanitized code-level observations only.
 * Never import provider contracts or owner-only knowledge into this document. */
export const title = "TMF API Overview";
export const baseline = "Selected baseline: TMF641 v4.1 (v4.1.0)";
export const introduction = [
  "Functional overlap means that two capabilities address a similar business responsibility. Implemented provider integration means adapter code exists for a specific provider contract. Neither establishes standards conformance.",
  "This overview is documentation, not a new API implementation or a certification statement. No TM Forum conformance test result, certification, or production-readiness claim is asserted. Code evidence does not prove an integration is enabled, healthy, or approved in any environment.",
  "TMF641 v4.1 is the selected reference, not the latest version. TM Forum also lists v4.2 and v5.0; their models and operations are not silently applied here. Other APIs below are responsibility-level comparisons using the explicitly linked reference versions.",
];
export const columns = ["API / name", "Responsibility", "Local counterpart", "Overlap", "Differences / gaps", "Evidence / status"];
export const mappings: string[][] = [
  ["TMF641\nService Ordering Management", "Place, track and manage service fulfillment orders and related notifications.", "BOSS adapter; durable service fulfillment orders and operations.", "Service order items, service characteristics, correlation, provider outcomes and reconciliation.", "Provider-specific extensions and state mappings; selected dispatch paths only. No claim of the full v4.1 operation, event or enum set.", "Implemented provider adapter, not certified. boss-contract, boss-order-contract, boss-service and service-order-orchestrator; mounted BOSS admin/callback routes."],
  ["TMF620\nProduct Catalog Management", "Manage commercial product offerings, specifications and catalog information.", "Plans, commercial template revisions and BOSS offering references.", "Offer selection, revisions and commercial-to-technical compatibility mappings.", "Local plans and provider offering snapshots are not a TMF620 product catalog API or a full standard product model.", "Conceptual mapping. Catalog readiness routes and commercial revision/plan data exist; no TMF620 conformance evidence."],
  ["TMF622\nProduct Ordering Management", "Capture commercial orders based on catalog offerings.", "Local orders, subscription purchases and plan-change intents.", "Records what a customer purchases and links it to fulfillment.", "Payment or a commercial order is not service completion. Local order schemas and operations do not establish TMF622 support.", "Conceptual mapping. orders and subscriptionPlanChangeIntents feed the fulfillment boundary; no TMF622 conformance evidence."],
  ["TMF633\nService Catalog Management", "Manage the lifecycle of service catalog elements and service specifications.", "Technical template revisions, components, service profiles and external bindings.", "Defines technical intent separately from commercial offers.", "Local technical snapshots are not a complete TMF633 service specification/catalog API. Provider templates remain provider-owned.", "Conceptual mapping. Catalog technical revisions and compatibility mappings are used by the orchestrator; no TMF633 conformance evidence."],
  ["TMF638\nService Inventory Management", "Query and manage instantiated services and their relationships.", "Subscriptions, canonical Dot lines and confirmed fulfillment evidence.", "Observed service state and resulting service/resource associations.", "Subscriptions include commercial state; lines are provider records. Neither is automatically the full TMF638 service inventory model.", "Conceptual mapping. Local line synchronization and fulfillment confirmation exist; no TMF638 conformance evidence."],
  ["TMF639\nResource Inventory Management", "Query and manage physical and logical resource inventory.", "BOSS resource search/hold/release workflow and SIM/number references.", "Resource availability, reservation and assignment relationships.", "Provider-specific inventory workflow, not standard TMF639 CRUD. A hold or order reference is not confirmed assignment.", "Conceptual mapping with provider workflow code. Mounted BOSS inventory routes; no TMF639 conformance evidence."],
  ["TMF640\nService Activation Management", "Activate/configure services or resources and monitor asynchronous execution.", "Native Dot line/plan operations and BOSS-orchestrated fulfillment.", "Service activation intent and observed operational outcomes.", "Native carrier calls are not TMF640 endpoints. No verified external direct OCS/HSS command adapter or full standard monitor resource is asserted.", "Conceptual mapping. Existing native Dot operations and fulfillment guards; no TMF640 conformance evidence."],
];
export const sections = [
  { title: "TMF641 v4.1: service orders and items", paragraphs: [
    "A service order expresses a fulfillment request. Its serviceOrderItem entries describe the requested actions on services; each item can carry a service reference or description, characteristics and supporting relationships. Order state and item state are distinct: an order can contain items with different outcomes.",
    "The standard separates order creation, retrieval and updates from notification handling. This is a model explanation, not an assertion that every standard operation is exposed by this platform. A name shared with the standard does not prove wire-format compatibility.",
  ] },
  { title: "Lifecycle and asynchronous notifications", paragraphs: [
    "Acceptance or acknowledgement means the request was received, not that a service is active. Progress can arrive later through asynchronous events, including state-change notifications, or be reconciled by retrieving provider state. TMF641 describes notification subscription through a hub and listener callbacks; local callback handling alone does not prove that full standard subscription management is implemented.",
    "The BOSS integration correlates provider outcomes with durable local orders and maps provider states to local progress, confirmed, failed or partial outcomes. Provider-specific milestones are not the complete TMF641 lifecycle. Partial or simulated outcomes must not be presented as successful live provisioning. Declared schema enum values are not an implementation checklist.",
  ] },
  { title: "Commercial order, fulfillment order, resulting inventory", paragraphs: [
    "Commercial order (TMF622 comparison): what the customer buys from an offering. Fulfillment order (TMF641 comparison): the technical work requested to deliver that purchase. Resulting service inventory (TMF638 comparison) and resource inventory (TMF639 comparison): the services and resources actually observed after fulfillment. Catalog definitions describe possibilities; inventory describes instances.",
    "Synthetic example only: a customer selects Example Mobile Plan, creating a commercial order. A linked service fulfillment order requests a mobile service and supporting resources. Acknowledgement leaves the work pending; confirmed provider evidence permits the resulting service/resource association to be recorded. Failure or partial completion requires review, not a fictional active service. This illustration is not a provider request payload.",
  ] },
  { title: "BOSS adapter versus native Dot operations", paragraphs: [
    "The BOSS path uses provider-specific TMF641-style service-order contracts with extensions. The catalog orchestrator accepts pinned CREATE_LINE and PLAN_PROVISIONING intents under its v4.1.0 contract gate. Broader order/action enums and validation helpers do not imply that every value can be dispatched, or that all standard operations are supported. Adapter code is not proof of live provider acceptance.",
    "Native Dot BrandVNO operations use Dot APIs for lines, SIMs, plans and user-plans. The existing plan-attachment coexistence path is deliberately narrow. It is not a TMF641 or TMF640 implementation merely because it activates a service. Consult the protected Dot reference and specifications for their actual contracts.",
    "External BSS callers use the BOSS service-order boundary. OCS and HSS are downstream systems behind orchestration, not direct integration instructions. Internal core endpoints must not be called by external BSS integrations. This page neither enables an integration nor authorizes carrier operations.",
  ] },
  { title: "Evidence, access and limitations", paragraphs: [
    "Evidence here is a sanitized code-level assessment of mounted platform routes, local models and adapter boundaries, not runtime health or certification evidence. Each comparison must be rechecked against the relevant API specification, conformance profile and provider contract before interoperability commitments.",
    "The complete BOSS/Kloudville source corpus remains owner-only. No private source documents, subscriber data, credentials or provider payload examples are included in this overview or its export. Existing portal and linked documentation access restrictions remain in force; exporting this static overview does not export the portal or its credentials.",
    "Official reference links below identify the selected versions. Platform Swagger describes local APIs, not a declaration that those APIs conform to TM Forum. Some official assets may require TM Forum access.",
  ] },
];
const tmf = "https://www.tmforum.org/open-digital-architecture/open-apis/";
export const references = [
  { label: "TMF641 Service Ordering Management - selected v4.1 baseline", url: tmf + "service-ordering-management-api-TMF641/v4.1" },
  { label: "TMF641 v4.2 - newer version, not this baseline", url: tmf + "service-ordering-management-api-TMF641/v4.2" },
  { label: "TMF641 v5.0 - separate version, not this baseline", url: tmf + "service-ordering-management-api-TMF641/v5.0" },
  { label: "TMF620 Product Catalog Management v4.1", url: tmf + "product-catalog-management-api-TMF620/v4.1" },
  { label: "TMF622 Product Ordering Management v4.0", url: tmf + "product-ordering-management-api-TMF622/v4.0" },
  { label: "TMF633 Service Catalog Management v4.0", url: tmf + "service-catalog-management-api-TMF633/v4.0" },
  { label: "TMF638 Service Inventory Management v4.0", url: tmf + "service-inventory-management-api-TMF638/v4.0" },
  { label: "TMF639 Resource Inventory Management v4.0", url: tmf + "resource-inventory-management-api-TMF639/v4.0" },
  { label: "TMF640 Service Activation Management v4.0", url: tmf + "service-activation-management-api-TMF640/v4.0" },
  { label: "Platform API Swagger (Admin/Owner access)", url: "/api-docs" },
  { label: "Platform OpenAPI specification (protected)", url: "/api/docs/openapi" },
  { label: "Dot partner API reference (protected JSON document)", url: "/api/admin/developer/docs/api-reference" },
  { label: "Dot specification directory (protected)", url: "/api/admin/developer/docs/oxio-specs" },
];
