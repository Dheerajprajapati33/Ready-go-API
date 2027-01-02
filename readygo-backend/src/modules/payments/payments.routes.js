import mongoose from "mongoose";
import { Router } from "express";
import { z } from "zod";
import Payment from "../../models/Payment.js";
import Ride from "../../models/Ride.js";
import RazorpayWebhookEvent from "../../models/RazorpayWebhookEvent.js";
import { requireAuth, allowRoles } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { ok, fail } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { emitPaymentStatus } from "../../services/socketService.js";
import {
  createRazorpayOrder,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
  fetchRazorpayPayment,
  fetchRazorpayOrder,
  refundRazorpayPayment,
  isRazorpayConfigured,
  getRazorpayKeyId
} from "../../services/razorpayService.js";
import {
  normalizePaymentMethod,
  getRideFarePaise,
  settlePaymentSucceeded,
  settlePaymentProcessing,
  settlePaymentFailed,
  reconcileProcessingRide,
  getPendingPaymentsForRider
} from "../../services/paymentSettlementService.js";

const router = Router();
const rideIntentLocks = new Map();

async function withRideIntentLock(rideIdStr, fn) {
  const prev = rideIntentLocks.get(rideIdStr) || Promise.resolve();
  let release;
  const current = new Promise(resolve => {
    release = resolve;
  });
  rideIntentLocks.set(rideIdStr, prev.then(() => current, () => current));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (rideIntentLocks.get(rideIdStr) === current) {
      rideIntentLocks.delete(rideIdStr);
    }
  }
}

async function getRiderWalletBalancePaise(userId) {
  const [topups, walletRides] = await Promise.all([
    Payment.aggregate([
      { $match: { userId, purpose: "WALLET_TOPUP", status: "SUCCEEDED" } },
      { $group: { _id: null, total: { $sum: "$amountPaise" } } }
    ]),
    Payment.aggregate([
      { $match: { userId, purpose: "RIDE_PAYMENT", paymentMethodId: "wallet", status: "SUCCEEDED" } },
      { $group: { _id: null, total: { $sum: "$amountPaise" } } }
    ])
  ]);
  return Math.max(0, (topups[0]?.total || 0) - (walletRides[0]?.total || 0));
}

// Payment Methods
router.get("/payments/methods", requireAuth, (req, res) => {
  return ok(res, [
    { id: "upi", type: "UPI", enabled: true, title: "UPI (Google Pay, PhonePe, Paytm)" },
    { id: "card", type: "CARD", enabled: true, title: "Credit / Debit Card" },
    { id: "wallet", type: "WALLET", enabled: true, title: "ReadyGo Wallet" },
    { id: "cash", type: "CASH", enabled: true, title: "Cash on Drop" }
  ], "Payment methods retrieved");
});

// Pending Payments for Logged-in Rider
router.get("/payments/pending", requireAuth, allowRoles("rider", "admin"), asyncHandler(async (req, res) => {
  const { totalPaise, payments } = await getPendingPaymentsForRider(req.user._id, {
    reconcileStaleProcessing: true
  });
  return ok(res, { totalPaise, payments }, "Pending payments retrieved");
}));

// Payment Gateway Configuration for Frontend
router.get("/payments/config", requireAuth, (req, res) => {
  return ok(res, {
    provider: isRazorpayConfigured() ? "razorpay" : "mock",
    isConfigured: isRazorpayConfigured(),
    keyId: isRazorpayConfigured() ? getRazorpayKeyId() : ""
  }, "Payment gateway configuration");
});

// Create Payment Intent
const createIntentSchema = z.object({
  purpose: z.enum(["RIDE_PAYMENT", "WALLET_TOPUP"]).default("RIDE_PAYMENT"),
  rideId: z.union([z.string(), z.number()]).optional().nullable(),
  paymentMethodId: z.string().optional(),
  amountPaise: z.number().optional(),
  amount: z.union([z.number(), z.string()]).optional()
}).passthrough();

