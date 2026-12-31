import mongoose from "mongoose";

const rideOtpAuditSchema = new mongoose.Schema(
  {
    rideId: { type: mongoose.Schema.Types.ObjectId, ref: "Ride", required: true, index: true },
    driverId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    result: {
      type: String,
      enum: ["SUCCESS", "INVALID_OTP", "OTP_REQUIRED", "NOT_READY", "ALREADY_STARTED", "CANCELLED", "NOT_ASSIGNED", "TOO_FAR"],
      required: true
    },
    ip: { type: String, default: "" }
  },
  { timestamps: true }
);

export default mongoose.model("RideOtpAudit", rideOtpAuditSchema);
