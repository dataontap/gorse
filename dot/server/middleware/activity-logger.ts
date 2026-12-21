import type { Request } from 'express';
import { storage } from '../storage';
import { getClientIp, getGeolocation } from '../geolocation';
import type { User } from '@shared/schema';
import crypto from 'crypto';

/**
 * Log user activity with detailed tracking
 */
export async function logUserActivity(
  userId: string,
  action: string,
  actionCategory: string,
  description: string,
  req?: Request,
  entityType?: string | null,
  entityId?: string | null,
  metadata?: Record<string, any> | null
) {
  try {
    const ipAddress = req ? getClientIp(req) : null;
    let location = null;
    let country: string | null = null;
    let city: string | null = null;
    let isp: string | null = null;
    let connectionType: string | null = null;
    const deviceInfo = req ? req.headers['user-agent'] : null;

    if (ipAddress) {
      const geo = await getGeolocation(ipAddress);
      country = geo.country || null;
      city = geo.city || null;
      location = city && country ? `${city}, ${country}` : country || null;
      isp = geo.isp;
      connectionType = geo.connectionType;
    }

    await storage.createUserActivityLog({
      userId,
      action,
      actionCategory,
      description,
      entityType: entityType || null,
      entityId: entityId || null,
      metadata: metadata || null,
      ipAddress,
      country,
      city,
      isp,
      connectionType,
    });

    await storage.createUserLog({
      userId,
      action: description,
      status: 'success',
      ipAddress,
      location,
      userAgent: deviceInfo,
      isp,
      connectionType,
      deviceInfo,
    });

    try {
      await storage.updateUserGeoInfo(userId, {
        lastIp: ipAddress,
        lastCountry: country,
        lastCity: city,
        lastIsp: isp,
        lastSeenAt: new Date(),
      });
    } catch (geoErr) {
      console.error('[GeoUpdate] Failed to update user geo info:', geoErr);
    }
    const userAgentText = req?.headers['user-agent'] || null;
    if (userAgentText) {
      const osType = /android/i.test(userAgentText)
        ? "Android"
        : /iphone|ipad|ipod|ios/i.test(userAgentText)
          ? "iOS"
          : "other";
      const deviceType = /ipad|tablet/i.test(userAgentText) ? "tablet" : /mobile|iphone|android/i.test(userAgentText) ? "phone" : "other";
      const imei = crypto.createHash("sha256").update(`${userId}:${userAgentText}`).digest("hex").slice(0, 20);
      const isPixelDevice = /pixel\s*10[a-z]?\b/i.test(userAgentText) || /pixel/i.test(userAgentText);
      const make = /google/i.test(userAgentText) || isPixelDevice ? "Google" : /apple/i.test(userAgentText) ? "Apple" : null;
      const pixelModel = userAgentText.match(/pixel\s*10[a-z]?\b/i)?.[0] ?? (isPixelDevice ? "Pixel 10" : null);
      const model = pixelModel
        ? `Google ${pixelModel.replace(/\s+/g, " ").trim()}`
        : /pixel\s*\d+/i.test(userAgentText)
          ? `Google ${userAgentText.match(/pixel\s*\d+/i)?.[0] ?? ""}`.trim()
          : /iphone/i.test(userAgentText)
            ? "iPhone"
            : /ipad/i.test(userAgentText)
              ? "iPad"
              : /galaxy/i.test(userAgentText)
                ? "Galaxy"
                : null;
      const deviceInfo = {
        identitySource: "browser_fingerprint",
        userAgent: userAgentText,
        ipAddress,
        country,
        city,
        isp,
        connectionType,
        deviceType,
        osType,
      };
      const existing = await storage.getDeviceHistoryByUser(userId).catch(() => []);
      const current =
        existing.find((row: any) => row.imei === imei) ??
        existing.find((row: any) =>
          row.status === "active" &&
          row.metadata &&
          typeof row.metadata === "object" &&
          (
            row.metadata.identitySource === "browser_fingerprint" ||
            Object.prototype.hasOwnProperty.call(row.metadata, "userAgent")
          )) ??
        null;
      if (current) {
        if (current.imei === imei && current.model === model && current.osType === osType) {
          return;
        }
        await storage.updateDeviceHistory(current.id, {
          imei,
          make: make ?? current.make ?? null,
          model: model ?? current.model ?? null,
          osType,
          deviceType,
          lastSeenAt: new Date(),
          metadata: {
            ...(current.metadata && typeof current.metadata === "object" ? current.metadata as Record<string, unknown> : {}),
            ...deviceInfo,
          },
        });
      } else {
        await storage.createDeviceHistory({
          userId,
          imei,
          make,
          model,
          osType,
          deviceType,
          status: "active",
          lastSeenAt: new Date(),
          metadata: deviceInfo,
        } as any).catch(() => null);
      }
    }
  } catch (error) {
    console.error('Failed to log user activity:', error);
  }
}

