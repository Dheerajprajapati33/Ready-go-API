import crypto from "node:crypto";
import User from "../models/User.js";

const TOTAL_OTP_SPACE = 900000;
const CAPACITY_WARNING_THRESHOLD = Math.floor(TOTAL_OTP_SPACE * 0.7); // 630,000
let warnedDevKeys = false;
let lastCapacityCheckAt = 0;

function getEncryptionKey() {
  const raw = process.env.RIDE_OTP_ENCRYPTION_KEY;
  if (!raw) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("RIDE_OTP_ENCRYPTION_KEY environment variable is required in production");
    }
    if (!warnedDevKeys) {
      warnedDevKeys = true;
      console.warn("[RideOTP] RIDE_OTP_ENCRYPTION_KEY / RIDE_OTP_HMAC_KEY not set; using derived non-production key.");
    }
    return crypto.createHash("sha256").update(String(process.env.JWT_ACCESS_SECRET || "dev-ride-otp-enc")).digest();
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

function getHmacKey() {
  const raw = process.env.RIDE_OTP_HMAC_KEY;
  if (!raw) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("RIDE_OTP_HMAC_KEY environment variable is required in production");
    }
    return crypto.createHash("sha256").update(String(process.env.JWT_REFRESH_SECRET || "dev-ride-otp-hmac")).digest();
  }
  return Buffer.from(raw, "utf8");
}

export function generateRideOtpCode() {
  return String(crypto.randomInt(100000, 1000000));
}

export function encryptRideOtp(otp) {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(String(otp), "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptRideOtp(payload) {
  const parts = String(payload || "").split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted Ride OTP format");
  }
  const [ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]);
  return decrypted.toString("utf8");
}

export function computeRideOtpLookup(otp) {
  return crypto.createHmac("sha256", getHmacKey()).update(String(otp)).digest("hex");
}

export function verifyRideOtpConstantTime(providedOtp, expectedOtp) {
  const a = Buffer.from(String(providedOtp || ""), "utf8");
  const b = Buffer.from(String(expectedOtp || ""), "utf8");
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

async function checkOtpCapacityWarning() {
  const now = Date.now();
  if (now - lastCapacityCheckAt < 60 * 60 * 1000) return;
  lastCapacityCheckAt = now;
  try {
    const usedCount = await User.countDocuments({ rideOtpLookup: { $type: "string" } });
    if (usedCount >= CAPACITY_WARNING_THRESHOLD) {
      console.warn(`[RideOTP] WARNING: ${usedCount}/${TOTAL_OTP_SPACE} (>=70%) unique 6-digit Ride OTPs are in use.`);
    }
  } catch {
    // Non-fatal capacity check
  }
}

/**
 * Atomically gets or creates the permanent 6-digit Ride OTP for a rider.
 * Concurrent calls for the same rider return the exact same OTP.
 * Retries on unique index collision for rideOtpLookup.
 */
export async function getOrCreateRiderOtp(userId) {
  const existing = await User.findById(userId).select("+rideOtpEncrypted +rideOtpLookup");
  if (!existing) {
    throw new Error("Rider not found");
  }
  if (existing.rideOtpEncrypted) {
    return decryptRideOtp(existing.rideOtpEncrypted);
  }

  for (let attempt = 0; attempt < 15; attempt++) {
    const otp = generateRideOtpCode();
    const encrypted = encryptRideOtp(otp);
    const lookup = computeRideOtpLookup(otp);

    try {
      await User.updateOne(
        {
          _id: userId,
          $or: [{ rideOtpLookup: { $exists: false } }, { rideOtpLookup: null }]
        },
        {
          $set: {
            rideOtpEncrypted: encrypted,
            rideOtpLookup: lookup,
            rideOtpCreatedAt: new Date()
          }
        }
      );

      const stored = await User.findById(userId).select("+rideOtpEncrypted");
      if (stored?.rideOtpEncrypted) {
        checkOtpCapacityWarning().catch(() => {});
        return decryptRideOtp(stored.rideOtpEncrypted);
      }
    } catch (err) {
      if (err?.code === 11000) {
        // Either a unique OTP collision (retry with new code) or concurrent write for same userId
        const raced = await User.findById(userId).select("+rideOtpEncrypted");
        if (raced?.rideOtpEncrypted) {
          return decryptRideOtp(raced.rideOtpEncrypted);
        }
        continue;
      }
      throw err;
    }
  }

  throw new Error("Failed to allocate unique Ride OTP after retries");
}

export async function verifyRiderRideOtp(riderId, providedOtp) {
  const rider = await User.findById(riderId).select("+rideOtpEncrypted");
  if (!rider?.rideOtpEncrypted) {
    return false;
  }
  const expectedOtp = decryptRideOtp(rider.rideOtpEncrypted);
  return verifyRideOtpConstantTime(providedOtp, expectedOtp);
}