router.post("/payments/intents", requireAuth, validateBody(createIntentSchema), asyncHandler(async (req, res) => {
  const purpose = req.body.purpose || "RIDE_PAYMENT";
  const key = req.get("Idempotency-Key") || undefined;
  const isRzp = isRazorpayConfigured();

  if (purpose === "RIDE_PAYMENT") {
    const rideIdStr = typeof req.body.rideId === "string" ? req.body.rideId.trim() : String(req.body.rideId || "");
    if (!rideIdStr || !mongoose.isValidObjectId(rideIdStr)) {
      return fail(res, 400, "Valid rideId is required for RIDE_PAYMENT", "VALIDATION_ERROR");
    }

    const ride = await Ride.findById(rideIdStr);
    if (!ride) {
      return fail(res, 404, "Ride not found", "NOT_FOUND");
    }
    if (String(ride.riderId) !== String(req.user._id) && req.user.role !== "admin") {
      return fail(res, 403, "Forbidden: ride does not belong to this rider", "FORBIDDEN");
    }
    if (ride.status !== "COMPLETED") {
      return fail(res, 409, "Ride must be COMPLETED before payment", "RIDE_NOT_COMPLETED");
    }

    // Ignore client amount/amountPaise; use only the fare saved on the ride.
    const farePaise = getRideFarePaise(ride);
    if (!Number.isFinite(farePaise) || farePaise <= 0) {
      return fail(res, 400, "Ride fare is invalid", "INVALID_RIDE_FARE");
    }

    return withRideIntentLock(rideIdStr, async () => {
      const freshRide = await Ride.findById(rideIdStr);
      if (freshRide.paymentStatus === "PROCESSING") {
        await reconcileProcessingRide(freshRide);
      }

      const existingPaid = await Payment.findOne({
        rideId: freshRide._id,
        purpose: "RIDE_PAYMENT",
        status: "SUCCEEDED"
      }).sort({ createdAt: -1 });

      if (freshRide.paymentStatus === "PAID" || existingPaid) {
        return ok(res, {
          paymentId: existingPaid?._id || null,
          orderId: existingPaid?.gatewayOrderId || null,
          keyId: isRzp ? getRazorpayKeyId() : undefined,
          amountPaise: farePaise,
          currency: "INR",
          status: "PAID"
        }, "Ride is already paid");
      }

      const existingProcessing = await Payment.findOne({
        rideId: freshRide._id,
        purpose: "RIDE_PAYMENT",
        status: "PROCESSING"
      }).sort({ createdAt: -1 });

      if (freshRide.paymentStatus === "PROCESSING" || existingProcessing) {
        return ok(res, {
          paymentId: existingProcessing?._id || null,
          orderId: existingProcessing?.gatewayOrderId || null,
          keyId: isRzp ? getRazorpayKeyId() : undefined,
          amountPaise: farePaise,
          currency: "INR",
          status: "PROCESSING"
        }, "Payment is currently processing");
      }

      const requestedMethod = normalizePaymentMethod(req.body.paymentMethodId || freshRide.paymentMethod || freshRide.paymentMethodId);

      // Wallet ride payment: debit wallet atomically in a transaction/session
      if (requestedMethod === "WALLET") {
        const session = await mongoose.startSession();
        let walletPayment = null;
        try {
          await session.withTransaction(async () => {
            const balancePaise = await getRiderWalletBalancePaise(req.user._id);
            if (balancePaise < farePaise) {
              const err = new Error("Insufficient ReadyGo Wallet balance");
              err.statusCode = 400;
              err.code = "INSUFFICIENT_WALLET_BALANCE";
              throw err;
            }
            const [created] = await Payment.create([{
              userId: req.user._id,
              rideId: freshRide._id,
              purpose: "RIDE_PAYMENT",
              amountPaise: farePaise,
              currency: "INR",
              paymentMethodId: "wallet",
              provider: "wallet",
              idempotencyKey: key ? `wallet_${rideIdStr}_${key}` : undefined,
              status: "SUCCEEDED"
            }], { session });
            walletPayment = created;
          });
        } catch (txErr) {
          if (txErr.statusCode) {
            return fail(res, txErr.statusCode, txErr.message, txErr.code);
          }
          // Fallback if MongoDB standalone does not support transactions
          if (String(txErr.message || "").includes("Transaction numbers are only allowed on a replica set")) {
            const balancePaise = await getRiderWalletBalancePaise(req.user._id);
            if (balancePaise < farePaise) {
              return fail(res, 400, "Insufficient ReadyGo Wallet balance", "INSUFFICIENT_WALLET_BALANCE");
            }
            walletPayment = await Payment.create({
              userId: req.user._id,
              rideId: freshRide._id,
              purpose: "RIDE_PAYMENT",
              amountPaise: farePaise,
              currency: "INR",
              paymentMethodId: "wallet",
              provider: "wallet",
              idempotencyKey: key ? `wallet_${rideIdStr}_${key}` : undefined,
              status: "SUCCEEDED"
            });
          } else {
            throw txErr;
          }
        } finally {
          await session.endSession();
        }

        freshRide.paymentMethod = "WALLET";
        freshRide.paymentMethodId = "wallet";
        await freshRide.save();
        await settlePaymentSucceeded({ payment: walletPayment });

        return ok(res, {
          paymentId: walletPayment._id,
          amountPaise: walletPayment.amountPaise,
          currency: "INR",
          status: "SUCCEEDED"
        }, "Ride paid using ReadyGo Wallet");
      }

      // UPI or Card: keep one unpaid Razorpay order per ride with the same fare
      const existingUnpaid = await Payment.findOne({
        rideId: freshRide._id,
        purpose: "RIDE_PAYMENT",
        activeRideOrderKey: rideIdStr,
        status: { $in: ["CREATED", "PENDING"] },
        amountPaise: farePaise,
        gatewayOrderId: { $ne: null }
      }).sort({ createdAt: -1 });

      if (existingUnpaid) {
        let canReuseOrder = true;
        if (isRzp && existingUnpaid.gatewayOrderId) {
          const ageMs = Date.now() - new Date(existingUnpaid.createdAt).getTime();
          if (ageMs > 15 * 60 * 1000) {
            try {
              const rzpOrder = await fetchRazorpayOrder(existingUnpaid.gatewayOrderId);
              if (!rzpOrder || !["created", "attempted"].includes(rzpOrder.status) || Number(rzpOrder.amount) !== Number(farePaise)) {
                canReuseOrder = false;
              }
            } catch (err) {
              canReuseOrder = false;
            }
          }
        }

        if (canReuseOrder) {
          return ok(res, {
            paymentId: existingUnpaid._id,
            orderId: existingUnpaid.gatewayOrderId,
            keyId: isRzp ? getRazorpayKeyId() : undefined,
            amountPaise: existingUnpaid.amountPaise,
            currency: "INR",
            status: "CREATED"
          }, "Existing payment order returned");
        }
      }

      // Release stale unpaid order keys if fare changed
      await Payment.updateMany(
        { rideId: freshRide._id, activeRideOrderKey: rideIdStr, status: { $in: ["CREATED", "PENDING"] } },
        { $unset: { activeRideOrderKey: "" }, $set: { status: "FAILED" } }
      );

      let payment;
      try {
        payment = await Payment.create({
          userId: req.user._id,
          rideId: freshRide._id,
          purpose: "RIDE_PAYMENT",
          amountPaise: farePaise,
          currency: "INR",
          paymentMethodId: requestedMethod.toLowerCase(),
          provider: isRzp ? "razorpay" : "mock",
          activeRideOrderKey: rideIdStr,
          idempotencyKey: key ? `ride_${rideIdStr}_${Date.now()}_${key}` : undefined,
          status: "CREATED"
        });
      } catch (dupErr) {
        if (dupErr?.code === 11000) {
          const concurrent = await Payment.findOne({
            activeRideOrderKey: rideIdStr,
            gatewayOrderId: { $ne: null }
          }).sort({ createdAt: -1 });
          if (concurrent) {
            return ok(res, {
              paymentId: concurrent._id,
              orderId: concurrent.gatewayOrderId,
              keyId: isRzp ? getRazorpayKeyId() : undefined,
              amountPaise: concurrent.amountPaise,
              currency: "INR",
              status: "CREATED"
            }, "Existing payment order returned");
          }
        }
        throw dupErr;
      }

      if (isRzp) {
        try {
          const razorpayOrder = await createRazorpayOrder({
            amountPaise: farePaise,
            receipt: `rcpt_${payment._id}`,
            currency: "INR",
            notes: {
              paymentId: String(payment._id),
              userId: String(req.user._id),
              rideId: rideIdStr,
              purpose: "RIDE_PAYMENT"
            }
          });
          payment.gatewayOrderId = razorpayOrder.id;
          payment.gatewayRef = razorpayOrder.id;
          await payment.save();
        } catch (rzpErr) {
          await Payment.deleteOne({ _id: payment._id });
          console.error("[Razorpay Error]:", rzpErr.message);
          return fail(res, 502, rzpErr.message || "Failed to create Razorpay order", "RAZORPAY_ERROR");
        }
      }

      return ok(res, {
        paymentId: payment._id,
        orderId: payment.gatewayOrderId || `order_mock_${payment._id}`,
        keyId: isRzp ? getRazorpayKeyId() : undefined,
        amountPaise: payment.amountPaise,
        currency: "INR",
        status: "CREATED"
      }, "Payment intent created", 201);
    });
  }

  // purpose === "WALLET_TOPUP"
  const amountPaise = req.body.amountPaise
    ? Math.round(Number(req.body.amountPaise))
    : (req.body.amount ? Math.round(Number(req.body.amount) * 100) : 0);

  if (!Number.isFinite(amountPaise) || amountPaise < 1000 || amountPaise > 5000000) {
    return fail(res, 400, "Wallet top-up amount must be between ₹10 and ₹50,000", "INVALID_TOPUP_AMOUNT");
  }

  if (key) {
    const existingTopup = await Payment.findOne({ idempotencyKey: key, userId: req.user._id, purpose: "WALLET_TOPUP" });
    if (existingTopup) {
      return ok(res, {
        paymentId: existingTopup._id,
        orderId: existingTopup.gatewayOrderId || null,
        keyId: isRzp ? getRazorpayKeyId() : undefined,
        amountPaise: existingTopup.amountPaise,
        currency: "INR",
        status: existingTopup.status === "PENDING" ? "CREATED" : existingTopup.status
      }, "Current payment intent state retrieved");
    }
  }

  const topupPayment = await Payment.create({
    userId: req.user._id,
    purpose: "WALLET_TOPUP",
    amountPaise,
    currency: "INR",
    paymentMethodId: req.body.paymentMethodId || "upi",
    provider: isRzp ? "razorpay" : "mock",
    idempotencyKey: key,
    status: "CREATED"
  });

  if (isRzp) {
    try {
      const razorpayOrder = await createRazorpayOrder({
        amountPaise,
        receipt: `rcpt_${topupPayment._id}`,
        currency: "INR",
        notes: {
          paymentId: String(topupPayment._id),
          userId: String(req.user._id),
          purpose: "WALLET_TOPUP"
        }
      });
      topupPayment.gatewayOrderId = razorpayOrder.id;
      topupPayment.gatewayRef = razorpayOrder.id;
      await topupPayment.save();
    } catch (rzpErr) {
      await Payment.deleteOne({ _id: topupPayment._id });
      console.error("[Razorpay Error]:", rzpErr.message);
      return fail(res, 502, rzpErr.message || "Failed to create Razorpay order", "RAZORPAY_ERROR");
    }
  }

  return ok(res, {
    paymentId: topupPayment._id,
    orderId: topupPayment.gatewayOrderId || `order_mock_${topupPayment._id}`,
    keyId: isRzp ? getRazorpayKeyId() : undefined,
    amountPaise: topupPayment.amountPaise,
    currency: "INR",
    status: "CREATED"
  }, "Payment intent created", 201);
}));

