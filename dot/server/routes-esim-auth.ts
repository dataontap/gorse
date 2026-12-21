import { Router } from "express";
import { requireAdmin } from "./middleware/auth";
import { db } from "@shared/db";
import { brands } from "@shared/schema";
import { z } from "zod";
import { generateKeyPair, generateNonce, signJws, verifyJws, generateOtaCommands } from "./esim-auth-crypto";
import { esimAuthStorage } from "./storage-esim-auth";
import crypto from "crypto";

export const esimAuthRouter = Router();
esimAuthRouter.use(requireAdmin);

async function getBrandConfig(brandId: string) {
  const config = await esimAuthStorage.getEsimAuthConfig(brandId);
  return config || {
    brandId,
    enabled: false,
    supportedAlgorithms: ["EdDSA", "ES256"] as string[],
    keyRotationDays: 90,
    nonceTtlSeconds: 300,
  };
}

esimAuthRouter.get("/brands", async (_req, res) => {
  try {
    const allBrands = await db.select().from(brands).orderBy(brands.name);
    res.json(allBrands);
  } catch (error) {
    console.error("Error fetching brands:", error);
    res.status(500).json({ error: "Failed to fetch brands" });
  }
});

esimAuthRouter.get("/stats/:brandId", async (req, res) => {
  try {
    const stats = await esimAuthStorage.getEsimAuthStats(req.params.brandId);
    res.json(stats);
  } catch (error) {
    console.error("Error fetching stats:", error);
    res.status(500).json({ error: "Failed to fetch stats" });
  }
});

esimAuthRouter.get("/keys/:brandId", async (req, res) => {
  try {
    const keys = await esimAuthStorage.getEsimAuthKeysByBrand(req.params.brandId);
    res.json(keys);
  } catch (error) {
    console.error("Error fetching keys:", error);
    res.status(500).json({ error: "Failed to fetch keys" });
  }
});

esimAuthRouter.post("/keys/register", async (req, res) => {
  try {
    const schema = z.object({
      brandId: z.string(),
      userId: z.string(),
      keyType: z.enum(["app", "applet"]),
      publicKey: z.string(),
      algorithm: z.enum(["EdDSA", "ES256"]),
      iccid: z.string().optional(),
      msisdn: z.string().optional(),
      imei: z.string().optional(),
    });
    const data = schema.parse(req.body);

    const config = await getBrandConfig(data.brandId);
    if (config.enabled === false) {
      return res.status(400).json({ error: "eSIM Authentication is not enabled for this brand" });
    }

    const supportedAlgs = Array.isArray(config.supportedAlgorithms) ? config.supportedAlgorithms : ["EdDSA", "ES256"];
    if (!supportedAlgs.includes(data.algorithm)) {
      return res.status(400).json({ error: `Algorithm ${data.algorithm} is not supported for this brand. Supported: ${supportedAlgs.join(", ")}` });
    }

    const rotationDays = config.keyRotationDays || 90;
    const rotationDueDate = new Date();
    rotationDueDate.setDate(rotationDueDate.getDate() + rotationDays);

    const existingUser = await esimAuthStorage.getEsimAuthUser(data.brandId, data.userId);
    if (!existingUser) {
      await esimAuthStorage.createEsimAuthUser({
        brandId: data.brandId,
        userId: data.userId,
        iccid: data.iccid,
        msisdn: data.msisdn,
        imei: data.imei,
      });
    }

    const key = await esimAuthStorage.registerEsimAuthKey({
      brandId: data.brandId,
      userId: data.userId,
      keyType: data.keyType,
      publicKey: data.publicKey,
      algorithm: data.algorithm,
      isActive: true,
      rotationDueDate,
    });

    if (data.keyType === "app" && data.iccid) {
      const aesKey = crypto.randomBytes(32).toString("hex");
      const otaCommands = generateOtaCommands(data.iccid, aesKey);
      return res.json({ key, otaCommands, message: "App key registered, OTA key ceremony initiated" });
    }

    res.json({ key, message: `${data.keyType} key registered successfully` });
  } catch (error: any) {
    console.error("Error registering key:", error);
    res.status(400).json({ error: error.message || "Failed to register key" });
  }
});

esimAuthRouter.post("/keys/:keyId/revoke", async (req, res) => {
  try {
    const key = await esimAuthStorage.revokeEsimAuthKey(req.params.keyId);
    if (!key) return res.status(404).json({ error: "Key not found" });
    res.json(key);
  } catch (error) {
    console.error("Error revoking key:", error);
    res.status(500).json({ error: "Failed to revoke key" });
  }
});

esimAuthRouter.get("/transactions/:brandId", async (req, res) => {
  try {
    const { brandId } = req.params;
    const { userId, status, startDate, endDate, limit: limitStr } = req.query;

    const result = await esimAuthStorage.getTransactionsByBrand(brandId, {
      userId: userId as string | undefined,
      status: status as string | undefined,
      startDate: startDate ? new Date(startDate as string) : undefined,
      endDate: endDate ? new Date(endDate as string) : undefined,
      limit: limitStr ? parseInt(limitStr as string) : undefined,
    });

    res.json(result);
  } catch (error) {
    console.error("Error fetching transactions:", error);
    res.status(500).json({ error: "Failed to fetch transactions" });
  }
});

