import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { ok, fail } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { validateBody } from "../../middleware/validate.js";
import { createPresignedUpload } from "../../services/storageService.js";

const router = Router();

const presignSchema = z.object({
  fileName: z.string().min(1),
  contentType: z.string().optional().default("image/jpeg"),
  sizeBytes: z.number().positive().optional(),
  purpose: z.string().optional().default("DRIVER_DOCUMENT"),
  documentType: z.string().optional()
}).passthrough();

const handlePresign = asyncHandler(async (req, res) => {
  const uploadId = `upl_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const rawName = (req.body?.fileName || "upload.jpg").toString().split(/[\\/]/).pop();
  const fileName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_") || "upload.jpg";
  const contentType = req.body?.contentType || "image/jpeg";
  const purpose = (req.body?.purpose || "DRIVER_DOCUMENT").toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const expiresInSeconds = 900;

  const fileKey = `${purpose}/${uploadId}/${fileName}`;

  let presigned;
  try {
    presigned = await createPresignedUpload({ fileKey, contentType, expiresInSeconds });
  } catch (err) {
    return fail(res, 500, err.message || "Failed to generate upload URL", "STORAGE_ERROR");
  }

  return ok(res, {
    uploadId,
    fileKey,
    uploadUrl: presigned.uploadUrl,
    fileUrl: presigned.fileUrl,
    documentUrl: presigned.fileUrl,
    bucket: presigned.bucketName,
    fileName,
    contentType,
    sizeBytes: req.body?.sizeBytes || 1024000,
    purpose: req.body?.purpose || "DRIVER_DOCUMENT",
    documentType: req.body?.documentType || "DRIVING_LICENSE",
    expiresInSeconds
  }, "Presigned upload URL generated successfully");
});

router.post("/presign", validateBody(presignSchema), handlePresign);
router.post("/upload-url", validateBody(presignSchema), handlePresign);
router.post("/", validateBody(presignSchema), handlePresign);
router.get("/presign", handlePresign);

export default router;

