'use strict';
const { numericIds } = require('../../core/params');
const express = require('express');
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./chapa.service');
const contributions = require('../contributions/contributions.service');
const audit = require('../audit/audit.service');
const logger = require('../../core/logger');

const webhookRouter = express.Router();
const chapaRouter = express.Router();
const simRouter = express.Router();

/**
 * POST /api/v1/webhooks/chapa (Section 2.7.5, NFR-SEC-06).
 * The HMAC-SHA256 signature is verified against the raw body before any business
 * logic executes. Invalid signatures return 401 and are logged to the audit log.
 * A correctly signed event is then confirmed with Chapa's verify endpoint before
 * the contribution is recorded, as Chapa recommends: a leaked webhook secret or a
 * replayed request alone can never mark an unpaid checkout as paid.
 */
webhookRouter.post('/chapa', wrap(async (req, res) => {
  const raw = req.rawBody ? req.rawBody.toString('utf8') : '';
  const body = req.body || {};
  const txRef = body.tx_ref || body.trx_ref || (body.data && body.data.tx_ref) || null;
  logger.info('chapa webhook received', { txRef, event: body.event || body.type || null });
  await service.log({ direction: 'INBOUND', operation: 'WEBHOOK', reference: txRef, outcome: 'received' });

  if (!service.verifyWebhookSignature(raw, req.headers, req.body)) {
    await audit.record({ actorType: 'CHAPA', ip: req.ip }, 'CHAPA_WEBHOOK_SIGNATURE_INVALID', 'pending_payments', null, { txRef }, 'FAILED');
    await service.log({ direction: 'INBOUND', operation: 'WEBHOOK', reference: txRef, httpStatus: 401, outcome: 'rejected', errorCode: 'INVALID_SIGNATURE' });
    return res.status(401).json({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature.' } });
  }
  const event = body.event || '';
  const success = event === 'charge.success' || String(body.status || '').toLowerCase() === 'success';
  if (!txRef || !success) {
    await service.log({ direction: 'INBOUND', operation: 'WEBHOOK', reference: txRef, httpStatus: 200, outcome: 'ignored' });
    return res.json({ received: true, processed: false });
  }
  let verified;
  try {
    verified = await service.verifyTransaction(txRef);
  } catch (e) {
    // Gateway unavailable: answer 503 so Chapa redelivers the webhook later.
    await service.log({ direction: 'INBOUND', operation: 'WEBHOOK', reference: txRef, httpStatus: 503, outcome: 'verify_unavailable', errorCode: e.chapaCode });
    return res.status(503).json({ error: { code: 'CHAPA_VERIFY_UNAVAILABLE', message: 'Payment verification is temporarily unavailable.' } });
  }
  if (!verified.paid) {
    await audit.record({ actorType: 'CHAPA', ip: req.ip }, 'CHAPA_WEBHOOK_NOT_VERIFIED', 'pending_payments', null, { txRef, chapaStatus: verified.status }, 'FAILED');
    await service.log({ direction: 'INBOUND', operation: 'WEBHOOK', reference: txRef, httpStatus: 200, outcome: 'not_verified' });
    return res.json({ received: true, outcome: 'NOT_VERIFIED' });
  }
  const amount = body.amount !== undefined && body.amount !== null ? body.amount : verified.amount;
  const result = await contributions.confirmChapaPayment(txRef, { amount, reference: body.reference, verifiedAmount: verified.amount });
  await service.log({ direction: 'INBOUND', operation: 'WEBHOOK', reference: txRef, httpStatus: 200, outcome: result.outcome.toLowerCase() });
  res.json({ received: true, outcome: result.outcome });
}));

/**
 * GET /api/v1/webhooks/chapa: Chapa's callback_url hit after checkout (?trx_ref=&ref_id=&status=).
 * The query string is never trusted: the payment is confirmed only through Chapa's verify endpoint.
 */
webhookRouter.get('/chapa', wrap(async (req, res) => {
  const txRef = String(req.query.trx_ref || req.query.tx_ref || '').slice(0, 100);
  if (!/^EKB-[A-Z0-9-]+$/.test(txRef)) return res.status(400).json({ error: { code: 'BAD_REFERENCE', message: 'Unknown transaction reference.' } });
  await service.log({ direction: 'INBOUND', operation: 'CALLBACK', reference: txRef, outcome: 'received' });
  const r = await contributions.checkPayment(txRef, null);
  res.json({ received: true, status: r.status });
}));

chapaRouter.get('/banks', authenticate, wrap(async (_req, res) => res.json(await service.listBanks())));
chapaRouter.get('/mode', authenticate, (_req, res) => res.json({ mode: service.isSim() ? 'sandbox-sim' : 'live' }));
chapaRouter.post('/verify-account', authenticate, requireRole('ADMIN', 'RECORD_OFFICER'), validate(z.object({
  bankCode: z.string().trim().min(1, 'Select a bank or wallet.').max(30),
  accountNumber: z.string().trim().regex(/^\d{8,16}$/, 'Enter digits only (8 to 16).'),
  accountName: z.string().trim().min(3, 'Enter the account holder name.').max(60),
})), wrap(async (req, res) => {
  const r = await service.verifyAccount(req.body);
  await audit.record(audit.actorFromReq(req), 'CHAPA_ACCOUNT_VERIFICATION', 'members', null, { bank: r.bankName, verified: r.verified }, r.verified ? 'SUCCESS' : 'FAILED');
  res.json({ verified: r.verified, reason: r.reason, bankName: r.bankName });
}));

// Local Chapa sandbox simulator (CHAPA_MODE=sandbox-sim only). Mimics the hosted checkout page.
simRouter.get('/checkout/:txRef', wrap(async (req, res) => res.json(await service.simCheckoutInfo(req.params.txRef))));
simRouter.post('/checkout/:txRef/pay', validate(z.object({ method: z.enum(['telebirr', 'cbebirr', 'bank', 'card']) })), wrap(async (req, res) => res.json(await service.simPay(req.params.txRef, req.body.method))));

numericIds(webhookRouter);
numericIds(chapaRouter);
numericIds(simRouter);

module.exports = { webhookRouter, chapaRouter, simRouter };
