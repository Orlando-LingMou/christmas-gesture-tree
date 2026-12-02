import crypto from 'node:crypto';
import { AlipaySdk } from 'alipay-sdk';
import { isExactSandboxMode } from './config.js';
import {
  amountsEqual,
  base64UrlEncode,
  formatISO8601WithTimezone,
  generateSellerSignature,
  normalizeAmount,
  parsePaymentProofHeader,
} from './a2mProtocol.js';

export function createAlipaySdkClient(config) {
  return new AlipaySdk({
    appId: config.alipay.appId,
    privateKey: config.alipay.privateKey,
    alipayPublicKey: config.alipay.alipayPublicKey,
    gateway: config.alipay.gateway,
    keyType: config.alipay.keyType,
    signType: config.alipay.signType,
    timeout: 30000,
  });
}

function generateConstellationResource(resourceId, outTradeNo) {
  return JSON.stringify({
    status: 'success',
    service_type: 'CHRISTMAS_CONSTELLATION_BLESSING',
    resource_id: resourceId,
    out_trade_no: outTradeNo,
    blessing: {
      headline: '星河长明，圣诞喜乐',
      subline: '愿这棵粒子圣诞树为你点亮冬日星愿',
      palette: ['#D4AF37', '#C41E3A', '#1E7F4F', '#E6F2FF'],
      aurora_intensity: 0.85,
      starlight_density: 1200,
    },
    generated_at: formatISO8601WithTimezone(new Date()),
  });
}

