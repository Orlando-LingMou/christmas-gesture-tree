import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { AlipaySdk } from 'alipay-sdk';
import { createApp } from '../index.js';
import { SqliteOrderRepository } from '../orderRepository.js';
import { SqliteWebpayRepository } from '../webpayRepository.js';
import { SANDBOX_GATEWAY, SANDBOX_SERVICE_ID } from '../config.js';

// Generate ephemeral test RSA key pairs for merchant and simulated Alipay gateway.
const merchantKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const alipayKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

const MERCHANT_PKCS1_RAW = merchantKeys.privateKey
  .export({ type: 'pkcs1', format: 'der' })
  .toString('base64');
const ALIPAY_PUBLIC_RAW = alipayKeys.publicKey
  .export({ type: 'spki', format: 'der' })
  .toString('base64');

function signAlipayParams(params) {
  const signContent = Object.keys(params)
    .sort()
    .filter((k) => k !== 'sign' && params[k] !== undefined && params[k] !== null && params[k] !== '')
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  const sign = crypto
    .createSign('RSA-SHA256')
    .update(signContent, 'utf8')
    .sign(alipayKeys.privateKey, 'base64');
  return { ...params, sign };
}

function makeWebpayConfig(overrides = {}) {
  const port = overrides.port ?? 3000;
  const publicBaseUrl = overrides.publicBaseUrl ?? `http://127.0.0.1:${port}`;
  return {
    host: '127.0.0.1',
    port,
    alipay: {
      mode: 'sandbox',
      appId: '9021000000000099',
      privateKey: MERCHANT_PKCS1_RAW,
      merchantPrivateKey: MERCHANT_PKCS1_RAW,
      alipayPublicKey: ALIPAY_PUBLIC_RAW,
      gateway: SANDBOX_GATEWAY,
      sellerId: '2088100000000099',
      sellerEmail: 'sandbox-merchant@alipaydev.invalid',
      sellerName: '圣诞星愿测试商户',
      serviceId: SANDBOX_SERVICE_ID,
      keyType: 'PKCS1',
      signType: 'RSA2',
      ...(overrides.alipay || {}),
    },
    resource: {
      path: '/api/a2m/constellation-blessing',
      goodsName: '圣诞星愿 3D 祝福定制服务',
      amount: '0.10',
      currency: 'CNY',
    },
    dbPath: ':memory:',
    webpay: {
      publicBaseUrl,
      payPath: '/pay',
      returnPath: '/pay/return',
      notifyPath: '/api/alipay/notify',
      payUrl: `${publicBaseUrl}/pay`,
      returnUrl: overrides.returnUrl ?? `${publicBaseUrl}/pay/return`,
      notifyUrl: overrides.notifyUrl ?? '',
      dbPath: ':memory:',
      reconcileIntervalMs: 0,
    },
  };
}

function makeRealSdkWithExecStub(config, execHandler) {
  const realSdk = new AlipaySdk({
    appId: config.alipay.appId,
    privateKey: config.alipay.privateKey,
    alipayPublicKey: config.alipay.alipayPublicKey,
    gateway: config.alipay.gateway,
    keyType: 'PKCS1',
    signType: 'RSA2',
  });
  return {
    pageExec: realSdk.pageExec.bind(realSdk),
    checkNotifySignV2: realSdk.checkNotifySignV2.bind(realSdk),
    exec: execHandler,
  };
}

async function startWebpayServer({ config, execHandler, probeWapPay }) {
  const a2mRepo = new SqliteOrderRepository(':memory:');
  const wpRepo = new SqliteWebpayRepository(':memory:');
  const sdk = makeRealSdkWithExecStub(config, execHandler);
  const { app, webpayService } = createApp({
    config,
    orderRepository: a2mRepo,
    webpayRepository: wpRepo,
    alipaySdk: sdk,
    probeWapPay,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    wpRepo,
    webpayService,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          wpRepo.close();
          a2mRepo.close();
          resolve();
        });
      }),
  };
}

function extractCookie(res) {
  const raw = res.headers.get('set-cookie');
  if (!raw) return '';
  return raw.split(';')[0];
}

