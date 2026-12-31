import crypto from "node:crypto";
import LocationShare from "../models/LocationShare.js";
import Ride from "../models/Ride.js";
import User from "../models/User.js";
import DriverProfile from "../models/DriverProfile.js";

export const TERMINAL_RIDE_STATUSES = new Set([
  "COMPLETED",
  "CANCELLED_BY_RIDER",
  "CANCELLED_BY_DRIVER",
  "NO_DRIVER_FOUND"
]);

const SHARE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

export function generateShareToken() {
  return crypto.randomBytes(24).toString("base64url");
}

export async function revokeRideLocationShares(rideId) {
  if (!rideId) return;
  await LocationShare.updateMany(
    { rideId, enabled: true },
    { $set: { enabled: false, revokedAt: new Date() } }
  );
}

export async function enableRideLocationShare(ride, riderId) {
  const now = new Date();
  const existing = await LocationShare.findOne({
    rideId: ride._id,
    riderId,
    enabled: true,
    revokedAt: null,
    expiresAt: { $gt: now }
  });

  if (existing) {
    return existing;
  }

  return LocationShare.create({
    token: generateShareToken(),
    rideId: ride._id,
    riderId,
    enabled: true,
    expiresAt: new Date(now.getTime() + SHARE_TTL_MS)
  });
}

export async function getPublicTrackingPayload(token) {
  if (!token || typeof token !== "string") return null;

  const share = await LocationShare.findOne({ token }).lean();
  const now = new Date();
  if (!share || !share.enabled || share.revokedAt || new Date(share.expiresAt) <= now) {
    return null;
  }

  const ride = await Ride.findById(share.rideId)
    .select("status pickup dropoff driverId categoryId")
    .lean();

  if (!ride || TERMINAL_RIDE_STATUSES.has(ride.status)) {
    await revokeRideLocationShares(share.rideId);
    return null;
  }

  let driverName = "Assigning driver...";
  let vehicleNumber = null;
  let vehicleModel = null;
  let location = null;

  if (ride.driverId) {
    const [driverUser, driverProfile] = await Promise.all([
      User.findById(ride.driverId).select("fullName").lean(),
      DriverProfile.findOne({ userId: ride.driverId }).select("lastLocation vehicle").lean()
    ]);

    driverName = driverUser?.fullName || "ReadyGo Driver";
    vehicleNumber =
      driverProfile?.vehicle?.plateNumber ||
      driverProfile?.vehicle?.registrationNumber ||
      null;
    vehicleModel = driverProfile?.vehicle?.model || null;

    if (
      driverProfile?.lastLocation &&
      typeof driverProfile.lastLocation.latitude === "number" &&
      typeof driverProfile.lastLocation.longitude === "number"
    ) {
      location = {
        latitude: driverProfile.lastLocation.latitude,
        longitude: driverProfile.lastLocation.longitude,
        heading: driverProfile.lastLocation.heading || 0,
        recordedAt: driverProfile.lastLocation.recordedAt || null
      };
    }
  }

  return {
    rideStatus: ride.status,
    driverName,
    vehicleNumber,
    vehicleModel,
    location,
    pickup: ride.pickup
      ? {
          latitude: ride.pickup.latitude,
          longitude: ride.pickup.longitude,
          address: ride.pickup.address || null
        }
      : null,
    dropoff: ride.dropoff
      ? {
          latitude: ride.dropoff.latitude,
          longitude: ride.dropoff.longitude,
          address: ride.dropoff.address || null
        }
      : null,
    expiresAt: share.expiresAt
  };
}

export function renderPublicTrackingHtml(token) {
  const safeToken = String(token || "").replace(/[^a-zA-Z0-9_-]/g, "");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ReadyGo Live Ride Tracking</title>
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #f5f7fa; color: #111827; display: flex; flex-direction: column; height: 100vh; }
    header { background: #111827; color: #fff; padding: 14px 18px; display: flex; justify-content: space-between; align-items: center; }
    header h1 { margin: 0; font-size: 16px; font-weight: 600; }
    .badge { background: #10b981; color: #fff; font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 999px; }
    .badge.expired { background: #ef4444; }
    #map { flex: 1; width: 100%; min-height: 300px; }
    .card { background: #fff; padding: 16px 18px; border-top: 1px solid #e5e7eb; display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
    .label { font-size: 11px; text-transform: uppercase; color: #6b7280; letter-spacing: 0.04em; }
    .value { font-size: 15px; font-weight: 600; margin-top: 2px; }
    #notice { display: none; padding: 24px; text-align: center; font-size: 16px; color: #b91c1c; background: #fef2f2; }
  </style>
</head>
<body>
  <header>
    <h1>ReadyGo Live Trip</h1>
    <span id="statusBadge" class="badge">LOADING...</span>
  </header>
  <div id="notice">This live location sharing link has expired or the ride has ended.</div>
  <div id="map"></div>
  <div class="card" id="infoCard">
    <div><div class="label">Driver</div><div class="value" id="driverName">-</div></div>
    <div><div class="label">Vehicle Number</div><div class="value" id="vehicleNumber">-</div></div>
    <div><div class="label">Ride Status</div><div class="value" id="rideStatus">-</div></div>
    <div><div class="label">Last Updated</div><div class="value" id="lastUpdated">-</div></div>
  </div>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script>
    const token = "${safeToken}";
    const map = L.map("map").setView([20.5937, 78.9629], 5);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(map);
    let marker = null;
    let centered = false;

    async function refresh() {
      try {
        const res = await fetch("/api/v1/safety/track/" + encodeURIComponent(token));
        const json = await res.json();
        if (!res.ok || !json.success) {
          document.getElementById("statusBadge").textContent = "ENDED / EXPIRED";
          document.getElementById("statusBadge").classList.add("expired");
          document.getElementById("notice").style.display = "block";
          return false;
        }
        const d = json.data;
        document.getElementById("statusBadge").textContent = d.rideStatus;
        document.getElementById("driverName").textContent = d.driverName || "-";
        document.getElementById("vehicleNumber").textContent = d.vehicleNumber || "-";
        document.getElementById("rideStatus").textContent = d.rideStatus || "-";
        document.getElementById("lastUpdated").textContent = d.location && d.location.recordedAt
          ? new Date(d.location.recordedAt).toLocaleTimeString()
          : "Waiting for GPS...";

        const coords = d.location || d.pickup;
        if (coords && typeof coords.latitude === "number" && typeof coords.longitude === "number") {
          const latlng = [coords.latitude, coords.longitude];
          if (!marker) {
            marker = L.marker(latlng).addTo(map);
          } else {
            marker.setLatLng(latlng);
          }
          if (!centered) {
            map.setView(latlng, 15);
            centered = true;
          }
        }
        return true;
      } catch (e) {
        return true;
      }
    }

    refresh();
    const timer = setInterval(async () => {
      const keepGoing = await refresh();
      if (!keepGoing) clearInterval(timer);
    }, 5000);
  </script>
</body>
</html>`;
}