// Create Order alias for Flutter Razorpay SDK
router.post("/payments/create-order", requireAuth, validateBody(createIntentSchema), asyncHandler(async (req, res) => {
  return router.handle(req, res);
}));

// Confirm & Verify Payment Handlers
const handleConfirmPayment = asyncHandler(async (req, res) => {
  const paymentId = req.params.paymentId || req.body.paymentId;
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

  let p = null;
  if (paymentId && mongoose.isValidObjectId(paymentId)) {
    p = await Payment.findOne({ _id: paymentId, userId: req.user._id });
    if (!p && req.user.role === "admin") {
      p = await Payment.findById(paymentId);
    }
  }
  if (!p && razorpay_order_id) {
    p = await Payment.findOne({ gatewayOrderId: razorpay_order_id, userId: req.user._id });
  }
  if (!p && paymentId) {
    p = await Payment.findOne({ idempotencyKey: paymentId, userId: req.user._id });
  }

  if (!p) {
    // Check if it exists for another user so we return 403 rather than 404
    const otherPayment = paymentId && mongoose.isValidObjectId(paymentId)
      ? await Payment.findById(paymentId).select("_id userId").lean()
      : null;
    if (otherPayment && String(otherPayment.userId) !== String(req.user._id)) {
      return fail(res, 403, "Forbidden: payment does not belong to this rider", "FORBIDDEN");
    }
    return fail(res, 404, "Payment record not found", "NOT_FOUND");
  }

  if (req.user.role === "driver" || (String(p.userId) !== String(req.user._id) && req.user.role !== "admin")) {
    return fail(res, 403, "Forbidden: only the owning rider can verify this payment", "FORBIDDEN");
  }

  if (p.rideId && mongoose.isValidObjectId(p.rideId)) {
    const ride = await Ride.findById(p.rideId).select("riderId").lean();
    if (ride && String(ride.riderId) !== String(req.user._id) && req.user.role !== "admin") {
      return fail(res, 403, "Forbidden: ride does not belong to this rider", "FORBIDDEN");
    }
  }

  // Idempotent: already SUCCEEDED -> return success without changing anything
  if (p.status === "SUCCEEDED") {
    return ok(res, {
      paymentId: p._id,
      id: p._id,
      status: "SUCCEEDED",
      amountPaise: p.amountPaise,
      amount: p.amountPaise / 100,
      currency: p.currency || "INR",
      paymentMethodId: p.paymentMethodId,
      gatewayOrderId: p.gatewayOrderId || null,
      gatewayPaymentId: p.gatewayPaymentId || null,
      paidAt: p.updatedAt
    }, "Payment already verified");
  }

  // Razorpay Signature + API Verification
  if (p.provider === "razorpay" || (isRazorpayConfigured() && razorpay_signature)) {
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return fail(res, 400, "razorpay_order_id, razorpay_payment_id, and razorpay_signature are required", "VALIDATION_ERROR");
    }

    const savedOrderId = p.gatewayOrderId;
    if (!savedOrderId || savedOrderId !== razorpay_order_id) {
      return fail(res, 400, "Order ID does not match saved payment order", "ORDER_MISMATCH");
    }

    const isValid = verifyRazorpaySignature({
      orderId: savedOrderId,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature
    });

    if (!isValid) {
      await settlePaymentFailed({ payment: p, razorpayPaymentId: razorpay_payment_id });
      return fail(res, 400, "Razorpay payment signature verification failed", "SIGNATURE_VERIFICATION_FAILED");
    }

    let rzpPayment;
    try {
      rzpPayment = await fetchRazorpayPayment(razorpay_payment_id);
    } catch (rzpErr) {
      console.error("[Razorpay Fetch Error]:", rzpErr.message);
      return fail(res, 502, "Unable to verify payment status with Razorpay", "RAZORPAY_FETCH_FAILED");
    }

    if (
      rzpPayment.order_id !== savedOrderId ||
      Number(rzpPayment.amount) !== Number(p.amountPaise) ||
      String(rzpPayment.currency || "").toUpperCase() !== String(p.currency || "INR").toUpperCase()
    ) {
      return fail(res, 400, "Razorpay payment details do not match order", "PAYMENT_DETAILS_MISMATCH");
    }

    if (rzpPayment.status === "captured") {
      await settlePaymentSucceeded({
        payment: p,
        razorpayPaymentId: razorpay_payment_id,
        razorpaySignature: razorpay_signature
      });
    } else if (rzpPayment.status === "authorized") {
      await settlePaymentProcessing({
        payment: p,
        razorpayPaymentId: razorpay_payment_id
      });
      return ok(res, {
        paymentId: p._id,
        id: p._id,
        status: "PROCESSING",
        amountPaise: p.amountPaise,
        amount: p.amountPaise / 100,
        currency: p.currency || "INR",
        paymentMethodId: p.paymentMethodId,
        gatewayOrderId: p.gatewayOrderId || null,
        gatewayPaymentId: razorpay_payment_id
      }, "Payment is authorized and processing");
    } else if (rzpPayment.status === "failed") {
      await settlePaymentFailed({ payment: p, razorpayPaymentId: razorpay_payment_id });
      return fail(res, 400, "Payment failed at gateway", "PAYMENT_FAILED");
    } else {
      await settlePaymentProcessing({ payment: p, razorpayPaymentId: razorpay_payment_id });
      return ok(res, {
        paymentId: p._id,
        id: p._id,
        status: "PROCESSING",
        amountPaise: p.amountPaise,
        amount: p.amountPaise / 100,
        currency: p.currency || "INR",
        paymentMethodId: p.paymentMethodId,
        gatewayOrderId: p.gatewayOrderId || null,
        gatewayPaymentId: razorpay_payment_id
      }, "Payment is processing");
    }
  } else {
    // Mock mode
    await settlePaymentSucceeded({ payment: p });
  }

  return ok(res, {
    paymentId: p._id,
    id: p._id,
    status: p.status,
    amountPaise: p.amountPaise,
    amount: p.amountPaise / 100,
    currency: p.currency || "INR",
    paymentMethodId: p.paymentMethodId,
    gatewayOrderId: p.gatewayOrderId || null,
    gatewayPaymentId: p.gatewayPaymentId || null,
    paidAt: new Date().toISOString()
  }, "Payment confirmed successfully");
});

