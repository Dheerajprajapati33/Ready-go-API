import DriverWallet from "../models/DriverWallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import Payment from "../models/Payment.js";
import Ride from "../models/Ride.js";
import { emitPaymentStatus } from "./socketService.js";
import { sendPushNotification } from "./notificationService.js";
import { fetchRazorpayOrderPayments } from "./razorpayService.js";

export function normalizePaymentMethod(paymentMethodId) {
  const val = String(paymentMethodId || "cash").trim().toUpperCase();
  if (val === "UPI" || val.startsWith("UPI")) return "UPI";
  if (val === "CARD" || val.startsWith("CARD")) return "CARD";
  if (val === "WALLET" || val.startsWith("WALLET")) return "WALLET";
  if (val === "CASH" || val.startsWith("CASH")) return "CASH";
  return "CASH";
}

export function getRideFarePaise(ride) {
  if (!ride) return 0;
  return Number(ride.fareBreakdown?.totalPaise ?? ride.farePaise ?? 0);
}

/**
 * Credit driver wallet once for an online-paid ride (atomic guard prevents double credit).
 */
export async function creditDriverForPaidRide(ride) {
  if (!ride || !ride._id || !ride.driverId) return false;
  const method = normalizePaymentMethod(ride.paymentMethod || ride.paymentMethodId);
  if (method === "CASH") return false;

  const claimedRide = await Ride.findOneAndUpdate(
    { _id: ride._id, driverId: { $ne: null }, driverCredited: { $ne: true } },
    { $set: { driverCredited: true } },
    { new: true }
  );
  if (!claimedRide) return false;

  const amountPaise = getRideFarePaise(claimedRide);
  if (amountPaise <= 0) return false;

  const existingTxn = await WalletTransaction.findOne({
    driverId: claimedRide.driverId,
    category: "TRIP_PAYOUT",
    referenceId: String(claimedRide._id)
  }).lean();
  if (existingTxn) return false;

  const wallet = await DriverWallet.findOneAndUpdate(
    { driverId: claimedRide.driverId },
    {
      $inc: { availableBalancePaise: amountPaise },
      $set: {
        lastCredited: {
          amountPaise,
          type: "TRIP_PAYOUT",
          createdAt: new Date()
        }
      },
      $setOnInsert: { currency: "INR" }
    },
    { upsert: true, new: true }
  );

  await WalletTransaction.create({
    driverId: claimedRide.driverId,
    type: "CREDIT",
    category: "TRIP_PAYOUT",
    description: `Trip payout for ride ${String(claimedRide._id).slice(-6)}`,
    referenceId: String(claimedRide._id),
    amountPaise,
    balanceAfterPaise: wallet.availableBalancePaise,
    currency: "INR"
  });

  return true;
}

/**
 * Mark a payment SUCCEEDED and (for RIDE_PAYMENT) mark the ride PAID + credit driver once.
 */
export async function settlePaymentSucceeded({
  payment,
  razorpayPaymentId = null,
  razorpaySignature = null
}) {
  if (!payment) return null;

  const wasAlreadySucceeded = payment.status === "SUCCEEDED";
  if (!wasAlreadySucceeded) {
    payment.status = "SUCCEEDED";
    if (razorpayPaymentId) {
      payment.gatewayPaymentId = razorpayPaymentId;
      payment.gatewayRef = razorpayPaymentId;
    }
    if (razorpaySignature) {
      payment.gatewaySignature = razorpaySignature;
    }
    payment.activeRideOrderKey = undefined;
    await payment.save();
  }

  if (payment.purpose === "RIDE_PAYMENT" && payment.rideId) {
    const ride = await Ride.findById(payment.rideId);
    if (ride) {
      if (ride.paymentStatus !== "PAID") {
        ride.paymentStatus = "PAID";
        await ride.save();
      }
      await creditDriverForPaidRide(ride);

      if (!wasAlreadySucceeded) {
        emitPaymentStatus(
          payment._id,
          "PAID",
          payment.amountPaise,
          ride._id,
          ride.riderId,
          ride.driverId
        );
      }
    }
  } else if (!wasAlreadySucceeded) {
    emitPaymentStatus(payment._id, "PAID", payment.amountPaise, null, payment.userId, null);
  }

  return payment;
}

export async function settlePaymentProcessing({ payment, razorpayPaymentId = null }) {
  if (!payment) return null;
  if (payment.status === "SUCCEEDED") return payment;

  if (payment.status !== "PROCESSING") {
    payment.status = "PROCESSING";
    if (razorpayPaymentId) {
      payment.gatewayPaymentId = razorpayPaymentId;
      payment.gatewayRef = razorpayPaymentId;
    }
    await payment.save();
  }

  if (payment.purpose === "RIDE_PAYMENT" && payment.rideId) {
    const ride = await Ride.findById(payment.rideId);
    if (ride && ride.paymentStatus !== "PAID") {
      if (ride.paymentStatus !== "PROCESSING") {
        ride.paymentStatus = "PROCESSING";
        await ride.save();
      }
      emitPaymentStatus(
        payment._id,
        "PROCESSING",
        payment.amountPaise,
        ride._id,
        ride.riderId,
        ride.driverId
      );
    }
  }

  return payment;
}

