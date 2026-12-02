import crypto from 'node:crypto';

/**
 * Format timestamp as yyyy-MM-dd HH:mm:ss for Alipay API requirements.
 */
export function formatAlipayTimestamp(date = new Date()) {
  const pad = (n) => n.toString().padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Format date as ISO 8601 with local timezone offset (e.g. 2026-05-15T12:08:36+08:00).
 */
export function formatISO8601WithTimezone(date = new Date()) {
  const pad = (n) => n.toString().padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  const offset = -date.getTimezoneOffset();
  const offsetHours = pad(Math.floor(Math.abs(offset) / 60));
  const offsetMinutes = pad(Math.abs(offset) % 60);
  const offsetSign = offset >= 0 ? '+' : '-';
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${offsetSign}${offsetHours}:${offsetMinutes}`;
}

export function base64UrlEncode(str) {
  return Buffer.from(str, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

export function base64UrlDecode(str) {
  let normalized = String(str || '').trim();
  while (normalized.length % 4) {
    normalized += '=';
  }
  normalized = normalized.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

export function normalizeAmount(value) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) {
    return null;
  }
  return `${BigInt(match[1]).toString()}.${(match[2] || '').padEnd(2, '0')}`;
}

export function amountsEqual(left, right) {
  const leftAmount = normalizeAmount(left);
  const rightAmount = normalizeAmount(right);
  return leftAmount !== null && rightAmount !== null && leftAmount === rightAmount;
}

/**
 * Generate A2M seller_signature locally using raw PKCS#1 Base64 private key.
 * Keys are sorted lexicographically and joined as key=value&... before RSA-SHA256 signing.
 */
export function generateSellerSignature(params, rawPkcs1PrivateKey) {
  const signContent = Object.keys(params)
    .sort()
    .filter((key) => params[key] !== null && params[key] !== undefined && params[key] !== '')
    .map((key) => `${key}=${params[key]}`)
    .join('&');

  const sellerPrivateKey = crypto.createPrivateKey({
    key: Buffer.from(rawPkcs1PrivateKey, 'base64'),
    format: 'der',
    type: 'pkcs1',
  });

  return crypto
    .createSign('RSA-SHA256')
    .update(signContent, 'utf8')
    .sign(sellerPrivateKey, 'base64');
}

export function parsePaymentProofHeader(paymentProofHeader) {
  const decoded = base64UrlDecode(paymentProofHeader);
  const proofJson = JSON.parse(decoded);

  const paymentProofValue =
    typeof proofJson?.protocol?.payment_proof === 'string'
      ? proofJson.protocol.payment_proof.trim()
      : '';
  const tradeNo =
    typeof proofJson?.protocol?.trade_no === 'string'
      ? proofJson.protocol.trade_no.trim()
      : '';
  const clientSession =
    typeof proofJson?.method?.client_session === 'string' &&
    proofJson.method.client_session.trim() !== ''
      ? proofJson.method.client_session.trim()
      : undefined;

  if (!paymentProofValue || !tradeNo) {
    return null;
  }

  return {
    paymentProofValue,
    tradeNo,
    clientSession,
  };
}