test('creates alipay.trade.page.pay POST HTML form with exact return_url and omits notify_url when empty', async () => {
  const config = makeWebpayConfig({ notifyUrl: '' });
  const srv = await startWebpayServer({
    config,
    execHandler: async () => {
      throw new Error('page pay must not call exec()');
    },
  });
  try {
    const pageRes = await fetch(`${srv.baseUrl}/pay`);
    assert.equal(pageRes.status, 200);
    const cookie = extractCookie(pageRes);
    assert.ok(cookie.startsWith('webpay_sid='));

    const createRes = await fetch(`${srv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ packageId: 'starlight-pass' }),
    });
    assert.equal(createRes.status, 200);
    const data = await createRes.json();
    assert.equal(data.order.totalAmount, '9.90');
    assert.equal(data.order.businessState, 'PENDING_PAYMENT');
    assert.equal(data.returnUrl, config.webpay.returnUrl);
    assert.match(data.paymentHtml, /<form[^>]+method="post"/i);
    assert.match(data.paymentHtml, /method=alipay\.trade\.page\.pay/);
    assert.match(
      data.paymentHtml,
      new RegExp(`return_url=${encodeURIComponent(config.webpay.returnUrl).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
    );
    assert.ok(!data.paymentHtml.includes('notify_url='), 'notify_url must be omitted when not configured');
    assert.match(data.paymentHtml, /FAST_INSTANT_TRADE_PAY/);
  } finally {
    await srv.close();
  }
});

test('GET /pay/return renders neutral state without params, blocks unverified params, and confirms signed return without trusting params as paid', async () => {
  const config = makeWebpayConfig();
  let queryCalls = 0;
  const srv = await startWebpayServer({
    config,
    execHandler: async (method, params) => {
      if (method === 'alipay.trade.query') {
        queryCalls += 1;
        return {
          code: '10000',
          msg: 'Success',
          outTradeNo: params.bizContent.out_trade_no,
          tradeNo: '202612020001001',
          totalAmount: '0.01',
          tradeStatus: 'TRADE_SUCCESS',
          sellerId: config.alipay.sellerId,
        };
      }
      throw new Error(`Unexpected method ${method}`);
    },
  });
  try {
    // 1. Neutral GET /pay/return with no query params
    const neutralRes = await fetch(`${srv.baseUrl}/pay/return`);
    assert.equal(neutralRes.status, 200);
    const neutralHtml = await neutralRes.text();
    assert.match(neutralHtml, /未检测到支付回跳参数/);

    // 2. Create order under session A
    const createRes = await fetch(`${srv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId: 'sandbox-trial' }),
    });
    const cookieA = extractCookie(createRes);
    const { order } = await createRes.json();

    // 3. Forged/unverified return from different session must be rejected
    const forgedRes = await fetch(
      `${srv.baseUrl}/pay/return?out_trade_no=${encodeURIComponent(order.outTradeNo)}&sign=forged&app_id=${config.alipay.appId}`
    );
    assert.equal(forgedRes.status, 200);
    const forgedHtml = await forgedRes.text();
    assert.match(forgedHtml, /回跳参数未通过校验/);

    // 4. Properly signed Alipay return shows confirming state and does NOT mark order paid before query
    const signedParams = signAlipayParams({
      app_id: config.alipay.appId,
      charset: 'utf-8',
      method: 'alipay.trade.page.pay.return',
      out_trade_no: order.outTradeNo,
      seller_id: config.alipay.sellerId,
      sign_type: 'RSA2',
      timestamp: '2026-12-02 12:00:00',
      total_amount: '0.01',
      trade_no: '202612020001001',
      version: '1.0',
    });
    const qs = new URLSearchParams(signedParams).toString();
    const validReturnRes = await fetch(`${srv.baseUrl}/pay/return?${qs}`);
    assert.equal(validReturnRes.status, 200);
    const validReturnHtml = await validReturnRes.text();
    assert.match(validReturnHtml, /正在确认支付结果/);

    // Order must still be PENDING_PAYMENT until alipay.trade.query runs
    const beforeQuery = await srv.wpRepo.findOrderByOutTradeNo(order.outTradeNo);
    assert.equal(beforeQuery.businessState, 'PENDING_PAYMENT');

    // 5. Server-side query confirms payment
    const queryRes = await fetch(`${srv.baseUrl}/api/webpay/orders/${order.outTradeNo}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
    });
    assert.equal(queryRes.status, 200);
    const queryData = await queryRes.json();
    assert.equal(queryData.businessState, 'PAID');
    assert.equal(queryCalls, 1);
    const afterQuery = await srv.wpRepo.findOrderByOutTradeNo(order.outTradeNo);
    assert.equal(afterQuery.businessState, 'PAID');
  } finally {
    await srv.close();
  }
});

