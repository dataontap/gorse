export const defaultPlanSpeedTemplates = [
  ["Low Speed", "256Kbps"],
  ["Essential Speed", "1Mbps"],
  ["Basic Speed", "2Mbps"],
  ["Standard Speed", ">1Gbps"],
  ["Top Speed", ">10Gbps"],
].map(([name, speedValue], sortOrder) => ({
  name, speedValue, speedLabel: `${name} - ${speedValue}`, sortOrder,
}));

export function planSpeedOption(template: { name: string; speedValue: string; speedLabel: string }) {
  // Existing databases can still contain the original seeded defaults.
  // Match the full preset, not just a speed shared by custom templates.
  const legacyValue = template.name === "Standard Speed" ? "5Mbps" : template.name === "Top Speed" ? "1Gbps" : undefined;
  const preset = legacyValue && template.speedValue === legacyValue && template.speedLabel === `${template.name} - ${legacyValue}`
    ? defaultPlanSpeedTemplates.find(row => row.name === template.name) : undefined;
  const { speedValue: value, speedLabel: label } = preset ?? template;
  return { value, label };
}
