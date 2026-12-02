import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from '../index.js';
import { SqliteOrderRepository } from '../orderRepository.js';
import { base64UrlDecode, base64UrlEncode } from '../a2mProtocol.js';
import { loadConfig, SANDBOX_GATEWAY, PRODUCTION_GATEWAY, SANDBOX_SERVICE_ID } from '../config.js';

const { privateKey: testPrivateKeyObj, publicKey: testPublicKeyObj } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const TEST_PKCS1_RAW = testPrivateKeyObj
  .export({ type: 'pkcs1', format: 'der' })
  .toString('base64');
const TEST_PUBLIC_RAW = testPublicKeyObj
  .export({ type: 'spki', format: 'der' })
  .toString('base64');

function makeConfig(overrides = {}) {
  return {
    port: 0,
    alipay: {
      mode: 'sandbox',
      appId: '9021000000000001',
      privateKey: TEST_PKCS1_RAW,
      merchantPrivateKey: TEST_PKCS1_RAW,
      alipayPublicKey: TEST_PUBLIC_RAW,
      gateway: SANDBOX_GATEWAY,
      sellerId: '2088100000000001',
      sellerName: '测试商户',
      serviceId: SANDBOX_SERVICE_ID,
      keyType: 'PKCS1',
      signType: 'RSA2',
      ...(overrides.alipay || {}),
    },
    resource: {
      path: '/api/a2m/constellation-blessing',
      goodsName: '圣诞星愿 3D 祝福定制服务',
      amount: '0.01',
      currency: 'CNY',
      ...(overrides.resource || {}),
    },
    dbPath: ':memory:',
  };
}

async function startTestServer({ config, alipaySdk }) {
  const repo = new SqliteOrderRepository(':memory:');
  const { app } = createApp({ config, orderRepository: repo, alipaySdk });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    repo,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          repo.close();
          resolve();
        });
      }),
  };
}

function makeProofHeader({ tradeNo, paymentProof = 'proof_token_123', clientSession = 'sess_1' }) {
  return base64UrlEncode(
    JSON.stringify({
      protocol: {
        trade_no: tradeNo,
        payment_proof: paymentProof,
      },
      method: {
        client_session: clientSession,
      },
    })
  );
}

test('returns 402 with valid Payment-Needed header and RSA2 signature when Payment-Proof is absent', async () => {
  const config = makeConfig();
  const fakeSdk = { exec: async () => { throw new Error('Should not call SDK on 402'); } };
  const srv = await startTestServer({ config, alipaySdk: fakeSdk });
  try {
    const res = await fetch(`${srv.baseUrl}${config.resource.path}`);
    assert.equal(res.status, 402);
    const header = res.headers.get('payment-needed');
    assert.ok(header, 'Payment-Needed header must be present');
    const bill = JSON.parse(base64UrlDecode(header));
    assert.equal(bill.protocol.currency, 'CNY');
    assert.equal(bill.protocol.amount, '0.01');
    assert.equal(bill.protocol.resource_id, config.resource.path);
    assert.equal(bill.protocol.seller_sign_type, 'RSA2');
    assert.equal(bill.protocol.seller_unique_id, config.alipay.sellerId);
    assert.equal(bill.method.service_id, SANDBOX_SERVICE_ID);
    assert.equal(bill.method.seller_unique_id_key, 'seller_id');

    const signContent = [
      `amount=${bill.protocol.amount}`,
      `currency=${bill.protocol.currency}`,
      `goods_name=${bill.method.goods_name}`,
      `out_trade_no=${bill.protocol.out_trade_no}`,
      `pay_before=${bill.protocol.pay_before}`,
      `resource_id=${bill.protocol.resource_id}`,
      `seller_id=${bill.method.seller_id}`,
      `service_id=${bill.method.service_id}`,
    ].join('&');

    const verified = crypto
      .createVerify('RSA-SHA256')
      .update(signContent, 'utf8')
      .verify(testPublicKeyObj, bill.protocol.seller_signature, 'base64');
    assert.equal(verified, true, 'seller_signature must verify with merchant public key');
  } finally {
    await srv.close();
  }
});

