// routes/order.js
const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Cart = require('../models/Cart');
const Pharmacy = require('../models/Pharmacy');
const Transaction = require('../models/Transaction');
const Wallet = require('../models/Wallet');
const PharmacyWallet = require('../models/PharmacyWallet');
const PharmacyWalletTransaction = require('../models/PharmacyWalletTransaction');
const auth = require('../middleware/auth');
const mongoose = require('mongoose');
const { normalizeOrderStatus, notifyPatientOrderStatus } = require('../services/orderStatusNotifications');

const ORDER_CANCELLATION_REASONS = new Set([
  'I purchased wrong item',
  'There was a mistake',
  'This is a scam',
  'Too far away',
  'Too long',
]);

const getIO = () => {
  try {
    return require('../index').io;
  } catch {
    return null;
  }
};

// ✅ Create order from cart
router.post("/", auth, async (req, res) => {
  try {
    const { paymentMethod, pharmacy: requestedPharmacyId, paymentTransactionId } = req.body;

    // Populate medicine + its pharmacy reference
    const cart = await Cart.findOne({ user: req.userId })
      .populate('items.medicine');

    if (!cart || cart.items.length === 0)
      return res.status(400).json({ message: "Cart is empty" });

    const cartPharmacyNames = [...new Set(cart.items.map((item) => String(item.medicine?.pharmacy || '').trim()).filter(Boolean))];
    let pharmacy = null;
    if (requestedPharmacyId && mongoose.isValidObjectId(requestedPharmacyId)) {
      pharmacy = await Pharmacy.findById(requestedPharmacyId);
    } else if (cartPharmacyNames.length === 1) {
      const candidate = cartPharmacyNames[0];
      pharmacy = mongoose.isValidObjectId(candidate)
        ? await Pharmacy.findById(candidate)
        : await Pharmacy.findOne({ name: { $regex: `^${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
    }
    if (!pharmacy) return res.status(400).json({ message: 'A valid pharmacy is required for this order' });

    const belongsToPharmacy = cartPharmacyNames.length === 1 && cart.items.every((item) => {
      const owner = String(item.medicine?.pharmacy || '').trim();
      return owner.toLowerCase() === pharmacy.name.trim().toLowerCase() || owner === String(pharmacy._id);
    });
    if (!belongsToPharmacy) {
      return res.status(400).json({ message: 'All medicines in the cart must belong to the selected pharmacy' });
    }

    let paymentTransaction = null;
    if (paymentTransactionId) {
      paymentTransaction = await Transaction.findOne({
        _id: paymentTransactionId,
        user: req.userId,
        status: 'completed',
        'metadata.pharmacyId': String(pharmacy._id),
      });
      if (!paymentTransaction) {
        return res.status(400).json({ message: 'The payment could not be verified for this pharmacy' });
      }
      if (paymentTransaction.metadata?.orderId || await Order.exists({ paymentTransaction: paymentTransaction._id })) {
        return res.status(409).json({ message: 'This payment has already been attached to an order' });
      }
    }
    console.log("items", cart.items)
    const order = new Order({
      user: req.userId,
      items: cart.items.map((i) => ({
        medicine: i.medicine._id,
        quantity: i.quantity,
        name : i.medicine.name,
        price: i.price,
      })),
      totalPrice: paymentTransaction?.amount ?? cart.totalPrice,
      pharmacy: pharmacy._id,
      paymentMethod,
      paymentStatus: paymentTransaction ? 'paid' : 'pending',
      paymentTransaction: paymentTransaction?._id || null,
    });

   
    await order.save();
    await Cart.findOneAndDelete({ user: req.userId });

    res.json({ message: "Order created successfully", order });
  } catch (err) {
    console.error(err);
    res
      .status(500)
      .json({ message: "Failed to create order", error: err.message });
  }
});


// ✅ Get all orders for a user
router.get('/', auth, async (req, res) => {
  try {
    const orders = await Order.find({ user: req.userId })
      .populate('items.medicine')
      .sort({ createdAt: -1 });
    res.json(orders);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch orders', error: err.message });
  }
});

// recieve orders for pharmacies 

router.get("/order", async(req, res)=>{


    const orders = await Order.find()

    res.json(orders)


})

// ✅ Get single order
router.get('/:id', auth, async (req, res) => {
  try {
    const order = await Order.findOne({ _id: req.params.id, user: req.userId })
      .populate('items.medicine');
    if (!order) return res.status(404).json({ message: 'Order not found' });
    res.json(order);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch order', error: err.message });
  }
});

router.put('/:id/cancel', auth, async (req, res) => {
  const reason = String(req.body?.reason || '').trim();
  if (!ORDER_CANCELLATION_REASONS.has(reason)) {
    return res.status(400).json({ message: 'Select a valid reason for cancelling this order' });
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const order = await Order.findOne({ _id: req.params.id, user: req.userId }).session(session);
    if (!order) {
      const error = new Error('Order not found');
      error.statusCode = 404;
      throw error;
    }

    if (order.status === 'Cancelled') {
      await session.commitTransaction();
      session.endSession();
      return res.json({ message: 'Order is already cancelled', order });
    }

    if (order.status !== 'Pending') {
      const error = new Error('Only pending orders can be cancelled');
      error.statusCode = 409;
      throw error;
    }

    let refundTransaction = null;
    if (order.paymentStatus === 'paid') {
      const payment = order.paymentTransaction
        ? await Transaction.findOne({
            _id: order.paymentTransaction,
            user: req.userId,
            status: 'completed',
            type: 'drugs',
          }).session(session)
        : null;

      if (!payment || Number(payment.amount) <= 0) {
        const error = new Error('The original payment could not be verified for a refund');
        error.statusCode = 409;
        throw error;
      }

      const existingRefund = await Transaction.findOne({ refundOf: payment._id }).session(session);
      if (existingRefund) {
        const error = new Error('A refund has already been issued for this order');
        error.statusCode = 409;
        throw error;
      }

      const refundAmount = Number(payment.amount);
      const customerWallet = await Wallet.findOne({ _id: payment.wallet, user: req.userId }).session(session);
      if (!customerWallet) {
        const error = new Error('The customer wallet for this order could not be found');
        error.statusCode = 409;
        throw error;
      }

      let providerWallet = null;
      let pharmacyWallet = null;
      let providerRefundAmount = 0;
      let pharmacySale = null;

      if (order.pharmacy) {
        pharmacySale = await PharmacyWalletTransaction.findOne({
          sourceTransaction: payment._id,
          type: 'sale',
        }).session(session);
        pharmacyWallet = await PharmacyWallet.findOne({ pharmacy: order.pharmacy }).session(session);
        if (!pharmacySale || !pharmacyWallet) {
          const error = new Error('The pharmacy payment ledger could not be verified; contact support to cancel this order');
          error.statusCode = 409;
          throw error;
        }
        providerRefundAmount = Number(pharmacySale.amount);
        if (Number(pharmacyWallet.balance || 0) < providerRefundAmount) {
          const error = new Error('The pharmacy has already settled these funds. Contact support to complete the cancellation');
          error.statusCode = 409;
          throw error;
        }
      } else if (order.fulfillmentSource === 'qureo_catalog' || order.merchantProvider || payment.provider) {
        const providerId = payment.provider || payment.metadata?.merchantProviderId || order.merchantProvider;
        providerRefundAmount = Number(payment.metadata?.pharmacySubtotal || payment.amount);
        providerWallet = providerId
          ? await Wallet.findOne({ user: providerId }).session(session)
          : null;
        if (!providerWallet || Number(providerWallet.balance || 0) < providerRefundAmount) {
          const error = new Error('The provider has already settled these funds. Contact support to complete the cancellation');
          error.statusCode = 409;
          throw error;
        }
      } else {
        const error = new Error('This order cannot be refunded automatically. Contact support to cancel it');
        error.statusCode = 409;
        throw error;
      }

      const walletSource = String(payment.metadata?.walletSource || '');
      if (walletSource.startsWith('dependent:') && payment.dependentId) {
        const dependentAllocation = (customerWallet.dependentSupportAllocations || []).find(
          (allocation) => String(allocation.dependentId) === String(payment.dependentId) && allocation.active
        );
        if (!dependentAllocation) {
          const error = new Error('The dependent wallet allocation could not be restored; contact support');
          error.statusCode = 409;
          throw error;
        }
        dependentAllocation.availableAmount = Number(dependentAllocation.availableAmount || 0) + refundAmount;
        customerWallet.reservedFunds.familySupport = Number(customerWallet.reservedFunds?.familySupport || 0) + refundAmount;
      }

      const previousBalance = Number(customerWallet.balance || 0);
      customerWallet.balance = previousBalance + refundAmount;
      customerWallet.totalDeposits = Number(customerWallet.totalDeposits || 0) + refundAmount;
      customerWallet.lastTransaction = new Date();

      if (pharmacyWallet) {
        pharmacyWallet.balance = Number(pharmacyWallet.balance || 0) - providerRefundAmount;
        pharmacyWallet.lastTransaction = new Date();
      }
      if (providerWallet) {
        providerWallet.balance = Number(providerWallet.balance || 0) - providerRefundAmount;
        providerWallet.totalWithdrawals = Number(providerWallet.totalWithdrawals || 0) + providerRefundAmount;
        providerWallet.lastTransaction = new Date();
      }

      await Promise.all([
        customerWallet.save({ session }),
        pharmacyWallet?.save({ session }),
        providerWallet?.save({ session }),
      ]);

      [refundTransaction] = await Transaction.create([{
        wallet: customerWallet._id,
        user: req.userId,
        type: 'refund',
        amount: refundAmount,
        previousBalance,
        newBalance: customerWallet.balance,
        status: 'completed',
        paymentMethod: 'wallet',
        description: `Refund for cancelled pharmacy order ${order._id}`,
        reference: `ORDER-REFUND-${order._id}`,
        refundOf: payment._id,
        metadata: { orderId: String(order._id), reason, providerRefundAmount },
        completedAt: new Date(),
      }], { session });

      if (pharmacyWallet) {
        await PharmacyWalletTransaction.create([{
          pharmacy: order.pharmacy,
          wallet: pharmacyWallet._id,
          sourceTransaction: refundTransaction._id,
          type: 'refund',
          amount: providerRefundAmount,
          previousBalance: pharmacyWallet.balance + providerRefundAmount,
          newBalance: pharmacyWallet.balance,
          currency: pharmacyWallet.currency,
          paymentMethod: 'Qureo-Wallet',
          description: `Refund for cancelled pharmacy order ${order._id}`,
          customer: req.userId,
        }], { session });
      }
    }

    const previousStatus = order.status;
    order.status = 'Cancelled';
    order.cancellationReason = reason;
    order.cancelledAt = new Date();
    if (refundTransaction) order.paymentStatus = 'refunded';
    await order.save({ session });

    await session.commitTransaction();
    session.endSession();

    if (previousStatus !== order.status) {
      await notifyPatientOrderStatus(order);
    }
    return res.json({ message: 'Order cancelled successfully', order });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    return res.status(error.statusCode || 500).json({
      message: error.message || 'Failed to cancel order',
    });
  }
});

// ✅ Admin: Update order status
router.patch('/:id/status', async (req, res) => {
  try {
    const status = normalizeOrderStatus(req.body?.status);
    if (!status) return res.status(400).json({ message: 'Unsupported order status' });
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    const previousStatus = order.status;
    order.status = status;
    await order.save();

    // Emit real-time delivery update to the patient
    try {
      const io = getIO();
      if (io && order.user) {
        io.to(String(order.user)).emit('orderDeliveryUpdate', {
          orderId: String(order._id),
          status: order.status,
          userId: String(order.user),
        });
      }
    } catch (emitErr) {
      console.error('Failed to emit orderDeliveryUpdate:', emitErr.message);
    }

    if (previousStatus !== order.status) {
      await notifyPatientOrderStatus(order);
    }

    res.json(order);
  } catch (err) {
    res.status(500).json({ message: 'Failed to update order status', error: err.message });
  }
});

// ✅ Admin: Delete order
router.delete('/:id', async (req, res) => {
  try {
    const deleted = await Order.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Order not found' });
    res.json({ message: 'Order deleted successfully' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete order', error: err.message });
  }
});

module.exports = router;
