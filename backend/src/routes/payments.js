import { Router } from 'express';
import { config } from '../config.js';
import { withTransaction, audit } from '../db.js';
import { asyncHandler, HttpError } from '../utils.js';
import { settleOrder, failOrder, verifyWebhookSignature, toPaise } from '../services/paymentService.js';

const r = Router();

/**
 * Razorpay webhook (server-to-server, no user session). The signature over the RAW body is the only authentication.
 * Idempotent: Razorpay retries deliveries and may send both payment.captured and order.paid.
 */
r.post('/webhook/razorpay', asyncHandler(async (req, res) => {
  const secret = config.payments.razorpay.webhookSecret;
  if (config.payments.provider !== 'razorpay' || !secret) throw new HttpError(404, 'Not found');
  if (!verifyWebhookSignature(req.rawBody, req.get('X-Razorpay-Signature'), secret)) {
    await audit(null, 'payment.webhook_bad_signature', 'webhook', null, { ip: req.ip });
    throw new HttpError(400, 'Invalid signature');
  }
  const { event, payload } = req.body || {};
  const pay = payload?.payment?.entity;
  const orderId = pay?.order_id || payload?.order?.entity?.id;
  if (!orderId || !event) return res.json({ ok: true, ignored: true });

  if (event === 'payment.captured' || event === 'order.paid') {
    const paymentId = pay?.id;
    if (!paymentId) return res.json({ ok: true, ignored: true });
    const out = await withTransaction((c) => settleOrder(c, { provider: 'razorpay', providerOrderId: orderId, providerPaymentId: paymentId, amountPaise: Number.isFinite(pay.amount) ? pay.amount : null })).catch((e) => {
      if (e.status === 404) return { outcome: 'unknown_order' };
      throw e;
    });
    await audit(null, 'payment.webhook', 'order', orderId, { event, outcome: out.outcome });
  } else if (event === 'payment.failed') {
    await withTransaction((c) => failOrder(c, { provider: 'razorpay', providerOrderId: orderId, reason: pay?.error_description || 'payment failed' }));
  }
  res.json({ ok: true });
}));

export { toPaise };
export default r;
