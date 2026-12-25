import { serve } from '@miauwatch/contract';

import { createHost } from './host';

const PORT = Number(process.env.SOURCES_PORT ?? 3003);
const HOST = process.env.SOURCES_HOST ?? '0.0.0.0';
const { service } = createHost();
const server = await serve(service, { hostname: HOST, port: PORT });
console.info(`Sources listening on http://${HOST}:${server.port}`);

let stopping = false;
/** Stop the server (which also stops the service); repeated calls do nothing. */
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.info(`Sources received ${signal}, shutting down`);
  await server.stop();
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
