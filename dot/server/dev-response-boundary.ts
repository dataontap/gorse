import type { RequestHandler } from "express";

/** A late Express next() must not let development assets rewrite a response
 * already owned by an API/page handler. Keep Vite's CORS layer off that path. */
export function onlyUnsentDevelopmentResponses(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    if (res.headersSent || res.writableEnded) return;
    return handler(req, res, next);
  };
}