esimAuthRouter.post("/nonce/generate", async (req, res) => {
  try {
    const schema = z.object({
      brandId: z.string(),
      userId: z.string(),
    });
    const data = schema.parse(req.body);
    const config = await getBrandConfig(data.brandId);
    const ttl = config.nonceTtlSeconds || 300;
    const nonce = generateNonce();
    await esimAuthStorage.createNonce(data.brandId, data.userId, nonce, ttl);
    res.json({ nonce, expiresIn: ttl });
  } catch (error: any) {
    console.error("Error generating nonce:", error);
    res.status(400).json({ error: error.message || "Failed to generate nonce" });
  }
});

esimAuthRouter.post("/auth/initiate", async (req, res) => {
  try {
    const schema = z.object({
      brandId: z.string(),
      userId: z.string(),
      appJws: z.string(),
      appletJws: z.string().optional(),
      nonce: z.string(),
      location: z.object({ lat: z.number(), lon: z.number() }).optional(),
    });
    const data = schema.parse(req.body);

    const config = await getBrandConfig(data.brandId);
    if (config.enabled === false) {
      return res.status(400).json({ error: "eSIM Authentication is not enabled for this brand" });
    }

    {
      const nonceResult = await esimAuthStorage.validateAndConsumeNonce(data.brandId, data.userId, data.nonce);
      if (!nonceResult.valid) {
        const tx = await esimAuthStorage.createTransaction({
          brandId: data.brandId,
          userId: data.userId,
          status: "failed",
          appJws: data.appJws,
          nonce: data.nonce,
          locationData: data.location || null,
          completedAt: new Date(),
        });
        return res.json({
          status: "failed",
          transactionId: tx.id,
          verification: { appSignature: "not_verified", appletSignature: "not_verified", combinedVerification: "failed" },
          error: nonceResult.error,
        });
      }
    }

    const appKeys = await esimAuthStorage.getActiveKeysByUser(data.brandId, data.userId, "app");
    if (appKeys.length === 0) return res.status(400).json({ error: "No active app key found for user" });

    const appKey = appKeys[0];
    const supportedAlgs = Array.isArray(config.supportedAlgorithms) ? config.supportedAlgorithms : ["EdDSA", "ES256"];
    if (!supportedAlgs.includes(appKey.algorithm)) {
      return res.status(400).json({ error: `App key algorithm ${appKey.algorithm} is not in brand's supported algorithms` });
    }

    const appVerification = await verifyJws(data.appJws, appKey.publicKey, appKey.algorithm as "EdDSA" | "ES256");

    if (!appVerification.valid) {
      const tx = await esimAuthStorage.createTransaction({
        brandId: data.brandId,
        userId: data.userId,
        status: "failed",
        appJws: data.appJws,
        nonce: data.nonce,
        locationData: data.location || null,
        completedAt: new Date(),
      });
      return res.json({
        status: "failed",
        transactionId: tx.id,
        verification: { appSignature: "invalid", appletSignature: "not_verified", combinedVerification: "failed" },
        error: appVerification.error,
      });
    }

    if (appVerification.payload) {
      const payloadNonce = appVerification.payload.nonce || appVerification.payload.challenge;
      if (payloadNonce && payloadNonce !== data.nonce) {
        const tx = await esimAuthStorage.createTransaction({
          brandId: data.brandId,
          userId: data.userId,
          status: "failed",
          appJws: data.appJws,
          nonce: data.nonce,
          locationData: data.location || null,
          completedAt: new Date(),
        });
        return res.json({
          status: "failed",
          transactionId: tx.id,
          verification: { appSignature: "invalid", appletSignature: "not_verified", combinedVerification: "failed" },
          error: "App JWS payload nonce does not match server-issued nonce (binding check failed)",
        });
      }
    }

    const appletKeys = await esimAuthStorage.getActiveKeysByUser(data.brandId, data.userId, "applet");

    let appletSignatureStatus: "valid" | "not_registered" | "invalid" = "not_registered";
    let verifiedAppletJws: string | null = null;

    if (appletKeys.length > 0) {
      if (!data.appletJws) {
        appletSignatureStatus = "invalid";
      } else {
        const appletKey = appletKeys[0];
        if (!supportedAlgs.includes(appletKey.algorithm)) {
          appletSignatureStatus = "invalid";
        } else {
          const appletResult = await verifyJws(data.appletJws, appletKey.publicKey, appletKey.algorithm as "EdDSA" | "ES256");
          if (!appletResult.valid) {
            appletSignatureStatus = "invalid";
          } else {
            if (appletResult.payload) {
              const appletPayloadNonce = appletResult.payload.nonce || appletResult.payload.challenge;
              if (appletPayloadNonce && appletPayloadNonce !== data.nonce) {
                appletSignatureStatus = "invalid";
              } else {
                appletSignatureStatus = "valid";
                verifiedAppletJws = data.appletJws;
              }
            } else {
              appletSignatureStatus = "valid";
              verifiedAppletJws = data.appletJws;
            }
          }
        }
      }
    }

    const bothValid = appVerification.valid && appletSignatureStatus === "valid";
    const txStatus = appletKeys.length > 0
      ? (bothValid ? "completed" : "failed")
      : (appVerification.valid ? "completed" : "failed");

    const nonce = data.nonce;
    const user = await esimAuthStorage.getEsimAuthUser(data.brandId, data.userId);

    const deviceInfo = {
      imei: user?.imei || appVerification.payload?.device_info?.imei,
      msisdn: user?.msisdn || appVerification.payload?.device_info?.phone_number,
      iccid: user?.iccid || appVerification.payload?.device_info?.sim_card_number,
      location: data.location || appVerification.payload?.device_info?.location,
    };

    const otaCommands = user?.iccid ? generateOtaCommands(user.iccid, crypto.randomBytes(16).toString("hex")) : [];

    let combinedJws: string | null = null;
    if (bothValid && data.appJws && verifiedAppletJws) {
      combinedJws = JSON.stringify({ app: data.appJws, applet: verifiedAppletJws, verified: true });
    }

    const tx = await esimAuthStorage.createTransaction({
      brandId: data.brandId,
      userId: data.userId,
      status: txStatus,
      deviceInfo,
      appJws: data.appJws,
      appletJws: verifiedAppletJws,
      combinedJws,
      nonce,
      otaCommands,
      locationData: data.location ? { lat: data.location.lat, lon: data.location.lon } : null,
      completedAt: new Date(),
    });

    res.json({
      status: txStatus,
      transactionId: tx.id,
      deviceInfo,
      verification: {
        appSignature: appVerification.valid ? "valid" : "invalid",
        appletSignature: appletSignatureStatus,
        combinedVerification: txStatus === "completed" ? "success" : "failed",
        multiSignatureRequired: appletKeys.length > 0,
      },
    });
  } catch (error: any) {
    console.error("Error initiating auth:", error);
    res.status(400).json({ error: error.message || "Failed to initiate authentication" });
  }
});

