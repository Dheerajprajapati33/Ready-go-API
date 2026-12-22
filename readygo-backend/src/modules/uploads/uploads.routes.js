import crypto from "node:crypto";
import express, { Router } from "express";
import { z } from "zod";
import UploadedFile from "../../models/UploadedFile.js";
import { ok, fail } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { validateBody } from "../../middleware/validate.js";
import { createPresignedUpload, getPublicFileUrl, verifyUploadSignature } from "../../services/storageService.js";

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
  const presigned = createPresignedUpload({ fileKey, contentType, expiresInSeconds, req });

  return ok(res, {
    uploadId,
    fileKey,
    uploadUrl: presigned.uploadUrl,
    fileUrl: presigned.fileUrl,
    documentUrl: presigned.fileUrl,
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

// Signed PUT upload endpoint (stores binary in MongoDB permanently)
router.put(
  "/file/:fileKey",
  express.raw({ type: "*/*", limit: "10mb" }),
  asyncHandler(async (req, res) => {
    const fileKey = decodeURIComponent(req.params.fileKey || "");
    const { expires, signature, contentType } = req.query;

    if (!verifyUploadSignature({ fileKey, expires, signature })) {
      return fail(res, 403, "Invalid or expired upload signature", "FORBIDDEN");
    }

    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || "");
    if (!buffer.length) {
      return fail(res, 400, "Empty file body", "BAD_REQUEST");
    }

    const fileName = fileKey.split("/").pop() || "upload.jpg";
    const resolvedType = String(contentType || req.headers["content-type"] || "image/jpeg").split(";")[0];

    await UploadedFile.findOneAndUpdate(
      { fileKey },
      {
        fileKey,
        fileName,
        contentType: resolvedType,
        sizeBytes: buffer.length,
        data: buffer
      },
      { upsert: true, new: true }
    );

    const fileUrl = getPublicFileUrl(fileKey, req);
    return ok(res, { fileKey, fileUrl, sizeBytes: buffer.length }, "File uploaded successfully");
  })
);

// Public GET endpoint to serve uploaded files from MongoDB
router.get(
  "/file/:fileKey",
  asyncHandler(async (req, res) => {
    const fileKey = decodeURIComponent(req.params.fileKey || "");
    const file = await UploadedFile.findOne({ fileKey });
    if (!file) {
      return fail(res, 404, "File not found", "NOT_FOUND");
    }

    res.setHeader("Content-Type", file.contentType || "application/octet-stream");
    res.setHeader("Content-Length", String(file.sizeBytes || file.data.length));
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(file.data);
  })
);

export default router;
