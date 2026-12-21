/** The Gorse database is archival. Never default to its connection. */
export function getDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DOT_DATABASE_URL;
  if (!url || url === env.DATABASE_URL || url === env.NEON_DATABASE_URL ||
      new URL(url).pathname !== (env.NODE_ENV === 'production' ? '/dot_production' : '/dot_preview')) {
    throw new Error('A dedicated Dot database is required. Legacy databases are not supported.');
  }
  return url;
}
