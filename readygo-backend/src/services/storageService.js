import crypto from "node:crypto";

function getSigningSecret() {
  return process.env.UPLOAD_SIGNING_SECRET || process.env.JWT_ACCESS_SECRET || "readygo-upload-secret";
}

function signPayload(fileKey, expires) {
  return crypto
    .createHmac("sha256", getSigningSecret())
    .update(`${fileKey}:${expires}`)
    .digest("hex");
}

export function resolveBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  }
  if (req && req.get("host")) {
    const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol || "https";
    return `${proto}://${req.get("host")}`;
  }
  return "https://ready-go-api-1.onrender.com";
}

export function getPublicFileUrl(fileKey, req) {
  if (!fileKey) return null;
  const baseUrl = resolveBaseUrl(req);
  const apiPrefix = process.env.API_PREFIX || "/api/v1";
  return `${baseUrl}${apiPrefix}/uploads/file/${encodeURIComponent(fileKey)}`;
}

/**
 * Generates an HMAC-signed HTTPS PUT upload URL and permanent public GET URL.
 */
export function createPresignedUpload({ fileKey, contentType = "image/jpeg", expiresInSeconds = 900, req }) {
  const baseUrl = resolveBaseUrl(req);
  const apiPrefix = process.env.API_PREFIX || "/api/v1";
  const expires = Date.now() + expiresInSeconds * 1000;
  const signature = signPayload(fileKey, expires);
  const encodedKey = encodeURIComponent(fileKey);

  const uploadUrl = `${baseUrl}${apiPrefix}/uploads/file/${encodedKey}?expires=${expires}&signature=${signature}&contentType=${encodeURIComponent(contentType)}`;
  const fileUrl = `${baseUrl}${apiPrefix}/uploads/file/${encodedKey}`;

  return {
    uploadUrl,
    fileUrl,
    expiresInSeconds
  };
}

export function verifyUploadSignature({ fileKey, expires, signature }) {
  if (!fileKey || !expires || !signature) return false;
  const expNum = Number(expires);
  if (!Number.isFinite(expNum) || Date.now() > expNum) return false;

  const expected = signPayload(fileKey, expNum);
  const sigBuf = Buffer.from(String(signature));
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}
