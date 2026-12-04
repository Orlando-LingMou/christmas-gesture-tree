import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { loadConfig } from './config.js';
import { SqliteOrderRepository } from './orderRepository.js';
import { createA2MService, createAlipaySdkClient } from './a2mService.js';
import { SqliteWebpayRepository } from './webpayRepository.js';
import { createWebpayService } from './webpayService.js';
import { createWebpayRouter } from './webpayRouter.js';

function ensureWebpayConfig(config) {
  if (config.webpay) {
    return config;
  }
  const host = config.host || '127.0.0.1';
  const port = config.port || 3000;
  const browserHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const publicBaseUrl = `http://${browserHost}:${port}`;
  return {
    ...config,
    webpay: {
      publicBaseUrl,
      payPath: '/pay',
      returnPath: '/pay/return',
      notifyPath: '/api/alipay/notify',
      payUrl: `${publicBaseUrl}/pay`,
      returnUrl: `${publicBaseUrl}/pay/return`,
      notifyUrl: '',
      dbPath: config.dbPath === ':memory:' ? ':memory:' : path.join(path.dirname(config.dbPath), 'webpay-orders.sqlite'),
      reconcileIntervalMs: 0,
    },
  };
}

export function createApp({
  config,
  orderRepository,
  webpayRepository,
  alipaySdk,
  probeWapPay,
} = {}) {
  const resolvedConfig = ensureWebpayConfig(config || loadConfig());
  const repository = orderRepository || new SqliteOrderRepository(resolvedConfig.dbPath);
  const wpRepository =
    webpayRepository || new SqliteWebpayRepository(resolvedConfig.webpay.dbPath);
  const sdk = alipaySdk || createAlipaySdkClient(resolvedConfig);
  const a2mService = createA2MService({
    config: resolvedConfig,
    orderRepository: repository,
    alipaySdk: sdk,
  });
  const webpayService = createWebpayService({
    config: resolvedConfig,
    repository: wpRepository,
    alipaySdk: sdk,
    probeWapPay,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  const builtinAllowedOrigins = [
    'https://christmas-tree010.pages.dev',
    'https://orlando-lingmou.github.io',
  ];
  app.use((req, res, next) => {
    const envAllowed = (process.env.CORS_ORIGIN || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const rawAllowed = Array.from(new Set([...builtinAllowedOrigins, ...envAllowed]));
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const isLocalOrigin =
      resolvedConfig.alipay.mode === 'sandbox' &&
      /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(reqOrigin);
    let allowOrigin = rawAllowed[0] || '';
    if (reqOrigin && (rawAllowed.includes(reqOrigin) || rawAllowed.includes('*') || isLocalOrigin)) {
      allowOrigin = reqOrigin;
    }
    if (allowOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Payment-Proof, X-Device-Id');
      res.setHeader('Access-Control-Expose-Headers', 'Payment-Needed, Payment-Validation');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/', (_req, res) => {
    res.status(200).json({
      service: 'christmas-gesture-tree-payment',
      status: 'ok',
      health: '/health',
      webpay_page: resolvedConfig.webpay.payPath,
      webpay_return: resolvedConfig.webpay.returnPath,
      webpay_notify: resolvedConfig.webpay.notifyPath,
      resource_path: resolvedConfig.resource.path,
      amount: resolvedConfig.resource.amount,
      currency: resolvedConfig.resource.currency,
    });
  });

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      mode: resolvedConfig.alipay.mode,
      webpay_page: resolvedConfig.webpay.payPath,
      webpay_return: resolvedConfig.webpay.returnPath,
      resource_path: resolvedConfig.resource.path,
    });
  });

  app.use(
    createWebpayRouter({
      config: resolvedConfig,
      webpayService,
      webpayRepository: wpRepository,
    })
  );

  app.get(resolvedConfig.resource.path, a2mService.handleResourceRequest);

  return {
    app,
    config: resolvedConfig,
    orderRepository: repository,
    webpayRepository: wpRepository,
    webpayService,
  };
}

const isDirectEntry =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectEntry) {
  const { app, config, webpayService } = createApp();
  const server = app.listen(config.port, config.host, () => {
    console.log(
      `Payment server listening on http://${config.host}:${config.port} (mode=${config.alipay.mode})`
    );
    console.log(`WebPay page: ${config.webpay.payUrl}`);
    console.log(`WebPay return_url: ${config.webpay.returnUrl}`);
  });

  let reconcileTimer = null;
  if (config.webpay.reconcileIntervalMs > 0) {
    reconcileTimer = setInterval(() => {
      void webpayService.reconcilePendingOrders();
    }, config.webpay.reconcileIntervalMs);
    reconcileTimer.unref();
  }

  const shutdown = () => {
    if (reconcileTimer) clearInterval(reconcileTimer);
    server.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
