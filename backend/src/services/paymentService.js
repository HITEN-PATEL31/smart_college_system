// Online payments. Money is applied to an invoice ONLY after the gateway's HMAC signature has been verified
// server-side (checkout callback or webhook). The browser can never mark an invoice paid by itself.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError, notFound } from '../utils.js';

export const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
export const safeEq = (a, b) => {
  const x = Buffer.from(String(a ?? '')); const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
/** Razorpay checkout: signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret) */
export const verifyCheckoutSignature = ({ orderId, paymentId, signature, secret }) => !!secret && safeEq(hmac(secret, `${orderId}|${paymentId}`), signature);
/** Razorpay webhook: signature = HMAC_SHA256(raw request body, webhook_secret) */
export const verifyWebhookSignature = (rawBody, signature, secret) => !!secret && !!rawBody && safeEq(hmac(secret, rawBody), signature);
export const toPaise = (rupees) => Math.round(rupees * 100);

export const publicConfig = () => ({
  provider: config.payments.provider,
  keyId: config.payments.provider === 'razorpay' ? config.payments.razorpay.keyId : null,
  testMode: config.payments.provider === 'mock' || config.payments.razorpay.keyId.startsWith('rzp_test_'),
  mockAvailable: config.payments.provider === 'mock' && !config.isProd,
});

/** Creates the order at the gateway. Returns { providerOrderId }. */
export async function createGatewayOrder({ amount, receipt, notes = {} }) {
  if (config.payments.provider === 'mock') return { providerOrderId: `mock_${crypto.randomUUID()}` };
  const { keyId, keySecret } = config.payments.razorpay;
  let res;
  try {
    res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` },
      body: JSON.stringify({ amount: toPaise(amount), currency: 'INR', receipt: String(receipt).slice(0, 40), notes }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch { throw new HttpError(502, 'Payment gateway is unreachable, please try again', { code: 'GATEWAY_DOWN' }); }
  if (!res.ok) throw new HttpError(502, 'Payment gateway rejected the request', { code: 'GATEWAY_ERROR' });
  const j = await res.json();
  return { providerOrderId: j.id };
}

/**
 * Applies a verified payment to the invoice — idempotent and race-safe. Call inside a transaction.
 *   → { outcome: 'paid' | 'already_paid' | 'needs_refund' | 'failed', receiptNo?, amount? }
 * 'needs_refund' = the gateway took money but the invoice was settled meanwhile (e.g. at the counter): nothing is
 * applied; the accountant sees it in the refund list.
 */
export async function settleOrder(c, { provider, providerOrderId, providerPaymentId, amountPaise = null }) {
  const { rows } = await c.query('SELECT * FROM payment_orders WHERE provider=$1 AND provider_order_id=$2 FOR UPDATE', [provider, providerOrderId]);
  const order = rows[0];
  if (!order) throw notFound('Unknown payment order');
  if (order.status === 'paid') return { outcome: 'already_paid', orderId: order.id, amount: order.amount, ...(await receiptOf(c, order)) };
  if (order.status === 'needs_refund') return { outcome: 'needs_refund', orderId: order.id, amount: order.amount };
  if (amountPaise !== null && amountPaise !== toPaise(order.amount)) {
    await c.query("UPDATE payment_orders SET status='failed', failure_reason='amount mismatch', provider_payment_id=COALESCE(provider_payment_id,$2) WHERE id=$1", [order.id, providerPaymentId]);
    return { outcome: 'failed', orderId: order.id, reason: 'amount mismatch' };
  }
  const inv = (await c.query('SELECT id, amount, paid_amount FROM fee_invoices WHERE id=$1 FOR UPDATE', [order.invoice_id])).rows[0];
  const outstanding = Math.round((inv.amount - inv.paid_amount) * 100) / 100;
  if (order.amount > outstanding) {
    await c.query("UPDATE payment_orders SET status='needs_refund', failure_reason=$2, provider_payment_id=$3, paid_at=now() WHERE id=$1",
      [order.id, `invoice outstanding ${outstanding} < paid ${order.amount}`, providerPaymentId]);
    return { outcome: 'needs_refund', orderId: order.id, amount: order.amount };
  }
  const pay = (await c.query(
    `INSERT INTO payments (invoice_id, amount, mode, reference, collected_by, verified, verified_at)
     VALUES ($1,$2,'online',$3,$4,true,now()) RETURNING id, receipt_no`, [inv.id, order.amount, `${provider}:${providerPaymentId}`, order.student_id])).rows[0];
  await c.query('UPDATE fee_invoices SET paid_amount = paid_amount + $2 WHERE id=$1', [inv.id, order.amount]);
  await c.query("UPDATE payment_orders SET status='paid', provider_payment_id=$2, payment_id=$3, paid_at=now() WHERE id=$1", [order.id, providerPaymentId, pay.id]);
  return { outcome: 'paid', orderId: order.id, amount: order.amount, receiptNo: pay.receipt_no };
}
async function receiptOf(c, order) {
  if (!order.payment_id) return {};
  const { rows } = await c.query('SELECT receipt_no FROM payments WHERE id=$1', [order.payment_id]);
  return { receiptNo: rows[0]?.receipt_no };
}

export async function failOrder(c, { provider, providerOrderId, reason }) {
  await c.query("UPDATE payment_orders SET status='failed', failure_reason=$3 WHERE provider=$1 AND provider_order_id=$2 AND status='created'", [provider, providerOrderId, reason]);
}