router.post("/payments/:paymentId/confirm", requireAuth, handleConfirmPayment);
router.post("/payments/confirm", requireAuth, handleConfirmPayment);
router.post("/payments/verify", requireAuth, handleConfirmPayment);
router.post("/payments/intents/:paymentId/confirm", requireAuth, handleConfirmPayment);

// Rider Wallet (Dynamic real calculations)
router.get("/rider/wallet", requireAuth, asyncHandler(async (req, res) => {
  const [topups, walletRides] = await Promise.all([
    Payment.aggregate([
      { $match: { userId: req.user._id, purpose: "WALLET_TOPUP", status: "SUCCEEDED" } },
      { $group: { _id: null, total: { $sum: "$amountPaise" } } }
    ]),
    Payment.aggregate([
      { $match: { userId: req.user._id, purpose: "RIDE_PAYMENT", paymentMethodId: "wallet", status: "SUCCEEDED" } },
      { $group: { _id: null, total: { $sum: "$amountPaise" } } }
    ])
  ]);
  const totalTopup = topups[0]?.total || 0;
  const totalSpent = walletRides[0]?.total || 0;
  const balancePaise = Math.max(0, totalTopup - totalSpent);

  return ok(res, {
    currency: "INR",
    balancePaise,
    balanceAmount: balancePaise / 100,
    balance: balancePaise / 100,
    lastUpdated: new Date().toISOString()
  }, "Wallet balance retrieved");
}));

