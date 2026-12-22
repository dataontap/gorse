import {getDatabaseUrl} from "@shared/database-url";
import Stripe from 'stripe';
import { StripeSync } from 'stripe-replit-sync';
import { ReplitConnectors } from '@replit/connectors-sdk';

/**
 * Fetches Stripe credentials from the Replit connection API.
 * Not cached -- tokens can rotate, so fetch fresh each time.
 */
async function getStripeCredentials(): Promise<{ secretKey: string; webhookSecret?: string }> {
  // Test and live connections can both be attached. Always ask for the one that
  // matches this process, and refuse a key of the other mode.
  const live = process.env.NODE_ENV === 'production';
  const hostname = process.env.REPLIT_CONNECTORS_HOSTNAME;

  if (!hostname) {
    throw new Error(
      'Missing Replit environment variables. ' +
      'Ensure the Stripe integration is connected via the Integrations tab.'
    );
  }

  // The SDK mints a short-lived token scoped to Replit Connectors, in development and when published.
  const headers = await new ReplitConnectors().getProxyHeaders('stripe');

  const resp = await fetch(
    `https://${hostname}/api/v2/connection?include_secrets=true&connector_names=stripe&environment=${live ? 'production' : 'development'}`,
    {
      headers,
      signal: AbortSignal.timeout(10_000),
    }
  );

  if (!resp.ok) {
    throw new Error(`Failed to fetch Stripe credentials: ${resp.status} ${resp.statusText}`);
  }

  const data = await resp.json();
  const settings = data.items?.[0]?.settings;

  const secretKey = settings?.secret ?? settings?.secret_key;
  if (!secretKey) {
    throw new Error(
      'Stripe integration not connected or missing secret key. ' +
      'Connect Stripe via the Integrations tab first.'
    );
  }

  if (!new RegExp(`^(sk|rk)_${live ? 'live' : 'test'}_`).test(secretKey)) {
    throw new Error(`Stripe connection is not in ${live ? 'live' : 'test'} mode`);
  }

  return {
    secretKey,
    webhookSecret: settings.webhook_secret,
  };
}

/**
 * Returns a fresh authenticated Stripe client.
 * Not cached -- fetches credentials on every call so rotated keys are picked up.
 */
export async function getUncachableStripeClient(): Promise<Stripe> {
  const { secretKey } = await getStripeCredentials();
  return new Stripe(secretKey);
}

/**
 * Returns a fresh StripeSync instance for webhook processing and data sync.
 * Not cached -- fetches credentials on every call so rotated keys are picked up.
 */
export async function getStripeSync(): Promise<StripeSync> {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const { secretKey } = await getStripeCredentials();
  return new StripeSync({
    poolConfig: { connectionString: databaseUrl, max: 4, idleTimeoutMillis: 5000 },
    stripeSecretKey: secretKey,
    stripeWebhookSecret: '', // use only this database’s managed endpoint
  });
}