test('POST /api/alipay/notify validates form signature, business fields, ignores refund events, and enforces idempotency', async () => {
  const config = makeWebpayConfig({ notifyUrl: 'https://pay.merchant.test/api/alipay/notify' });
  const srv = await startWebpayServer({
    config,
    execHandler: async () => ({ code: '10000' }),
  });
  try {
    const createRes = await fetch(`${srv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId: 'starlight-pass' }),
    });
    const { order } = await createRes.json();

    const postNotify = async (payload) => {
      const res = await fetch(`${srv.baseUrl}/api/alipay/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload).toString(),
      });
      return { status: res.status, text: await res.text() };
    };

    // 1. Invalid signature -> fail
    const badSign = await postNotify({
      app_id: config.alipay.appId,
      out_trade_no: order.outTradeNo,
      total_amount: '9.90',
      seller_id: config.alipay.sellerId,
      trade_status: 'TRADE_SUCCESS',
      notify_id: 'n_bad_sign',
      sign_type: 'RSA2',
      sign: 'invalid-signature',
    });
    assert.equal(badSign.text, 'fail');

    // 2. Valid signature but tampered amount -> fail
    const badAmount = await postNotify(
      signAlipayParams({
        app_id: config.alipay.appId,
        out_trade_no: order.outTradeNo,
        total_amount: '0.01',
        seller_id: config.alipay.sellerId,
        trade_status: 'TRADE_SUCCESS',
        trade_no: '202612020002001',
        notify_id: 'n_bad_amt',
        notify_type: 'trade_status_sync',
        sign_type: 'RSA2',
      })
    );
    assert.equal(badAmount.text, 'fail');

    // 3. Valid signature refund notification (contains out_biz_no / refund_fee) -> success ack, MUST NOT mark order paid
    const refundEvent = await postNotify(
      signAlipayParams({
        app_id: config.alipay.appId,
        out_trade_no: order.outTradeNo,
        total_amount: '9.90',
        seller_id: config.alipay.sellerId,
        trade_status: 'TRADE_SUCCESS',
        trade_no: '202612020002001',
        out_biz_no: 'REF_NON_PAID_01',
        refund_fee: '1.00',
        gmt_refund: '2026-12-02 12:05:00',
        notify_id: 'n_refund_evt',
        notify_type: 'trade_status_sync',
        sign_type: 'RSA2',
      })
    );
    assert.equal(refundEvent.text, 'success');
    const stillUnpaid = await srv.wpRepo.findOrderByOutTradeNo(order.outTradeNo);
    assert.equal(stillUnpaid.businessState, 'PENDING_PAYMENT');

    // 4. Genuine TRADE_SUCCESS notification -> success & marks order PAID
    const paidPayload = signAlipayParams({
      app_id: config.alipay.appId,
      out_trade_no: order.outTradeNo,
      total_amount: '9.90',
      seller_id: config.alipay.sellerId,
      trade_status: 'TRADE_SUCCESS',
      trade_no: '202612020002001',
      notify_id: 'n_paid_001',
      notify_type: 'trade_status_sync',
      sign_type: 'RSA2',
    });
    const paidAck1 = await postNotify(paidPayload);
    assert.equal(paidAck1.text, 'success');
    const paidOrder = await srv.wpRepo.findOrderByOutTradeNo(order.outTradeNo);
    assert.equal(paidOrder.businessState, 'PAID');
    assert.equal(paidOrder.tradeNo, '202612020002001');

    // 5. Duplicate notify_id -> idempotent success
    const paidAck2 = await postNotify(paidPayload);
    assert.equal(paidAck2.text, 'success');
  } finally {
    await srv.close();
  }
});

