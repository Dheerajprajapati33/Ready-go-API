import mongoose from "mongoose";
import Ride from "../models/Ride.js";
import RideMessage from "../models/RideMessage.js";
import { sendPushNotification } from "./notificationService.js";

export const CHAT_ALLOWED_STATUSES = ["DRIVER_ASSIGNED", "DRIVER_ARRIVED", "IN_PROGRESS"];

export function formatChatMessage(doc) {
  return {
    messageId: String(doc._id),
    clientMessageId: doc.clientMessageId,
    rideId: String(doc.rideId),
    senderRole: doc.senderRole,
    message: doc.message,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString()
  };
}

export function resolveRideParticipant(ride, userId, tokenRole = "") {
  const uid = String(userId || "");
  const isRider = Boolean(ride?.riderId && String(ride.riderId?._id || ride.riderId) === uid);
  const isDriver = Boolean(ride?.driverId && String(ride.driverId?._id || ride.driverId) === uid);

  let senderRole = null;
  if (isRider && isDriver) {
    senderRole = String(tokenRole).toLowerCase() === "driver" ? "DRIVER" : "RIDER";
  } else if (isDriver) {
    senderRole = "DRIVER";
  } else if (isRider) {
    senderRole = "RIDER";
  }

  return {
    isParticipant: isRider || isDriver,
    isRider,
    isDriver,
    senderRole
  };
}

export async function processChatSend({ rideId, message, clientMessageId, timestamp, userId, tokenRole }) {
  if (!rideId || !mongoose.isValidObjectId(rideId)) {
    return { ok: false, error: "Valid rideId is required" };
  }

  const trimmedMessage = typeof message === "string" ? message.trim() : "";
  if (trimmedMessage.length < 1 || trimmedMessage.length > 500) {
    return { ok: false, error: "Message must be between 1 and 500 characters" };
  }

  const trimmedClientId = typeof clientMessageId === "string" ? clientMessageId.trim() : "";
  if (!trimmedClientId) {
    return { ok: false, error: "clientMessageId is required" };
  }

  const ride = await Ride.findById(rideId);
  if (!ride) {
    return { ok: false, error: "Ride not found" };
  }

  const participant = resolveRideParticipant(ride, userId, tokenRole);
  if (!participant.isParticipant || !participant.senderRole) {
    return { ok: false, error: "Only this ride's rider or assigned driver may send messages" };
  }

  if (!CHAT_ALLOWED_STATUSES.includes(ride.status)) {
    return { ok: false, error: "Chat is only available while the ride is assigned, arrived, or in progress" };
  }

  const existing = await RideMessage.findOne({ rideId: ride._id, clientMessageId: trimmedClientId });
  if (existing) {
    return { ok: true, duplicate: true, payload: formatChatMessage(existing), ride };
  }

  const parsedTimestamp = timestamp ? new Date(timestamp) : null;
  const validClientTimestamp = parsedTimestamp && !Number.isNaN(parsedTimestamp.getTime()) ? parsedTimestamp : null;

  try {
    const saved = await RideMessage.create({
      rideId: ride._id,
      senderId: userId,
      senderRole: participant.senderRole,
      message: trimmedMessage,
      clientMessageId: trimmedClientId,
      clientTimestamp: validClientTimestamp
    });

    return { ok: true, duplicate: false, payload: formatChatMessage(saved), ride };
  } catch (err) {
    if (err?.code === 11000) {
      const dup = await RideMessage.findOne({ rideId: ride._id, clientMessageId: trimmedClientId });
      return {
        ok: true,
        duplicate: true,
        payload: dup ? formatChatMessage(dup) : null,
        ride
      };
    }
    throw err;
  }
}

export async function sendChatPushNotification(ride, chatPayload) {
  if (!ride || !chatPayload) return;

  const isFromRider = chatPayload.senderRole === "RIDER";
  const recipientUserId = isFromRider ? ride.driverId : ride.riderId;
  if (!recipientUserId) return;

  const data = {
    type: "chat_message",
    rideId: String(ride._id),
    messageId: String(chatPayload.messageId)
  };

  // For the rider, include the active screen route based on ride status
  if (!isFromRider) {
    data.route = ride.status === "IN_PROGRESS" ? "/active-trip" : "/driver-enroute";
  }

  const senderLabel = isFromRider ? "Rider" : "Driver";
  try {
    await sendPushNotification(recipientUserId, {
      title: `New message from ${senderLabel}`,
      body: chatPayload.message,
      appType: isFromRider ? "DRIVER" : "RIDER",
      data
    });
  } catch (err) {
    console.error("[FCM] Chat message push error:", err.message);
  }
}