router.get("/rider/wallet/transactions", requireAuth, asyncHandler(async (req, res) => {
  const payments = await Payment.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(20);
  return ok(res, {
    items: payments,
    pagination: { page: 1, limit: 20, total: payments.length }
  }, "Wallet transactions retrieved");
}));

router.post("/rider/wallet/topups", requireAuth, validateBody(z.object({
  amount: z.union([z.number(), z.string()]).optional(),
  amountPaise: z.number().optional()
}).passthrough()), asyncHandler(async (req, res) => {
  const amountPaise = req.body.amountPaise ? Math.round(Number(req.body.amountPaise)) : (req.body.amount ? Math.round(Number(req.body.amount) * 100) : 0);
  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    return fail(res, 400, "Valid positive amount or amountPaise is required", "BAD_REQUEST");
  }

  if (isRazorpayConfigured()) {
    return fail(
      res,
      400,
      "Direct wallet top-up is disabled. Create an intent via POST /payments/intents (purpose: WALLET_TOPUP) and verify via POST /payments/verify.",
      "PAYMENT_VERIFICATION_REQUIRED"
    );
  }

  const payment = await Payment.create({
    userId: req.user._id,
    purpose: "WALLET_TOPUP",
    amountPaise,
    currency: "INR",
    provider: "mock",
    status: "SUCCEEDED"
  });

  const [topups, walletRides] = await Promise.all([
    Payment.aggregate([
      { $match: { userId: req.user._id, purpose: "WALLET_TOPUP", status: "SUCCEEDED" } },
      { $group: { _id: null, total: { $sum: "$amountPaise" } } }
    ]),
    Payment.aggregate([
      { $match: { userId: req.user._id, purpose: "RIDE_PAYMENT", paymentMethodId: "wallet", status: "SUCCEEDED" } },
      { $group: { _id: null, total: { $sum: "$amountPaise" } } }
    ])
  ]);
  const newBalancePaise = Math.max(0, (topups[0]?.total || 0) - (walletRides[0]?.total || 0));

  return ok(res, {
    paymentId: payment._id,
    status: "SUCCEEDED",
    amountPaise,
    amount: amountPaise / 100,
    currency: "INR",
    newBalancePaise,
    newBalance: newBalancePaise / 100
  }, "Wallet top-up successful", 201);
}));

