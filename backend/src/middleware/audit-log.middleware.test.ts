jest.mock('@logger');

import { Hono } from 'hono';

import type { Database } from '@database/database';
import type { AuditLog } from '@entities/audit-log.entity';
import { AuditEventType } from '@entities/audit-log.entity';
import { AuthError } from '@errors/auth.errors';
import type { ConfigService } from '@mytypes/configuration';
import { AuditLogService } from '@services/security/audit-log.service';

import { createAuditLogMiddleware } from './audit-log.middleware';
import { handleError } from './error-handler.middleware';
import { createRateLimitMiddlewareFactory } from './rate-limit.middleware';

function setup() {
  const rows: Partial<AuditLog>[] = [];
  const repository = {
    insertMany: (batch: Partial<AuditLog>[]) => {
      rows.push(...batch);
      return Promise.resolve();
    },
  };
  const config = { get: () => undefined } as unknown as ConfigService;
  const service = new AuditLogService(
    { getAuditLogRepository: () => repository } as unknown as Database,
    config
  );
  const rateLimitGuard = createRateLimitMiddlewareFactory(service, config);
  const api = new Hono()
    .use(createAuditLogMiddleware(service))
    .get('/ok', c => c.text('ok'))
    .get('/refused', c => c.text('no such track', 404))
    .get('/private', () => {
      throw new AuthError();
    })
    .get('/broken', () => {
      throw new Error('boom');
    })
    .get('/limited', rateLimitGuard(1), c => c.text('ok'));
  const app = new Hono().route('/api', api);
  app.onError(handleError);

  // What Bun's server gives getConnInfo. The address is gone once a client disconnects.
  const server = { requestIP: () => ({ address: '198.51.100.20', family: 'IPv4', port: 1 }) };
  const get = (path: string) => app.request(path, {}, server);
  const recorded = async () => {
    await service.flush();
    return rows.map(row => [row.eventType, row.description, row.statusCode]);
  };
  return { get, recorded, rows };
}

describe('createAuditLogMiddleware', () => {
  it('records the status a request was answered with', async () => {
    const { get, recorded, rows } = setup();
    await get('/api/ok');
    await get('/api/refused');
    await get('/api/missing');

    expect(await recorded()).toEqual([
      [AuditEventType.API_ACCESS, 'GET /api/ok', 200],
      [AuditEventType.API_ACCESS, 'GET /api/refused', 404],
      [AuditEventType.API_ACCESS, 'GET /api/missing', 404],
    ]);
    expect(rows[0]).toEqual(
      expect.objectContaining({ ipAddress: '198.51.100.20', createdAt: expect.any(Date) })
    );
  });

  it('records the status of the error response, on the error event too', async () => {
    const { get, recorded } = setup();
    expect((await get('/api/private')).status).toBe(401);
    expect((await get('/api/broken')).status).toBe(500);

    expect(await recorded()).toEqual([
      [AuditEventType.API_ACCESS, 'GET /api/private', 401],
      [AuditEventType.UNAUTHORIZED_ACCESS, expect.any(String), 401],
      [AuditEventType.API_ACCESS, 'GET /api/broken', 500],
      [AuditEventType.API_ERROR, 'API Error: boom', 500],
    ]);
  });

  it('records 429 for a request over the rate limit', async () => {
    const { get, recorded } = setup();
    await get('/api/limited');
    await get('/api/limited');

    expect(await recorded()).toEqual([
      [AuditEventType.API_ACCESS, 'GET /api/limited', 200],
      [AuditEventType.RATE_LIMIT_EXCEEDED, 'Rate limit of 1 exceeded', 429],
      [AuditEventType.API_ACCESS, 'GET /api/limited', 429],
    ]);
  });
});
