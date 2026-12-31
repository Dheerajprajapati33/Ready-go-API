import mongoose from "mongoose";
const UserSchema = new mongoose.Schema({
  phone: { type: String, required: true, unique: true, index: true },
  role: { type: String, enum: ["rider", "driver", "admin", "safety"], default: "rider" },
  fullName: { type: String, trim: true, maxlength: 100 },
  email: { type: String, lowercase: true, trim: true },
  avatarUrl: String,
  avatarKey: String,
  referralCode: String,
  referredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  preferences: {
    whatsAppUpdatesEnabled: { type: Boolean, default: false },
    ridePushEnabled: { type: Boolean, default: true }
  },
  profileCompleted: { type: Boolean, default: false },
  status: { type: String, enum: ["ACTIVE", "SUSPENDED", "DELETED"], default: "ACTIVE" },
  rideOtpEncrypted: { type: String, select: false },
  rideOtpLookup: { type: String, select: false },
  rideOtpCreatedAt: { type: Date, select: false }
}, { timestamps: true });

UserSchema.index(
  { rideOtpLookup: 1 },
  { unique: true, partialFilterExpression: { rideOtpLookup: { $type: "string" } } }
);

export default mongoose.model("User", UserSchema);