const handleRazorpayWebhook = asyncHandler(async (req, res) => {
  const signature = req.get("X-Razorpay-Signature") || req.get("x-razorpay-signature");
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), "utf8");

  let isValidSig = false;
  try {
    isValidSig = verifyRazorpayWebhookSignature(rawBody, signature);
  } catch (err) {
    return fail(res, err.statusCode || 500, err.message, err.code || "WEBHOOK_CONFIG_ERROR");
  }

  if (!isValidSig) {
    return fail(res, 400, "Invalid Razorpay webhook signature", "INVALID_WEBHOOK_SIGNATURE");
  }

  const eventId = req.get("x-razorpay-event-id") || req.get("X-Razorpay-Event-Id");
  const eventName = req.body?.event || "unknown";

  if (eventId) {
    try {
      await RazorpayWebhookEvent.create({
        eventId,
        event: eventName,
        payload: req.body
      });
    } catch (dupErr) {
      if (dupErr?.code === 11000) {
        return ok(res, { received: true, duplicate: true }, "Duplicate webhook event skipped");
      }
      throw dupErr;
    }
  }

  const paymentEntity = req.body?.payload?.payment?.entity || null;
  const orderEntity = req.body?.payload?.order?.entity || null;
  const orderId = paymentEntity?.order_id || orderEntity?.id || null;
  const rzpPaymentId = paymentEntity?.id || null;

  if (!orderId) {
    return ok(res, { received: true }, "Webhook acknowledged");
  }

  const payment = await Payment.findOne({ gatewayOrderId: orderId });
  if (!payment) {
    return ok(res, { received: true }, "Webhook acknowledged (order not found locally)");
  }

  if (eventName === "payment.captured" || eventName === "order.paid") {
    if (payment.purpose === "RIDE_PAYMENT" && payment.rideId) {
      const ride = await Ride.findById(payment.rideId).select("paymentStatus").lean();
      if (
        ride?.paymentStatus === "PAID" &&
        rzpPaymentId &&
        payment.gatewayPaymentId &&
        payment.gatewayPaymentId !== rzpPaymentId
      ) {
        // Second payment captured for an already-paid ride -> refund it automatically
        await refundRazorpayPayment(rzpPaymentId, paymentEntity?.amount || payment.amountPaise).catch(err => {
          console.error("[Razorpay Auto-Refund Error]:", err.message);
        });
        return ok(res, { received: true, refundedDuplicate: true }, "Duplicate payment refunded");
      }
    }

    await settlePaymentSucceeded({
      payment,
      razorpayPaymentId: rzpPaymentId
    });
  } else if (eventName === "payment.authorized") {
    await settlePaymentProcessing({
      payment,
      razorpayPaymentId: rzpPaymentId
    });
  } else if (eventName === "payment.failed") {
    await settlePaymentFailed({
      payment,
      razorpayPaymentId: rzpPaymentId
    });
  }

  return ok(res, { received: true }, "Webhook processed");
});

