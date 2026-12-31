import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import express from "express";
import http from "node:http";
import jwt from "jsonwebtoken";

process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test-access-secret-123";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test-refresh-secret-123";
process.env.RIDE_OTP_ENCRYPTION_KEY = process.env.RIDE_OTP_ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.RIDE_OTP_HMAC_KEY = process.env.RIDE_OTP_HMAC_KEY || "test-hmac-secret-key";

import User from "../src/models/User.js";
import Ride from "../src/models/Ride.js";
import DriverProfile from "../src/models/DriverProfile.js";
import RideOtpAudit from "../src/models/RideOtpAudit.js";
import ridesRoutes from "../src/modules/rides/rides.routes.js";
import driverRoutes from "../src/modules/driver/driver.routes.js";
import {
  generateRideOtpCode,
  encryptRideOtp,
  decryptRideOtp,
  computeRideOtpLookup,
  verifyRideOtpConstantTime,
  getOrCreateRiderOtp
} from "../src/services/rideOtpService.js";

test("User schema hides Ride OTP fields by default and defines unique partial index", () => {
  assert.equal(User.schema.path("rideOtpEncrypted").options.select, false);
  assert.equal(User.schema.path("rideOtpLookup").options.select, false);
  assert.equal(User.schema.path("rideOtpCreatedAt").options.select, false);

  const hasIdx = User.schema.indexes().some(
    ([fields, opts]) => fields.rideOtpLookup === 1 && opts?.unique === true && opts?.partialFilterExpression
  );
  assert.ok(hasIdx, "User schema must have unique partial index on rideOtpLookup");
});

test("Crypto helpers generate 6-digit string, encrypt/decrypt AES-256-GCM, and compare in constant time", () => {
  const otp = generateRideOtpCode();
  assert.match(otp, /^\d{6}$/);
  const num = Number(otp);
  assert.ok(num >= 100000 && num <= 999999);

  const enc1 = encryptRideOtp(otp);
  const enc2 = encryptRideOtp(otp);
  assert.notEqual(enc1, enc2, "Random IV must produce different ciphertexts");
  assert.equal(decryptRideOtp(enc1), otp);
  assert.equal(decryptRideOtp(enc2), otp);

  const lookup = computeRideOtpLookup(otp);
  assert.equal(lookup.length, 64);

  assert.equal(verifyRideOtpConstantTime(otp, otp), true);
  assert.equal(verifyRideOtpConstantTime("000000", otp), false);
  assert.equal(verifyRideOtpConstantTime("1234", otp), false);
});

test("getOrCreateRiderOtp is atomic under concurrency and retries on unique lookup collision", async () => {
  const origFindById = User.findById;
  const origUpdateOne = User.updateOne;
  const origCount = User.countDocuments;

  const store = new Map();
  const rider1 = new mongoose.Types.ObjectId();
  const rider2 = new mongoose.Types.ObjectId();
  store.set(String(rider1), { _id: rider1, rideOtpEncrypted: null, rideOtpLookup: null });
  store.set(String(rider2), { _id: rider2, rideOtpEncrypted: null, rideOtpLookup: null });

  let forcedCollisions = 2;
  User.countDocuments = async () => 10;
  User.findById = (id) => ({
    select: async () => store.get(String(id)) || null
  });
  User.updateOne = async (filter, update) => {
    if (forcedCollisions > 0) {
      forcedCollisions -= 1;
      const err = new Error("E11000 duplicate key");
      err.code = 11000;
      throw err;
    }
    const rec = store.get(String(filter._id));
    if (rec && !rec.rideOtpLookup) {
      rec.rideOtpEncrypted = update.$set.rideOtpEncrypted;
      rec.rideOtpLookup = update.$set.rideOtpLookup;
      rec.rideOtpCreatedAt = update.$set.rideOtpCreatedAt;
      return { modifiedCount: 1 };
    }
    return { modifiedCount: 0 };
  };

  try {
    const [a, b] = await Promise.all([getOrCreateRiderOtp(rider1), getOrCreateRiderOtp(rider1)]);
    assert.equal(a, b, "Simultaneous get-or-create must return identical OTP");
    assert.equal(forcedCollisions, 0, "Should retry on collision and succeed");

    const otp2 = await getOrCreateRiderOtp(rider2);
    assert.notEqual(a, otp2, "Different riders should get different OTPs");
  } finally {
    User.findById = origFindById;
    User.updateOne = origUpdateOne;
    User.countDocuments = origCount;
  }
});

