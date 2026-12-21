export type PreviewRole = "agent" | "user" | "tester" | "partner" | "admin" | "curp";

export const HIDDEN_CAPABILITIES: Record<PreviewRole, string[]> = {
  curp: [
    "home.previewHiddenCapability.adminDashboard",
    "home.previewHiddenCapability.roleManagement",
    "home.previewHiddenCapability.userManagement",
    "home.previewHiddenCapability.crm",
    "home.previewHiddenCapability.activityExports",
    "home.previewHiddenCapability.planTemplates",
    "home.previewHiddenCapability.aiAssistant",
  ],
  admin: [
    "home.previewHiddenCapability.productRoadmap",
    "home.previewHiddenCapability.ethos",
    "home.previewHiddenCapability.roleViewManagement",
  ],
  agent: [
    "home.previewHiddenCapability.adminDashboard",
    "home.previewHiddenCapability.roleManagement",
    "home.previewHiddenCapability.userManagement",
    "home.previewHiddenCapability.activityExports",
  ],
  partner: [
    "home.previewHiddenCapability.adminDashboard",
    "home.previewHiddenCapability.roleManagement",
    "home.previewHiddenCapability.userManagement",
    "home.previewHiddenCapability.activityExports",
    "home.previewHiddenCapability.crm",
    "home.previewHiddenCapability.planEditing",
    "home.previewHiddenCapability.contractBilling",
    "home.previewHiddenCapability.supplierManagement",
    "home.previewHiddenCapability.networkConfig",
    "home.previewHiddenCapability.demoControls",
  ],
  user: [
    "home.previewHiddenCapability.adminDashboard",
    "home.previewHiddenCapability.roleManagement",
    "home.previewHiddenCapability.userManagement",
    "home.previewHiddenCapability.crm",
    "home.previewHiddenCapability.activityExports",
    "home.previewHiddenCapability.planTemplates",
    "home.previewHiddenCapability.aiAssistant",
  ],
  tester: [
    "home.previewHiddenCapability.adminDashboard",
    "home.previewHiddenCapability.roleManagement",
    "home.previewHiddenCapability.userManagement",
    "home.previewHiddenCapability.crm",
    "home.previewHiddenCapability.activityExports",
    "home.previewHiddenCapability.planTemplates",
    "home.previewHiddenCapability.aiAssistant",
  ],
};