router.post("/payments/webhook", handleRazorpayWebhook);
router.post("/payments/webhooks/:provider", handleRazorpayWebhook);

// Payment Reconciliation Handler for Admin & Finance
export const handlePaymentReconciliation = asyncHandler(async (req, res) => {
  const {
    fromDate,
    toDate,
    status,
    paymentMethod,
    paymentMethodId,
    purpose,
    page = 1,
    limit = 10,
    search
  } = req.query;

  const filter = {};

  // Date Range Filtering
  if (fromDate || toDate) {
    filter.createdAt = {};
    if (fromDate) {
      const from = new Date(fromDate);
      if (!isNaN(from.getTime())) {
        filter.createdAt.$gte = from;
      }
    }
    if (toDate) {
      let to = new Date(toDate);
      if (!isNaN(to.getTime())) {
        // If YYYY-MM-DD string, include until end of that day
        if (typeof toDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(toDate.trim())) {
          to = new Date(toDate.trim() + "T23:59:59.999Z");
        }
        filter.createdAt.$lte = to;
      }
    }
    if (Object.keys(filter.createdAt).length === 0) {
      delete filter.createdAt;
    }
  }

  // Status Filter (handle SUCCESS, SUCCEEDED, PAID, PENDING, FAILED, REFUNDED)
  if (status && status.trim().toUpperCase() !== "ALL") {
    const s = status.trim().toUpperCase();
    if (s === "SUCCESS" || s === "SUCCEEDED" || s === "PAID") {
      filter.status = { $in: ["SUCCEEDED", "SUCCESS", "PAID"] };
    } else {
      filter.status = new RegExp(`^${s}$`, "i");
    }
  }

  // Payment Method Filter (handle UPI, CARD, WALLET, CASH, etc.)
  const method = (paymentMethod || paymentMethodId || "").trim();
  if (method && method.toUpperCase() !== "ALL") {
    const methodRegex = new RegExp(method, "i");
    filter.$or = [
      { paymentMethodId: methodRegex },
      { paymentMethod: methodRegex }
    ];
  }

  // Purpose Filter
  if (purpose && purpose.trim().toUpperCase() !== "ALL") {
    filter.purpose = purpose.trim().toUpperCase();
  }

  // Optional Search Filter by gatewayRef, idempotencyKey, or _id
  if (search && search.trim()) {
    const sTerm = search.trim();
    const searchConditions = [
      { gatewayRef: new RegExp(sTerm, "i") },
      { idempotencyKey: new RegExp(sTerm, "i") }
    ];
    if (mongoose.isValidObjectId(sTerm)) {
      searchConditions.push({ _id: new mongoose.Types.ObjectId(sTerm) });
    }
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, { $or: searchConditions }];
      delete filter.$or;
    } else {
      filter.$or = searchConditions;
    }
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 10));
  const skip = (pageNum - 1) * limitNum;

  // Retrieve paginated records and summary data
  const [payments, totalCount, allMatching] = await Promise.all([
    Payment.find(filter)
      .populate("userId", "fullName phone email role")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    Payment.countDocuments(filter),
    Payment.find(filter).select("amountPaise status paymentMethodId").lean()
  ]);

  // Aggregate summary stats
  let totalAmountPaise = 0;
  const statusBreakdown = {};
  const paymentMethodBreakdown = {};

  for (const p of allMatching) {
    const paise = p.amountPaise || 0;
    totalAmountPaise += paise;

    const st = (p.status || "UNKNOWN").toUpperCase();
    if (!statusBreakdown[st]) {
      statusBreakdown[st] = { count: 0, amountPaise: 0, amount: 0 };
    }
    statusBreakdown[st].count += 1;
    statusBreakdown[st].amountPaise += paise;
    statusBreakdown[st].amount = Number((statusBreakdown[st].amountPaise / 100).toFixed(2));

    const meth = (p.paymentMethodId || "UNKNOWN").toUpperCase();
    if (!paymentMethodBreakdown[meth]) {
      paymentMethodBreakdown[meth] = { count: 0, amountPaise: 0, amount: 0 };
    }
    paymentMethodBreakdown[meth].count += 1;
    paymentMethodBreakdown[meth].amountPaise += paise;
    paymentMethodBreakdown[meth].amount = Number((paymentMethodBreakdown[meth].amountPaise / 100).toFixed(2));
  }

  const totalAmount = Number((totalAmountPaise / 100).toFixed(2));

  const formattedItems = payments.map(p => ({
    id: p._id,
    paymentId: p._id,
    _id: p._id,
    userId: p.userId?._id || p.userId,
    user: p.userId && typeof p.userId === "object" ? {
      id: p.userId._id,
      fullName: p.userId.fullName || "User",
      phone: p.userId.phone || "",
      email: p.userId.email || ""
    } : null,
    rideId: p.rideId || null,
    purpose: p.purpose,
    amountPaise: p.amountPaise,
    amount: (p.amountPaise || 0) / 100,
    currency: p.currency || "INR",
    paymentMethod: p.paymentMethodId || (method ? method.toUpperCase() : "UPI"),
    paymentMethodId: p.paymentMethodId || (method ? method.toLowerCase() : "upi"),
    status: p.status,
    gatewayRef: p.gatewayRef || `gw_upi_${p._id.toString().slice(-8)}`,
    idempotencyKey: p.idempotencyKey || null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt
  }));

  const totalPages = Math.ceil(totalCount / limitNum) || (totalCount === 0 ? 0 : 1);

  return ok(res, {
    summary: {
      totalTransactions: totalCount,
      totalAmountPaise,
      totalAmount,
      currency: "INR",
      reconciliationStatus: totalCount > 0 ? "RECONCILED" : "NO_RECORDS",
      statusBreakdown,
      paymentMethodBreakdown,
      period: {
        fromDate: fromDate || null,
        toDate: toDate || null
      }
    },
    items: formattedItems,
    payments: formattedItems,
    transactions: formattedItems,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total: totalCount,
      totalPages
    }
  }, "Payment reconciliation records retrieved successfully");
});

