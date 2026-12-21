import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { storage } from '../storage';
import { generateHmacSignature, verifyHmacSignature, validateTimestamp } from '../lib/crypto';
import { nonceCache } from '../lib/nonce-cache';

/**
 * HMAC authentication middleware for data source ingestion
 * Protects against man-in-the-middle attacks and replay attacks
 * Supports both:
 *   - /api/data-sources/{dataSourceId}/ingest  (dataSourceId in URL)
 *   - /mcp/stream                               (dataSourceId in request body)
 */
export async function requireHmacAuth(req: Request, res: Response, next: NextFunction) {
  try {
    // Extract authentication headers
    const authHeader = req.headers['authorization'] as string;
    const timestamp = req.headers['x-timestamp'] as string;
    const nonce = req.headers['x-nonce'] as string;

    // Validate required headers
    if (!authHeader || !timestamp || !nonce) {
      return res.status(401).json({
        error: 'Missing authentication headers',
        required: ['Authorization', 'X-Timestamp', 'X-Nonce'],
      });
    }

    // Parse Authorization header: "HMAC-SHA256 <API_KEY>:<SIGNATURE>"
    const authMatch = authHeader.match(/^HMAC-SHA256\s+([^:]+):([a-f0-9]+)$/i);
    if (!authMatch) {
      // Do not log the raw Authorization header (or any prefix of it) —
      // even a partial copy can contain the data-source API key.
      console.error(`[HMAC Auth] Invalid auth header format for ${req.method} ${req.path}`);
      return res.status(401).json({
        error: 'Invalid Authorization header format',
        expected: 'HMAC-SHA256 <API_KEY>:<SIGNATURE>',
      });
    }

    const [, apiKey, receivedSignature] = authMatch;

    // Timestamp validation (5-minute window) - log but don't block
    const timestampValidation = validateTimestamp(timestamp, 5);
    const timestampLength = timestamp.length;
    let detectedPrecision = 'seconds';
    if (timestampLength >= 19) detectedPrecision = 'nanoseconds';
    else if (timestampLength >= 16) detectedPrecision = 'microseconds';
    else if (timestampLength >= 13) detectedPrecision = 'milliseconds';

    console.log(`[HMAC Auth] Timestamp check for ${req.method} ${req.path}:`, {
      raw: timestamp,
      length: timestampLength,
      precision: detectedPrecision,
      valid: timestampValidation.valid,
      timeDiffSeconds: timestampValidation.timeDiff
    });

    // 2. Validate API key against environment secret
    const validApiKey = process.env.WNOC_API_KEY!;
    const apiSecret = process.env.WNOC_API_SECRET!;

    if (apiKey !== validApiKey) {
      // Never log key prefixes (even 10 chars) or client IPs. Boolean
      // presence is enough to triage misconfigured clients.
      console.error(`[HMAC Auth] Invalid API key for ${req.method} ${req.path}`, {
        receivedKeyPresent: !!apiKey,
        expectedKeyConfigured: !!validApiKey,
      });
      return res.status(401).json({
        error: 'Invalid API key',
      });
    }

    // 3. Extract data source ID — from URL path or request body
    let dataSourceId: string | null = null;

    // Try URL path first: /api/data-sources/{dataSourceId}/...
    const pathMatch = req.path.match(/\/api\/data-sources\/([^\/]+)/);
    if (pathMatch) {
      dataSourceId = pathMatch[1];
    } else if (req.body && req.body.dataSourceId) {
      // Fallback: dataSourceId in body (e.g. /mcp/stream)
      dataSourceId = req.body.dataSourceId;
    }

    if (!dataSourceId) {
      console.error(`[HMAC Auth] Cannot determine data source ID for ${req.method} ${req.path}`);
      return res.status(400).json({
        error: 'Cannot determine data source ID',
        message: 'Provide dataSourceId in URL path (/api/data-sources/{id}/...) or in the request body',
      });
    }

    // 4. Get data source metadata from database
    // The shared legacy key never authorizes a source promoted into the
    // source-specific Observability connection namespace.
    const dataSource = await storage.getDataSource(dataSourceId, true);
    if (!dataSource) {
      console.error(`[HMAC Auth] Data source not found: ${dataSourceId}`);
      return res.status(404).json({
        error: 'Data source not found',
        dataSourceId,
      });
    }

    // 5. Check if data source is enabled
    if (!dataSource.isEnabled) {
      console.error(`[HMAC Auth] Data source disabled: ${dataSource.name}`);
      return res.status(403).json({
        error: 'Data source is disabled',
      });
    }

    // 6. Generate expected signature using environment secret
    const method = req.method;
    const path = req.path;
    const body = req.body ? JSON.stringify(req.body) : '';

    const expectedSignature = generateHmacSignature(
      apiSecret,
      method,
      path,
      timestamp,
      nonce,
      body
    );

    // 7. Verify signature with constant-time comparison
    if (!verifyHmacSignature(receivedSignature, expectedSignature)) {
      return res.status(401).json({
        error: 'Invalid signature',
        message: 'HMAC signature verification failed',
      });
    }

    // 8. Validate nonce AFTER authentication (prevent DoS)
    const scopedNonce = `${apiKey}:${nonce}`;
    if (!nonceCache.checkAndAdd(scopedNonce, 5)) {
      return res.status(401).json({
        error: 'Duplicate nonce detected',
        message: 'This request has already been processed (potential replay attack)',
      });
    }

    // Authentication successful — attach data source to request
    console.log(`[HMAC Auth] ✅ Authenticated ${req.method} ${req.path} for data source: ${dataSource.name}`);
    (req as any).dataSource = dataSource;
    next();
  } catch (error) {
    console.error('HMAC authentication error:', error);
    res.status(500).json({
      error: 'Authentication failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}
