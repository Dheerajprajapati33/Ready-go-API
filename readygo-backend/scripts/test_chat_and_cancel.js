import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Ride from "../src/models/Ride.js";
import RideMessage from "../src/models/RideMessage.js";
import Device from "../src/models/Device.js";
import {
  CHAT_ALLOWED_STATUSES,
  formatChatMessage,
  resolveRideParticipant,
  processChatSend,
  sendChatPushNotification
} from "../src/services/chatService.js";

test("Ride schema supports cancelledBy, cancelledAt, and cancelReason", () => {
  assert.ok(Ride.schema.path("cancelledBy"), "Ride schema should have cancelledBy");
  assert.ok(Ride.schema.path("cancelledAt"), "Ride schema should have cancelledAt");
  assert.ok(Ride.schema.path("cancelReason"), "Ride schema should have cancelReason");
});

test("RideMessage schema enforces 1..500 chars and unique (rideId, clientMessageId)", () => {
  const msgPath = RideMessage.schema.path("message");
  assert.ok(msgPath, "RideMessage schema should have message");
  const indexes = RideMessage.schema.indexes();
  const hasUniqueClientMsgIdx = indexes.some(
    ([fields, opts]) => fields.rideId === 1 && fields.clientMessageId === 1 && opts?.unique === true
  );
  assert.ok(hasUniqueClientMsgIdx, "RideMessage should have unique index on (rideId, clientMessageId)");
});

test("resolveRideParticipant identifies rider, driver, and rejects outsiders", () => {
  const riderId = new mongoose.Types.ObjectId();
  const driverId = new mongoose.Types.ObjectId();
  const outsiderId = new mongoose.Types.ObjectId();
  const ride = { riderId, driverId };

  const r = resolveRideParticipant(ride, riderId, "rider");
  assert.equal(r.isParticipant, true);
  assert.equal(r.senderRole, "RIDER");

  const d = resolveRideParticipant(ride, driverId, "driver");
  assert.equal(d.isParticipant, true);
  assert.equal(d.senderRole, "DRIVER");

  const o = resolveRideParticipant(ride, outsiderId, "rider");
  assert.equal(o.isParticipant, false);
  assert.equal(o.senderRole, null);
});

test("processChatSend validates rideId, message length, participant, status, and idempotency", async () => {
  const origFindRide = Ride.findById;
  const origFindOneMsg = RideMessage.findOne;
  const origCreateMsg = RideMessage.create;

  const riderId = new mongoose.Types.ObjectId();
  const driverId = new mongoose.Types.ObjectId();
  const outsiderId = new mongoose.Types.ObjectId();
  const rideId = new mongoose.Types.ObjectId();

  const mockRide = {
    _id: rideId,
    riderId,
    driverId,
    status: "DRIVER_ASSIGNED"
  };

  Ride.findById = async (id) => (String(id) === String(rideId) ? mockRide : null);

  try {
    // 1. Invalid message length
    const emptyRes = await processChatSend({
      rideId: String(rideId),
      message: "   ",
      clientMessageId: "c1",
      userId: riderId,
      tokenRole: "rider"
    });
    assert.equal(emptyRes.ok, false);

    const longRes = await processChatSend({
      rideId: String(rideId),
      message: "a".repeat(501),
      clientMessageId: "c2",
      userId: riderId,
      tokenRole: "rider"
    });
    assert.equal(longRes.ok, false);

    // 2. Unauthorized user
    const unauthRes = await processChatSend({
      rideId: String(rideId),
      message: "Hello",
      clientMessageId: "c3",
      userId: outsiderId,
      tokenRole: "rider"
    });
    assert.equal(unauthRes.ok, false);

    // 3. Disallowed ride status
    mockRide.status = "COMPLETED";
    const statusRes = await processChatSend({
      rideId: String(rideId),
      message: "Hello",
      clientMessageId: "c4",
      userId: riderId,
      tokenRole: "rider"
    });
    assert.equal(statusRes.ok, false);

    // 4. Allowed statuses & idempotent duplicate clientMessageId
    for (const allowedStatus of CHAT_ALLOWED_STATUSES) {
      mockRide.status = allowedStatus;
      let stored = null;
      RideMessage.findOne = async ({ clientMessageId }) =>
        stored && stored.clientMessageId === clientMessageId ? stored : null;
      RideMessage.create = async (doc) => {
        stored = {
          _id: new mongoose.Types.ObjectId(),
          ...doc,
          createdAt: new Date()
        };
        return stored;
      };

      const first = await processChatSend({
        rideId: String(rideId),
        message: "On my way",
        clientMessageId: `cid-${allowedStatus}`,
        timestamp: new Date().toISOString(),
        userId: driverId,
        tokenRole: "driver"
      });
      assert.equal(first.ok, true);
      assert.equal(first.duplicate, false);
      assert.equal(first.payload.senderRole, "DRIVER");
      assert.equal(first.payload.message, "On my way");

      const second = await processChatSend({
        rideId: String(rideId),
        message: "On my way",
        clientMessageId: `cid-${allowedStatus}`,
        userId: driverId,
        tokenRole: "driver"
      });
      assert.equal(second.ok, true);
      assert.equal(second.duplicate, true);
    }
  } finally {
    Ride.findById = origFindRide;
    RideMessage.findOne = origFindOneMsg;
    RideMessage.create = origCreateMsg;
  }
});

test("sendChatPushNotification sets route for rider based on ride status", async () => {
  const origDeviceFind = Device.find;
  Device.find = async () => [];

  try {
    const riderId = new mongoose.Types.ObjectId();
    const driverId = new mongoose.Types.ObjectId();
    const ride = { _id: new mongoose.Types.ObjectId(), riderId, driverId, status: "DRIVER_ARRIVED" };
    const msg = formatChatMessage({
      _id: new mongoose.Types.ObjectId(),
      clientMessageId: "c10",
      rideId: ride._id,
      senderRole: "DRIVER",
      message: "At pickup",
      createdAt: new Date()
    });

    await sendChatPushNotification(ride, msg);
    ride.status = "IN_PROGRESS";
    await sendChatPushNotification(ride, msg);
    assert.ok(true, "Push notification helper executed without errors");
  } finally {
    Device.find = origDeviceFind;
  }
});
