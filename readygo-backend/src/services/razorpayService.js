import Razorpay from "razorpay";
import crypto from "node:crypto";

function getRazorpayClient() {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;

  if (!key_id || !key_secret) {
    return null;
  }

  return new Razorpay({
    key_id,
    key_secret
  });
}

export function isRazorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export function getRazorpayKeyId() {
  return process.env.RAZORPAY_KEY_ID || "";
}

/**
 * Create a Razorpay Order
 * @param {Object} options
 * @param {number} options.amountPaise - Amount in paise (e.g. 50000 = ₹500)
 * @param {string} options.receipt - Unique internal receipt ID (e.g. payment._id)
 * @param {string} [options.currency="INR"]
 * @param {Object} [options.notes={}]
 * @returns {Promise<Object>} Razorpay order object
 */
export async function createRazorpayOrder({ amountPaise, receipt, currency = "INR", notes = {} }) {
  const client = getRazorpayClient();
  if (!client) {
    const err = new Error("Razorpay credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured in .env");
    err.code = "RAZORPAY_NOT_CONFIGURED";
    err.statusCode = 500;
    throw err;
  }

  const order = await client.orders.create({
    amount: Math.round(amountPaise),
    currency,
    receipt: String(receipt).slice(0, 40),
    notes
  });

  return order;
}

function constantTimeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verify Razorpay payment signature using constant-time comparison
 */
export function verifyRazorpaySignature({ orderId, paymentId, signature }) {
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_secret) {
    throw new Error("RAZORPAY_KEY_SECRET is not configured");
  }
  if (!orderId || !paymentId || !signature) return false;

  const generatedSignature = crypto
    .createHmac("sha256", key_secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  return constantTimeHexEqual(generatedSignature, signature);
}

/**
 * Verify Razorpay webhook X-Razorpay-Signature against raw request body
 */
export function verifyRazorpayWebhookSignature(rawBody, signature) {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    const err = new Error("RAZORPAY_WEBHOOK_SECRET is not configured");
    err.code = "WEBHOOK_SECRET_MISSING";
    err.statusCode = 500;
    throw err;
  }
  if (!rawBody || !signature) return false;

  const generatedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");

  return constantTimeHexEqual(generatedSignature, signature);
}

export async function fetchRazorpayPayment(razorpayPaymentId) {
  const client = getRazorpayClient();
  if (!client) {
    const err = new Error("Razorpay credentials are not configured");
    err.code = "RAZORPAY_NOT_CONFIGURED";
    err.statusCode = 500;
    throw err;
  }
  return client.payments.fetch(razorpayPaymentId);
}

export async function fetchRazorpayOrder(razorpayOrderId) {
  const client = getRazorpayClient();
  if (!client) {
    const err = new Error("Razorpay credentials are not configured");
    err.code = "RAZORPAY_NOT_CONFIGURED";
    err.statusCode = 500;
    throw err;
  }
  return client.orders.fetch(razorpayOrderId);
}

export async function fetchRazorpayOrderPayments(razorpayOrderId) {
  const client = getRazorpayClient();
  if (!client) {
    const err = new Error("Razorpay credentials are not configured");
    err.code = "RAZORPAY_NOT_CONFIGURED";
    err.statusCode = 500;
    throw err;
  }
  return client.orders.fetchPayments(razorpayOrderId);
}

export async function refundRazorpayPayment(razorpayPaymentId, amountPaise) {
  const client = getRazorpayClient();
  if (!client) {
    const err = new Error("Razorpay credentials are not configured");
    err.code = "RAZORPAY_NOT_CONFIGURED";
    err.statusCode = 500;
    throw err;
  }
  return client.payments.refund(razorpayPaymentId, {
    amount: Math.round(amountPaise)
  });
}