test('supports query status mapping, close unpaid order, fixed-point partial refunds, retry out_request_no, and refund query', async () => {
  const config = makeWebpayConfig();
  let nextQueryResp = { code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST', sub_msg: '交易不存在' };
  let nextRefundResp = { code: '10000', fund_change: 'N', refund_fee: '3.30' };
  let lastSdkCall = null;

  const srv = await startWebpayServer({
    config,
    execHandler: async (method, params) => {
      lastSdkCall = { method, params };
      if (method === 'alipay.trade.query') return nextQueryResp;
      if (method === 'alipay.trade.close') return { code: '10000', msg: 'Success' };
      if (method === 'alipay.trade.refund') return nextRefundResp;
      if (method === 'alipay.trade.fastpay.refund.query') {
        return {
          code: '10000',
          msg: 'Success',
          out_trade_no: params.bizContent.out_trade_no,
          trade_no: params.bizContent.trade_no,
          out_request_no: params.bizContent.out_request_no,
          refund_amount: '3.30',
          refund_status: 'REFUND_SUCCESS',
        };
      }
      throw new Error(`Unexpected method ${method}`);
    },
  });

  try {
    // 1. Create order 1 (unpaid) -> query ACQ.TRADE_NOT_EXIST returns 200 PENDING_PAYMENT (NOT 500) -> close succeeds
    const r1 = await fetch(`${srv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId: 'sandbox-trial' }),
    });
    const cookie = extractCookie(r1);
    const order1 = (await r1.json()).order;

    const q1 = await fetch(`${srv.baseUrl}/api/webpay/orders/${order1.outTradeNo}/query`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(q1.status, 200);
    const q1Data = await q1.json();
    assert.equal(q1Data.businessState, 'PENDING_PAYMENT');

    const close1 = await fetch(`${srv.baseUrl}/api/webpay/orders/${order1.outTradeNo}/close`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(close1.status, 200);
    const close1Data = await close1.json();
    assert.equal(close1Data.order.businessState, 'CLOSED');

    // 2. Create order 2 (9.90) -> mark paid via query -> test partial refund (fund_change=N -> refund.query) -> test cap
    const r2 = await fetch(`${srv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ packageId: 'starlight-pass' }),
    });
    const order2 = (await r2.json()).order;

    nextQueryResp = {
      code: '10000',
      msg: 'Success',
      out_trade_no: order2.outTradeNo,
      trade_no: '202612020009900',
      total_amount: '9.90',
      trade_status: 'TRADE_SUCCESS',
      seller_id: config.alipay.sellerId,
    };
    const q2 = await fetch(`${srv.baseUrl}/api/webpay/orders/${order2.outTradeNo}/query`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal((await q2.json()).businessState, 'PAID');

    // Partial refund 3.30 with fund_change=N -> must stay PROCESSING and require refund.query
    const ref1 = await fetch(`${srv.baseUrl}/api/webpay/orders/${order2.outTradeNo}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ refund_amount: '3.30', out_request_no: 'REF_PART_1' }),
    });
    assert.equal(ref1.status, 200);
    const ref1Data = await ref1.json();
    assert.equal(ref1Data.refundStatus, 'PROCESSING');
    assert.equal(ref1Data.needsRefundQuery, true);
    // Verify trade_no was prioritized over out_trade_no when both exist
    assert.equal(lastSdkCall.params.bizContent.trade_no, '202612020009900');
    assert.equal(lastSdkCall.params.bizContent.out_trade_no, undefined);

    // Confirm refund via fastpay.refund.query -> REFUND_SUCCESS updates refundedAmount to 3.30
    const rq1 = await fetch(`${srv.baseUrl}/api/webpay/orders/${order2.outTradeNo}/refund-query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ out_request_no: 'REF_PART_1' }),
    });
    assert.equal(rq1.status, 200);
    const rq1Data = await rq1.json();
    assert.equal(rq1Data.refundStatus, 'REFUND_SUCCESS');
    assert.equal(rq1Data.order.refundedAmount, '3.30');

    // Attempt refund exceeding remaining 6.60 -> rejected 400
    const refOver = await fetch(`${srv.baseUrl}/api/webpay/orders/${order2.outTradeNo}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ refund_amount: '6.61', out_request_no: 'REF_OVER' }),
    });
    assert.equal(refOver.status, 400);

    // Second partial refund 6.60 with fund_change=Y -> exact fixed-point total 9.90
    nextRefundResp = { code: '10000', fund_change: 'Y', refund_fee: '6.60' };
    const ref2 = await fetch(`${srv.baseUrl}/api/webpay/orders/${order2.outTradeNo}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ refund_amount: '6.60', out_request_no: 'REF_PART_2' }),
    });
    assert.equal(ref2.status, 200);
    const ref2Data = await ref2.json();
    assert.equal(ref2Data.refundStatus, 'REFUND_SUCCESS');
    assert.equal(ref2Data.order.refundedAmount, '9.90');

    // Idempotent retry of already-succeeded REF_PART_2 returns 200 without double counting
    const ref2Retry = await fetch(`${srv.baseUrl}/api/webpay/orders/${order2.outTradeNo}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ refund_amount: '6.60', out_request_no: 'REF_PART_2' }),
    });
    assert.equal(ref2Retry.status, 200);
    assert.equal((await ref2Retry.json()).order.refundedAmount, '9.90');
  } finally {
    await srv.close();
  }
});

test('background reconcilePendingOrders resolves unpaid orders when notify_url is omitted', async () => {
  const config = makeWebpayConfig({ notifyUrl: '' });
  let orderNo = '';
  const srv = await startWebpayServer({
    config,
    execHandler: async (method) => {
      if (method === 'alipay.trade.query') {
        return {
          code: '10000',
          msg: 'Success',
          out_trade_no: orderNo,
          trade_no: '202612020007777',
          total_amount: '0.01',
          trade_status: 'TRADE_FINISHED',
          seller_id: config.alipay.sellerId,
        };
      }
      throw new Error(`Unexpected method ${method}`);
    },
  });
  try {
    const res = await fetch(`${srv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId: 'sandbox-trial' }),
    });
    orderNo = (await res.json()).order.outTradeNo;

    const results = await srv.webpayService.reconcilePendingOrders();
    assert.equal(results.length, 1);
    assert.equal(results[0].businessState, 'PAID');

    const persisted = await srv.wpRepo.findOrderByOutTradeNo(orderNo);
    assert.equal(persisted.businessState, 'PAID');
    assert.equal(persisted.tradeStatus, 'TRADE_FINISHED');
  } finally {
    await srv.close();
  }
});

