import mongoose from "mongoose";

const RazorpayWebhookEventSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true, index: true },
    event: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed },
    processedAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

export default mongoose.model("RazorpayWebhookEvent", RazorpayWebhookEventSchema);