test("End-to-end HTTP tests for GET /rides/:rideId and POST /driver/rides/:rideId/start", async () => {
  const origUserFindById = User.findById;
  const origUserUpdateOne = User.updateOne;
  const origUserCount = User.countDocuments;
  const origRideFindById = Ride.findById;
  const origRideFindOneAndUpdate = Ride.findOneAndUpdate;
  const origProfileFindOne = DriverProfile.findOne;
  const origAuditCreate = RideOtpAudit.create;

  const riderId = new mongoose.Types.ObjectId();
  const otherRiderId = new mongoose.Types.ObjectId();
  const driverId = new mongoose.Types.ObjectId();
  const otherDriverId = new mongoose.Types.ObjectId();
  const rideId = new mongoose.Types.ObjectId();

  const riderOtp = "482913";
  const otherRiderOtp = "739104";

  const users = new Map([
    [String(riderId), { _id: riderId, role: "rider", status: "ACTIVE", fullName: "Rider One", rideOtpEncrypted: encryptRideOtp(riderOtp), rideOtpLookup: computeRideOtpLookup(riderOtp) }],
    [String(otherRiderId), { _id: otherRiderId, role: "rider", status: "ACTIVE", fullName: "Rider Two", rideOtpEncrypted: encryptRideOtp(otherRiderOtp), rideOtpLookup: computeRideOtpLookup(otherRiderOtp) }],
    [String(driverId), { _id: driverId, role: "driver", status: "ACTIVE", fullName: "Driver One", phone: "+919000000001" }],
    [String(otherDriverId), { _id: otherDriverId, role: "driver", status: "ACTIVE", fullName: "Driver Two", phone: "+919000000002" }]
  ]);

  let currentRide = {
    _id: rideId,
    riderId,
    driverId,
    status: "DRIVER_ASSIGNED",
    pickup: { latitude: 25.6194, longitude: 85.1419, address: "Gandhi Maidan" },
    dropoff: { latitude: 25.6032, longitude: 85.1377, address: "Patna Junction" },
    startedAt: null,
    toObject() { return { ...this }; }
  };

  const audits = [];

  User.countDocuments = async () => 2;
  User.updateOne = async () => ({ modifiedCount: 0 });
  User.findById = (id) => {
    const doc = users.get(String(id)) || null;
    const result = doc ? { ...doc } : null;
    const chain = {
      select: async () => result,
      then: (resolve, reject) => Promise.resolve(result).then(resolve, reject)
    };
    return chain;
  };

  DriverProfile.findOne = () => ({
    select: async () => ({ vehicle: { category: "moto", model: "Splendor", plateNumber: "BR01AB1234" }, averageRating: 4.9 }),
    lean: async () => ({ lastLocation: { latitude: 25.6194, longitude: 85.1419 } })
  });

  Ride.findById = async (id) => (String(id) === String(rideId) ? currentRide : null);
  Ride.findOneAndUpdate = async (filter, update) => {
    if (
      String(filter._id) === String(currentRide._id) &&
      (!filter.driverId || String(filter.driverId) === String(currentRide.driverId)) &&
      currentRide.status === filter.status
    ) {
      currentRide = { ...currentRide, ...update.$set };
      return currentRide;
    }
    return null;
  };
  RideOtpAudit.create = async (doc) => {
    audits.push(doc);
    return doc;
  };

  const app = express();
  app.use(express.json());
  app.use("/api/v1", ridesRoutes);
  app.use("/api/v1", driverRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const tokenFor = (id, role) => jwt.sign({ sub: String(id), role }, process.env.JWT_ACCESS_SECRET, { expiresIn: "1h" });
  const riderToken = tokenFor(riderId, "rider");
  const driverToken = tokenFor(driverId, "driver");
  const otherDriverToken = tokenFor(otherDriverId, "driver");

  async function req(method, path, token, body) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json();
    return { status: res.status, headers: res.headers, json };
  }

  try {
    // 1. GET /rides/:rideId shows otp to rider in DRIVER_ASSIGNED and sets Cache-Control: no-store
    const rAssigned = await req("GET", `/rides/${rideId}`, riderToken);
    assert.equal(rAssigned.status, 200);
    assert.equal(rAssigned.headers.get("cache-control"), "no-store");
    assert.equal(rAssigned.json.data.otp, riderOtp);

    // 2. Driver never sees otp in GET /rides/:rideId
    const dView = await req("GET", `/rides/${rideId}`, driverToken);
    assert.equal(dView.status, 200);
    assert.equal(dView.json.data.otp, undefined);

    // 3. Start while DRIVER_ASSIGNED -> 409 RIDE_NOT_READY
    const notReady = await req("POST", `/driver/rides/${rideId}/start`, driverToken, {
      latitude: 25.6194, longitude: 85.1419, otp: riderOtp
    });
    assert.equal(notReady.status, 409);
    assert.equal(notReady.json.code, "RIDE_NOT_READY");

    // 4. Move to DRIVER_ARRIVED -> rider still gets otp
    currentRide.status = "DRIVER_ARRIVED";
    const rArrived = await req("GET", `/rides/${rideId}`, riderToken);
    assert.equal(rArrived.json.data.otp, riderOtp);

    // 5. Unassigned driver -> 403 NOT_ASSIGNED_DRIVER
    const wrongDriver = await req("POST", `/driver/rides/${rideId}/start`, otherDriverToken, {
      latitude: 25.6194, longitude: 85.1419, otp: riderOtp
    });
    assert.equal(wrongDriver.status, 403);
    assert.equal(wrongDriver.json.code, "NOT_ASSIGNED_DRIVER");

    // 6. Missing OTP -> 422 RIDE_OTP_REQUIRED
    const missingOtp = await req("POST", `/driver/rides/${rideId}/start`, driverToken, {
      latitude: 25.6194, longitude: 85.1419
    });
    assert.equal(missingOtp.status, 422);
    assert.equal(missingOtp.json.code, "RIDE_OTP_REQUIRED");

    // 7. Wrong OTP & another rider's OTP -> 422 INVALID_RIDE_OTP (many times in a row, no lockout)
    for (let i = 0; i < 6; i++) {
      const bad = await req("POST", `/driver/rides/${rideId}/start`, driverToken, {
        latitude: 25.6194, longitude: 85.1419, otp: i === 0 ? otherRiderOtp : "000000"
      });
      assert.equal(bad.status, 422);
      assert.equal(bad.json.code, "INVALID_RIDE_OTP");
      assert.equal(currentRide.status, "DRIVER_ARRIVED");
    }

    // 8. Two simultaneous correct start requests -> one 200, one 409 RIDE_ALREADY_STARTED
    const [s1, s2] = await Promise.all([
      req("POST", `/driver/rides/${rideId}/start`, driverToken, { latitude: 25.6194, longitude: 85.1419, otp: riderOtp }),
      req("POST", `/driver/rides/${rideId}/start`, driverToken, { latitude: 25.6194, longitude: 85.1419, otp: riderOtp })
    ]);
    const statuses = [s1.status, s2.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const conflictRes = s1.status === 409 ? s1 : s2;
    assert.equal(conflictRes.json.code, "RIDE_ALREADY_STARTED");

    // 9. In IN_PROGRESS, GET /rides/:rideId must NOT include otp
    const rInProgress = await req("GET", `/rides/${rideId}`, riderToken);
    assert.equal(rInProgress.status, 200);
    assert.equal(rInProgress.json.data.otp, undefined);

    // 10. Cancelled ride -> 409 RIDE_CANCELLED
    currentRide.status = "CANCELLED_BY_RIDER";
    const cancelledRes = await req("POST", `/driver/rides/${rideId}/start`, driverToken, {
      latitude: 25.6194, longitude: 85.1419, otp: riderOtp
    });
    assert.equal(cancelledRes.status, 409);
    assert.equal(cancelledRes.json.code, "RIDE_CANCELLED");

    // 11. Audit log never stores entered OTP
    assert.ok(audits.length > 0);
    for (const entry of audits) {
      assert.equal("otp" in entry, false);
    }
  } finally {
    server.close();
    User.findById = origUserFindById;
    User.updateOne = origUserUpdateOne;
    User.countDocuments = origUserCount;
    Ride.findById = origRideFindById;
    Ride.findOneAndUpdate = origRideFindOneAndUpdate;
    DriverProfile.findOne = origProfileFindOne;
    RideOtpAudit.create = origAuditCreate;
  }
});
