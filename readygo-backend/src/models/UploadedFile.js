import mongoose from "mongoose";

const UploadedFileSchema = new mongoose.Schema(
  {
    fileKey: { type: String, required: true, unique: true, index: true },
    fileName: { type: String, required: true },
    contentType: { type: String, default: "application/octet-stream" },
    sizeBytes: { type: Number, default: 0 },
    data: { type: Buffer, required: true }
  },
  { timestamps: true }
);

export default mongoose.model("UploadedFile", UploadedFileSchema);
