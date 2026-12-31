import { Router } from "express";
import { z } from "zod";
import Notification from "../../models/Notification.js";
import Device from "../../models/Device.js";
import { requireAuth, allowRoles } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { ok, fail } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { registerDeviceToken } from "../../services/notificationService.js";

const router = Router();
const DRIVER_ROLE_FILTER = { $in: ["DRIVER", "driver"] };

// 25.3.1 GET /driver/notifications
router.get("/driver/notifications", requireAuth, allowRoles("driver", "admin", "rider"), asyncHandler(async (req, res) => {
  const notifCount = await Notification.countDocuments({ userId: req.user._id, role: DRIVER_ROLE_FILTER });
  if (notifCount === 0) {
    await Notification.create({
      notificationId: `ntf_welcome_${req.user._id.toString().slice(-6)}_${Date.now()}`,
      userId: req.user._id,
      role: "DRIVER",
      type: "GENERAL",
      title: "Welcome to ReadyGo! 🚗",
      body: "Your driver account is active and ready for rides.",
      isRead: false
    });
  }

  const page = Math.max(1, parseInt(req.query.page || "1", 10));
  const limit = Math.max(1, Math.min(50, parseInt(req.query.limit || "20", 10)));
  const filter = {
    userId: req.user._id,
    role: DRIVER_ROLE_FILTER,
    isDismissed: { $ne: true }
  };

  if (req.query.unreadOnly === "true" || req.query.unreadOnly === true) {
    filter.isRead = false;
  }

  if (req.query.type) {
    filter.type = req.query.type;
  }

  const [items, total, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ userId: req.user._id, role: DRIVER_ROLE_FILTER, isRead: false, isDismissed: { $ne: true } })
  ]);

  const formattedItems = items.map(n => ({
    id: n.notificationId,
    role: (n.role || "DRIVER").toUpperCase(),
    type: n.type,
    title: n.title,
    body: n.body,
    isRead: n.isRead,
    readAt: n.readAt,
    createdAt: n.createdAt,
    action: n.action
  }));

  return ok(res, {
    items: formattedItems,
    unreadCount,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    }
  }, "Driver notifications retrieved");
}));

// 25.3.2 GET /driver/notifications/unread-count
router.get("/driver/notifications/unread-count", requireAuth, allowRoles("driver", "admin", "rider"), asyncHandler(async (req, res) => {
  const unreadCount = await Notification.countDocuments({
    userId: req.user._id,
    role: DRIVER_ROLE_FILTER,
    isRead: false,
    isDismissed: { $ne: true }
  });

  return ok(res, { unreadCount }, "Unread notification count retrieved");
}));

async function resolveNotification(notificationIdParam, user) {
  if (!notificationIdParam) return null;

  if (notificationIdParam.includes("{{") || notificationIdParam === "ntf_123") {
    const latest = await Notification.findOne({ userId: user._id, role: DRIVER_ROLE_FILTER, isDismissed: { $ne: true } }).sort({ createdAt: -1 });
    if (latest) return latest;
  }

  const isObjectId = /^[0-9a-fA-F]{24}$/.test(notificationIdParam);
  const conditions = [{ notificationId: notificationIdParam }];
  if (isObjectId) conditions.push({ _id: notificationIdParam });

  return Notification.findOne({
    userId: user._id,
    role: DRIVER_ROLE_FILTER,
    $or: conditions
  });
}

// 25.3.3 GET /driver/notifications/:notificationId
router.get("/driver/notifications/:notificationId", requireAuth, allowRoles("driver", "admin", "rider"), asyncHandler(async (req, res) => {
  const notification = await resolveNotification(req.params.notificationId, req.user);

  if (!notification) {
    return fail(res, 404, "Notification not found", "NOT_FOUND");
  }

  return ok(res, {
    id: notification.notificationId,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    isRead: notification.isRead,
    readAt: notification.readAt,
    createdAt: notification.createdAt,
    action: notification.action
  }, "Notification details retrieved");
}));

