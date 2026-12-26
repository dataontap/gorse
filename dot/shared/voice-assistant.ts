import { z } from "zod";

// Stock voices from the speech provider. Labels are proper names; descriptions are translated.
export const ASSISTANT_VOICES = [
  { id: "sarah", name: "Sarah", providerId: "EXAVITQu4vr4xnSDxMaL" },
  { id: "jessica", name: "Jessica", providerId: "cgSgspJ2msm6clMCkdW9" },
  { id: "matilda", name: "Matilda", providerId: "XrExE9yKIg1WjnnlVkGX" },
  { id: "alice", name: "Alice", providerId: "Xb7hH8MSUJpSbSDYk0k2" },
  { id: "chris", name: "Chris", providerId: "iP95p4xoKVk53GoZ742B" },
  { id: "brian", name: "Brian", providerId: "nPczCjzI2devNBz1zQrb" },
  { id: "george", name: "George", providerId: "JBFqnCBsd6RMkjVDRZzb" },
  { id: "river", name: "River", providerId: "SAz9YHcvj6GT2YYXdXww" },
] as const;

const voiceIds = ["my_voice", ...ASSISTANT_VOICES.map(v => v.id)] as [string, ...string[]];

export const assistantSettingsSchema = z.object({
  name: z.string().trim().min(1).max(40),
  voice: z.enum(voiceIds),
  greeting: z.string().trim().max(300),
  instructions: z.string().trim().max(1500),
});
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;
export const defaultAssistantSettings: AssistantSettings = { name: "Dot", voice: "sarah", greeting: "", instructions: "" };

export const practiceTurnSchema = z.object({
  direction: z.enum(["inbound", "outbound"]),
  goal: z.string().trim().max(300).default(""),
  language: z.enum(["en", "fr", "es"]).default("en"),
  localTime: z.string().max(80).default(""),
  text: z.string().trim().max(1000).optional(),
  history: z.array(z.object({ speaker: z.enum(["assistant", "person"]), text: z.string().max(2000) })).max(30).default([]),
});
