import { getDirections } from "./googleMapsService.js";
import { VEHICLE_CATEGORIES } from "../config/vehicleCategories.js";

const INDIA_BOUNDS = {
  minLat: 6.5,
  maxLat: 37.6,
  minLng: 68.0,
  maxLng: 97.5
};

export function getMaxTripDistanceKm() {
  const configured = Number(process.env.MAX_TRIP_DISTANCE_KM);
  return Number.isFinite(configured) && configured > 0 ? configured : 200;
}

export function isInsideIndiaServiceArea(point) {
  if (!point || typeof point.latitude !== "number" || typeof point.longitude !== "number") {
    return false;
  }
  const { latitude, longitude } = point;
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= INDIA_BOUNDS.minLat &&
    latitude <= INDIA_BOUNDS.maxLat &&
    longitude >= INDIA_BOUNDS.minLng &&
    longitude <= INDIA_BOUNDS.maxLng
  );
}

function createServiceError(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export function validateTripLocations(pickup, dropoff) {
  if (!isInsideIndiaServiceArea(pickup) || !isInsideIndiaServiceArea(dropoff)) {
    throw createServiceError(
      400,
      "OUTSIDE_SERVICE_AREA",
      "Pickup or dropoff location is outside our India service area."
    );
  }
}

export function findVehicleCategory(categoryId) {
  if (!categoryId || typeof categoryId !== "string") return null;
  const normalized = categoryId.trim().toLowerCase();
  return VEHICLE_CATEGORIES.find(c => c.id.toLowerCase() === normalized) || null;
}

export function haversineDistanceKm(pickup, dropoff) {
  const rad = x => (x * Math.PI) / 180;
  const dLat = rad(dropoff.latitude - pickup.latitude);
  const dLon = rad(dropoff.longitude - pickup.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(pickup.latitude)) *
      Math.cos(rad(dropoff.latitude)) *
      Math.sin(dLon / 2) ** 2;
  const km = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.max(0.5, Number(km.toFixed(2)));
}

/**
 * Compute route distance on the server and enforce India service area & max distance.
 */
export async function computeRouteMetrics(pickup, dropoff) {
  validateTripLocations(pickup, dropoff);

  let distanceKm;
  let durationMinutes = null;
  let polyline = null;
  let provider = "google-maps";

  try {
    const route = await getDirections(pickup, dropoff, { mode: "driving" });
    distanceKm = Number(route.distanceKm.toFixed(2));
    durationMinutes = route.durationMinutes;
    polyline = route.polyline;
  } catch (err) {
    distanceKm = haversineDistanceKm(pickup, dropoff);
    provider = "haversine-fallback";
  }

  const maxKm = getMaxTripDistanceKm();
  if (distanceKm > maxKm) {
    throw createServiceError(
      400,
      "TRIP_DISTANCE_EXCEEDED",
      `Trip distance (${distanceKm} km) exceeds the maximum allowed limit of ${maxKm} km.`
    );
  }

  return { distanceKm, durationMinutes, polyline, provider };
}

export function calculateFareOptions(distanceKm) {
  return VEHICLE_CATEGORIES.map(c => ({
    categoryId: c.id,
    name: c.name,
    etaMinutes: c.etaMinutes,
    farePaise: Math.round(c.baseFarePaise + distanceKm * c.perKmPaise)
  }));
}

export function calculateCategoryFare(categoryId, distanceKm) {
  const category = findVehicleCategory(categoryId);
  if (!category) {
    throw createServiceError(
      400,
      "INVALID_VEHICLE_CATEGORY",
      `Invalid vehicle category: ${categoryId}`
    );
  }
  const distanceFarePaise = Math.round(distanceKm * category.perKmPaise);
  const totalPaise = category.baseFarePaise + distanceFarePaise;
  return {
    category,
    baseFarePaise: category.baseFarePaise,
    distanceFarePaise,
    totalPaise
  };
}
