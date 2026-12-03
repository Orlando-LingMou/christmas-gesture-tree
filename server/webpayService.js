import crypto from 'node:crypto';
import {
  amountsEqual,
  isValidTradeAmount,
  normalizeAmountText,
} from './webpayRepository.js';
import { createAlipaySdkClient } from './a2mService.js';

export const WEBPAY_CATALOG = Object.freeze([
  {
    id: 'device-pass',
    title: '圣诞星愿 · 单设备永久解锁通行证',
    description: '支付一次 ¥0.99，本设备永久解锁 3D 极光粒子圣诞树、自定义照片相框与手势互动，刷新或重开无需重复付费',
    amount: '0.99',
    badge: '一次付费 · 永久使用',
  },
  {
    id: 'sandbox-trial',
    title: '圣诞星愿 · 极光体验礼',
    description: '解锁 3D 粒子圣诞树专属极光配色与祝福卡（适合沙箱快速体验）',
    amount: '0.01',
    badge: '体验推荐',
  },
  {
    id: 'starlight-pass',
    title: '圣诞星愿 · 星河祝福典藏',
    description: '解锁高密度星辰粒子、专属金色相框与高清祝福贺卡导出',
    amount: '9.90',
    badge: '热门',
  },
]);

export function mapTradeStatusToBusinessState(tradeStatus) {
  switch (tradeStatus) {
    case 'TRADE_SUCCESS':
    case 'TRADE_FINISHED':
      return 'PAID';
    case 'WAIT_BUYER_PAY':
      return 'PENDING_PAYMENT';
    case 'TRADE_CLOSED':
      return 'CLOSED';
    default:
      return 'UNKNOWN';
  }
}

export function sanitizeNotifyParams(params) {
  const safe = {};
  if (!params || typeof params !== 'object') return safe;
  for (const [key, value] of Object.entries(params)) {
    if (key === 'sign') continue;
    safe[key] = value;
  }
  return safe;
}

export function isPaidTradeNotification(params) {
  const paidStatus =
    params?.trade_status === 'TRADE_SUCCESS' || params?.trade_status === 'TRADE_FINISHED';
  return Boolean(
    paidStatus &&
      !params?.out_biz_no &&
      !params?.gmt_refund &&
      !params?.refund_fee
  );
}

function classifyNotifyEvent(params) {
  if (params?.out_biz_no || params?.gmt_refund || params?.refund_fee) {
    return 'REFUND';
  }
  if (params?.trade_status === 'TRADE_SUCCESS' || params?.trade_status === 'TRADE_FINISHED') {
    return 'PAYMENT_SUCCESS';
  }
  if (params?.trade_status === 'TRADE_CLOSED') {
    return 'TRADE_CLOSED';
  }
  if (params?.trade_status === 'WAIT_BUYER_PAY') {
    return 'WAIT_BUYER_PAY';
  }
  return 'OTHER';
}

function expectedSellerMatches(config, sellerId, sellerEmail) {
  const expectedSellerId = config?.alipay?.sellerId || '';
  const expectedSellerEmail = config?.alipay?.sellerEmail || '';
  return Boolean(
    (expectedSellerId && sellerId === expectedSellerId) ||
      (expectedSellerEmail && sellerEmail === expectedSellerEmail)
  );
}

function pickField(obj, snakeKey, camelKey) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (obj[snakeKey] !== undefined) return obj[snakeKey];
  if (obj[camelKey] !== undefined) return obj[camelKey];
  return undefined;
}

function buildTradeIdentifierBizContent({ tradeNo, outTradeNo }) {
  // Per common-trade.md: when both trade_no and out_trade_no exist, prioritize trade_no.
  if (tradeNo) {
    return { trade_no: tradeNo };
  }
  if (outTradeNo) {
    return { out_trade_no: outTradeNo };
  }
  return null;
}

function generateOutTradeNo() {
  return `WP_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function generateOutRequestNo() {
  return `REF_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

const MOBILE_PROBE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

export function isMobileUserAgent(userAgent) {
  if (typeof userAgent !== 'string' || !userAgent) return false;
  return /Android|iPhone|iPod|iPad|HarmonyOS|Mobile|Windows Phone|BlackBerry|Opera Mini|IEMobile/i.test(
    userAgent
  );
}

function sanitizeQuitUrl(rawUrl, fallbackUrl) {
  const candidates = [rawUrl, fallbackUrl];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    try {
      const parsed = new URL(candidate.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      // Try next candidate.
    }
  }
  return '';
}

function decodeHtmlAttr(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAlipayPostForm(html) {
  if (typeof html !== 'string') return null;
  const actionMatch = html.match(/action="([^"]+)"/i);
  if (!actionMatch) return null;
  const actionUrl = actionMatch[1].replace(/&amp;/g, '&');
  const fields = new URLSearchParams();
  for (const m of html.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/gi)) {
    fields.append(m[1], decodeHtmlAttr(m[2]));
  }
  return { actionUrl, fields };
}

