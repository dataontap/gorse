interface GeoLocationData {
  country: string | null;
  countryCode: string | null;
  city: string | null;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  isp: string | null;
  connectionType: string | null; // e.g., "5G", "LTE", "WiFi"
}

const KNOWN_MOBILE_CARRIERS = [
  'telus', 'bell canada', 'bell mobility', 'rogers', 'koodo', 'fido', 'virgin mobile', 'freedom mobile', 'chatr', 'lucky mobile', 'public mobile', 'sasktel', 'videotron',
  'at&t', 'verizon', 't-mobile', 'sprint', 'us cellular', 'cricket', 'metro by t-mobile', 'boost mobile', 'mint mobile', 'visible',
  'vodafone', 'orange s.a', 'o2 ', 'ee limited', 'three ', 'telia', 'telenor', 'swisscom', 'proximus', 'kpn',
  'movistar', 'claro', 'entel', 'tigo',
  'airtel', 'reliance jio', 'bsnl',
  'telstra', 'optus',
  'ntt docomo', 'softbank', 'kddi',
  'china mobile', 'china unicom', 'china telecom',
  'sk telecom', 'kt corp', 'lg u+',
  'bite ', 'tele2', 'dna oyj', 'elisa oyj',
  'communications inc', 'wireless inc', 'mobility inc',
];

function detectConnectionType(ispName: string | null): string {
  if (!ispName) return 'WiFi';
  const lower = ispName.toLowerCase();
  for (const carrier of KNOWN_MOBILE_CARRIERS) {
    if (lower.includes(carrier)) return 'LTE';
  }
  return 'WiFi';
}

// In-memory cache for geolocation data (expires after 24 hours)
const geoCache = new Map<string, { data: GeoLocationData; expiry: number }>();
const CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

/**
 * Get geolocation data for an IP address with caching
 * Tries each configured provider in order (see geoProviders below)
 */
export async function getGeolocation(ipAddress: string): Promise<GeoLocationData> {
  // Default/fallback response
  const defaultGeo: GeoLocationData = {
    country: null,
    countryCode: null,
    city: null,
    region: null,
    latitude: null,
    longitude: null,
    isp: null,
    connectionType: null,
  };

  // Extract IPv4 if it's an IPv4-mapped IPv6 address
  let cleanIp = ipAddress;
  if (ipAddress.startsWith('::ffff:')) {
    cleanIp = ipAddress.split(':').pop() || ipAddress;
  }

  // Skip geolocation for localhost/private IPs
  if (!cleanIp || cleanIp === '::1' || cleanIp === '127.0.0.1' || cleanIp.startsWith('127.') || cleanIp.startsWith('192.168.') || cleanIp.startsWith('10.')) {
    return {
      ...defaultGeo,
      country: 'Unknown',
      countryCode: 'XX',
      city: 'Unknown',
      region: 'Unknown',
      latitude: null,
      longitude: null,
      isp: 'Local Network',
      connectionType: 'WiFi',
    };
  }

  // Check cache first
  const cached = geoCache.get(ipAddress);
  if (cached && cached.expiry > Date.now()) {
    return cached.data;
  }

  // Every API call asks for a location, so a fully failed lookup is cached
  // briefly; otherwise an outage turns into a request flood on the providers.
  const failed = geoFailureCache.get(cleanIp);
  if (failed && failed > Date.now()) {
    return cached?.data ?? defaultGeo;
  }

  for (const provider of geoProviders()) {
    if ((providerPausedUntil.get(provider.name) ?? 0) > Date.now()) continue;
    try {
      const geoData = await provider.lookup(cleanIp);
      geoCache.set(ipAddress, { data: geoData, expiry: Date.now() + CACHE_DURATION });
      recordProviderOk(provider.name);
      return geoData;
    } catch (error) {
      recordProviderFailure(provider.name, error as GeoProviderError);
    }
  }
  geoFailureCache.set(cleanIp, Date.now() + FAILURE_CACHE_MS);
  return cached?.data ?? defaultGeo;
}

// ── Providers ────────────────────────────────────────────────────────────
// Order: paid ip-api.com (when IP_API_KEY is set) → ipwho.is → ipapi.co.
// A provider that rejects its key or rate-limits us is paused so the next one
// answers immediately instead of every request waiting on a dead provider.

class GeoProviderError extends Error {
  constructor(message: string, readonly pauseMs: number) { super(message); }
}

type GeoProvider = { name: string; lookup: (ip: string) => Promise<GeoLocationData> };

const FAILURE_CACHE_MS = 10 * 60 * 1000;
const geoFailureCache = new Map<string, number>();
const providerPausedUntil = new Map<string, number>();
const providerStatus = new Map<string, { ok: boolean; at: string; message: string | null }>();

function recordProviderOk(name: string) {
  const prev = providerStatus.get(name);
  if (prev && !prev.ok) console.log(`[geolocation] ${name} is answering again`);
  providerStatus.set(name, { ok: true, at: new Date().toISOString(), message: null });
}

