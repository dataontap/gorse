import { defineConfig } from "drizzle-kit";
import { getDatabaseUrl } from "./shared/database-url";

export default defineConfig({
  out: "./migrations",
  schema: "./shared/schema.ts",
  dialect: "postgresql",
  dbCredentials: {
    url: getDatabaseUrl(),
  },
});