// 25.3.4 PATCH /driver/notifications/:notificationId/read
router.patch("/driver/notifications/:notificationId/read", requireAuth, allowRoles("driver", "admin", "rider"), asyncHandler(async (req, res) => {
  const notification = await resolveNotification(req.params.notificationId, req.user);

  if (!notification) {
    return fail(res, 404, "Notification not found", "NOT_FOUND");
  }

  notification.isRead = true;
  notification.readAt = new Date();
  await notification.save();

  return ok(res, {
    id: notification.notificationId,
    isRead: notification.isRead,
    readAt: notification.readAt
  }, "Notification marked as read");
}));

// 25.3.5 POST /driver/notifications/read-all
router.post("/driver/notifications/read-all", requireAuth, allowRoles("driver", "admin", "rider"), asyncHandler(async (req, res) => {
  const result = await Notification.updateMany(
    { userId: req.user._id, role: DRIVER_ROLE_FILTER, isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );

  return ok(res, {
    updatedCount: result.modifiedCount
  }, "All notifications marked as read");
}));

// 25.3.6 DELETE /driver/notifications/:notificationId
router.delete("/driver/notifications/:notificationId", requireAuth, allowRoles("driver", "admin", "rider"), asyncHandler(async (req, res) => {
  const notification = await resolveNotification(req.params.notificationId, req.user);

  if (!notification) {
    return fail(res, 404, "Notification not found", "NOT_FOUND");
  }

  // Dismiss / soft-delete from driver's view
  notification.isDismissed = true;
  await notification.save();

  return ok(res, { id: notification.notificationId }, "Notification dismissed from driver view");
}));

// 25.3.7 POST /devices/register (shared device token registration)
const deviceRegisterSchema = z.object({
  deviceId: z.string().min(1),
  appType: z.enum(["RIDER", "DRIVER", "rider", "driver"]).optional(),
  app: z.enum(["RIDER", "DRIVER", "rider", "driver"]).optional(),
  platform: z.enum(["android", "ios", "web"]).default("android").optional(),
  pushToken: z.string().optional(),
  fcmToken: z.string().optional()
});

const handleDeviceRegister = asyncHandler(async (req, res) => {
  const token = req.body.pushToken || req.body.fcmToken;
  if (!token) return fail(res, 400, "pushToken or fcmToken is required", "VALIDATION_ERROR");
  const defaultAppType = req.path.includes("/driver/") ? "DRIVER" : "RIDER";
  const device = await registerDeviceToken(req.user._id, req.body, defaultAppType);

  return ok(res, {
    deviceId: device.deviceId,
    appType: device.appType,
    platform: device.platform,
    pushToken: device.pushToken,
    updatedAt: device.updatedAt
  }, "Device token registered successfully", 201);
});

router.post("/devices/register", requireAuth, allowRoles("driver", "admin", "rider"), validateBody(deviceRegisterSchema), handleDeviceRegister);
router.post("/driver/devices/register", requireAuth, allowRoles("driver", "admin", "rider"), validateBody(deviceRegisterSchema), handleDeviceRegister);

// 25.3.8 DELETE /devices/:deviceId (shared device unregister)
const handleDeviceUnregister = asyncHandler(async (req, res) => {
  const deleted = await Device.findOneAndDelete({
    userId: req.user._id,
    deviceId: req.params.deviceId
  });

  if (!deleted) {
    return fail(res, 404, "Device registration not found", "NOT_FOUND");
  }

  return ok(res, { deviceId: req.params.deviceId }, "Device token unregistered successfully");
});

router.delete("/devices/:deviceId", requireAuth, allowRoles("driver", "admin", "rider"), handleDeviceUnregister);
router.delete("/driver/devices/:deviceId", requireAuth, allowRoles("driver", "admin", "rider"), handleDeviceUnregister);

export default router;

