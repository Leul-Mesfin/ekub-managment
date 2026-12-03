'use strict';
/**
 * Chapa Service (Table 3.6): the single place that talks to the Chapa
 * payment gateway. Handles payment initialization (POST /transaction/initialize),
 * transaction verification (polling fallback), inbound webhook HMAC-SHA256
 * verification, Transfer API disbursements (POST /transfers) with retry and
 * exponential backoff, idempotency keys, payout account verification, and
 * Chapa transaction logging.
 *
 * Modes:
 *   live         -> calls CHAPA_BASE_URL (api.chapa.co) with the keys in the environment.
 *   sandbox-sim  -> local stand-in for sandbox testing without external access.
 *                   Uses the same signed-webhook path as live mode.
 *
 * Secrets are read only from the environment and never logged or sent to the browser.
 */
const crypto = require('crypto');
const config = require('../../config/env');
const logger = require('../../core/logger');
const repo = require('./chapa.repository');
const { ChapaError, ValidationError } = require('../../core/errors');
const { santimToEtbString } = require('../../core/money');

const SIM_BANKS = [
  { id: 'telebirr', name: 'telebirr', type: 'WALLET' },
  { id: 'cbebirr', name: 'CBE Birr', type: 'WALLET' },
  { id: 'cbe', name: 'Commercial Bank of Ethiopia', type: 'BANK' },
  { id: 'awash', name: 'Awash Bank', type: 'BANK' },
  { id: 'boa', name: 'Bank of Abyssinia', type: 'BANK' },
  { id: 'dashen', name: 'Dashen Bank', type: 'BANK' },
];

const cfg = () => config().chapa;
const isSim = () => cfg().mode !== 'live';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Outbound HTTP restricted to the Chapa host (OWASP A10 allow-list). */
async function chapaFetch(path, { method = 'GET', body, key } = {}) {
  const url = new URL(cfg().baseUrl + path);
  if (url.host !== new URL(cfg().baseUrl).host) throw new ChapaError('Blocked outbound request.');
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${key || cfg().secretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new ChapaError('The Chapa gateway could not be reached.', 'NETWORK_ERROR');
  }
  let data = null;
  try { data = await res.json(); } catch (_) { /* non-JSON */ }
  return { status: res.status, data };
}

// ---------- Payout account details ----------
function encodeAccount({ bankCode, accountNumber, accountName }) {
  const s = `${bankCode}|${accountNumber}|${accountName}`;
  return s.slice(0, 100);
}

function decodeAccount(details) {
  if (!details) return null;
  const [bankCode, accountNumber, ...rest] = String(details).split('|');
  return { bankCode, accountNumber, accountName: rest.join('|') };
}

async function listBanks() {
  if (isSim()) return SIM_BANKS;
  const { status, data } = await chapaFetch('/banks');
  if (status !== 200 || !data || !Array.isArray(data.data)) throw new ChapaError('Could not load the bank list from Chapa.', `HTTP_${status}`);
  return data.data
    .filter((b) => (!b.currency || b.currency === 'ETB') && b.is_active !== 0 && b.active !== false)
    .map((b) => ({ id: String(b.id), name: b.name, type: b.is_mobilemoney ? 'WALLET' : 'BANK', acctLength: b.acct_length || null }));
}

/**
 * Verify a payout account at onboarding (FR-2.5, Section 3.5.5.4).
 * Live mode confirms the bank code against Chapa's bank list and validates the
 * account number format. Sandbox-sim rejects numbers beginning with 0000 so
 * the failure path (UC-02 A4) can be demonstrated.
 */
async function verifyAccount({ bankCode, accountNumber, accountName }) {
  const banks = await listBanks();
  const bank = banks.find((b) => b.id === String(bankCode));
  let verified = true;
  let reason = null;
  if (!bank) { verified = false; reason = 'Unknown bank or wallet provider.'; }
  else if (bank.type === 'WALLET' && !/^(09|07)\d{8}$/.test(accountNumber)) { verified = false; reason = 'Mobile wallet numbers must be 10 digits starting with 09 or 07.'; }
  else if (bank.type === 'BANK' && !/^\d{8,16}$/.test(accountNumber)) { verified = false; reason = 'Bank account numbers must be 8 to 16 digits.'; }
  else if (bank.acctLength && bank.type === 'BANK' && accountNumber.length !== Number(bank.acctLength)) { verified = false; reason = `${bank.name} account numbers must be ${bank.acctLength} digits.`; }
  else if (!accountName || accountName.trim().length < 3) { verified = false; reason = 'Enter the account holder name.'; }
  else if (isSim() && accountNumber.startsWith('0000')) { verified = false; reason = 'Chapa account lookup returned: account not found.'; }
  await repo.log({ direction: 'OUTBOUND', operation: 'ACCOUNT_VERIFY', reference: null, outcome: verified ? 'verified' : 'rejected', errorCode: verified ? null : 'ACCOUNT_INVALID' });
  return { verified, reason, bankName: bank ? bank.name : null, details: verified ? encodeAccount({ bankCode, accountNumber, accountName: accountName.trim() }) : null };
}

