import type { Span } from '@opentelemetry/api';

import { initTracing, traced, tracedApi, tracedDb, TracingUtil } from './tracing.util';

class Service {
  @traced('Service')
  async plain(..._args: unknown[]) {}

  @traced('Service', { recordArgs: false })
  async secret(password: string) {
    return password.length;
  }

  @traced('Service')
  async result() {
    return 'stored-hash';
  }

  @tracedDb('users')
  async db(..._args: unknown[]) {}

  @tracedApi('api')
  async api(..._args: unknown[]) {}
}

describe('traced arguments', () => {
  const setupTest = () => {
    const spans = [
      jest.spyOn(TracingUtil, 'createServiceSpan'),
      jest.spyOn(TracingUtil, 'createDatabaseSpan'),
      jest.spyOn(TracingUtil, 'createApiSpan'),
    ];
    const recorded = () => JSON.stringify(spans.flatMap(span => span.mock.calls));
    return { service: new Service(), recorded };
  };
  afterEach(() => jest.restoreAllMocks());

  it('masks secret fields and keeps the rest', async () => {
    const { service, recorded } = setupTest();
    const user = { id: 'user-1', passwordHash: 'hidden', refreshTokens: [{ id: 'hidden' }] };
    for (const method of ['plain', 'db', 'api'] as const) await service[method]('movie', user);
    expect(recorded()).toContain('user-1');
    expect(recorded()).toContain('movie');
    expect(recorded()).not.toContain('hidden');
  });

  it('records no arguments when told so', async () => {
    const { service, recorded } = setupTest();
    expect(await service.secret('hunter2')).toBe(7);
    expect(recorded()).toContain('secret');
    expect(recorded()).not.toContain('method.args');
    expect(recorded()).not.toContain('hunter2');
  });

  it('never records what a method returns', async () => {
    const { service } = setupTest();
    const calls: unknown[] = [];
    const span = Object.fromEntries(
      ['addEvent', 'end', 'recordException', 'setAttribute', 'setAttributes', 'setStatus'].map(
        method => [method, (...args: unknown[]) => void calls.push([method, ...args])]
      )
    ) as unknown as Span;
    jest.spyOn(TracingUtil, 'createServiceSpan').mockReturnValue(span);
    initTracing(true);
    try {
      expect(await service.result()).toBe('stored-hash');
    } finally {
      initTracing(false);
    }
    expect(calls).toEqual([['setStatus', { code: 1 }], ['end']]);
  });
});
