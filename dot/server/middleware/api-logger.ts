import type { Request, Response, NextFunction } from 'express';
import { storage } from '../storage';
import { getClientIp, getGeolocation } from '../geolocation';
import type { User } from '@shared/schema';
import { classifyApiOutcome } from '../api-outcome';

/**
 * API Logging Middleware
 * Captures all API requests with detailed metrics and geolocation data
 */
export function apiLogger(req: Request, res: Response, next: NextFunction) {
  if (/^\/api\/(?:brand-workspace|admin\/brandadmin)(\/|$)/.test(req.path)) return next();
  // Only log API routes and MCP endpoints
  if (!req.path.startsWith('/api/') && !req.path.startsWith('/mcp/')) {
    return next();
  }

  // Skip logging for certain endpoints (e.g., auth/user which is called frequently)
  // BOSS callbacks are machine-to-machine and are durably represented by the
  // dedicated, sanitized callback-event record. Do not trigger geolocation or
  // API-log persistence for them.
  const skipPaths = ['/api/auth/user', '/api/boss/callback'];
  if (skipPaths.includes(req.path)) {
    return next();
  }
  // Automatic fixture evidence is retained only in its bounded, owner-scoped
  // inbox. Never capture response bodies or geolocation for receiver routes.
  if (/^\/api\/(?:v1\/)?(?:me\/auto-reload|webhooks\/oxio\/usage)(\/|$)/.test(req.path)) {
    return next();
  }

  const startTime = Date.now();
  // Capture now: mounted routers rewrite req.path (e.g. "/api/crm/x" → "/x")
  // before the response finishes.
  const logPath = req.path;
  const ipAddress = getClientIp(req);
  
  // Capture the original res.json to intercept the response
  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);

  let responseBody: any = null;
  let isResponseCaptured = false;

  // Override res.json to capture response
  res.json = function (body: any) {
    if (!isResponseCaptured) {
      responseBody = body;
      isResponseCaptured = true;
    }
    return originalJson(body);
  };

  // Override res.send to capture response
  res.send = function (body: any) {
    if (!isResponseCaptured) {
      responseBody = body;
      isResponseCaptured = true;
    }
    return originalSend(body);
  };

  // Listen for response finish
  res.on('finish', async () => {
    try {
      const duration = Date.now() - startTime;
      const user = req.user as User | undefined;
      const failed = res.statusCode >= 400;

      // Get geolocation data (async, but we don't await to avoid slowing down response)
      const geoData = await getGeolocation(ipAddress);

      // Decimal columns must receive either a valid numeric string or null —
      // never empty strings, "NaN", or "undefined", which Postgres rejects.
      const latitude =
        typeof geoData.latitude === 'number' && Number.isFinite(geoData.latitude)
          ? String(geoData.latitude)
          : null;
      const longitude =
        typeof geoData.longitude === 'number' && Number.isFinite(geoData.longitude)
          ? String(geoData.longitude)
          : null;

      // Determine error details if failed
      let errorMessage: string | null = null;

      if (failed && responseBody) {
        // Try to parse error from response
        if (typeof responseBody === 'string') {
          try {
            const parsed = JSON.parse(responseBody);
            errorMessage = parsed.message || parsed.error || null;
          } catch {
            errorMessage = responseBody.substring(0, 500);
          }
        } else if (typeof responseBody === 'object') {
          errorMessage = responseBody.message || responseBody.error || null;
        }

      }

      // Expected outcomes (not permitted, no data yet, not configured) are
      // recorded with their status but do not count as errors.
      const { isSuccess, errorType } = classifyApiOutcome(res.statusCode, errorMessage);

      // Create API call log
      await storage.createApiCallLog({
        path: logPath,
        method: req.method,
        statusCode: res.statusCode,
        duration,
        isSuccess,
        userId: user?.id || null,
        organizationId: null, // Will be populated when we have org context
        brandId: null, // Will be populated when we have brand context
        ipAddress,
        country: geoData.country,
        countryCode: geoData.countryCode,
        city: geoData.city,
        region: geoData.region,
        latitude,
        longitude,
        errorType,
        errorMessage,
        userAgent: req.headers['user-agent'] || null,
      });
    } catch (error) {
      // Silently fail - don't break the API if logging fails
      console.error('Failed to log API call:', error);
    }
  });

  next();
}
