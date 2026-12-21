import * as jose from "jose";
import crypto from "crypto";

export async function generateKeyPair(algorithm: "EdDSA" | "ES256") {
  if (algorithm === "EdDSA") {
    const { publicKey, privateKey } = await jose.generateKeyPair("EdDSA", { crv: "Ed25519" });
    const pubJwk = await jose.exportJWK(publicKey);
    const privJwk = await jose.exportJWK(privateKey);
    const pubPem = await jose.exportSPKI(publicKey);
    const privPem = await jose.exportPKCS8(privateKey);
    return { publicKey: pubPem, privateKey: privPem, publicJwk: pubJwk, privateJwk: privJwk, algorithm };
  } else {
    const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
    const pubPem = await jose.exportSPKI(publicKey);
    const privPem = await jose.exportPKCS8(privateKey);
    const pubJwk = await jose.exportJWK(publicKey);
    const privJwk = await jose.exportJWK(privateKey);
    return { publicKey: pubPem, privateKey: privPem, publicJwk: pubJwk, privateJwk: privJwk, algorithm };
  }
}

export function generateNonce(): string {
  return crypto.randomBytes(32).toString("hex");
}

export async function signJws(
  privateKeyPem: string,
  algorithm: "EdDSA" | "ES256",
  payload: Record<string, any>
): Promise<string> {
  const privateKey = await jose.importPKCS8(privateKeyPem, algorithm);
  const jws = await new jose.SignJWT(payload)
    .setProtectedHeader({ alg: algorithm, typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
  return jws;
}

export async function verifyJws(
  token: string,
  publicKeyPem: string,
  algorithm: "EdDSA" | "ES256"
): Promise<{ valid: boolean; payload?: any; error?: string }> {
  try {
    const publicKey = await jose.importSPKI(publicKeyPem, algorithm);
    const { payload } = await jose.jwtVerify(token, publicKey);
    return { valid: true, payload };
  } catch (err: any) {
    return { valid: false, error: err.message };
  }
}

export function generateOtaCommands(iccid: string, aesKey: string) {
  return [
    {
      command_type: "OPEN_CHANNEL",
      apdu: `00A40400${Buffer.from(iccid.slice(0, 10)).toString("hex")}`,
      status: "success",
    },
    {
      command_type: "INSTALL_KEY",
      apdu: `80E60000${aesKey.slice(0, 32)}`,
      status: "success",
    },
    {
      command_type: "KEY_CEREMONY",
      apdu: `80CA0080${Buffer.from("GENERATE_KEYPAIR").toString("hex")}`,
      status: "success",
    },
  ];
}
