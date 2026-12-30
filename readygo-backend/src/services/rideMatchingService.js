import DriverProfile from "../models/DriverProfile.js";
import Ride from "../models/Ride.js";
import { VEHICLE_CATEGORIES } from "../config/vehicleCategories.js";

const ACTIVE_RIDE_STATUSES = ["DRIVER_ASSIGNED", "DRIVER_ARRIVED", "IN_PROGRESS"];
const DEFAULT_MAX_RADIUS_KM = 15;

function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Resolves the allowed driver vehicle categories for a booking categoryId.
 * Returns null when the categoryId is unknown so callers never fall back to all drivers.
 */
export function getAllowedDriverCategories(categoryId, categories = VEHICLE_CATEGORIES) {
  const normalizedId = String(categoryId || "").trim().toLowerCase();
  if (!normalizedId) return null;

  const category = categories.find(
    (c) => String(c.id || "").trim().toLowerCase() === normalizedId
  );
  if (!category) return null;

  const configured = Array.isArray(category.driverCategories)
    ? category.driverCategories
        .map((c) => String(c || "").trim().toLowerCase())
        .filter(Boolean)
    : [];

  return configured.length > 0 ? configured : [normalizedId];
}

/**
 * Reads the driver's registered vehicle category from the database
 * (never from the transient PATCH /driver/availability vehicleCategory field).
 */
export function getRegisteredDriverVehicleCategory(driverProfile) {
  const raw = driverProfile?.vehicle?.category || driverProfile?.vehicle?.vehicleType;
  if (!raw) return null;
  const normalized = String(raw).trim().toLowerCase();
  return normalized || null;
}

/**
 * Checks whether a driver's registered vehicle matches the ride's categoryId.
 */
export function isDriverVehicleEligible(driverProfile, rideCategoryId, categories = VEHICLE_CATEGORIES) {
  const allowed = getAllowedDriverCategories(rideCategoryId, categories);
  if (!allowed || allowed.length === 0) return false;

  const registered = getRegisteredDriverVehicleCategory(driverProfile);
  if (!registered) return false;

  return allowed.includes(registered);
}

/**
 * Shared eligibility finder used for ride dispatch (socket offers, FCM push, re-dispatch).
 * Enforces: online + approved + free (no active ride) + nearby (when location available) + matching registered vehicle.
 * Never falls back to all drivers if no driver matches or category is unknown.
 */
export async function findEligibleDriversForRide(ride, options = {}) {
  const categories = options.categories || VEHICLE_CATEGORIES;
  const limit = Number(options.limit) > 0 ? Number(options.limit) : 10;
  const maxRadiusKm = Number(options.maxRadiusKm) > 0 ? Number(options.maxRadiusKm) : DEFAULT_MAX_RADIUS_KM;

  const allowed = getAllowedDriverCategories(ride?.categoryId, categories);
  if (!allowed || allowed.length === 0) {
    return [];
  }

  const busyDriverIds = await Ride.distinct("driverId", {
    status: { $in: ACTIVE_RIDE_STATUSES },
    driverId: { $ne: null }
  });

  const allowedRegexes = allowed.map((cat) => new RegExp(`^${escapeRegex(cat)}$`, "i"));

  const query = {
    availability: "ONLINE",
    applicationStatus: "APPROVED",
    $or: [
      { "vehicle.category": { $in: allowedRegexes } },
      { "vehicle.vehicleType": { $in: allowedRegexes } }
    ]
  };

  if (busyDriverIds.length > 0) {
    query.userId = { $nin: busyDriverIds };
  }

  const candidates = await DriverProfile.find(query);
  const pickupLat = ride?.pickup?.latitude;
  const pickupLon = ride?.pickup?.longitude;
  const hasPickupCoords = typeof pickupLat === "number" && typeof pickupLon === "number";

  const matched = [];
  for (const driver of candidates) {
    if (!isDriverVehicleEligible(driver, ride.categoryId, categories)) {
      continue;
    }

    const dLat = driver.lastLocation?.latitude;
    const dLon = driver.lastLocation?.longitude;
    const hasDriverCoords = typeof dLat === "number" && typeof dLon === "number";

    let distanceKm = null;
    if (hasPickupCoords && hasDriverCoords) {
      distanceKm = haversineKm(pickupLat, pickupLon, dLat, dLon);
      if (distanceKm > maxRadiusKm) {
        continue;
      }
    }

    matched.push({ driver, distanceKm });
  }

  matched.sort((a, b) => {
    if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
    if (a.distanceKm !== null) return -1;
    if (b.distanceKm !== null) return 1;
    return 0;
  });

  return matched.slice(0, limit).map(({ driver, distanceKm }) => ({
    driver,
    distanceText: distanceKm !== null ? `${Math.max(0.2, distanceKm).toFixed(1)} km` : "1.2 km"
  }));
}
