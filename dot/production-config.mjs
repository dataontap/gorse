import { parsePublishableKey } from '@clerk/shared/keys';

// Validate before opening any connection. Never include a URL in an error.
function endpoint(url) {
  return url.hostname.toLowerCase().replace(/-pooler\./, '.').replace(/\.$/, '');
}

// Session advisory locks must stay on the same PostgreSQL backend. Neon
// transaction pooling does not guarantee that across separate statements.
export function directDatabaseUrl(connection) {
  const url = new URL(connection);
  if (!/^ep-[a-z0-9-]+-pooler\.[a-z0-9.-]+\.neon\.tech$/.test(url.hostname)) return connection;
  url.hostname = endpoint(url);
  return url.href;
}

export function validateProductionConfig(env) {
  const url = URL.canParse(env.DOT_DATABASE_URL) && new URL(env.DOT_DATABASE_URL);
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname || url.pathname !== '/dot_production' ||
      [...url.searchParams.keys()].some(k => !['sslmode', 'channel_binding'].includes(k)) ||
      !['require', 'verify-full'].includes(url.searchParams.get('sslmode')) ||
      url.searchParams.getAll('sslmode').length !== 1) {
    throw new Error('A dedicated dot_production PostgreSQL connection with TLS is required');
  }
  for (const legacy of [env.DATABASE_URL, env.NEON_DATABASE_URL]) {
    if (legacy && (!URL.canParse(legacy) || endpoint(new URL(legacy)) === endpoint(url))) {
      throw new Error('The production database must be on a separate endpoint from Gorse');
    }
  }
  if (!env.CLERK_SECRET_KEY?.startsWith('sk_live_') ||
      parsePublishableKey(env.CLERK_PUBLISHABLE_KEY)?.instanceType !== 'production') {
    throw new Error('Production requires managed live Clerk credentials');
  }
  for (const key of ['DOT_SESSION_SECRET', 'DOT_CREDENTIAL_ENCRYPTION_KEY']) {
    if ((env[key]?.length ?? 0) < 32) throw new Error(`${key} requires at least 32 characters`);
  }
  if (env.DOT_SESSION_SECRET === env.DOT_CREDENTIAL_ENCRYPTION_KEY) {
    throw new Error('Session and encryption secrets must be different');
  }
}

// The existing merchant's carrier configuration is the only integration shared
// with Gorse. Never forward credentials to a caller-supplied URL or staging.
export function carrierEnvironment(source) {
  if (source.NODE_ENV !== 'production') return {};
  const target = source.OXIO_ENVIRONMENT?.trim().toLowerCase().replace(/\/+$/, '');
  const production = ['production', 'prod', 'api.brandvno.com', 'https://api.brandvno.com'].includes(target);
  const key = source.OXIO_API_KEY?.trim();
  const token = source.OXIO_AUTH_TOKEN?.trim();
  const brand = source.OXIO_BRAND_ID?.trim();
  if (!production || !key || !token || !brand) {
    if (source.DOT_LIVE_CHECKOUT === 'enabled') throw Error('Live checkout requires a complete Dot production carrier configuration');
    return {OXIO_ENV:'production'};
  }
  return {OXIO_ENV:'production', OXIO_PROD_KEY:key, OXIO_PROD_AUTH_TOKEN:token, OXIO_PROD_BRAND_ID:brand};
}
