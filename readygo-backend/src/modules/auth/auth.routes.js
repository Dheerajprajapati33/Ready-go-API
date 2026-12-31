import { Router } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../../models/User.js";
import OtpChallenge from "../../models/OtpChallenge.js";
import Session from "../../models/Session.js";
import Device from "../../models/Device.js";
import DriverProfile from "../../models/DriverProfile.js";
import { generateOtp, hashToken, signAccessToken, signRefreshToken } from "../../utils/tokens.js";
import { ok, fail } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { sendPushNotification } from "../../services/notificationService.js";
import { getOrCreateRiderOtp } from "../../services/rideOtpService.js";

const router = Router();
const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });
const verifyExternalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === "development" ? 100 : 15,
  standardHeaders: true,
  legacyHeaders: false
});
const sendSchema = z.object({ countryCode: z.string().min(1).max(5), phone: z.string().min(7).max(15), purpose: z.enum(["login", "registration"]).default("login") });
const verifySchema = sendSchema.extend({ otp: z.string().length(6), deviceId: z.string().max(120).optional(), role: z.enum(["rider", "driver", "admin"]).optional() });

router.post("/otp/send", otpLimiter, validateBody(sendSchema), asyncHandler(async (req, res) => {
  const phone = `${req.body.countryCode}${req.body.phone}`.replace(/\s/g, "");
  const otp = generateOtp();
  const codeHash = await bcrypt.hash(otp, 10);
  await OtpChallenge.deleteMany({ phone, purpose: req.body.purpose });
  await OtpChallenge.create({ phone, purpose: req.body.purpose, codeHash, expiresAt: new Date(Date.now() + Number(process.env.OTP_TTL_MINUTES || 5) * 60000) });
  // Replace console delivery with an SMS provider adapter before production.
  if (process.env.OTP_DEV_MODE === "true") console.log(`[DEV OTP] ${phone}: ${otp}`);
  return ok(res, { phone, expiresInSeconds: Number(process.env.OTP_TTL_MINUTES || 5) * 60 }, "OTP sent");
}));

router.post("/otp/verify", otpLimiter, validateBody(verifySchema), asyncHandler(async (req, res) => {
  const phone = `${req.body.countryCode}${req.body.phone}`.replace(/\s/g, "");
  const challenge = await OtpChallenge.findOne({ phone, purpose: req.body.purpose, consumedAt: null }).sort({ createdAt: -1 });
  if (!challenge || challenge.expiresAt < new Date() || challenge.attempts >= 5) return fail(res, 401, "OTP expired or unavailable", "UNAUTHENTICATED");
  const valid = await bcrypt.compare(req.body.otp, challenge.codeHash);
  challenge.attempts += 1;
  if (!valid) { await challenge.save(); return fail(res, 401, "Invalid OTP", "UNAUTHENTICATED"); }
  challenge.consumedAt = new Date(); await challenge.save();

  let user = await User.findOne({ phone });
  const isNewUser = !user;
  const requestedRole = req.body.role || user?.role || "rider";
  if (!user) {
    user = await User.create({ phone, role: requestedRole });
  } else if (req.body.role && user.role !== req.body.role) {
    user.role = req.body.role;
    await user.save();
  }

  if (user.role === "driver") {
    await DriverProfile.findOneAndUpdate(
      { userId: user._id },
      { userId: user._id, applicationStatus: "APPROVED", availability: "ONLINE" },
      { upsert: true }
    );
  } else if (user.role === "rider" && isNewUser) {
    await getOrCreateRiderOtp(user._id).catch(() => {});
  }

  const sessionId = crypto.randomUUID();
  const refreshToken = signRefreshToken(user, sessionId);
  const expiresAt = new Date(Date.now() + Number(process.env.REFRESH_TOKEN_DAYS || 30) * 86400000);
  await Session.create({ _id: sessionId, userId: user._id, refreshTokenHash: hashToken(refreshToken), deviceId: req.body.deviceId, expiresAt });
  return ok(res, { accessToken: signAccessToken(user), refreshToken, isNewUser, user: { id: user._id, phone: user.phone, role: user.role, profileCompleted: user.profileCompleted } }, "Login successful");
}));

