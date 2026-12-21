import { db } from "@shared/db";
import {
  esimAuthUsers,
  esimAuthKeys,
  esimAuthTransactions,
  esimAuthConfig,
  esimAuthNonces,
  type InsertEsimAuthUser,
  type InsertEsimAuthKey,
  type InsertEsimAuthTransaction,
  type InsertEsimAuthConfig,
  type EsimAuthUser,
  type EsimAuthKey,
  type EsimAuthTransaction,
  type EsimAuthConfig,
  type EsimAuthNonce,
} from "@shared/schema";
import { eq, desc, and, count, gte, lte, gt } from "drizzle-orm";

export interface IEsimAuthStorage {
  getEsimAuthUsersByBrand(brandId: string): Promise<EsimAuthUser[]>;
  getEsimAuthUser(brandId: string, userId: string): Promise<EsimAuthUser | undefined>;
  createEsimAuthUser(data: InsertEsimAuthUser): Promise<EsimAuthUser>;

  getEsimAuthKeysByBrand(brandId: string): Promise<EsimAuthKey[]>;
  getActiveKeysByUser(brandId: string, userId: string, keyType?: string): Promise<EsimAuthKey[]>;
  registerEsimAuthKey(data: InsertEsimAuthKey): Promise<EsimAuthKey>;
  revokeEsimAuthKey(keyId: string): Promise<EsimAuthKey | undefined>;

  getTransactionsByBrand(brandId: string, filters?: {
    userId?: string;
    status?: string;
    startDate?: Date;
    endDate?: Date;
    limit?: number;
  }): Promise<{ total: number; transactions: EsimAuthTransaction[] }>;
  createTransaction(data: InsertEsimAuthTransaction): Promise<EsimAuthTransaction>;

  getEsimAuthStats(brandId: string): Promise<{
    totalTransactions: number;
    successRate: number;
    activeUsers: number;
    activeKeys: number;
    keysNeedingRotation: number;
    recentActivity: EsimAuthTransaction[];
  }>;

  getEsimAuthConfig(brandId: string): Promise<EsimAuthConfig | undefined>;
  upsertEsimAuthConfig(brandId: string, data: Partial<InsertEsimAuthConfig>): Promise<EsimAuthConfig>;

  createNonce(brandId: string, userId: string, nonce: string, ttlSeconds: number): Promise<EsimAuthNonce>;
  validateAndConsumeNonce(brandId: string, userId: string, nonce: string): Promise<{ valid: boolean; error?: string }>;
}

