import crypto from 'node:crypto';
import express from 'express';
import { renderPayPage, renderReturnPage } from './webpayPages.js';

const SESSION_COOKIE_NAME = 'webpay_sid';

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

function getOrCreateSessionToken(req, res, isHttps) {
  const cookies = parseCookies(req.headers.cookie);
  const existing = cookies[SESSION_COOKIE_NAME];
  if (existing && /^[a-f0-9]{32,96}$/i.test(existing)) {
    return existing;
  }
  const headerDeviceId = req.headers['x-device-id'];
  if (typeof headerDeviceId === 'string' && /^[a-zA-Z0-9_-]{16,96}$/.test(headerDeviceId.trim())) {
    return `dev_${headerDeviceId.trim()}`;
  }
  const token = crypto.randomBytes(24).toString('hex');
  const cookieAttrs = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=604800',
  ];
  if (isHttps) {
    cookieAttrs.push('Secure');
  }
  res.setHeader('Set-Cookie', cookieAttrs.join('; '));
  return token;
}

export function createWebpayRouter({ config, webpayService, webpayRepository }) {
  const router = express.Router();
  const isHttps = config.webpay.publicBaseUrl.startsWith('https://');
  const notifyUrlEncodedParser = express.urlencoded({ extended: false });
  const confirmSecret = crypto.randomBytes(32);

  function issueConfirmToken(outTradeNo) {
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const payload = `${outTradeNo}:${expiresAt}`;
    const sig = crypto.createHmac('sha256', confirmSecret).update(payload).digest('hex');
    return `${expiresAt}.${sig}`;
  }

  function verifyConfirmToken(outTradeNo, token) {
    if (!outTradeNo || typeof token !== 'string') return false;
    const [expStr, sig] = token.split('.');
    const expiresAt = Number(expStr);
    if (!Number.isFinite(expiresAt) || expiresAt < Date.now() || !sig) return false;
    const expected = crypto
      .createHmac('sha256', confirmSecret)
      .update(`${outTradeNo}:${expiresAt}`)
      .digest('hex');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // Alipay async notification endpoint: strictly application/x-www-form-urlencoded.
  router.post(config.webpay.notifyPath, notifyUrlEncodedParser, async (req, res) => {
    const params = req.body && typeof req.body === 'object' ? { ...req.body } : {};
    const outcome = await webpayService.handleAsyncNotify(params);
    return res.status(200).type('text/plain').send(outcome === 'success' ? 'success' : 'fail');
  });

  // Payment center page (GET /pay)
  router.get(config.webpay.payPath, (req, res) => {
    getOrCreateSessionToken(req, res, isHttps);
    const html = renderPayPage({
      mode: config.alipay.mode,
      catalog: webpayService.catalog,
      frontendUrl: config.webpay.frontendUrl,
    });
    return res.status(200).type('text/html; charset=utf-8').send(html);
  });

  // Sync return result page (GET /pay/return)
  router.get(config.webpay.returnPath, async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const verification = await webpayService.verifySyncReturn(req.query, sessionToken);
    const confirmToken =
      verification.mode === 'CONFIRMING' && verification.signatureVerified
        ? issueConfirmToken(verification.outTradeNo)
        : '';
    const html = renderReturnPage({
      mode: config.alipay.mode,
      verification,
      confirmToken,
      frontendUrl: config.webpay.frontendUrl,
    });
    return res.status(200).type('text/html; charset=utf-8').send(html);
  });

  // Catalog metadata (no secrets)
  router.get('/api/webpay/catalog', async (req, res) => {
    const mobileWap =
      req.query?.probe === '1' && typeof webpayService.resolveMobileWapSupport === 'function'
        ? await webpayService.resolveMobileWapSupport({
            forceRefresh: req.query?.refresh === '1',
          })
        : typeof webpayService.getWapSupportStatus === 'function'
          ? webpayService.getWapSupportStatus()
          : { supported: null, reason: 'UNAVAILABLE', mode: 'auto' };
    return res.status(200).json({
      mode: config.alipay.mode,
      payPath: config.webpay.payPath,
      returnPath: config.webpay.returnPath,
      returnUrl: config.webpay.returnUrl,
      notifyConfigured: Boolean(config.webpay.notifyUrl),
      mobileWap,
      catalog: webpayService.catalog,
    });
  });

  // Verify a previously issued signed single-device pass token
  router.post('/api/webpay/pass/verify', async (req, res) => {
    const token = req.body?.token;
    const result = await webpayService.verifyDevicePass(token);
    return res.status(200).json(result);
  });

  // Recover or confirm a single-device pass via merchant out_trade_no / Alipay trade_no
  router.post('/api/webpay/pass/recover', async (req, res) => {
    const result = await webpayService.recoverDevicePass({
      outTradeNo: req.body?.out_trade_no || req.body?.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
    });
    return res.status(result.status).json(result);
  });

  // List current session's orders
  router.get('/api/webpay/orders', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const orders = await webpayRepository.listOrdersBySession(sessionToken);
    return res.status(200).json({ orders });
  });

  // Create WebPay order & return Alipay POST form HTML
  router.post('/api/webpay/orders', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const packageId = req.body?.packageId || 'device-pass';
    const clientType = req.body?.clientType || 'auto';
    const quitUrl = req.body?.quitUrl || '';
    const userAgent = req.headers['user-agent'] || '';
    try {
      const result = await webpayService.createPagePayOrder({
        packageId,
        sessionToken,
        clientType,
        userAgent,
        quitUrl,
      });
      if (!result.ok) {
        return res.status(result.status).json({
          code: result.code,
          message: result.message,
        });
      }
      return res.status(200).json({
        order: result.order,
        paymentHtml: result.paymentHtml,
        paymentMethod: result.paymentMethod,
        paymentChannel: result.paymentChannel,
        wapSupport: result.wapSupport,
        returnUrl: result.returnUrl,
      });
    } catch (error) {
      console.error('Failed to create WebPay order:', error.message);
      return res.status(500).json({
        code: 'WEBPAY_CREATE_FAILED',
        message: '创建支付宝网页支付订单失败',
      });
    }
  });

  // Query trade status (alipay.trade.query)
  router.post('/api/webpay/orders/:outTradeNo/query', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const outTradeNo = req.params.outTradeNo;
    const validReturnToken = verifyConfirmToken(outTradeNo, req.body?.confirmToken);
    const result = await webpayService.queryTrade({
      outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      sessionToken,
      skipOwnershipCheck: validReturnToken,
    });
    return res.status(result.status).json(result);
  });

  router.post('/api/webpay/query', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const result = await webpayService.queryTrade({
      outTradeNo: req.body?.out_trade_no || req.body?.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      sessionToken,
    });
    return res.status(result.status).json(result);
  });

  // Close unpaid trade (alipay.trade.close)
  router.post('/api/webpay/orders/:outTradeNo/close', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const result = await webpayService.closeTrade({
      outTradeNo: req.params.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      sessionToken,
    });
    return res.status(result.status).json(result);
  });

  router.post('/api/webpay/close', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const result = await webpayService.closeTrade({
      outTradeNo: req.body?.out_trade_no || req.body?.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      sessionToken,
    });
    return res.status(result.status).json(result);
  });

  // Initiate or retry refund (alipay.trade.refund)
  router.post('/api/webpay/orders/:outTradeNo/refund', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const result = await webpayService.refundTrade({
      outTradeNo: req.params.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      refundAmount: req.body?.refund_amount ?? req.body?.refundAmount,
      refundReason: req.body?.refund_reason ?? req.body?.refundReason,
      outRequestNo: req.body?.out_request_no ?? req.body?.outRequestNo,
      sessionToken,
    });
    return res.status(result.status).json(result);
  });

  router.post('/api/webpay/refund', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const result = await webpayService.refundTrade({
      outTradeNo: req.body?.out_trade_no || req.body?.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      refundAmount: req.body?.refund_amount ?? req.body?.refundAmount,
      refundReason: req.body?.refund_reason ?? req.body?.refundReason,
      outRequestNo: req.body?.out_request_no ?? req.body?.outRequestNo,
      sessionToken,
    });
    return res.status(result.status).json(result);
  });

  // Refund query (alipay.trade.fastpay.refund.query)
  router.post('/api/webpay/orders/:outTradeNo/refund-query', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const result = await webpayService.queryRefund({
      outTradeNo: req.params.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      outRequestNo: req.body?.out_request_no ?? req.body?.outRequestNo,
      sessionToken,
    });
    return res.status(result.status).json(result);
  });

  router.post('/api/webpay/refund-query', async (req, res) => {
    const sessionToken = getOrCreateSessionToken(req, res, isHttps);
    const result = await webpayService.queryRefund({
      outTradeNo: req.body?.out_trade_no || req.body?.outTradeNo,
      tradeNo: req.body?.trade_no || req.body?.tradeNo,
      outRequestNo: req.body?.out_request_no ?? req.body?.outRequestNo,
      sessionToken,
    });
    return res.status(result.status).json(result);
  });

  return router;
}
