import mongoose from "mongoose";

const rideMessageSchema = new mongoose.Schema(
  {
    rideId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ride",
      required: true,
      index: true
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    senderRole: {
      type: String,
      enum: ["RIDER", "DRIVER"],
      required: true
    },
    message: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 500
    },
    clientMessageId: {
      type: String,
      required: true,
      trim: true
    },
    clientTimestamp: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

rideMessageSchema.index({ rideId: 1, clientMessageId: 1 }, { unique: true });
rideMessageSchema.index({ rideId: 1, createdAt: 1 });

export default mongoose.model("RideMessage", rideMessageSchema);
