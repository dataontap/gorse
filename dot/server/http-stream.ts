import type { Express, Request, Response } from "express";
import * as storage from "./storage";
import { EventEmitter } from "events";
import { requireHmacAuth } from "./middleware/hmac-auth";
import { requireAdmin } from "./middleware/auth";
import { wsManager } from "./websocket";

/**
 * HTTP Stream Transport for MCP-compatible data ingestion
 * Implements Server-Sent Events (SSE) for real-time streaming
 * 
 * Security: All POST/DELETE endpoints use HMAC-SHA256 authentication
 * GET /events endpoint uses session-based authentication
 */

interface MCPSession {
  id: string;
  dataSourceId: string;
  apiKey: string; // API key that created the session for GET /events auth
  eventStream: EventEmitter;
  createdAt: Date;
  lastActivity: Date;
}

const sessions = new Map<string, MCPSession>();

// Clean up inactive sessions after 30 minutes
setInterval(() => {
  const now = new Date();
  for (const [sessionId, session] of sessions.entries()) {
    const inactiveTime = now.getTime() - session.lastActivity.getTime();
    if (inactiveTime > 30 * 60 * 1000) {
      sessions.delete(sessionId);
      console.log(`Cleaned up inactive MCP session: ${sessionId}`);
    }
  }
}, 5 * 60 * 1000); // Check every 5 minutes