const externalLoginSchema = z.object({
  countryCode: z.string().min(1).max(5).default("+91"),
  phone: z.string().min(7).max(15),
  intent: z.enum(["signup", "signin"]).optional(),
  purpose: z.enum(["login", "registration", "signup", "signin"]).optional(),
  deviceId: z.string().max(120).optional(),
  role: z.enum(["rider", "driver", "admin"]).optional(),
  verificationToken: z.string().optional(),
  otpSessionId: z.string().optional(),
  pushToken: z.string().optional(),
  fcmToken: z.string().optional(),
  platform: z.enum(["android", "ios", "web"]).optional()
}).passthrough();

router.post("/otp/verify-external", verifyExternalLimiter, validateBody(externalLoginSchema), asyncHandler(async (req, res) => {
  const configuredSecret = process.env.EXTERNAL_AUTH_SECRET;
  if (configuredSecret) {
    const providedSecret = req.headers["x-external-auth-secret"] || req.body.authSecret;
    if (providedSecret !== configuredSecret) {
      console.warn(`[Auth][verify-external] Invalid external auth secret from ip=${req.ip}`);
      return fail(res, 401, "Invalid external auth secret", "UNAUTHENTICATED");
    }
  }

  const phone = `${req.body.countryCode}${req.body.phone}`.replace(/[^\d+]/g, "");
  const maskedPhone = phone.length > 4 ? `${"*".repeat(phone.length - 4)}${phone.slice(-4)}` : phone;
  const rawIntent = (req.body.intent || req.body.purpose || "").toLowerCase();
  console.log(`[Auth][verify-external] ip=${req.ip} phone=${maskedPhone} intent=${rawIntent || "none"} hasToken=${Boolean(req.body.verificationToken)} hasSession=${Boolean(req.body.otpSessionId)}`);
  const isSignup = rawIntent === "signup" || rawIntent === "registration";
  const isSignin = rawIntent === "signin" || rawIntent === "login";

  let user = await User.findOne({ phone });
  if (user && isSignup) {
    return fail(res, 409, "Account already exists with this mobile number. Please Sign In.", "ACCOUNT_ALREADY_EXISTS");
  }
  if (!user && isSignin) {
    return fail(res, 404, "No account found with this mobile number. Please Sign Up first.", "ACCOUNT_NOT_FOUND");
  }

  const isNewUser = !user;
  const requestedRole = req.body.role || user?.role || "rider";

  if (!user) {
    try {
      user = await User.create({ phone, role: requestedRole });
    } catch (err) {
      if (err?.code === 11000) {
        return fail(res, 409, "Account already exists with this mobile number. Please Sign In.", "ACCOUNT_ALREADY_EXISTS");
      }
      throw err;
    }
  } else if (req.body.role && user.role !== req.body.role) {
    user.role = req.body.role;
    await user.save();
  }

  if (user.role === "driver") {
    await DriverProfile.findOneAndUpdate(
      { userId: user._id },
      { userId: user._id, applicationStatus: "APPROVED", availability: "ONLINE" },
      { upsert: true }
    );
  } else if (user.role === "rider" && isNewUser) {
    await getOrCreateRiderOtp(user._id).catch(() => {});
  }

  const sessionId = crypto.randomUUID();
  const refreshToken = signRefreshToken(user, sessionId);
  const expiresAt = new Date(Date.now() + Number(process.env.REFRESH_TOKEN_DAYS || 30) * 86400000);
  await Session.create({ _id: sessionId, userId: user._id, refreshTokenHash: hashToken(refreshToken), deviceId: req.body.deviceId, expiresAt });

  const pushToken = req.body.pushToken || req.body.fcmToken;
  if (pushToken) {
    const deviceId = req.body.deviceId || `device-${user._id}`;
    await Device.findOneAndUpdate(
      { userId: user._id, deviceId },
      { userId: user._id, deviceId, pushToken, platform: req.body.platform || "android" },
      { upsert: true, new: true, runValidators: true }
    );
  }

  return ok(res, {
    accessToken: signAccessToken(user),
    refreshToken,
    isNewUser,
    user: { id: user._id, phone: user.phone, role: user.role, profileCompleted: user.profileCompleted }
  }, "Login successful");
}));

