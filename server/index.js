import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { loadConfig } from './config.js';
import { SqliteOrderRepository } from './orderRepository.js';
import { createA2MService, createAlipaySdkClient } from './a2mService.js';

export function createApp({ config, orderRepository, alipaySdk } = {}) {
  const resolvedConfig = config || loadConfig();
  const repository = orderRepository || new SqliteOrderRepository(resolvedConfig.dbPath);
  const sdk = alipaySdk || createAlipaySdkClient(resolvedConfig);
  const a2mService = createA2MService({
    config: resolvedConfig,
    orderRepository: repository,
    alipaySdk: sdk,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use((req, res, next) => {
    const allowedOrigin = (process.env.CORS_ORIGIN || 'https://orlando-lingmou.github.io').trim();
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Payment-Proof');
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
      service: 'christmas-gesture-tree-a2m',
      status: 'ok',
      health: '/health',
      resource_path: resolvedConfig.resource.path,
      amount: resolvedConfig.resource.amount,
      currency: resolvedConfig.resource.currency,
    });
  });

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      mode: resolvedConfig.alipay.mode,
      resource_path: resolvedConfig.resource.path,
    });
  });

  app.get(resolvedConfig.resource.path, a2mService.handleResourceRequest);

  return { app, config: resolvedConfig, orderRepository: repository };
}

const isDirectEntry =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectEntry) {
  const { app, config } = createApp();
  app.listen(config.port, config.host, () => {
    console.log(
      `A2M server listening on http://${config.host}:${config.port}${config.resource.path} (mode=${config.alipay.mode})`
    );
  });
}