export async function settlePaymentFailed({ payment, razorpayPaymentId = null }) {
  if (!payment) return null;
  if (payment.status === "SUCCEEDED") return payment;

  const ride = payment.purpose === "RIDE_PAYMENT" && payment.rideId
    ? await Ride.findById(payment.rideId)
    : null;

  // PAID is final; a late failure never undoes it.
  if (ride && ride.paymentStatus === "PAID") {
    return payment;
  }

  const changed = payment.status !== "FAILED";
  payment.status = "FAILED";
  if (razorpayPaymentId) {
    payment.gatewayPaymentId = razorpayPaymentId;
    payment.gatewayRef = razorpayPaymentId;
  }
  payment.activeRideOrderKey = undefined;
  await payment.save();

  if (ride) {
    ride.paymentStatus = "FAILED";
    await ride.save();

    if (changed) {
      emitPaymentStatus(
        payment._id,
        "FAILED",
        payment.amountPaise,
        ride._id,
        ride.riderId,
        ride.driverId
      );

      sendPushNotification(ride.riderId, {
        title: "Payment Failed",
        body: "Your ride payment failed. Please tap to retry.",
        appType: "RIDER",
        data: {
          type: "payment_failed",
          rideId: String(ride._id)
        }
      }).catch(err => console.error("[FCM] Payment failed push error:", err.message));
    }
  }

  return payment;
}

/**
 * If a ride is stuck in PROCESSING and no webhook arrived, query Razorpay API and update it.
 */
export async function reconcileProcessingRide(ride) {
  if (!ride || ride.paymentStatus !== "PROCESSING") return ride;

  try {
    const payment = await Payment.findOne({
      rideId: ride._id,
      purpose: "RIDE_PAYMENT",
      gatewayOrderId: { $ne: null }
    }).sort({ createdAt: -1 });

    if (!payment || !payment.gatewayOrderId) return ride;

    const result = await fetchRazorpayOrderPayments(payment.gatewayOrderId);
    const items = result?.items || [];
    await Ride.updateOne({ _id: ride._id }, { $set: { processingCheckedAt: new Date() } }).catch(() => {});

    const captured = items.find(p => p.status === "captured");
    if (captured) {
      await settlePaymentSucceeded({ payment, razorpayPaymentId: captured.id });
      ride.paymentStatus = "PAID";
      return ride;
    }

    const authorized = items.find(p => p.status === "authorized");
    if (authorized) {
      return ride;
    }

    const failed = items.find(p => p.status === "failed");
    if (failed) {
      await settlePaymentFailed({ payment, razorpayPaymentId: failed.id });
      ride.paymentStatus = "FAILED";
    }
  } catch (err) {
    console.error("[Razorpay Reconcile] Error checking PROCESSING ride:", err.message);
  }

  return ride;
}

const PROCESSING_RECHECK_INTERVAL_MS = 60 * 1000; // 1 minute

/**
 * Compute all pending payments for a rider directly from Ride records.
 * Reconciles stale PROCESSING rides (> 1 min since last check) with Razorpay.
 */
export async function getPendingPaymentsForRider(riderId, { reconcileStaleProcessing = true } = {}) {
  const rides = await Ride.find({
    riderId,
    status: "COMPLETED",
    paymentMethod: { $in: ["UPI", "CARD"] },
    paymentStatus: { $in: ["PENDING", "PROCESSING", "FAILED"] }
  }).sort({ createdAt: 1 });

  if (rides.length === 0) {
    return { totalPaise: 0, payments: [], rideIds: [] };
  }

  if (reconcileStaleProcessing) {
    const now = Date.now();
    for (const ride of rides) {
      if (ride.paymentStatus === "PROCESSING") {
        const lastChecked = ride.processingCheckedAt ? new Date(ride.processingCheckedAt).getTime() : 0;
        if (!lastChecked || now - lastChecked > PROCESSING_RECHECK_INTERVAL_MS) {
          await reconcileProcessingRide(ride);
        }
      }
    }
  }

  const stillPending = rides.filter(r =>
    ["PENDING", "PROCESSING", "FAILED"].includes(r.paymentStatus)
  );

  let totalPaise = 0;
  const payments = stillPending.map(r => {
    const farePaise = getRideFarePaise(r);
    totalPaise += farePaise;
    return {
      rideId: String(r._id),
      farePaise,
      paymentMethod: r.paymentMethod,
      paymentStatus: r.paymentStatus,
      completedAt: r.completedAt || null,
      createdAt: r.createdAt
    };
  });

  return {
    totalPaise,
    payments,
    rideIds: payments.map(p => p.rideId)
  };
}