test('single-device ¥0.99 pass issues signed token on confirmed PAID, verifies cleanly, rejects tampered token, and recovers via Alipay query', async () => {
  const config = makeWebpayConfig();
  let createdOrderNo = '';
  const srv = await startWebpayServer({
    config,
    execHandler: async (method, params) => {
      if (method === 'alipay.trade.query') {
        const queryOrderNo = params.bizContent.out_trade_no;
        return {
          code: '10000',
          msg: 'Success',
          out_trade_no: queryOrderNo,
          trade_no: '202612020009999',
          total_amount: '0.99',
          trade_status: 'TRADE_SUCCESS',
          seller_id: config.alipay.sellerId,
        };
      }
      throw new Error(`Unexpected method ${method}`);
    },
  });
  try {
    const deviceId = 'device_test_1234567890abcdef';
    const createRes = await fetch(`${srv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': deviceId },
      body: JSON.stringify({}),
    });
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    assert.equal(created.order.totalAmount, '0.99');
    createdOrderNo = created.order.outTradeNo;

    // Query trade using X-Device-Id confirms PAID and issues signed devicePassToken
    const queryRes = await fetch(`${srv.baseUrl}/api/webpay/orders/${createdOrderNo}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': deviceId },
    });
    assert.equal(queryRes.status, 200);
    const queried = await queryRes.json();
    assert.equal(queried.businessState, 'PAID');
    assert.ok(queried.devicePassToken && queried.devicePassToken.includes('.'));

    // Verify valid token
    const verifyRes = await fetch(`${srv.baseUrl}/api/webpay/pass/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: queried.devicePassToken }),
    });
    const verified = await verifyRes.json();
    assert.equal(verified.valid, true);
    assert.equal(verified.outTradeNo, createdOrderNo);
    assert.equal(verified.amount, '0.99');

    // Reject tampered token
    const tamperedRes = await fetch(`${srv.baseUrl}/api/webpay/pass/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: `${queried.devicePassToken}tampered` }),
    });
    const tampered = await tamperedRes.json();
    assert.equal(tampered.valid, false);

    // Recover an order not in local SQLite (e.g. after ephemeral restart) via alipay.trade.query
    const recoverRes = await fetch(`${srv.baseUrl}/api/webpay/pass/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outTradeNo: 'WP_9999999999999_restart01' }),
    });
    assert.equal(recoverRes.status, 200);
    const recovered = await recoverRes.json();
    assert.equal(recovered.businessState, 'PAID');
    assert.ok(recovered.devicePassToken);
  } finally {
    await srv.close();
  }
});

test('mobile checkout uses alipay.trade.wap.pay when supported and safely falls back to alipay.trade.page.pay when unavailable', async () => {
  const config = makeWebpayConfig();
  let probeCalls = 0;
  const wapSupportedSrv = await startWebpayServer({
    config,
    execHandler: async () => ({ code: '10000' }),
    probeWapPay: async () => {
      probeCalls += 1;
      return { supported: true, reason: 'WAP_PROBE_VERIFIED' };
    },
  });
  try {
    // 1. PC request should stay on alipay.trade.page.pay without triggering WAP probe
    const pcRes = await fetch(`${wapSupportedSrv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'pc_device_1234567890' },
      body: JSON.stringify({ packageId: 'device-pass', clientType: 'pc' }),
    });
    assert.equal(pcRes.status, 200);
    const pcData = await pcRes.json();
    assert.equal(pcData.paymentChannel, 'page');
    assert.equal(pcData.paymentMethod, 'alipay.trade.page.pay');
    assert.equal(probeCalls, 0);
    assert.match(pcData.paymentHtml, /method=alipay\.trade\.page\.pay/);
    assert.match(pcData.paymentHtml, /FAST_INSTANT_TRADE_PAY/);

    // 2. Mobile request when WAP is supported uses alipay.trade.wap.pay + QUICK_WAP_WAY + quit_url
    const mobileRes = await fetch(`${wapSupportedSrv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Id': 'mobile_device_1234567890',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile/15E148 Safari/604.1',
      },
      body: JSON.stringify({
        packageId: 'device-pass',
        clientType: 'mobile',
        quitUrl: 'https://orlando-lingmou.github.io/christmas-gesture-tree/',
      }),
    });
    assert.equal(mobileRes.status, 200);
    const mobileData = await mobileRes.json();
    assert.equal(mobileData.paymentChannel, 'wap');
    assert.equal(mobileData.paymentMethod, 'alipay.trade.wap.pay');
    assert.equal(mobileData.wapSupport?.supported, true);
    assert.equal(probeCalls, 1);
    assert.match(mobileData.paymentHtml, /method=alipay\.trade\.wap\.pay/);
    assert.match(mobileData.paymentHtml, /QUICK_WAP_WAY/);
    assert.match(mobileData.paymentHtml, /quit_url/);
  } finally {
    await wapSupportedSrv.close();
  }

  // 3. Mobile request when WAP is NOT signed falls back cleanly to alipay.trade.page.pay
  const wapFallbackSrv = await startWebpayServer({
    config,
    execHandler: async () => ({ code: '10000' }),
    probeWapPay: async () => ({ supported: false, reason: 'WAP_NOT_SIGNED' }),
  });
  try {
    const fallbackRes = await fetch(`${wapFallbackSrv.baseUrl}/api/webpay/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Id': 'mobile_fallback_1234567890',
      },
      body: JSON.stringify({ packageId: 'device-pass', clientType: 'mobile' }),
    });
    assert.equal(fallbackRes.status, 200);
    const fallbackData = await fallbackRes.json();
    assert.equal(fallbackData.paymentChannel, 'page');
    assert.equal(fallbackData.paymentMethod, 'alipay.trade.page.pay');
    assert.equal(fallbackData.wapSupport?.supported, false);
    assert.equal(fallbackData.wapSupport?.reason, 'WAP_NOT_SIGNED');
    assert.match(fallbackData.paymentHtml, /method=alipay\.trade\.page\.pay/);
  } finally {
    await wapFallbackSrv.close();
  }
});

