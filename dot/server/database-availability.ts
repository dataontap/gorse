import type { Request, Response, NextFunction } from "express";
import { databaseRequestFailure, isDatabaseConnectionError } from "../shared/database-errors";

export class DatabaseAvailability {
  ready = false;
  unavailable = false;

  markUnavailable = () => { this.unavailable = true; };

  async probe(query: () => Promise<unknown>): Promise<boolean> {
    try {
      await query();
      this.unavailable = false;
      return true;
    } catch (error) {
      if (!isDatabaseConnectionError(error)) throw error;
      this.markUnavailable();
      return false;
    }
  }

  middleware = (req: Request, res: Response, next: NextFunction) => {
    if (req.path === "/health/live" && ["GET", "HEAD"].includes(req.method)) {
      return res.set("Cache-Control", "no-store").status(200).json({ status: "alive" });
    }
    if (req.path === "/health/ready" && ["GET", "HEAD"].includes(req.method)) {
      return res.set("Cache-Control", "no-store").status(this.ready && !this.unavailable ? 200 : 503)
        .json({ status: this.ready && !this.unavailable ? "ready" : "unavailable" });
    }
    if (this.ready && !this.unavailable) {
      return databaseRequestFailure.run(() => {
        this.markUnavailable();
        if (!res.headersSent && !res.writableEnded) this.respond(req, res);
      }, next);
    }
    return this.respond(req, res);
  };

  respond(req: Request, res: Response) {
    const message = this.unavailable
      ? "Service temporarily unavailable. We cannot connect to the database. Please try again shortly."
      : "Server is starting up. Please try again shortly.";
    res.set({ "Cache-Control": "no-store", "Retry-After": "30" });
    if (["GET", "HEAD"].includes(req.method) &&
        !/^\/(api|mcp|health)(\/|$)/.test(req.path) && req.accepts("html")) {
      // Keep the root deployment liveness check up while reporting actual readiness
      // separately. All API requests and mutations remain non-successful.
      return res.status(200).type("html").send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30"><title>Temporarily unavailable</title>
<style>body{margin:0;background:#f4f6fb;color:#243247;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:480px;margin:24px;padding:32px;background:white;border:1px solid #dbe1eb;border-radius:16px}h1{font-size:26px}p{line-height:1.6}a{color:#245ac4}</style></head>
<body><main role="status"><h1>${this.unavailable ? "Temporarily unavailable" : "Starting up"}</h1><p>${message}</p><p>Account services are paused. This page will check again automatically.</p><a href="">Try again</a></main></body></html>`);
    }
    return res.status(503).json({
      status: this.unavailable ? "database_unavailable" : "starting", message,
    });
  }
}