import { onlyUnsentDevelopmentResponses } from "./dev-response-boundary";
import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { createServer as createViteServer, createLogger } from "vite";
import { type Server } from "http";
import viteConfig from "../vite.config";
import { nanoid } from "nanoid";

const viteLogger = createLogger();

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

export async function setupVite(app: Express, server: Server) {
  app.use("/satellite-assets", express.static(path.resolve(import.meta.dirname, "../node_modules/cesium/Build/Cesium"), {
    index: false, fallthrough: false,
  }));
  app.use("/satellite-view.html", satelliteHeaders);
  const serverOptions = {
    ...viteConfig.server,
    middlewareMode: true,
    // The browser reaches the HTTPS preview proxy, not this internal port.
    // Set both ports so a failed upgrade never builds "localhost:undefined".
    hmr: { server, port: 5000, clientPort: process.env.REPL_ID ? 443 : 5000 },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    customLogger: {
      ...viteLogger,
      error: (msg, options) => {
        viteLogger.error(msg, options);
        process.exit(1);
      },
    },
    server: serverOptions,
    appType: "custom",
  });

  app.use(onlyUnsentDevelopmentResponses(vite.middlewares));
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        import.meta.dirname,
        "..",
        "client",
        url.split("?")[0] === "/satellite-view.html" ? "satellite-view.html" : "index.html",
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`,
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

export function serveStatic(app: Express) {
  const distPath = path.resolve(import.meta.dirname, "public");

  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  app.use("/satellite-view.html", satelliteHeaders);
  app.use("/satellite-assets", express.static(path.join(distPath, "satellite-assets"), {
    index: false, fallthrough: false, maxAge: "1h",
  }));
  app.use(express.static(distPath));

  // fall through to index.html if the file doesn't exist
  app.use("*", (_req, res) => {
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}

// Viewer-only policy: no third-party imagery, credentials, or arbitrary providers.
function satelliteHeaders(_req: express.Request, res: express.Response, next: express.NextFunction) {
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Content-Security-Policy", [
    // Cesium's bundled Knockout uses indirect eval for its global binding.
    // This exception applies ONLY to the isolated, synthetic-data viewer.
    "default-src 'self'", `script-src 'self' 'unsafe-eval'${process.env.NODE_ENV !== "production" ? " 'unsafe-inline'" : ""}`,
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    `connect-src 'self'${process.env.NODE_ENV !== "production" ? " ws: wss:" : ""}`,
    "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'",
    "form-action 'none'",
  ].join("; "));
  next();
}