export function setupHTTPStreamTransport(app: Express) {
  
  /**
   * POST /mcp/stream
   * Initialize SSE stream and process data ingestion requests
   * SECURITY: Requires HMAC-SHA256 authentication (same as /api/data-sources/:id/ingest)
   */
  app.post("/mcp/stream", requireHmacAuth, async (req: Request, res: Response) => {
    try {
      // Data source is attached to request by HMAC middleware
      const dataSource = (req as any).dataSource;
      
      const { dataSourceId, data, sessionId } = req.body;

      if (!dataSourceId) {
        return res.status(400).json({ 
          error: "Missing dataSourceId",
          message: "dataSourceId is required for MCP stream ingestion"
        });
      }

      if (!data || !Array.isArray(data)) {
        return res.status(400).json({ 
          error: "Invalid data format",
          message: "Expected array of records in 'data' field"
        });
      }

      // Verify the authenticated data source matches the requested one
      if (dataSource.id !== dataSourceId) {
        return res.status(403).json({
          error: 'Data source ID mismatch',
          message: 'The authenticated API key does not match the requested data source ID'
        });
      }

      // Create or retrieve session
      let session: MCPSession;
      if (sessionId && sessions.has(sessionId)) {
        session = sessions.get(sessionId)!;
        
        // Verify session belongs to the same data source
        if (session.dataSourceId !== dataSourceId) {
          return res.status(403).json({
            error: 'Session ownership mismatch',
            message: 'The session ID does not belong to this data source'
          });
        }
        
        session.lastActivity = new Date();
      } else {
        const newSessionId = `mcp-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
        session = {
          id: newSessionId,
          dataSourceId,
          apiKey: dataSource.apiKey, // Store for GET /events authentication
          eventStream: new EventEmitter(),
          createdAt: new Date(),
          lastActivity: new Date(),
        };
        sessions.set(newSessionId, session);
      }

      const startTime = Date.now();
      let recordsProcessed = 0;
      let recordsFailed = 0;
      const errors: string[] = [];

      // Process each record
      for (const record of data) {
        try {
          // Only process recent data (last 24 hours) - ignore old sensor data
          const recordAge = Date.now() - new Date(record.startTime).getTime();
          const maxAge = 24 * 60 * 60 * 1000; // 24 hours in milliseconds
          
          if (recordAge > maxAge) {
            // Skip old data silently - don't count as error or success
            continue;
          }
          
          const safeRound = (v: unknown): number | null => {
            const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
            return Number.isFinite(n) ? Math.round(n) : null;
          };
          const safeRoundStr = (v: unknown): string | null => {
            const r = safeRound(v);
            return r === null ? null : String(r);
          };
          await storage.createNetworkSession({
            organizationId: dataSource.organizationId || undefined,
            dataSourceId: dataSource.id,
            userId: record.userId,
            sessionId: record.sessionId,
            networkType: record.networkType || '4G',
            startTime: new Date(record.startTime),
            endTime: record.endTime ? new Date(record.endTime) : null,
            duration: safeRound(record.duration),
            isAvailable: record.isSuccessful ?? record.isAvailable ?? true,
            averageSpeed: safeRoundStr(record.averageSpeed),
            averageLatency: safeRoundStr(record.averageLatency),
            packetLoss: safeRoundStr(record.packetLoss),
            dataUsed: safeRoundStr(record.dataUsed),
            signalStrength: safeRound(record.signalStrength),
            location: record.location,
          });
          recordsProcessed++;
          
          // Emit progress event
          session.eventStream.emit('progress', {
            recordsProcessed,
            recordsFailed,
            currentRecord: record.sessionId
          });
        } catch (error) {
          recordsFailed++;
          errors.push(`Record ${record.sessionId}: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
      }

      const executionTime = Date.now() - startTime;
      const status = recordsFailed === 0 ? 'success' : recordsFailed < data.length ? 'partial' : 'error';

      // Log the ingestion
      await storage.createDataSourceLog({
        dataSourceId: dataSource.id,
        status,
        recordsProcessed,
        recordsFailed,
        errorMessage: errors.length > 0 ? errors.join('; ') : null,
        executionTime,
        payload: { sample: data.slice(0, 3) },
      });

      // Update source sync status
      await storage.updateDataSourceSync(dataSource.id, status === 'success', errors.join('; ') || undefined);

      // Send response
      res.json({
        success: true,
        sessionId: session.id,
        recordsProcessed,
        recordsFailed,
        executionTime,
        status,
        errors: errors.length > 0 ? errors : undefined,
      });

    } catch (error) {
      console.error("MCP Stream ingestion error:", error);
      res.status(500).json({ 
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Failed to process stream ingestion"
      });
    }
  });

  /**
   * GET /mcp/stream/events
   * Subscribe to SSE events for real-time progress updates
   * SECURITY: Requires X-API-Key header authentication
   */
  app.get("/mcp/stream/events", async (req: Request, res: Response) => {
    try {
      // Authenticate using API key
      const apiKey = req.headers['x-api-key'] as string;
      const validApiKey = process.env.WNOC_API_KEY;
      
      if (!apiKey) {
        return res.status(401).json({
          error: 'Missing API key',
          message: 'X-API-Key header is required'
        });
      }
      
      if (!validApiKey || apiKey !== validApiKey) {
        return res.status(401).json({
          error: 'Invalid API key',
          message: 'The provided API key is not valid'
        });
      }

      const sessionId = req.query.sessionId as string;

      if (!sessionId) {
        return res.status(400).json({ 
          error: "Missing sessionId",
          message: "sessionId query parameter is required"
        });
      }

      const session = sessions.get(sessionId);
      if (!session) {
        return res.status(404).json({ 
          error: "Session not found",
          message: `Session ${sessionId} does not exist or has expired`
        });
      }

      // Verify session belongs to the authenticated API key
      if (session.apiKey !== apiKey) {
        return res.status(403).json({
          error: 'Session access denied',
          message: 'This session does not belong to your API key'
        });
      }

      // Set up SSE (no wildcard CORS - client must provide API key)
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });

    // Send initial connection event
    res.write(`data: ${JSON.stringify({ type: 'connected', sessionId })}\n\n`);

    // Listen for progress events
    const progressHandler = (progress: any) => {
      res.write(`data: ${JSON.stringify({ type: 'progress', ...progress })}\n\n`);
    };

    session.eventStream.on('progress', progressHandler);

      // Clean up on disconnect
      req.on('close', () => {
        session.eventStream.removeListener('progress', progressHandler);
      });
    } catch (error) {
      console.error("SSE stream error:", error);
      if (!res.headersSent) {
        res.status(500).json({
          error: "Internal server error",
          message: error instanceof Error ? error.message : "Failed to establish SSE stream"
        });
      }
    }
  });

  /**
   * DELETE /mcp/stream/:sessionId
   * Terminate an MCP session
   * SECURITY: Requires HMAC-SHA256 authentication
   */
  app.delete("/mcp/stream/:sessionId", requireHmacAuth, async (req: Request, res: Response) => {
    try {
      // Data source is attached to request by HMAC middleware
      const dataSource = (req as any).dataSource;
      const { sessionId } = req.params;

      if (sessions.has(sessionId)) {
        const session = sessions.get(sessionId)!;
        
        // Verify session belongs to the authenticated data source
        if (session.dataSourceId !== dataSource.id) {
          return res.status(403).json({
            error: 'Session access denied',
            message: 'This session does not belong to your data source'
          });
        }
        
        sessions.delete(sessionId);
        res.json({ 
          success: true,
          message: `Session ${sessionId} terminated successfully`
        });
      } else {
        res.status(404).json({ 
          error: "Session not found",
          message: `Session ${sessionId} does not exist`
        });
      }
    } catch (error) {
      console.error("Session termination error:", error);
      res.status(500).json({
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Failed to terminate session"
      });
    }
  });

  /**
   * GET /mcp/health
   * Health check endpoint for MCP transport
   */
  app.get("/mcp/health", (_req: Request, res: Response) => {
    res.json({
      status: "healthy",
      transport: "http-stream",
      activeSessions: sessions.size,
      timestamp: new Date().toISOString()
    });
  });

  const SIMULATION_TTL_MS = 5 * 60 * 1000;
  const simulationIntervals = new Map<string, ReturnType<typeof setInterval>>();
  const simulationTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

  function stopSimulation(deviceId: string) {
    const interval = simulationIntervals.get(deviceId);
    if (interval) {
      clearInterval(interval);
      simulationIntervals.delete(deviceId);
    }
    const timeout = simulationTimeouts.get(deviceId);
    if (timeout) {
      clearTimeout(timeout);
      simulationTimeouts.delete(deviceId);
    }
  }

  function ingestSensorData(deviceId: string, payload: Record<string, unknown>, source: "live" | "simulation" = "live") {
    const isXYZ = (v: unknown): v is { x: number; y: number; z: number } =>
      !!v && typeof (v as Record<string, unknown>).x === "number" && typeof (v as Record<string, unknown>).y === "number" && typeof (v as Record<string, unknown>).z === "number";
    const isOrientation = (v: unknown): v is { alpha: number; beta: number; gamma: number } =>
      !!v && typeof (v as Record<string, unknown>).alpha === "number" && typeof (v as Record<string, unknown>).beta === "number" && typeof (v as Record<string, unknown>).gamma === "number";

    const sensorData = {
      accelerometer: isXYZ(payload.accelerometer) ? { x: payload.accelerometer.x, y: payload.accelerometer.y, z: payload.accelerometer.z } : null,
      gyroscope: isXYZ(payload.gyroscope) ? { x: payload.gyroscope.x, y: payload.gyroscope.y, z: payload.gyroscope.z } : null,
      magnetometer: isXYZ(payload.magnetometer) ? { x: payload.magnetometer.x, y: payload.magnetometer.y, z: payload.magnetometer.z } : null,
      orientation: isOrientation(payload.orientation) ? { alpha: payload.orientation.alpha, beta: payload.orientation.beta, gamma: payload.orientation.gamma } : null,
      barometer: typeof payload.barometer === "number" ? payload.barometer : null,
      light: typeof payload.light === "number" ? payload.light : null,
      temperature: typeof payload.temperature === "number" ? payload.temperature : null,
      source,
    };

    wsManager.broadcastSensorData(deviceId, sensorData);
  }

  const stationaryBaseline = {
    accelX: 0.02,
    accelY: 9.81,
    accelZ: -0.03,
    magX: 22.5,
    magY: -13.2,
    magZ: -44.0,
    alpha: 315,
    beta: 5,
    gamma: -2,
    barometer: 1013.25,
    light: 52,
    temperature: 21.0,
  };

  function generateSensorFrame(_t: number) {
    const noise = (amplitude: number) => (Math.random() - 0.5) * amplitude;

    return {
      accelerometer: {
        x: stationaryBaseline.accelX + noise(0.04),
        y: stationaryBaseline.accelY + noise(0.03),
        z: stationaryBaseline.accelZ + noise(0.04),
      },
      gyroscope: {
        x: noise(0.008),
        y: noise(0.008),
        z: noise(0.005),
      },
      magnetometer: {
        x: stationaryBaseline.magX + noise(0.3),
        y: stationaryBaseline.magY + noise(0.3),
        z: stationaryBaseline.magZ + noise(0.2),
      },
      orientation: {
        alpha: stationaryBaseline.alpha + noise(0.15),
        beta: stationaryBaseline.beta + noise(0.1),
        gamma: stationaryBaseline.gamma + noise(0.1),
      },
      barometer: stationaryBaseline.barometer + noise(0.02),
      light: Math.max(0, stationaryBaseline.light + noise(0.4)),
      temperature: stationaryBaseline.temperature + noise(0.01),
    };
  }

  app.post("/mcp/sensor-stream", (req: Request, res: Response) => {
    try {
      // Intentionally do NOT log req.ip or any portion of the API key.
      // Both are PII / secret-adjacent and would expose values in central
      // log aggregators that have a wider audience than the request path.
      console.log(`[SensorStream] Incoming POST /mcp/sensor-stream — deviceId: ${req.body?.deviceId || "(none)"}`);

      const apiKey = req.headers["x-api-key"] as string;
      const validApiKey = process.env.WNOC_API_KEY;

      if (!apiKey || !validApiKey || apiKey !== validApiKey) {
        // Boolean flags only — never the key bytes themselves.
        console.warn(`[SensorStream] AUTH REJECTED — apiKey present: ${!!apiKey}, validKey configured: ${!!validApiKey}`);
        return res.status(401).json({
          error: "Unauthorized",
          message: "Valid X-API-Key header is required",
        });
      }

      const { deviceId } = req.body;

      if (!deviceId || typeof deviceId !== "string") {
        return res.status(400).json({
          error: "Missing deviceId",
          message: "deviceId is required for sensor stream ingestion"
        });
      }

      ingestSensorData(deviceId, req.body);
      console.log(`[SensorStream] Ingested live data for device: ${deviceId}`);

      res.json({ success: true, deviceId });
    } catch (error) {
      console.error("Sensor stream ingestion error:", error);
      res.status(500).json({
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Failed to process sensor data"
      });
    }
  });

  app.post("/api/admin/simulate-sensor", requireAdmin, (req: Request, res: Response) => {
    try {
      const { deviceId, action } = req.body;

      if (!deviceId || typeof deviceId !== "string" || deviceId.length > 100) {
        return res.status(400).json({ error: "Valid deviceId is required" });
      }

      if (action !== "start" && action !== "stop") {
        return res.status(400).json({ error: "action must be 'start' or 'stop'" });
      }

      if (action === "stop") {
        stopSimulation(deviceId);
        return res.json({ success: true, action: "stopped", deviceId });
      }

      if (simulationIntervals.has(deviceId)) {
        return res.status(409).json({ error: "Simulation already running for this device" });
      }

      let t = 0;
      const sendFrame = () => {
        t += 0.05;
        const frame = generateSensorFrame(t);
        ingestSensorData(deviceId, frame, "simulation");
      };

      sendFrame();
      const interval = setInterval(sendFrame, 100);
      simulationIntervals.set(deviceId, interval);

      const ttl = setTimeout(() => stopSimulation(deviceId), SIMULATION_TTL_MS);
      simulationTimeouts.set(deviceId, ttl);

      res.json({ success: true, action: "started", deviceId });
    } catch (error) {
      console.error("Sensor simulation error:", error);
      res.status(500).json({
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Failed to start simulation"
      });
    }
  });

  console.log("HTTP Stream Transport initialized at /mcp/stream");
}
