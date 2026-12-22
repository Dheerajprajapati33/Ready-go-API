import { getApps } from "firebase-admin/app";
import { getStorage } from "firebase-admin/storage";
import "./notificationService.js";

function getBucket() {
  if (getApps().length === 0) return null;
  const bucketName =
    process.env.FIREBASE_STORAGE_BUCKET ||
    (process.env.FCM_PROJECT_ID ? `${process.env.FCM_PROJECT_ID}.firebasestorage.app` : null);
  if (!bucketName) return null;
  return getStorage().bucket(bucketName);
}

/**
 * Generates a V4 signed PUT upload URL and a signed read URL in Firebase Storage.
 * @param {{ fileKey: string, contentType?: string, expiresInSeconds?: number }} opts
 */
export async function createPresignedUpload({ fileKey, contentType = "image/jpeg", expiresInSeconds = 900 }) {
  const bucket = getBucket();
  if (!bucket) {
    throw new Error("Firebase Storage is not configured. Set FCM_PROJECT_ID / FIREBASE_STORAGE_BUCKET.");
  }

  const file = bucket.file(fileKey);
  const expiresAt = Date.now() + expiresInSeconds * 1000;

  const [uploadUrl] = await file.getSignedUrl({
    version: "v4",
    action: "write",
    expires: expiresAt,
    contentType
  });

  const [fileUrl] = await file.getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + 7 * 24 * 60 * 60 * 1000
  });

  return {
    uploadUrl,
    fileUrl,
    bucketName: bucket.name
  };
}

/**
 * Generates a fresh 7-day V4 signed read URL for a stored Firebase Storage fileKey.
 * @param {string|null|undefined} fileKey
 * @param {number} [expiresInSeconds]
 */
export async function getSignedReadUrl(fileKey, expiresInSeconds = 7 * 24 * 60 * 60) {
  if (!fileKey) return null;
  const bucket = getBucket();
  if (!bucket) return null;

  try {
    const [url] = await bucket.file(fileKey).getSignedUrl({
      version: "v4",
      action: "read",
      expires: Date.now() + expiresInSeconds * 1000
    });
    return url;
  } catch (err) {
    console.error("[Storage] Failed to generate signed read URL:", err.message);
    return null;
  }
}
