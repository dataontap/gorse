/**
 * In-memory nonce cache to prevent replay attacks
 * Nonces are cached for the duration of the timestamp validation window
 */

interface NonceEntry {
  nonce: string;
  expiresAt: number;
}

class NonceCache {
  private cache: Map<string, NonceEntry> = new Map();
  private cleanupInterval: NodeJS.Timeout;

  constructor(cleanupIntervalMs: number = 60000) {
    // Run cleanup every minute to remove expired nonces
    this.cleanupInterval = setInterval(() => this.cleanup(), cleanupIntervalMs);
  }

  /**
   * Check if nonce exists and add it if not
   * @returns true if nonce is new (allowed), false if duplicate (replay attack)
   */
  checkAndAdd(nonce: string, expirationMinutes: number = 5): boolean {
    // Check if nonce already exists
    if (this.cache.has(nonce)) {
      return false; // Duplicate nonce - potential replay attack
    }

    // Add nonce with expiration time
    const expiresAt = Date.now() + (expirationMinutes * 60 * 1000);
    this.cache.set(nonce, { nonce, expiresAt });
    return true;
  }

  /**
   * Remove expired nonces from cache
   */
  private cleanup() {
    const now = Date.now();
    const toDelete: string[] = [];

    Array.from(this.cache.entries()).forEach(([key, entry]) => {
      if (entry.expiresAt < now) {
        toDelete.push(key);
      }
    });

    toDelete.forEach(key => this.cache.delete(key));

    if (toDelete.length > 0) {
      console.log(`[NonceCache] Cleaned up ${toDelete.length} expired nonces`);
    }
  }

  /**
   * Get cache statistics
   */
  getStats() {
    const values = Array.from(this.cache.values());
    return {
      totalNonces: this.cache.size,
      oldestExpiration: values.length > 0 ? Math.min(...values.map(e => e.expiresAt)) : 0,
    };
  }

  /**
   * Clear all nonces (for testing)
   */
  clear() {
    this.cache.clear();
  }

  /**
   * Stop the cleanup interval
   */
  stop() {
    clearInterval(this.cleanupInterval);
  }
}

// Export singleton instance
export const nonceCache = new NonceCache();