esimAuthRouter.get("/config/:brandId", async (req, res) => {
  try {
    const config = await getBrandConfig(req.params.brandId);
    res.json(config);
  } catch (error) {
    console.error("Error fetching config:", error);
    res.status(500).json({ error: "Failed to fetch config" });
  }
});

esimAuthRouter.put("/config/:brandId", async (req, res) => {
  try {
    const { brandId } = req.params;
    const schema = z.object({
      enabled: z.boolean(),
      supportedAlgorithms: z.array(z.enum(["EdDSA", "ES256"])),
      keyRotationDays: z.number().min(1).max(365),
      nonceTtlSeconds: z.number().min(30).max(3600),
    });
    const data = schema.parse(req.body);
    const config = await esimAuthStorage.upsertEsimAuthConfig(brandId, data);
    res.json(config);
  } catch (error: any) {
    console.error("Error updating config:", error);
    res.status(400).json({ error: error.message || "Failed to update config" });
  }
});

esimAuthRouter.post("/demo/generate-keypair", async (req, res) => {
  try {
    const { algorithm } = z.object({ algorithm: z.enum(["EdDSA", "ES256"]) }).parse(req.body);
    const keyPair = await generateKeyPair(algorithm);
    res.json(keyPair);
  } catch (error: any) {
    console.error("Error generating keypair:", error);
    res.status(400).json({ error: error.message || "Failed to generate key pair" });
  }
});

esimAuthRouter.post("/demo/sign-jws", async (req, res) => {
  try {
    const schema = z.object({
      privateKey: z.string(),
      algorithm: z.enum(["EdDSA", "ES256"]),
      userId: z.string(),
      nonce: z.string(),
      imei: z.string().optional(),
      phoneNumber: z.string().optional(),
      iccid: z.string().optional(),
      location: z.object({ lat: z.number(), lon: z.number() }).optional(),
    });
    const data = schema.parse(req.body);

    const payload = {
      sub: data.userId,
      user_id: data.userId,
      transaction_type: "login",
      device_info: {
        imei: data.imei || "000000000000000",
        phone_number: data.phoneNumber || "+10000000000",
        sim_card_number: data.iccid || "0000000000000000000",
        location: data.location || { lat: 0, lon: 0 },
      },
      nonce: data.nonce,
    };

    const jwsToken = await signJws(data.privateKey, data.algorithm, payload);
    res.json({ jwsToken, payload, algorithm: data.algorithm, nonce: data.nonce });
  } catch (error: any) {
    console.error("Error signing JWS:", error);
    res.status(400).json({ error: error.message || "Failed to sign JWS" });
  }
});