export function createA2MService({ config, orderRepository, alipaySdk }) {
  const requiredMethods = [
    'createPending',
    'findByOutTradeNo',
    'findByTradeNo',
    'prepareFulfillment',
    'markFulfilled',
  ];
  if (!orderRepository || requiredMethods.some((name) => typeof orderRepository[name] !== 'function')) {
    throw new Error(`orderRepository must implement: ${requiredMethods.join(', ')}`);
  }

  const sdk = alipaySdk || createAlipaySdkClient(config);

  function sendSuccessfulResource(res, tradeNo, outTradeNo, resourceId, serviceResult, alreadyFulfilled) {
    res.set(
      'Payment-Validation',
      base64UrlEncode(
        JSON.stringify({
          trade_no: tradeNo,
          out_trade_no: outTradeNo,
          validated: true,
          resource_id: resourceId,
        })
      )
    );
    return res.status(200).json({
      resource_id: resourceId,
      content: serviceResult,
      trade_no: tradeNo,
      out_trade_no: outTradeNo,
      already_fulfilled: alreadyFulfilled,
      fulfillment_confirmed: true,
    });
  }

  async function sendFulfillmentConfirm(tradeNo) {
    if (!tradeNo) {
      return false;
    }
    try {
      const response = await sdk.exec('alipay.aipay.agent.fulfillment.confirm', {
        bizContent: {
          trade_no: tradeNo,
        },
      });
      const responseData =
        response?.alipay_aipay_agent_fulfillment_confirm_response || response;
      if (responseData?.code === '10000' || responseData?.code === 10000) {
        return true;
      }
      const errorCode = responseData?.sub_code || responseData?.subCode || responseData?.code;
      const errorMessage = responseData?.sub_msg || responseData?.subMsg || responseData?.msg || '履约确认失败';
      console.error(`Fulfillment confirm rejected: tradeNo=${tradeNo}, code=${errorCode}, msg=${errorMessage}`);
      return false;
    } catch (error) {
      console.error(`Fulfillment confirm error: tradeNo=${tradeNo}, error=${error.message}`);
      return false;
    }
  }

  async function createPaymentRequiredResponse(req, res) {
    try {
      const outTradeNo = `ORDER_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const amount = normalizeAmount(config.resource.amount);
      if (!amount) {
        throw new Error(`Invalid configured resource amount: ${config.resource.amount}`);
      }
      const currency = config.resource.currency;
      const resourceId = config.resource.path;
      const goodsName = config.resource.goodsName;

      const payBefore = new Date(Date.now() + 30 * 60 * 1000);
      const payBeforeStr = formatISO8601WithTimezone(payBefore);

      const sellerSignature = generateSellerSignature(
        {
          amount,
          currency,
          goods_name: goodsName,
          out_trade_no: outTradeNo,
          pay_before: payBeforeStr,
          resource_id: resourceId,
          seller_id: config.alipay.sellerId,
          service_id: config.alipay.serviceId,
        },
        config.alipay.merchantPrivateKey
      );

      await orderRepository.createPending({
        outTradeNo,
        amount,
        currency,
        resourceId,
        goodsName,
        payBefore: payBeforeStr,
        orderStatus: 'PENDING_PAYMENT',
        fulfillStatus: 'UNFULFILLED',
      });

      const paymentNeeded = {
        protocol: {
          out_trade_no: outTradeNo,
          amount,
          currency,
          resource_id: resourceId,
          pay_before: payBeforeStr,
          seller_signature: sellerSignature,
          seller_sign_type: 'RSA2',
          seller_unique_id: config.alipay.sellerId,
        },
        method: {
          seller_name: config.alipay.sellerName,
          seller_id: config.alipay.sellerId,
          seller_app_id: config.alipay.appId,
          goods_name: goodsName,
          seller_unique_id_key: 'seller_id',
          service_id: config.alipay.serviceId,
        },
      };

      const paymentNeededEncoded = base64UrlEncode(JSON.stringify(paymentNeeded));
      res.set('Payment-Needed', paymentNeededEncoded);
      return res.status(402).json({
        code: 'Payment-Needed',
        message: '需要支付',
        out_trade_no: outTradeNo,
        amount,
        currency,
        resource_id: resourceId,
        goods_name: goodsName,
      });
    } catch (error) {
      console.error('Failed to create 402 payment bill:', error.message);
      return res.status(500).json({
        code: 'CREATE_ORDER_ERROR',
        message: '创建支付账单失败',
      });
    }
  }

  async function verifyPaymentAndDeliverResource(req, res, paymentProofHeader) {
    try {
      let parsedProof;
      try {
        parsedProof = parsePaymentProofHeader(paymentProofHeader);
      } catch (error) {
        console.error('Failed to parse Payment-Proof header:', error.message);
        return createPaymentRequiredResponse(req, res);
      }

      if (!parsedProof) {
        return createPaymentRequiredResponse(req, res);
      }

      const { paymentProofValue, tradeNo, clientSession } = parsedProof;
      const verifyBizContent = {
        payment_proof: paymentProofValue,
        trade_no: tradeNo,
      };
      if (clientSession) {
        verifyBizContent.client_session = clientSession;
      }

      const verifyResponse = await sdk.exec('alipay.aipay.agent.payment.verify', {
        bizContent: verifyBizContent,
      });

      const responseData =
        verifyResponse?.alipay_aipay_agent_payment_verify_response || verifyResponse;

      if (responseData?.code !== '10000' && responseData?.code !== 10000) {
        const errorMessage =
          responseData?.sub_msg || responseData?.subMsg || responseData?.msg || '支付凭证验证失败';
        console.error('Alipay payment.verify rejected:', errorMessage);
        return createPaymentRequiredResponse(req, res);
      }

      const returnedTradeNo = responseData.trade_no || responseData.tradeNo || '';
      const verifyOutTradeNo = responseData.out_trade_no || responseData.outTradeNo || '';
      const returnedAmount = responseData.amount;
      const returnedResourceId = responseData.resource_id || responseData.resourceId || '';
      const active = responseData.active;

      const order = verifyOutTradeNo
        ? await orderRepository.findByOutTradeNo(verifyOutTradeNo)
        : null;
      const sandboxMode = isExactSandboxMode(config);
      const verifyTradeNo = returnedTradeNo || (sandboxMode ? tradeNo : '');
      const amountMissing =
        returnedAmount === undefined || returnedAmount === null || returnedAmount === '';
      // Exact sandbox mode fallback only when verify response omits amount; production strictly rejects missing amount.
      const verifyAmount = amountMissing && sandboxMode && order ? order.amount : returnedAmount;
      const resourceIdVerified =
        returnedResourceId || (sandboxMode && order ? order.resourceId : '');

      if (
        active !== true ||
        !verifyTradeNo ||
        verifyTradeNo !== tradeNo ||
        !verifyOutTradeNo ||
        !resourceIdVerified
      ) {
        return createPaymentRequiredResponse(req, res);
      }

      const existingByTradeNo = await orderRepository.findByTradeNo(verifyTradeNo);
      if (existingByTradeNo && existingByTradeNo.outTradeNo !== verifyOutTradeNo) {
        return createPaymentRequiredResponse(req, res);
      }

      const amountMatches = Boolean(order) && amountsEqual(order.amount, verifyAmount);
      const resourceMatches =
        Boolean(order) &&
        order.resourceId === resourceIdVerified &&
        resourceIdVerified === config.resource.path;
      const fulfillmentInProgress =
        Boolean(order) && ['PENDING_CONFIRM', 'FULFILLED'].includes(order.fulfillStatus);
      const orderUsable =
        Boolean(order) &&
        order.currency === 'CNY' &&
        ['PENDING_PAYMENT', 'PAID'].includes(order.orderStatus) &&
        ['UNFULFILLED', 'PENDING_CONFIRM', 'FULFILLED'].includes(order.fulfillStatus) &&
        (fulfillmentInProgress || Date.parse(order.payBefore) > Date.now());

      if (!amountMatches || !resourceMatches || !orderUsable) {
        return createPaymentRequiredResponse(req, res);
      }

      const fulfillment = await orderRepository.prepareFulfillment({
        outTradeNo: verifyOutTradeNo,
        tradeNo: verifyTradeNo,
        expectedAmount: normalizeAmount(verifyAmount),
        expectedResourceId: resourceIdVerified,
        createResource: () => generateConstellationResource(resourceIdVerified, verifyOutTradeNo),
      });

      if (!fulfillment || !['PENDING_CONFIRM', 'FULFILLED'].includes(fulfillment.state)) {
        return createPaymentRequiredResponse(req, res);
      }

      if (fulfillment.state === 'FULFILLED') {
        return sendSuccessfulResource(
          res,
          verifyTradeNo,
          verifyOutTradeNo,
          resourceIdVerified,
          fulfillment.serviceResult,
          true
        );
      }

      const fulfillmentConfirmed = await sendFulfillmentConfirm(verifyTradeNo);
      if (!fulfillmentConfirmed) {
        return res.status(502).json({
          code: 'FULFILLMENT_CONFIRM_FAILED',
          message: '资源已生成但履约确认失败，请稍后使用同一 Payment-Proof 重试',
        });
      }

      await orderRepository.markFulfilled(verifyOutTradeNo, verifyTradeNo);
      return sendSuccessfulResource(
        res,
        verifyTradeNo,
        verifyOutTradeNo,
        resourceIdVerified,
        fulfillment.serviceResult,
        false
      );
    } catch (error) {
      console.error('Payment verification error:', error.message);
      return res.status(500).json({
        code: 'VERIFY_FAILED',
        message: '支付凭证验证失败',
      });
    }
  }

  async function handleResourceRequest(req, res) {
    const rawHeader = req.headers['payment-proof'];
    const paymentProof = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!paymentProof || String(paymentProof).trim() === '') {
      return createPaymentRequiredResponse(req, res);
    }
    return verifyPaymentAndDeliverResource(req, res, String(paymentProof));
  }

  return {
    handleResourceRequest,
    createPaymentRequiredResponse,
    verifyPaymentAndDeliverResource,
    sendFulfillmentConfirm,
  };
}
