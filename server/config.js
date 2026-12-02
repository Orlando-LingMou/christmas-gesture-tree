import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const SANDBOX_GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
export const PRODUCTION_GATEWAY = 'https://openapi.alipay.com/gateway.do';
export const SANDBOX_SERVICE_ID = 'api_mock_service_id';

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required Alipay A2M configuration field: ${fieldName}`);
  }
  return value.trim();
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

  return {
    appId: requireNonEmptyString(primaryApp?.appId, 'appIds[0].appId'),
    privateKey: requireNonEmptyString(primaryApp?.appPrivatePkcsKey, 'appIds[0].appPrivatePkcsKey'),
    alipayPublicKey: requireNonEmptyString(primaryApp?.alipayPublicKey, 'appIds[0].alipayPublicKey'),
    sellerId: requireNonEmptyString(partner?.userId, 'sandboxAccounts.partner.userId'),
    sellerName:
      (typeof partner?.userName === 'string' && partner.userName.trim()) ||
      (typeof parsed?.sandboxName === 'string' && parsed.sandboxName.trim()) ||
      '圣诞星愿按量付费商户',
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
    const serviceId = requireNonEmptyString(env.ALIPAY_SERVICE_ID, 'ALIPAY_SERVICE_ID');
    if (serviceId === SANDBOX_SERVICE_ID) {
      throw new Error('Production mode cannot use sandbox serviceId (api_mock_service_id).');
    }
    const privateKey = requireNonEmptyString(env.ALIPAY_PRIVATE_KEY, 'ALIPAY_PRIVATE_KEY');
    alipay = {
      mode: 'production',
      appId: requireNonEmptyString(env.ALIPAY_APP_ID, 'ALIPAY_APP_ID'),
      privateKey,
      merchantPrivateKey: privateKey,
      alipayPublicKey: requireNonEmptyString(env.ALIPAY_PUBLIC_KEY, 'ALIPAY_PUBLIC_KEY'),
      gateway,
      sellerId: requireNonEmptyString(env.ALIPAY_SELLER_ID, 'ALIPAY_SELLER_ID'),
      sellerName: (env.ALIPAY_SELLER_NAME || '圣诞星愿按量付费商户').trim(),
      serviceId,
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
  };
}