export function createWebpayService({
  config,
  repository,
  alipaySdk,
  probeWapPay,
  logger = console,
}) {
  const sdk = alipaySdk || createAlipaySdkClient(config);
  const mobileMode = config?.webpay?.mobileMode || 'auto';
  const devicePassSecret =
    config?.webpay?.devicePassSecret ||
    crypto
      .createHmac('sha256', config.alipay.privateKey)
      .update(`christmas-gesture-tree:device-pass:v1:${config.alipay.appId}`)
      .digest('hex');

  let wapProbeCache = null;

  async function defaultProbeWapPay() {
    if (typeof sdk.pageExec !== 'function') {
      return { supported: false, reason: 'SDK_NO_PAGE_EXEC' };
    }
    const probeOptions = {
      returnUrl: config.webpay.returnUrl,
      bizContent: {
        out_trade_no: `WP_CAP_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        total_amount: '0.01',
        subject: '圣诞星愿手机支付检测',
        product_code: 'QUICK_WAP_WAY',
      },
    };
    const quitUrl = sanitizeQuitUrl(config?.webpay?.frontendUrl, '');
    if (quitUrl) {
      probeOptions.bizContent.quit_url = quitUrl;
    }
    let formHtml;
    try {
      formHtml = sdk.pageExec('alipay.trade.wap.pay', 'POST', probeOptions);
    } catch {
      return { supported: false, reason: 'WAP_SIGN_FAILED' };
    }
    const parsed = parseAlipayPostForm(formHtml);
    if (!parsed) {
      return { supported: false, reason: 'WAP_FORM_INVALID' };
    }
    let actionHost = '';
    try {
      actionHost = new URL(parsed.actionUrl).hostname.toLowerCase();
    } catch {
      return { supported: false, reason: 'WAP_ACTION_INVALID' };
    }
    if (!actionHost.endsWith('alipay.com') && !actionHost.endsWith('alipaydev.com')) {
      return { supported: false, reason: 'NON_ALIPAY_GATEWAY' };
    }

    try {
      const resp = await fetch(parsed.actionUrl, {
        method: 'POST',
        headers: {
          'User-Agent': MOBILE_PROBE_UA,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        body: parsed.fields.toString(),
        redirect: 'manual',
        signal: AbortSignal.timeout(5500),
      });
      const location = resp.headers.get('location') || '';
      if (
        (resp.status === 301 || resp.status === 302 || resp.status === 303) &&
        /mobileclientgw|mclient\.alipay|wappaygw/i.test(location) &&
        !/\/error/i.test(location)
      ) {
        const nextUrl = new URL(location, parsed.actionUrl).href;
        const hopResp = await fetch(nextUrl, {
          method: 'GET',
          headers: {
            'User-Agent': MOBILE_PROBE_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(5500),
        });
        const buf = await hopResp.arrayBuffer();
        const utf8 = new TextDecoder('utf-8').decode(buf);
        const text = utf8.includes('支付宝')
          ? utf8
          : new TextDecoder('gb18030').decode(buf);
        const hasAppLaunch =
          text.includes('alipays://') ||
          text.includes('alipay://') ||
          text.includes('打开支付宝');
        const hasPermissionError =
          /ACCESS_FORBIDDEN|insufficient-isv-permissions|INVALID_PRODUCT|产品未签约|未开通|无权使用|无权调用/i.test(
            text
          );
        if (hopResp.status === 200 && hasAppLaunch && !hasPermissionError) {
          return { supported: true, reason: 'WAP_PROBE_VERIFIED' };
        }
        return {
          supported: false,
          reason: hasPermissionError ? 'WAP_NOT_SIGNED' : 'WAP_CASHIER_UNVERIFIED',
        };
      }

      const buf = await resp.arrayBuffer();
      const utf8 = new TextDecoder('utf-8').decode(buf);
      const text = utf8.includes('支付宝') ? utf8 : new TextDecoder('gb18030').decode(buf);
      if (
        /ACCESS_FORBIDDEN|insufficient-isv-permissions|INVALID_PRODUCT|产品未签约|未开通|无权使用|无权调用|签约/i.test(
          text
        )
      ) {
        return { supported: false, reason: 'WAP_NOT_SIGNED' };
      }
      return { supported: false, reason: `WAP_GATEWAY_STATUS_${resp.status}` };
    } catch {
      return { supported: false, reason: 'WAP_PROBE_TIMEOUT' };
    }
  }

  async function resolveMobileWapSupport({ forceRefresh = false } = {}) {
    if (mobileMode === 'page') {
      return { supported: false, reason: 'CONFIG_PAGE_ONLY', mode: mobileMode };
    }
    if (mobileMode === 'wap') {
      return { supported: true, reason: 'CONFIG_FORCED_WAP', mode: mobileMode };
    }
    const now = Date.now();
    if (!forceRefresh && wapProbeCache && wapProbeCache.expiresAt > now) {
      return { ...wapProbeCache.value, cached: true, mode: mobileMode };
    }
    const runner = typeof probeWapPay === 'function' ? probeWapPay : defaultProbeWapPay;
    const outcome = await runner();
    const normalized = {
      supported: Boolean(outcome?.supported),
      reason: String(outcome?.reason || (outcome?.supported ? 'WAP_AVAILABLE' : 'WAP_UNAVAILABLE')),
      checkedAt: new Date(now).toISOString(),
    };
    const ttlMs = normalized.supported ? 30 * 60 * 1000 : 5 * 60 * 1000;
    wapProbeCache = {
      value: normalized,
      expiresAt: now + ttlMs,
    };
    return { ...normalized, cached: false, mode: mobileMode };
  }

  function getWapSupportStatus() {
    if (mobileMode === 'page') {
      return { supported: false, reason: 'CONFIG_PAGE_ONLY', mode: mobileMode };
    }
    if (mobileMode === 'wap') {
      return { supported: true, reason: 'CONFIG_FORCED_WAP', mode: mobileMode };
    }
    if (wapProbeCache && wapProbeCache.expiresAt > Date.now()) {
      return { ...wapProbeCache.value, cached: true, mode: mobileMode };
    }
    return { supported: null, reason: 'NOT_PROBED_YET', mode: mobileMode };
  }

  function issueDevicePass(order) {
    if (!order || order.businessState !== 'PAID') return null;
    const payloadObj = {
      v: 1,
      outTradeNo: order.outTradeNo,
      tradeNo: order.tradeNo || '',
      appId: order.appId || config.alipay.appId,
      amount: order.totalAmount,
      paidAt: order.paidAt || new Date().toISOString(),
    };
    const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', devicePassSecret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  async function verifyDevicePass(token) {
    if (typeof token !== 'string' || !token.includes('.')) {
      return { valid: false, reason: 'INVALID_FORMAT' };
    }
    const parts = token.trim().split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { valid: false, reason: 'INVALID_FORMAT' };
    }
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', devicePassSecret)
      .update(encoded)
      .digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { valid: false, reason: 'INVALID_SIGNATURE' };
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch {
      return { valid: false, reason: 'INVALID_PAYLOAD' };
    }
    if (payload?.v !== 1 || !payload.outTradeNo || payload.appId !== config.alipay.appId) {
      return { valid: false, reason: 'APP_MISMATCH' };
    }
    const localOrder = await repository.findOrderByOutTradeNo(payload.outTradeNo);
    if (localOrder) {
      if (localOrder.businessState !== 'PAID') {
        return { valid: false, reason: 'ORDER_NOT_PAID' };
      }
      if (amountsEqual(localOrder.refundedAmount, localOrder.totalAmount)) {
        return { valid: false, reason: 'ORDER_REFUNDED' };
      }
    }
    return {
      valid: true,
      outTradeNo: payload.outTradeNo,
      tradeNo: payload.tradeNo || '',
      amount: payload.amount,
      paidAt: payload.paidAt,
    };
  }

  function verifyNotifySignature(params) {
    if (typeof sdk.checkNotifySignV2 !== 'function') {
      throw new Error('AlipaySdk instance does not expose checkNotifySignV2');
    }
    return Boolean(sdk.checkNotifySignV2(params));
  }

  function findCatalogItem(packageId) {
    return WEBPAY_CATALOG.find((item) => item.id === packageId) || null;
  }

  async function resolveLocalOrder({ outTradeNo, tradeNo }) {
    if (tradeNo) {
      const byTrade = await repository.findOrderByTradeNo(tradeNo);
      if (byTrade) return byTrade;
    }
    if (outTradeNo) {
      return repository.findOrderByOutTradeNo(outTradeNo);
    }
    return null;
  }

  function assertOrderOwnership(order, sessionToken, skipOwnershipCheck) {
    if (skipOwnershipCheck) return true;
    return Boolean(order && sessionToken && order.sessionToken === sessionToken);
  }

  async function createPagePayOrder({
    packageId = 'device-pass',
    sessionToken,
    clientType = 'auto',
    userAgent = '',
    quitUrl = '',
  }) {
    if (!sessionToken) {
      return { ok: false, status: 400, code: 'MISSING_SESSION', message: '缺少会话标识' };
    }
    const item = findCatalogItem(packageId);
    if (!item) {
      return { ok: false, status: 400, code: 'INVALID_PACKAGE', message: '所选商品套餐不存在' };
    }
    const totalAmount = normalizeAmountText(item.amount);
    if (!totalAmount || !isValidTradeAmount(totalAmount)) {
      return { ok: false, status: 400, code: 'INVALID_AMOUNT', message: '订单金额无效' };
    }

    const outTradeNo = generateOutTradeNo();
    const order = await repository.createOrder({
      outTradeNo,
      appId: config.alipay.appId,
      sellerId: config.alipay.sellerId,
      subject: item.title,
      totalAmount,
      sessionToken,
    });

    if (typeof sdk.pageExec !== 'function') {
      throw new Error('AlipaySdk instance does not expose pageExec');
    }

    const normalizedClient =
      typeof clientType === 'string' ? clientType.trim().toLowerCase() : 'auto';
    const isMobileRequest =
      normalizedClient === 'mobile' ||
      (normalizedClient !== 'pc' && isMobileUserAgent(userAgent));

    let paymentMethod = 'alipay.trade.page.pay';
    let paymentChannel = 'page';
    let wapSupport = null;
    const requestOptions = {
      returnUrl: config.webpay.returnUrl,
      bizContent: {
        out_trade_no: outTradeNo,
        total_amount: totalAmount,
        subject: item.title,
        product_code: 'FAST_INSTANT_TRADE_PAY',
      },
    };
    if (config.webpay.notifyUrl) {
      requestOptions.notifyUrl = config.webpay.notifyUrl;
    }

    if (isMobileRequest) {
      wapSupport = await resolveMobileWapSupport();
      if (wapSupport.supported) {
        paymentMethod = 'alipay.trade.wap.pay';
        paymentChannel = 'wap';
        requestOptions.bizContent.product_code = 'QUICK_WAP_WAY';
        const safeQuitUrl = sanitizeQuitUrl(quitUrl, config?.webpay?.frontendUrl);
        if (safeQuitUrl) {
          requestOptions.bizContent.quit_url = safeQuitUrl;
        }
      }
    }

    const paymentHtml = sdk.pageExec(paymentMethod, 'POST', requestOptions);

    return {
      ok: true,
      status: 200,
      order,
      paymentHtml,
      paymentMethod,
      paymentChannel,
      wapSupport,
      returnUrl: config.webpay.returnUrl,
    };
  }

  async function queryTrade({ outTradeNo, tradeNo, sessionToken, skipOwnershipCheck = false }) {
    const localOrder = await resolveLocalOrder({ outTradeNo, tradeNo });
    if (!localOrder) {
      if (skipOwnershipCheck) {
        return recoverDevicePass({ outTradeNo, tradeNo });
      }
      return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', message: '未找到对应的商户订单' };
    }
    if (!assertOrderOwnership(localOrder, sessionToken, skipOwnershipCheck)) {
      return { ok: false, status: 403, code: 'ORDER_FORBIDDEN', message: '无权查询该订单' };
    }

    const bizContent = buildTradeIdentifierBizContent({
      tradeNo: tradeNo || localOrder.tradeNo,
      outTradeNo: outTradeNo || localOrder.outTradeNo,
    });

    let rawResult;
    try {
      rawResult = await sdk.exec(
        'alipay.trade.query',
        { bizContent },
        { validateSign: true }
      );
    } catch (error) {
      logger.warn?.(`alipay.trade.query error for ${localOrder.outTradeNo}: ${error.message}`);
      return {
        ok: true,
        status: 200,
        order: localOrder,
        businessState: localOrder.businessState === 'PAID' ? 'PAID' : 'UNKNOWN',
        tradeStatus: localOrder.tradeStatus || 'UNKNOWN',
        message: '暂未获取到支付宝最新交易状态，请稍后重试查询',
      };
    }

    const responseData = rawResult?.alipay_trade_query_response || rawResult || {};
    const code = String(pickField(responseData, 'code', 'code') || '');
    const subCode = String(pickField(responseData, 'sub_code', 'subCode') || '');
    const subMsg = String(pickField(responseData, 'sub_msg', 'subMsg') || '');

    if (code !== '10000') {
      if (subCode === 'ACQ.TRADE_NOT_EXIST') {
        return {
          ok: true,
          status: 200,
          order: localOrder,
          businessState: localOrder.businessState === 'PAID' ? 'PAID' : 'PENDING_PAYMENT',
          tradeStatus: localOrder.businessState === 'PAID' ? localOrder.tradeStatus : 'WAIT_BUYER_PAY',
          subCode,
          message: '订单已创建，买家尚未在支付宝收银台完成付款',
        };
      }
      return {
        ok: true,
        status: 200,
        order: localOrder,
        businessState: localOrder.businessState === 'PAID' ? 'PAID' : 'UNKNOWN',
        tradeStatus: localOrder.tradeStatus || 'UNKNOWN',
        subCode,
        message: subMsg || '支付宝查询状态暂不明确，请稍后再次查询',
      };
    }

    const returnedOutTradeNo = pickField(responseData, 'out_trade_no', 'outTradeNo') || '';
    const returnedTradeNo = pickField(responseData, 'trade_no', 'tradeNo') || '';
    const returnedTotalAmount = pickField(responseData, 'total_amount', 'totalAmount');
    const returnedTradeStatus = pickField(responseData, 'trade_status', 'tradeStatus') || '';
    const returnedBuyerLogonId = pickField(responseData, 'buyer_logon_id', 'buyerLogonId') || null;
    const returnedSellerId = pickField(responseData, 'seller_id', 'sellerId') || '';
    const returnedSellerEmail = pickField(responseData, 'seller_email', 'sellerEmail') || '';

    const outTradeNoMatches =
      !returnedOutTradeNo || returnedOutTradeNo === localOrder.outTradeNo;
    const amountMatches =
      returnedTotalAmount !== undefined &&
      amountsEqual(localOrder.totalAmount, returnedTotalAmount);
    const sellerMatches =
      (!returnedSellerId && !returnedSellerEmail) ||
      expectedSellerMatches(config, returnedSellerId, returnedSellerEmail);

    const businessState = mapTradeStatusToBusinessState(returnedTradeStatus);

    if (businessState === 'PAID') {
      if (!outTradeNoMatches || !amountMatches || !sellerMatches) {
        logger.warn?.('alipay.trade.query business ownership/amount mismatch', {
          outTradeNo: localOrder.outTradeNo,
          returnedOutTradeNo,
          returnedTradeStatus,
        });
        return {
          ok: false,
          status: 409,
          code: 'TRADE_MISMATCH',
          message: '支付宝返回交易归属或金额与本地订单不一致',
        };
      }
      const { order: updatedOrder } = await repository.markOrderPaidIdempotently({
        outTradeNo: localOrder.outTradeNo,
        tradeNo: returnedTradeNo || localOrder.tradeNo,
        tradeStatus: returnedTradeStatus,
        buyerLogonId: returnedBuyerLogonId,
      });
      return {
        ok: true,
        status: 200,
        order: updatedOrder,
        businessState: 'PAID',
        tradeStatus: returnedTradeStatus,
        devicePassToken: issueDevicePass(updatedOrder),
        message: '支付已确认成功',
      };
    }

    if (businessState === 'CLOSED') {
      const { order: updatedOrder } = await repository.markOrderClosedIdempotently({
        outTradeNo: localOrder.outTradeNo,
        tradeNo: returnedTradeNo || localOrder.tradeNo,
      });
      return {
        ok: true,
        status: 200,
        order: updatedOrder,
        businessState: updatedOrder.businessState,
        tradeStatus: updatedOrder.tradeStatus,
        message: '订单已关闭',
      };
    }

    return {
      ok: true,
      status: 200,
      order: localOrder,
      businessState,
      tradeStatus: returnedTradeStatus || 'UNKNOWN',
      message:
        businessState === 'PENDING_PAYMENT'
          ? '订单等待买家付款中'
          : '订单状态暂未明确，请稍后重试查询',
    };
  }

  async function handleAsyncNotify(rawParams) {
    const params = rawParams && typeof rawParams === 'object' ? { ...rawParams } : {};
    try {
      if (!params.app_id || params.app_id !== config.alipay.appId) {
        logger.warn?.('alipay notify app_id mismatch', sanitizeNotifyParams(params));
        return 'fail';
      }

      if (!verifyNotifySignature(params)) {
        logger.warn?.('alipay notify signature verification failed', sanitizeNotifyParams(params));
        return 'fail';
      }

      const order = await repository.findOrderByOutTradeNo(params.out_trade_no);
      if (
        !order ||
        params.app_id !== config.alipay.appId ||
        params.out_trade_no !== order.outTradeNo ||
        !amountsEqual(order.totalAmount, params.total_amount) ||
        !expectedSellerMatches(config, params.seller_id, params.seller_email)
      ) {
        logger.warn?.('alipay notify business field verification failed', sanitizeNotifyParams(params));
        return 'fail';
      }

      const eventType = classifyNotifyEvent(params);
      const eventKey = params.notify_id
        ? `notify:${params.notify_id}`
        : `fallback:${params.out_trade_no}:${params.trade_no || ''}:${params.trade_status || ''}:${params.out_biz_no || ''}`;

      const { inserted } = await repository.recordNotifyEventOnce({
        eventKey,
        notifyId: params.notify_id,
        outTradeNo: order.outTradeNo,
        tradeNo: params.trade_no,
        tradeStatus: params.trade_status,
        eventType,
        sanitizedParams: sanitizeNotifyParams(params),
      });

      if (!inserted) {
        return 'success';
      }

      if (isPaidTradeNotification(params)) {
        await repository.markOrderPaidIdempotently({
          outTradeNo: order.outTradeNo,
          tradeNo: params.trade_no,
          tradeStatus: params.trade_status,
          buyerLogonId: params.buyer_logon_id || null,
        });
      } else if (eventType === 'TRADE_CLOSED') {
        await repository.markOrderClosedIdempotently({
          outTradeNo: order.outTradeNo,
          tradeNo: params.trade_no,
        });
      }

      return 'success';
    } catch (error) {
      try {
        logger.warn?.(`alipay notify unexpected error: ${error.message}`, sanitizeNotifyParams(params));
      } catch {
        // Logging failures must not prevent returning plain-text fail.
      }
      return 'fail';
    }
  }

  async function verifySyncReturn(rawQueryParams, sessionToken) {
    const queryParams =
      rawQueryParams && typeof rawQueryParams === 'object' ? { ...rawQueryParams } : {};
    const outTradeNo = typeof queryParams.out_trade_no === 'string' ? queryParams.out_trade_no.trim() : '';
    const tradeNo = typeof queryParams.trade_no === 'string' ? queryParams.trade_no.trim() : '';
    const sign = typeof queryParams.sign === 'string' ? queryParams.sign.trim() : '';

    if (!outTradeNo && !tradeNo && !sign) {
      return { mode: 'NEUTRAL' };
    }

    let signatureVerified = false;
    if (sign && queryParams.app_id === config.alipay.appId) {
      try {
        signatureVerified = verifyNotifySignature(queryParams);
      } catch {
        signatureVerified = false;
      }
    }

    const localOrder = await resolveLocalOrder({ outTradeNo, tradeNo });
    const sessionOwned = Boolean(localOrder && sessionToken && localOrder.sessionToken === sessionToken);

    if (!signatureVerified && !sessionOwned) {
      return { mode: 'UNVERIFIED' };
    }

    if (!localOrder) {
      const sellerMatches =
        !queryParams.seller_id || expectedSellerMatches(config, queryParams.seller_id, '');
      const returnedAmount = normalizeAmountText(queryParams.total_amount);
      if (
        signatureVerified &&
        outTradeNo.startsWith('WP_') &&
        sellerMatches &&
        returnedAmount &&
        isValidTradeAmount(returnedAmount)
      ) {
        return {
          mode: 'CONFIRMING',
          signatureVerified: true,
          sessionOwned: false,
          outTradeNo,
          tradeNo,
          order: {
            outTradeNo,
            tradeNo: tradeNo || null,
            subject: '圣诞星愿 · 单设备永久解锁通行证',
            totalAmount: returnedAmount,
            businessState: 'PENDING_PAYMENT',
            tradeStatus: 'WAIT_BUYER_PAY',
          },
        };
      }
      return { mode: 'UNVERIFIED' };
    }

    // Sync return params NEVER prove payment success on their own.
    return {
      mode: 'CONFIRMING',
      signatureVerified,
      sessionOwned,
      outTradeNo: localOrder.outTradeNo,
      tradeNo: tradeNo || localOrder.tradeNo || '',
      order: localOrder,
    };
  }

  async function closeTrade({ outTradeNo, tradeNo, sessionToken, skipOwnershipCheck = false }) {
    const localOrder = await resolveLocalOrder({ outTradeNo, tradeNo });
    if (!localOrder) {
      return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', message: '未找到对应的商户订单' };
    }
    if (!assertOrderOwnership(localOrder, sessionToken, skipOwnershipCheck)) {
      return { ok: false, status: 403, code: 'ORDER_FORBIDDEN', message: '无权关闭该订单' };
    }
    if (localOrder.businessState === 'PAID') {
      return { ok: false, status: 409, code: 'ORDER_ALREADY_PAID', message: '已支付订单不支持关闭，请使用退款接口' };
    }

    const bizContent = buildTradeIdentifierBizContent({
      tradeNo: tradeNo || localOrder.tradeNo,
      outTradeNo: outTradeNo || localOrder.outTradeNo,
    });

    const rawResult = await sdk.exec('alipay.trade.close', { bizContent }, { validateSign: true });
    const responseData = rawResult?.alipay_trade_close_response || rawResult || {};
    const code = String(pickField(responseData, 'code', 'code') || '');
    const subCode = String(pickField(responseData, 'sub_code', 'subCode') || '');
    const subMsg = String(pickField(responseData, 'sub_msg', 'subMsg') || '');

    if (code === '10000' || subCode === 'ACQ.TRADE_NOT_EXIST' || subCode === 'ACQ.TRADE_STATUS_ERROR') {
      const { order: updatedOrder } = await repository.markOrderClosedIdempotently({
        outTradeNo: localOrder.outTradeNo,
        tradeNo: pickField(responseData, 'trade_no', 'tradeNo') || localOrder.tradeNo,
      });
      return {
        ok: true,
        status: 200,
        order: updatedOrder,
        code,
        subCode,
        message: code === '10000' ? '交易已关闭' : '订单未在支付宝侧进入可支付状态，已同步标记关闭',
      };
    }

    return {
      ok: false,
      status: 502,
      code: subCode || code || 'CLOSE_FAILED',
      message: subMsg || pickField(responseData, 'msg', 'msg') || '关闭交易失败',
    };
  }

  async function refundTrade({
    outTradeNo,
    tradeNo,
    refundAmount,
    refundReason = '正常退款',
    outRequestNo,
    sessionToken,
    skipOwnershipCheck = false,
  }) {
    const localOrder = await resolveLocalOrder({ outTradeNo, tradeNo });
    if (!localOrder) {
      return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', message: '未找到对应的商户订单' };
    }
    if (!assertOrderOwnership(localOrder, sessionToken, skipOwnershipCheck)) {
      return { ok: false, status: 403, code: 'ORDER_FORBIDDEN', message: '无权操作该订单退款' };
    }

    const normalizedRefundAmount = normalizeAmountText(refundAmount);
    if (!normalizedRefundAmount || !isValidTradeAmount(normalizedRefundAmount)) {
      return { ok: false, status: 400, code: 'INVALID_REFUND_AMOUNT', message: '退款金额格式不正确或超出范围' };
    }

    const resolvedOutRequestNo =
      typeof outRequestNo === 'string' && outRequestNo.trim() !== ''
        ? outRequestNo.trim()
        : generateOutRequestNo();

    const prep = await repository.prepareRefundRequest({
      outTradeNo: localOrder.outTradeNo,
      outRequestNo: resolvedOutRequestNo,
      refundAmount: normalizedRefundAmount,
      refundReason: typeof refundReason === 'string' ? refundReason.trim() : '',
    });

    if (prep.state === 'INVALID') {
      return {
        ok: false,
        status: 400,
        code: prep.reason,
        message: prep.reason === 'ORDER_NOT_PAID' ? '仅已支付订单支持申请退款' : '退款请求参数无效',
      };
    }
    if (prep.state === 'CONFLICT') {
      return {
        ok: false,
        status: 409,
        code: prep.reason,
        message: '重复退款请求号与原退款订单或金额不一致，请确认原 out_request_no',
      };
    }
    if (prep.state === 'EXCEEDS_TOTAL') {
      return {
        ok: false,
        status: 400,
        code: prep.reason,
        remainingAmount: prep.remainingAmount,
        message: `累计退款金额不能超过订单实付金额，当前剩余可退：${prep.remainingAmount} 元`,
      };
    }
    if (prep.state === 'ALREADY_SUCCEEDED') {
      return {
        ok: true,
        status: 200,
        order: prep.order,
        refund: prep.refund,
        refundStatus: 'REFUND_SUCCESS',
        needsRefundQuery: false,
        message: '该退款请求已完成退款（幂等返回）',
      };
    }

    const idBiz = buildTradeIdentifierBizContent({
      tradeNo: tradeNo || localOrder.tradeNo,
      outTradeNo: outTradeNo || localOrder.outTradeNo,
    });
    const bizContent = {
      ...idBiz,
      refund_amount: normalizedRefundAmount,
      out_request_no: resolvedOutRequestNo,
    };
    if (refundReason && String(refundReason).trim()) {
      bizContent.refund_reason = String(refundReason).trim();
    }

    let rawResult;
    try {
      rawResult = await sdk.exec('alipay.trade.refund', { bizContent }, { validateSign: true });
    } catch (error) {
      // Keep PROCESSING status so retry with the same out_request_no stays idempotent and safe.
      logger.warn?.(`alipay.trade.refund transient error for ${resolvedOutRequestNo}: ${error.message}`);
      return {
        ok: false,
        status: 502,
        code: 'REFUND_UNKNOWN_RESULT',
        outRequestNo: resolvedOutRequestNo,
        needsRefundQuery: true,
        recommendedQueryDelaySeconds: 10,
        message: '退款请求网络异常或结果未知，请使用同一 out_request_no 重试或至少 10 秒后查询退款结果',
      };
    }

    const responseData = rawResult?.alipay_trade_refund_response || rawResult || {};
    const code = String(pickField(responseData, 'code', 'code') || '');
    const subCode = String(pickField(responseData, 'sub_code', 'subCode') || '');
    const subMsg = String(pickField(responseData, 'sub_msg', 'subMsg') || '');
    const fundChange = String(pickField(responseData, 'fund_change', 'fundChange') || '').toUpperCase();
    const refundFee = pickField(responseData, 'refund_fee', 'refundFee');
    const returnedTradeNo = pickField(responseData, 'trade_no', 'tradeNo') || localOrder.tradeNo;

    if (code !== '10000') {
      // Only mark FAILED on deterministic business failure (40004); keep PROCESSING on 20000/unknown.
      if (code === '40004') {
        await repository.markRefundFailed(resolvedOutRequestNo);
      }
      return {
        ok: false,
        status: 400,
        code: subCode || code || 'REFUND_FAILED',
        outRequestNo: resolvedOutRequestNo,
        needsRefundQuery: code !== '40004',
        message: subMsg || pickField(responseData, 'msg', 'msg') || '退款请求失败',
      };
    }

    if (fundChange === 'Y') {
      const { order: updatedOrder, refund: updatedRefund } =
        await repository.finalizeRefundSuccess({
          outRequestNo: resolvedOutRequestNo,
          outTradeNo: localOrder.outTradeNo,
          tradeNo: returnedTradeNo,
          fundChange: 'Y',
          refundFee,
        });
      return {
        ok: true,
        status: 200,
        order: updatedOrder,
        refund: updatedRefund,
        refundStatus: 'REFUND_SUCCESS',
        fundChange: 'Y',
        needsRefundQuery: false,
        message: '退款成功，资金已发生变化',
      };
    }

    // Per common-trade.md: code=10000 without fund_change=Y must be confirmed via fastpay.refund.query.
    return {
      ok: true,
      status: 200,
      order: localOrder,
      refund: prep.refund,
      outRequestNo: resolvedOutRequestNo,
      refundStatus: 'PROCESSING',
      fundChange: fundChange || 'N',
      needsRefundQuery: true,
      recommendedQueryDelaySeconds: 10,
      message: '退款请求已受理，暂未确认资金变化，请至少 10 秒后使用同一 out_request_no 查询退款状态',
    };
  }

  async function queryRefund({
    outTradeNo,
    tradeNo,
    outRequestNo,
    sessionToken,
    skipOwnershipCheck = false,
  }) {
    if (!outRequestNo || String(outRequestNo).trim() === '') {
      return { ok: false, status: 400, code: 'MISSING_OUT_REQUEST_NO', message: '缺少必填参数 out_request_no' };
    }
    const cleanOutRequestNo = String(outRequestNo).trim();
    const localRefund = await repository.findRefundByOutRequestNo(cleanOutRequestNo);
    const localOrder =
      (await resolveLocalOrder({
        outTradeNo: outTradeNo || localRefund?.outTradeNo,
        tradeNo: tradeNo || localRefund?.tradeNo,
      })) || null;

    if (!localOrder) {
      return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', message: '未找到对应的商户订单' };
    }
    if (!assertOrderOwnership(localOrder, sessionToken, skipOwnershipCheck)) {
      return { ok: false, status: 403, code: 'ORDER_FORBIDDEN', message: '无权查询该订单退款' };
    }

    const idBiz = buildTradeIdentifierBizContent({
      tradeNo: tradeNo || localOrder.tradeNo,
      outTradeNo: outTradeNo || localOrder.outTradeNo,
    });
    const bizContent = {
      ...idBiz,
      out_request_no: cleanOutRequestNo,
    };

    const rawResult = await sdk.exec(
      'alipay.trade.fastpay.refund.query',
      { bizContent },
      { validateSign: true }
    );
    const responseData = rawResult?.alipay_trade_fastpay_refund_query_response || rawResult || {};
    const code = String(pickField(responseData, 'code', 'code') || '');
    const subCode = String(pickField(responseData, 'sub_code', 'subCode') || '');
    const subMsg = String(pickField(responseData, 'sub_msg', 'subMsg') || '');

    if (code !== '10000') {
      return {
        ok: false,
        status: 502,
        code: subCode || code || 'REFUND_QUERY_FAILED',
        message: subMsg || pickField(responseData, 'msg', 'msg') || '退款查询失败',
      };
    }

    const refundStatus = String(pickField(responseData, 'refund_status', 'refundStatus') || '');
    const refundAmount = pickField(responseData, 'refund_amount', 'refundAmount') || localRefund?.refundAmount;
    const returnedTradeNo = pickField(responseData, 'trade_no', 'tradeNo') || localOrder.tradeNo;

    if (refundStatus === 'REFUND_SUCCESS') {
      const { order: updatedOrder, refund: updatedRefund } =
        await repository.finalizeRefundSuccess({
          outRequestNo: cleanOutRequestNo,
          outTradeNo: localOrder.outTradeNo,
          tradeNo: returnedTradeNo,
          fundChange: 'Y',
          refundFee: refundAmount,
        });
      return {
        ok: true,
        status: 200,
        order: updatedOrder,
        refund: updatedRefund,
        refundStatus: 'REFUND_SUCCESS',
        refundAmount: normalizeAmountText(refundAmount) || refundAmount,
        message: '退款已确认成功',
      };
    }

    return {
      ok: true,
      status: 200,
      order: localOrder,
      refund: localRefund,
      refundStatus: refundStatus || 'PROCESSING',
      refundAmount: normalizeAmountText(refundAmount) || refundAmount || null,
      recommendedQueryDelaySeconds: 10,
      message: '退款尚未确认成功（建议距离退款申请至少 10 秒后再次查询）',
    };
  }

  async function reconcilePendingOrders() {
    const pending = await repository.listPendingOrders();
    const results = [];
    for (const order of pending) {
      try {
        const res = await queryTrade({
          outTradeNo: order.outTradeNo,
          skipOwnershipCheck: true,
        });
        results.push({ outTradeNo: order.outTradeNo, businessState: res.businessState });
      } catch (error) {
        logger.warn?.(`Reconcile failed for ${order.outTradeNo}: ${error.message}`);
      }
    }
    return results;
  }

  async function recoverDevicePass({ outTradeNo, tradeNo }) {
    const cleanOutTradeNo = typeof outTradeNo === 'string' ? outTradeNo.trim() : '';
    const cleanTradeNo = typeof tradeNo === 'string' ? tradeNo.trim() : '';
    if (!cleanOutTradeNo && !cleanTradeNo) {
      return {
        ok: false,
        status: 400,
        code: 'MISSING_ORDER_NO',
        message: '请输入商户订单号（WP_...）或支付宝交易号',
      };
    }

    const localOrder = await resolveLocalOrder({
      outTradeNo: cleanOutTradeNo,
      tradeNo: cleanTradeNo,
    });
    if (localOrder) {
      if (localOrder.businessState === 'PAID') {
        if (amountsEqual(localOrder.refundedAmount, localOrder.totalAmount)) {
          return {
            ok: false,
            status: 409,
            code: 'ORDER_REFUNDED',
            message: '该订单已全额退款，无法用于解锁',
          };
        }
        return {
          ok: true,
          status: 200,
          order: localOrder,
          businessState: 'PAID',
          devicePassToken: issueDevicePass(localOrder),
          message: '订单已确认支付，本设备已恢复永久解锁',
        };
      }
      return queryTrade({
        outTradeNo: localOrder.outTradeNo,
        tradeNo: localOrder.tradeNo,
        skipOwnershipCheck: true,
      });
    }

    const bizContent = buildTradeIdentifierBizContent({
      tradeNo: cleanTradeNo,
      outTradeNo: cleanOutTradeNo,
    });

    let rawResult;
    try {
      rawResult = await sdk.exec('alipay.trade.query', { bizContent }, { validateSign: true });
    } catch (error) {
      const msg = String(error?.message || '');
      const isSignError =
        msg.includes('验签失败') ||
        String(error?.code || '').includes('signature') ||
        msg.includes('error:0909006C') ||
        msg.includes('ERR_OSSL');
      logger.warn?.(`recoverDevicePass query error: ${isSignError ? 'ALIPAY_RESPONSE_SIGN_FAILED' : error.message}`);
      return {
        ok: false,
        status: 502,
        code: isSignError ? 'ALIPAY_RESPONSE_SIGN_FAILED' : 'QUERY_UNAVAILABLE',
        message: isSignError
          ? '支付宝响应验签失败，请核对后端环境变量 ALIPAY_PUBLIC_KEY 是否为该应用的「支付宝公钥」'
          : '暂无法连接支付宝查询该订单，请稍后重试',
      };
    }

    const responseData = rawResult?.alipay_trade_query_response || rawResult || {};
    const code = String(pickField(responseData, 'code', 'code') || '');
    const subCode = String(pickField(responseData, 'sub_code', 'subCode') || '');
    if (code !== '10000') {
      return {
        ok: false,
        status: 404,
        code: subCode || code || 'ORDER_NOT_FOUND',
        message:
          subCode === 'ACQ.TRADE_NOT_EXIST'
            ? '未查询到该笔已付款订单，请核对订单号是否正确'
            : '暂未查到该订单的付款成功记录',
      };
    }

    const returnedOutTradeNo = pickField(responseData, 'out_trade_no', 'outTradeNo') || '';
    const returnedTradeNo = pickField(responseData, 'trade_no', 'tradeNo') || '';
    const returnedTotalAmount = normalizeAmountText(
      pickField(responseData, 'total_amount', 'totalAmount')
    );
    const returnedTradeStatus = pickField(responseData, 'trade_status', 'tradeStatus') || '';
    const returnedSellerId = pickField(responseData, 'seller_id', 'sellerId') || '';
    const returnedSellerEmail = pickField(responseData, 'seller_email', 'sellerEmail') || '';

    const businessState = mapTradeStatusToBusinessState(returnedTradeStatus);
    if (businessState !== 'PAID') {
      return {
        ok: true,
        status: 200,
        businessState,
        tradeStatus: returnedTradeStatus || 'UNKNOWN',
        message:
          businessState === 'PENDING_PAYMENT'
            ? '该订单尚未完成付款'
            : '该订单未处于已支付状态',
      };
    }

    const sellerMatches =
      (!returnedSellerId && !returnedSellerEmail) ||
      expectedSellerMatches(config, returnedSellerId, returnedSellerEmail);
    const prefixMatches = returnedOutTradeNo.startsWith('WP_');
    if (!sellerMatches || !prefixMatches || !returnedTotalAmount || !isValidTradeAmount(returnedTotalAmount)) {
      return {
        ok: false,
        status: 409,
        code: 'TRADE_MISMATCH',
        message: '该订单归属与圣诞星愿不匹配，无法解锁',
      };
    }

    const recoveredOrder = {
      outTradeNo: returnedOutTradeNo,
      tradeNo: returnedTradeNo,
      appId: config.alipay.appId,
      totalAmount: returnedTotalAmount,
      businessState: 'PAID',
      tradeStatus: returnedTradeStatus,
      paidAt: new Date().toISOString(),
    };

    return {
      ok: true,
      status: 200,
      order: recoveredOrder,
      businessState: 'PAID',
      tradeStatus: returnedTradeStatus,
      devicePassToken: issueDevicePass(recoveredOrder),
      message: '已通过支付宝查单核验付款成功，本设备已解锁',
    };
  }

  return {
    catalog: WEBPAY_CATALOG,
    createPagePayOrder,
    resolveMobileWapSupport,
    getWapSupportStatus,
    queryTrade,
    handleAsyncNotify,
    verifySyncReturn,
    closeTrade,
    refundTrade,
    queryRefund,
    reconcilePendingOrders,
    issueDevicePass,
    verifyDevicePass,
    recoverDevicePass,
  };
}
