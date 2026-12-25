import { serve } from '@miauwatch/contract';

import { createHost } from './host';
import { logger } from './logger';

const SCOPE = 'MediaCatalog';

/**
 * Boot sequence. The server binds immediately so /health and the management
 * control plane (`/_c`) are reachable in every lifecycle state — the main app configures
 * this service through them, possibly before anything else is up. The catalog data
 * plane attaches after a successful main-app configuration apply or a local
 * env/file configuration reload (standalone mode). Workers are broker-optional and
 * retried in the background.
 */

const { service, env, close } = createHost();
const server = await serve(service, { hostname: env.host, port: env.port });

logger.info(SCOPE, `Media catalog service listening on http://${env.host}:${env.port}`);

let shutdownPromise: Promise<void> | undefined;
let exitCode = 0;
const shutdown = (signal: string, code = 0): Promise<void> => {
  exitCode = Math.max(exitCode, code);
  shutdownPromise ??= (async () => {
    logger.info(SCOPE, `Received ${signal}, shutting down...`);
    try {
      await server.stop();
      await close();
    } catch (error) {
      exitCode = 1;
      logger.error(SCOPE, 'Shutdown failed', error);
    }
    process.exit(exitCode);
  })();
  return shutdownPromise;
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('uncaughtException', error => {
  logger.error(SCOPE, 'Uncaught exception', error);
  void shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', reason => {
  logger.error(SCOPE, 'Unhandled rejection', reason);
});