export const esimAuthStorage: IEsimAuthStorage = {
  async getEsimAuthUsersByBrand(brandId: string) {
    return db.select().from(esimAuthUsers).where(eq(esimAuthUsers.brandId, brandId));
  },

  async getEsimAuthUser(brandId: string, userId: string) {
    const [user] = await db.select().from(esimAuthUsers)
      .where(and(eq(esimAuthUsers.brandId, brandId), eq(esimAuthUsers.userId, userId)));
    return user;
  },

  async createEsimAuthUser(data: InsertEsimAuthUser) {
    const [user] = await db.insert(esimAuthUsers).values(data).returning();
    return user;
  },

  async getEsimAuthKeysByBrand(brandId: string) {
    return db.select().from(esimAuthKeys)
      .where(eq(esimAuthKeys.brandId, brandId))
      .orderBy(desc(esimAuthKeys.createdAt));
  },

  async getActiveKeysByUser(brandId: string, userId: string, keyType?: string) {
    const conditions = [
      eq(esimAuthKeys.brandId, brandId),
      eq(esimAuthKeys.userId, userId),
      eq(esimAuthKeys.isActive, true),
    ];
    if (keyType) conditions.push(eq(esimAuthKeys.keyType, keyType));
    return db.select().from(esimAuthKeys).where(and(...conditions));
  },

  async registerEsimAuthKey(data: InsertEsimAuthKey) {
    const [key] = await db.insert(esimAuthKeys).values(data).returning();
    return key;
  },

  async revokeEsimAuthKey(keyId: string) {
    const [key] = await db.update(esimAuthKeys)
      .set({ isActive: false, revokedAt: new Date() })
      .where(eq(esimAuthKeys.id, keyId))
      .returning();
    return key;
  },

  async getTransactionsByBrand(brandId: string, filters?: {
    userId?: string;
    status?: string;
    startDate?: Date;
    endDate?: Date;
    limit?: number;
  }) {
    const conditions = [eq(esimAuthTransactions.brandId, brandId)];
    if (filters?.userId) conditions.push(eq(esimAuthTransactions.userId, filters.userId));
    if (filters?.status) conditions.push(eq(esimAuthTransactions.status, filters.status));
    if (filters?.startDate) conditions.push(gte(esimAuthTransactions.createdAt, filters.startDate));
    if (filters?.endDate) conditions.push(lte(esimAuthTransactions.createdAt, filters.endDate));

    const limitNum = filters?.limit || 100;

    const transactions = await db.select()
      .from(esimAuthTransactions)
      .where(and(...conditions))
      .orderBy(desc(esimAuthTransactions.createdAt))
      .limit(limitNum);

    const [totalCount] = await db.select({ count: count() })
      .from(esimAuthTransactions)
      .where(and(...conditions));

    return { total: totalCount?.count || 0, transactions };
  },

  async createTransaction(data: InsertEsimAuthTransaction) {
    const [tx] = await db.insert(esimAuthTransactions).values(data).returning();
    if (tx?.status === "failed") {
      import("./storage-risk")
        .then(({ triggerReevaluate }) => triggerReevaluate("esim_auth_failed"))
        .catch(() => {});
    }
    return tx;
  },

  async getEsimAuthStats(brandId: string) {
    const [totalTx] = await db.select({ count: count() }).from(esimAuthTransactions)
      .where(eq(esimAuthTransactions.brandId, brandId));
    const [successTx] = await db.select({ count: count() }).from(esimAuthTransactions)
      .where(and(eq(esimAuthTransactions.brandId, brandId), eq(esimAuthTransactions.status, "completed")));
    const [activeUsers] = await db.select({ count: count() }).from(esimAuthUsers)
      .where(eq(esimAuthUsers.brandId, brandId));
    const [activeKeys] = await db.select({ count: count() }).from(esimAuthKeys)
      .where(and(eq(esimAuthKeys.brandId, brandId), eq(esimAuthKeys.isActive, true)));
    const [keysNeedingRotation] = await db.select({ count: count() }).from(esimAuthKeys)
      .where(and(eq(esimAuthKeys.brandId, brandId), eq(esimAuthKeys.isActive, true), lte(esimAuthKeys.rotationDueDate, new Date())));

    const recentActivity = await db.select()
      .from(esimAuthTransactions)
      .where(eq(esimAuthTransactions.brandId, brandId))
      .orderBy(desc(esimAuthTransactions.createdAt))
      .limit(10);

    const total = totalTx?.count || 0;
    const success = successTx?.count || 0;

    return {
      totalTransactions: total,
      successRate: total > 0 ? Math.round((success / total) * 100) : 0,
      activeUsers: activeUsers?.count || 0,
      activeKeys: activeKeys?.count || 0,
      keysNeedingRotation: keysNeedingRotation?.count || 0,
      recentActivity,
    };
  },

  async getEsimAuthConfig(brandId: string) {
    const [config] = await db.select().from(esimAuthConfig).where(eq(esimAuthConfig.brandId, brandId));
    return config;
  },

  async upsertEsimAuthConfig(brandId: string, data: Partial<InsertEsimAuthConfig>) {
    const existing = await db.select().from(esimAuthConfig).where(eq(esimAuthConfig.brandId, brandId));
    if (existing.length > 0) {
      const [config] = await db.update(esimAuthConfig)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(esimAuthConfig.brandId, brandId))
        .returning();
      return config;
    }
    const [config] = await db.insert(esimAuthConfig)
      .values({ brandId, ...data } as InsertEsimAuthConfig)
      .returning();
    return config;
  },

  async createNonce(brandId: string, userId: string, nonce: string, ttlSeconds: number) {
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const [record] = await db.insert(esimAuthNonces)
      .values({ brandId, nonce, userId, used: false, expiresAt })
      .returning();
    return record;
  },

  async validateAndConsumeNonce(brandId: string, userId: string, nonce: string) {
    const [record] = await db.select().from(esimAuthNonces)
      .where(and(
        eq(esimAuthNonces.brandId, brandId),
        eq(esimAuthNonces.userId, userId),
        eq(esimAuthNonces.nonce, nonce),
      ));

    if (!record) {
      return { valid: false, error: "Nonce not found or not issued by this server" };
    }
    if (record.used) {
      return { valid: false, error: "Nonce has already been used (replay attack detected)" };
    }
    if (new Date(record.expiresAt) < new Date()) {
      return { valid: false, error: "Nonce has expired" };
    }

    await db.update(esimAuthNonces)
      .set({ used: true })
      .where(eq(esimAuthNonces.id, record.id));

    return { valid: true };
  },
};
