import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const SANDBOX_GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
export const PRODUCTION_GATEWAY = 'https://openapi.alipay.com/gateway.do';
export const SANDBOX_SERVICE_ID = 'api_mock_service_id';
export const DEFAULT_FRONTEND_URL = 'https://orlando-lingmou.github.io/christmas-gesture-tree/';

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required Alipay configuration field: ${fieldName}`);
  }
  return value.trim();
}

function validateHttpUrl(value, fieldName) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid URL for ${fieldName}: ${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${fieldName} must use http or https protocol`);
  }
  if (/\s/.test(value)) {
    throw new Error(`${fieldName} must not contain whitespace`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'your-domain.com' || hostname === 'example.com' || hostname.endsWith('.example.com')) {
    throw new Error(`${fieldName} must not use a placeholder domain (${hostname})`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

function readSandboxFile(sandboxFilePath) {
  let stat;
  try {
    stat = fs.lstatSync(sandboxFilePath);
  } catch (error) {
    throw new Error(`Unable to access sandbox configuration at ${sandboxFilePath}: ${error.message}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Sandbox configuration must be a regular file: ${sandboxFilePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(sandboxFilePath, 'utf8'));
  } catch (error) {
    throw new Error(`Failed to parse sandbox configuration JSON: ${error.message}`);
  }
  const primaryApp = Array.isArray(parsed?.appIds) ? parsed.appIds[0] : null;
  const partner = parsed?.sandboxAccounts?.partner;
  const sellerEmailCandidate = partner?.email || partner?.account || partner?.logonId || '';

  return {
    appId: requireNonEmptyString(primaryApp?.appId, 'appIds[0].appId'),
    privateKey: requireNonEmptyString(primaryApp?.appPrivatePkcsKey, 'appIds[0].appPrivatePkcsKey'),
    alipayPublicKey: requireNonEmptyString(primaryApp?.alipayPublicKey, 'appIds[0].alipayPublicKey'),
    sellerId: requireNonEmptyString(partner?.userId, 'sandboxAccounts.partner.userId'),
    sellerEmail: typeof sellerEmailCandidate === 'string' ? sellerEmailCandidate.trim() : '',
    sellerName:
      (typeof partner?.userName === 'string' && partner.userName.trim()) ||
      (typeof parsed?.sandboxName === 'string' && parsed.sandboxName.trim()) ||
      '圣诞星愿商户',
  };
}

export function isExactSandboxMode(config) {
  return (
    config?.alipay?.gateway === SANDBOX_GATEWAY &&
    config?.alipay?.serviceId === SANDBOX_SERVICE_ID
  );
}

export function loadConfig(env = process.env) {
  const mode = (env.ALIPAY_ENV || 'sandbox').trim().toLowerCase();
  if (mode !== 'sandbox' && mode !== 'production') {
    throw new Error(`Invalid ALIPAY_ENV: ${mode}. Expected "sandbox" or "production".`);
  }

  let alipay;
  if (mode === 'production') {
    const gateway = (env.ALIPAY_GATEWAY || PRODUCTION_GATEWAY).trim();
    if (gateway === SANDBOX_GATEWAY) {
      throw new Error('Production mode cannot use the Alipay sandbox gateway.');
    }
    const rawServiceId = typeof env.ALIPAY_SERVICE_ID === 'string' ? env.ALIPAY_SERVICE_ID.trim() : '';
    if (rawServiceId === SANDBOX_SERVICE_ID) {
      throw new Error('Production mode cannot use sandbox serviceId (api_mock_service_id).');
    }
    const privateKey = requireNonEmptyString(env.ALIPAY_PRIVATE_KEY, 'ALIPAY_PRIVATE_KEY');
    const sellerId = typeof env.ALIPAY_SELLER_ID === 'string' ? env.ALIPAY_SELLER_ID.trim() : '';
    const sellerEmail = typeof env.ALIPAY_SELLER_EMAIL === 'string' ? env.ALIPAY_SELLER_EMAIL.trim() : '';
    if (!sellerId && !sellerEmail) {
      throw new Error('Missing required Alipay configuration field: ALIPAY_SELLER_ID (or ALIPAY_SELLER_EMAIL)');
    }
    alipay = {
      mode: 'production',
      appId: requireNonEmptyString(env.ALIPAY_APP_ID, 'ALIPAY_APP_ID'),
      privateKey,
      merchantPrivateKey: privateKey,
      alipayPublicKey: requireNonEmptyString(env.ALIPAY_PUBLIC_KEY, 'ALIPAY_PUBLIC_KEY'),
      gateway,
      sellerId,
      sellerEmail,
      sellerName: (env.ALIPAY_SELLER_NAME || '圣诞星愿商户').trim(),
      serviceId: rawServiceId,
      keyType: 'PKCS1',
      signType: 'RSA2',
    };
  } else {
    const sandboxConfigPath = path.join(PROJECT_ROOT, '.alipay-sandbox.json');
    const sandbox = readSandboxFile(sandboxConfigPath);
    const gateway = (env.ALIPAY_GATEWAY || SANDBOX_GATEWAY).trim();
    if (gateway !== SANDBOX_GATEWAY) {
      throw new Error('Sandbox mode must use the Alipay sandbox gateway.');
    }
    const serviceId = (env.ALIPAY_SERVICE_ID || SANDBOX_SERVICE_ID).trim();
    if (serviceId !== SANDBOX_SERVICE_ID) {
      throw new Error('Sandbox mode must use serviceId=api_mock_service_id.');
    }
    alipay = {
      mode: 'sandbox',
      configSource: sandboxConfigPath,
      appId: sandbox.appId,
      privateKey: sandbox.privateKey,
      merchantPrivateKey: sandbox.privateKey,
      alipayPublicKey: sandbox.alipayPublicKey,
      gateway,
      sellerId: sandbox.sellerId,
      sellerEmail: (env.ALIPAY_SELLER_EMAIL || sandbox.sellerEmail || '').trim(),
      sellerName: (env.ALIPAY_SELLER_NAME || sandbox.sellerName).trim(),
      serviceId,
      keyType: 'PKCS1',
      signType: 'RSA2',
    };
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }

  const defaultHost =
    mode === 'production' || env.RENDER || env.RAILWAY_ENVIRONMENT || env.FLY_APP_NAME
      ? '0.0.0.0'
      : '127.0.0.1';
  const host = (env.HOST || defaultHost).trim();

  const browserHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const rawPublicBase = (
    env.WEBPAY_BASE_URL ||
    env.APP_BASE_URL ||
    env.RENDER_EXTERNAL_URL ||
    ''
  ).trim();
  const publicBaseUrl = rawPublicBase
    ? validateHttpUrl(rawPublicBase, 'WEBPAY_BASE_URL')
    : `http://${browserHost}:${port}`;

  const payPath = '/pay';
  const returnPath = '/pay/return';
  const notifyPath = '/api/alipay/notify';

  const rawReturnUrl = (env.ALIPAY_RETURN_URL || '').trim();
  const returnUrl = rawReturnUrl
    ? validateHttpUrl(rawReturnUrl, 'ALIPAY_RETURN_URL')
    : `${publicBaseUrl}${returnPath}`;

  const rawNotifyUrl = (env.ALIPAY_NOTIFY_URL || '').trim();
  const notifyUrl = rawNotifyUrl
    ? validateHttpUrl(rawNotifyUrl, 'ALIPAY_NOTIFY_URL')
    : mode === 'production' && rawPublicBase.startsWith('https://')
      ? `${publicBaseUrl}${notifyPath}`
      : '';

  const rawFrontendUrl = (env.FRONTEND_URL || DEFAULT_FRONTEND_URL).trim();
  const frontendUrl = validateHttpUrl(rawFrontendUrl, 'FRONTEND_URL') + '/';

  const devicePassSecret =
    (typeof env.PASS_SIGNING_SECRET === 'string' && env.PASS_SIGNING_SECRET.trim()) ||
    crypto
      .createHmac('sha256', alipay.privateKey)
      .update(`christmas-gesture-tree:device-pass:v1:${alipay.appId}`)
      .digest('hex');

  const reconcileIntervalMs =
    env.WEBPAY_RECONCILE_INTERVAL_MS !== undefined
      ? Number(env.WEBPAY_RECONCILE_INTERVAL_MS)
      : 15000;

  const rawMobileMode = (env.ALIPAY_WEBPAY_MOBILE_MODE || 'auto').trim().toLowerCase();
  const mobileMode =
    rawMobileMode === 'wap' || rawMobileMode === 'page' || rawMobileMode === 'auto'
      ? rawMobileMode
      : 'auto';

  return {
    host,
    port,
    alipay,
    resource: {
      path: (env.A2M_RESOURCE_PATH || '/api/a2m/constellation-blessing').trim(),
      goodsName: (env.A2M_GOODS_NAME || '圣诞星愿 3D 祝福定制服务').trim(),
      amount: (env.A2M_AMOUNT || '0.10').trim(),
      currency: 'CNY',
    },
    dbPath: env.A2M_DB_PATH
      ? path.resolve(PROJECT_ROOT, env.A2M_DB_PATH)
      : path.join(PROJECT_ROOT, 'data', 'a2m-orders.sqlite'),
    webpay: {
      publicBaseUrl,
      payPath,
      returnPath,
      notifyPath,
      payUrl: `${publicBaseUrl}${payPath}`,
      returnUrl,
      notifyUrl,
      frontendUrl,
      devicePassSecret,
      mobileMode,
      dbPath: env.WEBPAY_DB_PATH
        ? path.resolve(PROJECT_ROOT, env.WEBPAY_DB_PATH)
        : path.join(PROJECT_ROOT, 'data', 'webpay-orders.sqlite'),
      reconcileIntervalMs:
        Number.isFinite(reconcileIntervalMs) && reconcileIntervalMs >= 0
          ? reconcileIntervalMs
          : 15000,
    },
  };
}