router.post("/switch-role", requireAuth, validateBody(z.object({
  role: z.enum(["rider", "driver", "admin"])
})), asyncHandler(async (req, res) => {
  req.user.role = req.body.role;
  await req.user.save();

  if (req.user.role === "driver") {
    await DriverProfile.findOneAndUpdate(
      { userId: req.user._id },
      { userId: req.user._id, applicationStatus: "APPROVED", availability: "ONLINE" },
      { upsert: true }
    );
  }

  const accessToken = signAccessToken(req.user);
  return ok(res, {
    accessToken,
    role: req.user.role,
    user: { id: req.user._id, phone: req.user.phone, role: req.user.role }
  }, `Switched role to ${req.body.role}`);
}));

router.post("/token/refresh", asyncHandler(async (req, res) => {
  const { refreshToken } = req.body || {};
  if (!refreshToken) return fail(res, 401, "refreshToken required", "UNAUTHENTICATED");
  let payload;
  try { payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET); }
  catch { return fail(res, 401, "Invalid refresh token", "UNAUTHENTICATED"); }
  const session = await Session.findById(payload.sid);
  if (!session || session.revokedAt || session.expiresAt < new Date() || session.refreshTokenHash !== hashToken(refreshToken))
    return fail(res, 401, "Session revoked or expired", "UNAUTHENTICATED");
  const user = await User.findById(payload.sub);
  if (!user) return fail(res, 401, "User not found", "UNAUTHENTICATED");
  session.revokedAt = new Date(); await session.save();
  const newSessionId = crypto.randomUUID();
  const newRefresh = signRefreshToken(user, newSessionId);
  await Session.create({ _id: newSessionId, userId: user._id, refreshTokenHash: hashToken(newRefresh), deviceId: session.deviceId, expiresAt: new Date(Date.now() + Number(process.env.REFRESH_TOKEN_DAYS || 30) * 86400000) });
  return ok(res, { accessToken: signAccessToken(user), refreshToken: newRefresh }, "Token refreshed");
}));

router.post("/logout", requireAuth, asyncHandler(async (req, res) => {
  const { refreshToken } = req.body || {};
  if (refreshToken) {
    try {
      const payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
      await Session.updateOne({ _id: payload.sid, userId: req.user._id }, { $set: { revokedAt: new Date() } });
    } catch { /* idempotent logout */ }
  }
  return ok(res, {}, "Logged out");
}));

router.post("/devices/register", requireAuth, validateBody(z.object({
  deviceId: z.string().min(1),
  platform: z.enum(["android", "ios", "web"]).default("android").optional(),
  pushToken: z.string().optional(),
  fcmToken: z.string().optional()
})), asyncHandler(async (req, res) => {
  const token = req.body.pushToken || req.body.fcmToken;
  if (!token) return fail(res, 400, "pushToken or fcmToken is required", "VALIDATION_ERROR");
  const device = await Device.findOneAndUpdate(
    { userId: req.user._id, deviceId: req.body.deviceId },
    { userId: req.user._id, deviceId: req.body.deviceId, platform: req.body.platform || "android", pushToken: token },
    { upsert: true, new: true, runValidators: true }
  );
  return ok(res, device, "Device registered");
}));
router.delete("/devices/:deviceId", requireAuth, asyncHandler(async (req, res) => {
  await Device.deleteOne({ userId: req.user._id, deviceId: req.params.deviceId });
  return ok(res, {}, "Device removed");
}));
router.post("/devices/test-push", requireAuth, asyncHandler(async (req, res) => {
  const result = await sendPushNotification(req.user._id, {
    title: req.body?.title || "Profile Submitted",
    body: req.body?.body || "Your profile submitted successfully",
    data: { test: "true", timestamp: new Date().toISOString() }
  });
  return ok(res, result, "Push notification request processed");
}));
export default router;
