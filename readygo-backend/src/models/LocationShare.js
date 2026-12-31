import mongoose from "mongoose";

const LocationShareSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true, index: true },
    rideId: { type: mongoose.Schema.Types.ObjectId, ref: "Ride", required: true, index: true },
    riderId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    enabled: { type: Boolean, default: true, index: true },
    expiresAt: { type: Date, required: true, index: true },
    revokedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model("LocationShare", LocationShareSchema);