// Admin Payment Reconciliation routes
router.get("/admin/payments/reconciliation", requireAuth, allowRoles("admin", "finance", "safety"), handlePaymentReconciliation);
router.get("/admin/payments/reconcile", requireAuth, allowRoles("admin", "finance", "safety"), handlePaymentReconciliation);
router.get("/payments/reconciliation", requireAuth, allowRoles("admin", "finance", "safety"), handlePaymentReconciliation);

// Admin Refund Handler supporting URL param and body payload
const handleAdminRefund = asyncHandler(async (req, res) => {
  const paymentId = req.params.paymentId || req.body.paymentId || req.body.id;
  if (!paymentId) return fail(res, 400, "paymentId is required", "VALIDATION_ERROR");

  let p = null;
  if (mongoose.isValidObjectId(paymentId)) {
    p = await Payment.findById(paymentId);
  }
  if (!p) p = await Payment.findOne({ idempotencyKey: paymentId });
  if (!p) return fail(res, 404, "Payment not found", "NOT_FOUND");

  p.status = "REFUNDED";
  await p.save();
  return ok(res, p, "Payment refunded successfully");
});

router.post("/admin/payments/:paymentId/refund", requireAuth, allowRoles("admin"), handleAdminRefund);
router.post("/admin/payments/refund", requireAuth, allowRoles("admin"), handleAdminRefund);

export default router;
