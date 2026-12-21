import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import fs from "node:fs";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";

export default defineConfig({
  plugins: [
    {
      name: "isolated-satellite-assets",
      closeBundle() {
        const source = path.resolve(import.meta.dirname, "node_modules/cesium/Build/Cesium");
        const target = path.resolve(import.meta.dirname, "dist/public/satellite-assets");
        for (const dir of ["Assets", "Workers", "ThirdParty", "Widgets"]) {
          fs.cpSync(path.join(source, dir), path.join(target, dir), { recursive: true });
        }
        for (const name of ["LICENSE.md", "ThirdParty.json"]) {
          fs.copyFileSync(path.resolve(import.meta.dirname, "node_modules/cesium", name), path.join(target, name));
        }
        fs.copyFileSync(path.resolve(import.meta.dirname, "docs/satellite-view-upstream.md"), path.join(target, "NOTICE.md"));
      },
    },
    react(),
    runtimeErrorOverlay(),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  root: path.resolve(import.meta.dirname, "client"),
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "client/index.html"),
        satellite: path.resolve(import.meta.dirname, "client/satellite-view.html"),
      },
    },
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*", "**/server-assets/**", "**/generated-artifacts/**", "**/uploads/media/**"],
    },
  },
});
