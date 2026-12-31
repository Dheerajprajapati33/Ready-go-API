import "dotenv/config";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import { getOrCreateRiderOtp } from "../src/services/rideOtpService.js";

async function run() {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.error("Missing MONGO_URI / MONGODB_URI");
    process.exit(1);
  }

  await mongoose.connect(uri);
  await User.syncIndexes();

  const riders = await User.find({
    role: "rider",
    $or: [{ rideOtpLookup: { $exists: false } }, { rideOtpLookup: null }]
  }).select("_id");

  let created = 0;
  let failed = 0;
  for (const r of riders) {
    try {
      await getOrCreateRiderOtp(r._id);
      created += 1;
    } catch (err) {
      failed += 1;
      console.error(`[Backfill] Failed for rider ${r._id}: ${err.message}`);
    }
  }

  console.log(`[Backfill] Completed. Processed=${riders.length} Created=${created} Failed=${failed}`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("[Backfill] Fatal error:", err);
  process.exit(1);
});