test('enforces strict amount, resource, trade_no replay, retryable fulfillment confirm, and idempotency', async () => {
  const config = makeConfig();
  let verifyResult = null;
  let confirmShouldSucceed = false;
  let confirmCalls = 0;

  const fakeSdk = {
    exec: async (method) => {
      if (method === 'alipay.aipay.agent.payment.verify') {
        return verifyResult;
      }
      if (method === 'alipay.aipay.agent.fulfillment.confirm') {
        confirmCalls += 1;
        return confirmShouldSucceed
          ? { code: '10000', msg: 'Success' }
          : { code: '40004', sub_code: 'ACQ.SYSTEM_ERROR', sub_msg: 'temporary error' };
      }
      throw new Error(`Unexpected SDK method: ${method}`);
    },
  };

  const srv = await startTestServer({ config, alipaySdk: fakeSdk });
  try {
    // 1. Get bill
    const r402 = await fetch(`${srv.baseUrl}${config.resource.path}`);
    assert.equal(r402.status, 402);
    const bill = JSON.parse(base64UrlDecode(r402.headers.get('payment-needed')));
    const outTradeNo = bill.protocol.out_trade_no;

    // 2. Amount mismatch must return 402
    verifyResult = {
      code: '10000',
      active: true,
      trade_no: '202612020001',
      out_trade_no: outTradeNo,
      amount: '9.99',
      resource_id: config.resource.path,
    };
    const rBadAmount = await fetch(`${srv.baseUrl}${config.resource.path}`, {
      headers: { 'Payment-Proof': makeProofHeader({ tradeNo: '202612020001' }) },
    });
    assert.equal(rBadAmount.status, 402);

    // 3. Resource mismatch must return 402
    verifyResult = {
      code: '10000',
      active: true,
      trade_no: '202612020001',
      out_trade_no: outTradeNo,
      amount: '0.01',
      resource_id: '/api/other/resource',
    };
    const rBadResource = await fetch(`${srv.baseUrl}${config.resource.path}`, {
      headers: { 'Payment-Proof': makeProofHeader({ tradeNo: '202612020001' }) },
    });
    assert.equal(rBadResource.status, 402);

    // 4. Valid verify but fulfillment confirm fails -> 502 and persists PENDING_CONFIRM
    verifyResult = {
      code: '10000',
      active: true,
      trade_no: '202612020001',
      out_trade_no: outTradeNo,
      amount: '0.01',
      resource_id: config.resource.path,
    };
    const rConfirmFail = await fetch(`${srv.baseUrl}${config.resource.path}`, {
      headers: { 'Payment-Proof': makeProofHeader({ tradeNo: '202612020001' }) },
    });
    assert.equal(rConfirmFail.status, 502);
    const pendingOrder = await srv.repo.findByOutTradeNo(outTradeNo);
    assert.equal(pendingOrder.fulfillStatus, 'PENDING_CONFIRM');
    const firstGeneratedResource = pendingOrder.serviceResult;

    // 5. Retry confirm succeeds -> 200 with exact same persisted resource
    confirmShouldSucceed = true;
    const rRetry = await fetch(`${srv.baseUrl}${config.resource.path}`, {
      headers: { 'Payment-Proof': makeProofHeader({ tradeNo: '202612020001' }) },
    });
    assert.equal(rRetry.status, 200);
    const bodyRetry = await rRetry.json();
    assert.equal(bodyRetry.content, firstGeneratedResource);
    assert.equal(bodyRetry.already_fulfilled, false);
    assert.equal(confirmCalls, 2);

    // 6. Repeat request with same Payment-Proof -> 200 idempotent, no extra confirm call
    const rRepeat = await fetch(`${srv.baseUrl}${config.resource.path}`, {
      headers: { 'Payment-Proof': makeProofHeader({ tradeNo: '202612020001' }) },
    });
    assert.equal(rRepeat.status, 200);
    const bodyRepeat = await rRepeat.json();
    assert.equal(bodyRepeat.already_fulfilled, true);
    assert.equal(bodyRepeat.content, firstGeneratedResource);
    assert.equal(confirmCalls, 2);

    // 7. Replaying same trade_no against a second order must return 402
    const rSecond402 = await fetch(`${srv.baseUrl}${config.resource.path}`);
    const bill2 = JSON.parse(base64UrlDecode(rSecond402.headers.get('payment-needed')));
    verifyResult = {
      code: '10000',
      active: true,
      trade_no: '202612020001',
      out_trade_no: bill2.protocol.out_trade_no,
      amount: '0.01',
      resource_id: config.resource.path,
    };
    const rReplay = await fetch(`${srv.baseUrl}${config.resource.path}`, {
      headers: { 'Payment-Proof': makeProofHeader({ tradeNo: '202612020001' }) },
    });
    assert.equal(rReplay.status, 402);
  } finally {
    await srv.close();
  }
});

test('production mode rejects missing verify amount and refuses sandbox serviceId', async () => {
  assert.throws(() => {
    loadConfig({
      ALIPAY_ENV: 'production',
      ALIPAY_APP_ID: '2021000000000001',
      ALIPAY_PRIVATE_KEY: TEST_PKCS1_RAW,
      ALIPAY_PUBLIC_KEY: TEST_PUBLIC_RAW,
      ALIPAY_SELLER_ID: '2088100000000001',
      ALIPAY_SERVICE_ID: SANDBOX_SERVICE_ID,
      ALIPAY_GATEWAY: PRODUCTION_GATEWAY,
    });
  }, /api_mock_service_id/);

  const prodConfig = makeConfig({
    alipay: {
      mode: 'production',
      gateway: PRODUCTION_GATEWAY,
      serviceId: 'prod_real_service_id',
    },
  });

  const fakeSdk = {
    exec: async (method) => {
      if (method === 'alipay.aipay.agent.payment.verify') {
        return {
          code: '10000',
          active: true,
          trade_no: '202612020099',
          out_trade_no: currentOutTradeNo,
          // intentionally omit amount in production mode
          resource_id: prodConfig.resource.path,
        };
      }
      throw new Error(`Unexpected SDK method: ${method}`);
    },
  };

  let currentOutTradeNo = '';
  const srv = await startTestServer({ config: prodConfig, alipaySdk: fakeSdk });
  try {
    const r402 = await fetch(`${srv.baseUrl}${prodConfig.resource.path}`);
    const bill = JSON.parse(base64UrlDecode(r402.headers.get('payment-needed')));
    currentOutTradeNo = bill.protocol.out_trade_no;

    const rMissingAmt = await fetch(`${srv.baseUrl}${prodConfig.resource.path}`, {
      headers: { 'Payment-Proof': makeProofHeader({ tradeNo: '202612020099' }) },
    });
    assert.equal(rMissingAmt.status, 402);
  } finally {
    await srv.close();
  }
});