// ---------- Payment initialization ----------
function newTxRef() {
  return `EKB-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

/** Chapa accepts only 09xxxxxxxx / 07xxxxxxxx phone numbers. */
function chapaPhone(phone) {
  const d = String(phone || '').replace(/[^\d+]/g, '');
  if (/^\+251[79]\d{8}$/.test(d)) return '0' + d.slice(4);
  if (/^251[79]\d{8}$/.test(d)) return '0' + d.slice(3);
  return /^0[79]\d{8}$/.test(d) ? d : undefined;
}

/** Chapa rejects customization text with characters other than letters, numbers, - _ . and spaces. */
function chapaText(s, max) {
  return String(s || '').replace(/[^A-Za-z0-9\-_. ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

async function initializePayment({ txRef, amountSantim, email, fullName, phone, title }) {
  const returnUrl = `${config().publicBaseUrl}/member/payment-status.html?tx_ref=${encodeURIComponent(txRef)}`;
  if (isSim()) {
    await repo.log({ direction: 'OUTBOUND', operation: 'INITIALIZE', reference: txRef, httpStatus: 200, outcome: 'success', amount: amountSantim });
    return { checkoutUrl: `${config().publicBaseUrl}/chapa-sandbox/checkout.html?tx_ref=${encodeURIComponent(txRef)}`, returnUrl };
  }
  const [first, ...rest] = String(fullName).trim().split(/\s+/);
  const body = {
    amount: santimToEtbString(amountSantim).replace(/,/g, ''),
    currency: 'ETB',
    email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined,
    first_name: chapaText(first, 50) || 'Member',
    last_name: chapaText(rest.join(' '), 50) || chapaText(first, 50) || 'Member',
    phone_number: chapaPhone(phone),
    tx_ref: txRef,
    callback_url: `${config().publicBaseUrl}/api/v1/webhooks/chapa`,
    return_url: returnUrl,
    // Chapa limits customization.title to 16 characters.
    customization: { title: 'Ekub Payment', description: chapaText(title, 50) || 'Ekub contribution' },
  };
  const { status, data } = await chapaFetch('/transaction/initialize', { method: 'POST', body });
  const ok = status === 200 && data && data.status === 'success' && data.data && data.data.checkout_url;
  await repo.log({ direction: 'OUTBOUND', operation: 'INITIALIZE', reference: txRef, httpStatus: status, outcome: ok ? 'success' : 'failed', errorCode: ok ? null : String(data && data.message ? JSON.stringify(data.message).slice(0, 100) : status), amount: amountSantim });
  if (!ok) throw new ChapaError('Chapa could not start the payment. Please try again.', `INIT_${status}`);
  return { checkoutUrl: data.data.checkout_url, returnUrl };
}

/** Polling fallback (Table 1.1): ask Chapa whether a tx_ref was charged. */
async function verifyTransaction(txRef) {
  if (isSim()) {
    const charged = await repo.findSimCharge(txRef);
    return { paid: Boolean(charged), status: charged ? 'success' : 'pending', amount: charged && charged.amount != null ? santimToEtbString(charged.amount).replace(/,/g, '') : null };
  }
  const { status, data } = await chapaFetch(`/transaction/verify/${encodeURIComponent(txRef)}`);
  if (status >= 500 || status === 429) throw new ChapaError('Chapa transaction verification is unavailable.', `VERIFY_${status}`);
  const paid = status === 200 && data && data.data && data.data.status === 'success';
  await repo.log({ direction: 'OUTBOUND', operation: 'VERIFY', reference: txRef, httpStatus: status, outcome: paid ? 'success' : 'pending' });
  return { paid, status: data && data.data ? data.data.status : 'unknown', amount: paid && data.data.amount != null ? String(data.data.amount) : null };
}

// ---------- Webhook signature ----------
function hmac(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * NFR-SEC-06: verify every incoming webhook before any business logic.
 * Only x-chapa-signature (HMAC-SHA256 of the raw body) is accepted. Chapa's legacy
 * Chapa-Signature header is HMAC(secret, secret): it is identical for every request,
 * so one observed value would let anyone forge a webhook for any body. It is ignored.
 */
function verifyWebhookSignature(rawBody, headers, parsedBody) {
  const secret = cfg().webhookSecret;
  const xSig = headers['x-chapa-signature'];
  if (!xSig || !rawBody) return false;
  if (safeEqual(xSig, hmac(secret, rawBody))) return true;
  // Chapa's documented example signs JSON.stringify(payload), which can differ from the raw bytes
  // in whitespace. Both are HMACs of the full event body, so accepting either is equally strict.
  return Boolean(parsedBody && safeEqual(xSig, hmac(secret, JSON.stringify(parsedBody))));
}

// ---------- Transfer API ----------
/**
 * Disburse a payout via the Chapa Transfer API (FR-7.3). Retries with
 * exponential backoff up to 3 times (NFR-REL-04). Client errors (4xx) are not
 * retried. The idempotency key is sent as the transfer reference so a retried
 * request can never disburse twice (Section 3.5.5.4).
 */
async function transfer({ account, amountSantim, idempotencyKey, narration }, { retries = 3, baseDelayMs = 1000 } = {}) {
  const acct = decodeAccount(account);
  if (!acct || !acct.accountNumber) throw new ValidationError('The payout account details are missing.');
  if (!idempotencyKey) throw new ValidationError('A transfer reference (idempotency key) is required.');
  let lastErr;
  let made = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(baseDelayMs * 2 ** (attempt - 1));
    made = attempt + 1;
    try {
      const ref = await transferOnce(acct, amountSantim, idempotencyKey, narration, made);
      return { transferRef: ref, attempts: made };
    } catch (e) {
      lastErr = e;
      logger.warn('chapa transfer attempt failed', { reference: idempotencyKey, attempt: made, chapaCode: e.chapaCode });
      if (e.retryable === false) break;
    }
  }
  lastErr.attempts = made; // number of calls actually made, not the retry ceiling
  throw lastErr;
}

async function transferOnce(acct, amountSantim, reference, narration, attempt) {
  if (isSim()) {
    await sleep(150);
    if (acct.accountNumber.endsWith('9999')) {
      await repo.log({ direction: 'OUTBOUND', operation: 'TRANSFER', reference, httpStatus: 400, outcome: 'failed', errorCode: 'INVALID_ACCOUNT', amount: amountSantim });
      const e = new ChapaError('Chapa rejected the transfer: invalid destination account.', 'INVALID_ACCOUNT');
      e.retryable = false;
      throw e;
    }
    const ref = `TRF-${reference}`;
    await repo.log({ direction: 'OUTBOUND', operation: 'TRANSFER', reference: ref, httpStatus: 200, outcome: 'success', amount: amountSantim });
    return ref;
  }
  const body = {
    account_name: acct.accountName,
    account_number: acct.accountNumber,
    amount: santimToEtbString(amountSantim).replace(/,/g, ''),
    currency: 'ETB',
    reference,
    bank_code: /^\d+$/.test(acct.bankCode) ? Number(acct.bankCode) : acct.bankCode,
  };
  let status; let data;
  try {
    ({ status, data } = await chapaFetch('/transfers', { method: 'POST', body, key: cfg().transferKey }));
  } catch (e) {
    await repo.log({ direction: 'OUTBOUND', operation: 'TRANSFER', reference, outcome: 'failed', errorCode: e.chapaCode, amount: amountSantim });
    throw e;
  }
  const ok = (status === 200 || status === 201) && data && data.status === 'success';
  const code = ok ? null : (data && data.message ? String(typeof data.message === 'string' ? data.message : JSON.stringify(data.message)).slice(0, 100) : `HTTP_${status}`);
  await repo.log({ direction: 'OUTBOUND', operation: 'TRANSFER', reference, httpStatus: status, outcome: ok ? 'success' : 'failed', errorCode: code, amount: amountSantim });
  if (!ok) {
    const e = new ChapaError(`Chapa transfer failed: ${code}`, code);
    e.retryable = status >= 500 || status === 429;
    throw e;
  }
  return typeof data.data === 'string' ? data.data : (data.data && (data.data.reference || data.data.transfer_ref)) || reference;
}

// ---------- Sandbox simulator ----------
async function simCheckoutInfo(txRef) {
  if (!isSim()) throw new ValidationError('The sandbox simulator is disabled.');
  const p = await repo.pendingForCheckout(txRef);
  if (!p) throw new ValidationError('Unknown transaction reference.');
  return {
    txRef: p.chapa_tx_ref, amount: p.amount, status: p.status, payer: p.full_name,
    description: `${p.group_name} - Round ${p.round_number}`,
    returnUrl: `${config().publicBaseUrl}/member/payment-status.html?tx_ref=${encodeURIComponent(txRef)}`,
  };
}

/** Completes a simulated charge and delivers a signed charge.success webhook to our own endpoint. */
async function simPay(txRef, method) {
  const info = await simCheckoutInfo(txRef);
  if (info.status !== 'PENDING') throw new ValidationError('This checkout is no longer payable.');
  await repo.log({ direction: 'INBOUND', operation: 'SIM_CHARGE', reference: txRef, httpStatus: 200, outcome: 'success', amount: info.amount });
  const payload = JSON.stringify({
    event: 'charge.success', type: 'API', status: 'success', tx_ref: txRef, reference: `CHAPA-SIM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    amount: santimToEtbString(info.amount).replace(/,/g, ''), currency: 'ETB', payment_method: method, created_at: new Date().toISOString(),
  });
  const res = await fetch(`http://127.0.0.1:${config().port}/api/v1/webhooks/chapa`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-chapa-signature': hmac(cfg().webhookSecret, payload) },
    body: payload,
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  return { returnUrl: info.returnUrl, webhookDelivered: Boolean(res && res.ok) };
}

module.exports = {
  isSim, listBanks, verifyAccount, encodeAccount, decodeAccount, newTxRef, initializePayment, verifyTransaction,
  verifyWebhookSignature, transfer, simCheckoutInfo, simPay, log: repo.log, hmac,
};