/**
 * Helper to log a FAILED login attempt where there is no `userId` yet
 * (e.g. unverified email, no invite, blocked domain). Writes to `user_logs`
 * (which allows a NULL `user_id`) so the row is queryable even when no account
 * was ever created.
 */
export async function logFailedLogin(
  attemptedEmail: string,
  reason: string,
  req?: Request
) {
  try {
    const ipAddress = req ? getClientIp(req) : null;
    const userAgent = req ? (req.headers['user-agent'] as string | undefined) || null : null;
    let location: string | null = null;
    let isp: string | null = null;
    let connectionType: string | null = null;
    if (ipAddress) {
      try {
        const geo = await getGeolocation(ipAddress);
        const country = geo.country || null;
        const city = geo.city || null;
        location = city && country ? `${city}, ${country}` : country || null;
        isp = geo.isp || null;
        connectionType = geo.connectionType || null;
      } catch {
        // best-effort geo only
      }
    }
    await storage.createUserLog({
      userId: null,
      action: `login_failed: ${reason} for ${attemptedEmail || '(no email)'}`,
      status: 'failed',
      ipAddress,
      location,
      userAgent,
      isp,
      connectionType,
      deviceInfo: userAgent,
    });
  } catch (error) {
    console.error('Failed to log failed login attempt:', error);
  }
}

/**
 * Helper to log authentication events
 */
export async function logAuthActivity(
  userId: string,
  action: 'login' | 'logout' | 'register' | 'password_reset',
  req: Request
) {
  const descriptions = {
    login: 'User logged in',
    logout: 'User logged out',
    register: 'User registered',
    password_reset: 'User reset password',
  };

  await logUserActivity(
    userId,
    action,
    'auth',
    descriptions[action],
    req
  );
}

/**
 * Helper to log plan-related activities
 */
export async function logPlanActivity(
  userId: string,
  action: 'create' | 'update' | 'delete' | 'deploy',
  planId: string,
  planName: string,
  req?: Request,
  metadata?: Record<string, any>
) {
  const descriptions = {
    create: `Created plan "${planName}"`,
    update: `Updated plan "${planName}"`,
    delete: `Deleted plan "${planName}"`,
    deploy: `Deployed plan "${planName}"`,
  };

  await logUserActivity(
    userId,
    `${action}_plan`,
    'plan',
    descriptions[action],
    req,
    'plan',
    planId,
    metadata
  );
}

/**
 * Helper to log configuration changes
 */
export async function logConfigActivity(
  userId: string,
  action: 'create' | 'update' | 'delete',
  configType: string,
  configId: string,
  configName: string,
  req?: Request,
  metadata?: Record<string, any>
) {
  const descriptions = {
    create: `Created ${configType} "${configName}"`,
    update: `Updated ${configType} "${configName}"`,
    delete: `Deleted ${configType} "${configName}"`,
  };

  await logUserActivity(
    userId,
    `${action}_${configType}`,
    'config',
    descriptions[action],
    req,
    configType,
    configId,
    metadata
  );
}

/**
 * Helper to log template activities
 */
export async function logTemplateActivity(
  userId: string,
  action: 'create' | 'update' | 'delete',
  templateId: string,
  templateName: string,
  req?: Request,
  metadata?: Record<string, any>
) {
  const descriptions = {
    create: `Created template "${templateName}"`,
    update: `Updated template "${templateName}"`,
    delete: `Deleted template "${templateName}"`,
  };

  await logUserActivity(
    userId,
    `${action}_template`,
    'template',
    descriptions[action],
    req,
    'template',
    templateId,
    metadata
  );
}

/**
 * Helper to log webhook activities
 */
export async function logWebhookActivity(
  userId: string,
  action: 'create' | 'update' | 'delete',
  webhookId: string,
  req?: Request,
  metadata?: Record<string, any>
) {
  const descriptions = {
    create: `Created webhook`,
    update: `Updated webhook`,
    delete: `Deleted webhook`,
  };

  await logUserActivity(
    userId,
    `${action}_webhook`,
    'webhook',
    descriptions[action],
    req,
    'webhook',
    webhookId,
    metadata
  );
}