function recordProviderFailure(name: string, error: GeoProviderError) {
  const message = error?.message || "lookup failed";
  const prev = providerStatus.get(name);
  // Log once per state change, not once per API call.
  if (!prev || prev.ok || prev.message !== message) {
    console.warn(`[geolocation] ${name} failed: ${message}`);
  }
  providerStatus.set(name, { ok: false, at: new Date().toISOString(), message });
  const pauseMs = error instanceof GeoProviderError ? error.pauseMs : 60 * 1000;
  providerPausedUntil.set(name, Date.now() + pauseMs);
}

/** Last known health of each location provider (for diagnostics). */
export function getGeolocationProviderStatus() {
  return geoProviders().map((p) => ({
    provider: p.name,
    pausedUntil: (providerPausedUntil.get(p.name) ?? 0) > Date.now()
      ? new Date(providerPausedUntil.get(p.name)!).toISOString() : null,
    ...(providerStatus.get(p.name) ?? { ok: null, at: null, message: "not used yet" }),
  }));
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

async function getJson(url: string): Promise<{ status: number; body: any }> {
  const response = await fetch(url, {
    headers: { "User-Agent": "OXIO-WNOC/1.0" },
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

function httpFailure(status: number, detail?: string): GeoProviderError {
  if (status === 401 || status === 403) {
    return new GeoProviderError(`HTTP ${status}${detail ? ` — ${detail}` : ""}`, 60 * 60 * 1000);
  }
  if (status === 429) return new GeoProviderError("rate limited (HTTP 429)", 15 * 60 * 1000);
  return new GeoProviderError(`HTTP ${status}${detail ? ` — ${detail}` : ""}`, 60 * 1000);
}

function geoProviders(): GeoProvider[] {
  const list: GeoProvider[] = [];
  const proKey = process.env.IP_API_KEY;
  if (proKey) {
    list.push({
      name: "ip-api.com (paid)",
      lookup: async (ip) => {
        const { status, body } = await getJson(
          `https://pro.ip-api.com/json/${encodeURIComponent(ip)}?key=${encodeURIComponent(proKey)}`,
        );
        if (status !== 200 || body?.status !== "success") {
          throw httpFailure(status === 200 ? 502 : status, body?.message);
        }
        const isp = body.isp || body.org || null;
        return {
          country: body.country || null,
          countryCode: body.countryCode || null,
          city: body.city || null,
          region: body.regionName || null,
          latitude: num(body.lat),
          longitude: num(body.lon),
          isp,
          connectionType: detectConnectionType(isp),
        };
      },
    });
  }
  list.push({
    name: "ipwho.is",
    lookup: async (ip) => {
      const { status, body } = await getJson(`https://ipwho.is/${encodeURIComponent(ip)}`);
      if (status !== 200 || body?.success !== true) {
        throw httpFailure(status === 200 ? 502 : status, body?.message);
      }
      const isp = body.connection?.isp || body.connection?.org || null;
      return {
        country: body.country || null,
        countryCode: body.country_code || null,
        city: body.city || null,
        region: body.region || null,
        latitude: num(body.latitude),
        longitude: num(body.longitude),
        isp,
        connectionType: detectConnectionType(isp),
      };
    },
  });
  list.push({
    name: "ipapi.co",
    lookup: async (ip) => {
      const { status, body } = await getJson(`https://ipapi.co/${encodeURIComponent(ip)}/json/`);
      if (status !== 200 || body?.error) {
        throw httpFailure(status === 200 ? (body?.reason === "RateLimited" ? 429 : 502) : status, body?.reason);
      }
      return {
        country: body.country_name || null,
        countryCode: body.country_code || null,
        city: body.city || null,
        region: body.region || null,
        latitude: num(body.latitude),
        longitude: num(body.longitude),
        isp: body.org || null,
        connectionType: detectConnectionType(body.org || null),
      };
    },
  });
  return list;
}

/**
 * Extract IP address from request, considering proxies
 */
export function getClientIp(req: any): string {
  // Check for forwarded IP addresses (common in reverse proxy setups)
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    // x-forwarded-for can contain multiple IPs (client, proxy1, proxy2, ...)
    // The first one is typically the original client IP
    return forwarded.split(',')[0].trim();
  }

  // Check other common headers
  const realIp = req.headers['x-real-ip'];
  if (realIp) {
    return realIp;
  }

  // Fallback to socket IP
  return req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown';
}

/**
 * Clear expired cache entries (call periodically to prevent memory leaks)
 */
export function cleanupGeoCache() {
  const now = Date.now();
  let cleanedCount = 0;

  const entries = Array.from(geoCache.entries());
  for (const [ip, cached] of entries) {
    if (cached.expiry < now) {
      geoCache.delete(ip);
      cleanedCount++;
    }
  }

  if (cleanedCount > 0) {
    console.log(`Cleaned up ${cleanedCount} expired geolocation cache entries`);
  }
}

export function clearGeoCache() {
  const size = geoCache.size;
  geoCache.clear();
  if (size > 0) {
    console.log(`[GeoCache] Cleared all ${size} cached entries`);
  }
}

// Clean up cache every hour
setInterval(cleanupGeoCache, 60 * 60 * 1000);
