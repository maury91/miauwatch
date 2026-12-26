import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { serve } from '@miauwatch/contract';
import { registerBroker, registerHost } from '../../backend/src/services/remote/hosted.ts';

const env = process.env;
const standalone = process.argv.includes('--standalone');
const root = resolve(env.DATA_DIR || 'data');
const services = standalone ? join(root, 'services') : '/app/data';
env.DATA_DIR = root;
env.CATALOG_DATA_DIR = join(services, 'catalog');
env.LIST_SERVICE_DATA_DIR = join(services, 'list-service');
env.BUNQUEUE_HOST = '127.0.0.1';
env.BUNQUEUE_TOKEN ||= randomBytes(32).toString('hex');
if (standalone) {
  env.MIAUWATCH_BIND_HOST ||= '127.0.0.1';
  env.SERVICE_TOKEN ||= randomBytes(32).toString('hex');
  env.SOURCES_DATA_DIR = join(services, 'sources');
  env.MEDIA_LOAD_DATA_DIR = join(services, 'media-load');
  env.DOWNLOAD_PATH ||= join(root, 'downloads');
  env.MEDIA_LOAD_DEFAULT_DOWNLOAD_PATH = env.DOWNLOAD_PATH;
  env.FRONTEND_DIR = resolve('public');
  env.ALLOW_CREATE_ADMIN_ON_FIRST_RUN ??= 'true';
  // It runs in a terminal, where the backend would otherwise ask for each setting before it serves
  // the web app and its first-run wizard.
  env.SETUP_IN_BROWSER ??= 'true';
}

// app.ts shuts down gracefully once it has started; until then a signal just ends the process
// (and, through the exit handler below, the broker).
let started = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    if (!started) process.exit(1);
  });
// Closing the terminal stops the app too. Under nohup the launcher starts it in its own session,
// which a hangup does not reach.
process.on('SIGHUP', () => process.kill(process.pid, 'SIGTERM'));

const queueDir = join(services, 'bunqueue');
mkdirSync(queueDir, { recursive: true });
// AOT executables omit Bun's CLI. Docker ships Bun separately for the broker.
const queue = Bun.spawn(
  standalone
    ? [
        process.execPath,
        '--preload',
        resolve('scripts/app/exit-with-parent.mjs'),
        resolve('bunqueue.js'),
      ]
    : ['/usr/local/bin/bun', resolve('bunqueue.js')],
  {
    env: {
      PATH: env.PATH,
      BUN_BE_BUN: '1',
      HOST: '127.0.0.1',
      DATA_PATH: join(queueDir, 'bunqueue.db'),
      TCP_PORT: env.BUNQUEUE_PORT || '6789',
      HTTP_PORT: env.HTTP_PORT || '6790',
      AUTH_TOKENS: env.BUNQUEUE_TOKEN,
    },
    // A killed app takes the broker with it. In Docker the container's end does that.
    stdin: standalone ? 'pipe' : 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
    // In its own process group, Ctrl+C in a terminal does not reach it: the broker has to outlive
    // the backend's graceful shutdown.
    detached: true,
  }
);
registerBroker({
  host: '127.0.0.1',
  port: Number(env.BUNQUEUE_PORT || '6789'),
  token: env.BUNQUEUE_TOKEN,
});
process.on('exit', () => queue.kill());
queue.exited.then(code => {
  console.error('Bunqueue exited unexpectedly', code);
  process.exit(1);
});

async function host(key, port, module) {
  const { service, close } = module.createHost();
  const server = await serve(service, { hostname: '127.0.0.1', port });
  const url = 'http://127.0.0.1:' + server.port;
  env[key] = url;
  registerHost(url, service, async () => {
    try {
      await server.stop();
    } finally {
      await close?.();
    }
  });
}

await host('CATALOG_SERVICE_URL', 3001, await import('@miauwatch/media-catalog/src/host.ts'));
await host('LIST_SERVICE_URL', 3002, await import('@miauwatch/list-service/src/host.ts'));
if (standalone) {
  await host('SOURCES_SERVICE_URL', 3003, await import('@miauwatch/sources-service/src/host.ts'));
  await host(
    'MEDIA_LOAD_SERVICE_URL',
    3004,
    await import('@miauwatch/media-load-service/src/host.ts')
  );
}
await import('../../backend/src/app.ts');
started = true;
