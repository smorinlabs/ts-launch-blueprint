// Stateful model-based and scheduler property tests for API resilience middleware (ADR 0018).
import assert from 'node:assert/strict';

import * as fc from 'fast-check';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { idempotency, REPLAYED_HEADER } from '../src/idempotency.js';
import { PROBLEM_CONTENT_TYPE } from '../src/problems.js';
import { ipMatchesCidr, rateLimit } from '../src/rate-limit.js';

// ---------------------------------------------------------------------------
// 1. Idempotency middleware — stateful TTL + LRU model-based testing
// ---------------------------------------------------------------------------

interface IdemModelEntry {
  storedAt: number;
  status: number;
  body: string;
}

interface IdemModel {
  now: number;
  ttlMs: number;
  maxEntries: number;
  execCount: number;
  cache: Map<string, IdemModelEntry>;
}

interface IdemReal {
  app: Hono;
  clock: { now: number };
  execCount: { value: number };
  nextStatus: { value: number };
}

type UnsafeMethod = 'POST' | 'PUT' | 'PATCH';
type BypassMethod = 'GET' | 'DELETE' | 'POST';

function createIdemSystem(ttlMs: number, maxEntries: number): { model: IdemModel; real: IdemReal } {
  const clock = { now: 1_000 };
  const execCount = { value: 0 };
  const nextStatus = { value: 201 };

  const app = new Hono();
  app.use(
    '*',
    idempotency({
      ttlMs,
      maxEntries,
      now: () => clock.now,
    })
  );

  const handler = (c: {
    req: { method: string; url: string };
    body: (data: null, status: 204) => Response;
    json: (data: unknown, status: number) => Response;
  }): Response => {
    execCount.value += 1;
    const status = nextStatus.value;
    if (status === 204) {
      return c.body(null, 204);
    }
    const url = new URL(c.req.url);
    return c.json(
      {
        seq: execCount.value,
        method: c.req.method.toUpperCase(),
        path: url.pathname,
        search: url.search,
      },
      status
    );
  };

  for (const route of ['/items', '/other']) {
    app.post(route, handler);
    app.put(route, handler);
    app.patch(route, handler);
    app.get(route, handler);
    app.delete(route, handler);
  }

  return {
    model: {
      now: clock.now,
      ttlMs,
      maxEntries,
      execCount: 0,
      cache: new Map(),
    },
    real: { app, clock, execCount, nextStatus },
  };
}

class UnsafeIdemRequestCommand implements fc.AsyncCommand<IdemModel, IdemReal> {
  constructor(
    readonly method: UnsafeMethod,
    readonly path: '/items' | '/other',
    readonly search: '' | '?v=1' | '?v=2',
    readonly key: string,
    readonly status: 200 | 201 | 204 | 400 | 500
  ) {}

  check(): boolean {
    return true;
  }

  async run(model: IdemModel, real: IdemReal): Promise<void> {
    real.nextStatus.value = this.status;
    const response = await real.app.request(`${this.path}${this.search}`, {
      method: this.method,
      headers: { 'Idempotency-Key': this.key },
    });
    const bodyText = await response.text();
    const cacheKey = JSON.stringify([this.method, this.path, this.search, this.key]);
    const existing = model.cache.get(cacheKey);

    if (existing !== undefined && model.now - existing.storedAt < model.ttlMs) {
      // Live hit: refresh LRU order and assert replay without executing handler.
      model.cache.delete(cacheKey);
      model.cache.set(cacheKey, existing);

      assert.strictEqual(response.status, existing.status);
      assert.strictEqual(response.headers.get(REPLAYED_HEADER), 'true');
      assert.strictEqual(bodyText, existing.body);
      assert.strictEqual(real.execCount.value, model.execCount);
    } else {
      // Miss or TTL-expired: delete stale entry, execute handler, cache 2xx only.
      if (existing !== undefined) {
        model.cache.delete(cacheKey);
      }
      model.execCount += 1;
      const expectedBody =
        this.status === 204
          ? ''
          : JSON.stringify({
              seq: model.execCount,
              method: this.method,
              path: this.path,
              search: this.search,
            });

      assert.strictEqual(response.status, this.status);
      assert.strictEqual(response.headers.get(REPLAYED_HEADER), null);
      assert.strictEqual(bodyText, expectedBody);
      assert.strictEqual(real.execCount.value, model.execCount);

      if (this.status >= 200 && this.status < 300 && model.maxEntries > 0) {
        model.cache.delete(cacheKey);
        model.cache.set(cacheKey, {
          storedAt: model.now,
          status: this.status,
          body: expectedBody,
        });
        while (model.cache.size > model.maxEntries) {
          const oldest = model.cache.keys().next().value;
          if (oldest !== undefined) {
            model.cache.delete(oldest);
          }
        }
      }
    }

    assert.ok(model.cache.size <= model.maxEntries);
  }

  toString(): string {
    return `Unsafe(${this.method} ${this.path}${this.search} key=${this.key} status=${this.status})`;
  }
}

class BypassIdemRequestCommand implements fc.AsyncCommand<IdemModel, IdemReal> {
  constructor(
    readonly method: BypassMethod,
    readonly keyHeader: string | undefined
  ) {}

  check(): boolean {
    return true;
  }

  async run(model: IdemModel, real: IdemReal): Promise<void> {
    real.nextStatus.value = 200;
    const headers: Record<string, string> = {};
    if (this.keyHeader !== undefined) {
      headers['Idempotency-Key'] = this.keyHeader;
    }
    const response = await real.app.request('/items', { method: this.method, headers });
    model.execCount += 1;

    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.headers.get(REPLAYED_HEADER), null);
    assert.strictEqual(real.execCount.value, model.execCount);
  }

  toString(): string {
    return `Bypass(${this.method} key=${JSON.stringify(this.keyHeader)})`;
  }
}

class AdvanceIdemClockCommand implements fc.AsyncCommand<IdemModel, IdemReal> {
  constructor(readonly deltaMs: number) {}

  check(): boolean {
    return true;
  }

  async run(model: IdemModel, real: IdemReal): Promise<void> {
    model.now += this.deltaMs;
    real.clock.now += this.deltaMs;
  }

  toString(): string {
    return `AdvanceClock(+${this.deltaMs}ms)`;
  }
}

// ---------------------------------------------------------------------------
// 2. Rate-limit middleware — stateful fixed-window + FIFO eviction model
// ---------------------------------------------------------------------------

interface RateWindowEntry {
  count: number;
  resetAt: number;
}

interface RateModel {
  now: number;
  limit: number;
  windowMs: number;
  maxEntries: number;
  allowedCount: number;
  windows: Map<string, RateWindowEntry>;
}

interface RateReal {
  app: Hono;
  clock: { now: number };
  allowedCount: { value: number };
}

function createRateSystem(
  limit: number,
  windowMs: number,
  maxEntries: number
): { model: RateModel; real: RateReal } {
  const clock = { now: 100_000 };
  const allowedCount = { value: 0 };

  const app = new Hono();
  app.use(
    '*',
    rateLimit({
      limit,
      windowMs,
      maxEntries,
      trustProxy: true,
      now: () => clock.now,
    })
  );
  app.get('/ping', (c) => {
    allowedCount.value += 1;
    return c.json({ allowed: allowedCount.value }, 200);
  });

  return {
    model: {
      now: clock.now,
      limit,
      windowMs,
      maxEntries,
      allowedCount: 0,
      windows: new Map(),
    },
    real: { app, clock, allowedCount },
  };
}

class RateClientRequestCommand implements fc.AsyncCommand<RateModel, RateReal> {
  constructor(readonly clientIp: string) {}

  check(): boolean {
    return true;
  }

  async run(model: RateModel, real: RateReal): Promise<void> {
    const response = await real.app.request('/ping', {
      headers: { 'x-real-ip': this.clientIp },
    });

    const currentTime = model.now;
    let entry = model.windows.get(this.clientIp);
    if (entry === undefined || currentTime >= entry.resetAt) {
      if (entry !== undefined) {
        model.windows.delete(this.clientIp);
      } else if (model.windows.size >= model.maxEntries) {
        for (const [entryKey, entryValue] of model.windows.entries()) {
          if (currentTime >= entryValue.resetAt) {
            model.windows.delete(entryKey);
          }
        }
        while (model.windows.size >= model.maxEntries) {
          const oldestKey = model.windows.keys().next().value;
          if (oldestKey === undefined) {
            break;
          }
          model.windows.delete(oldestKey);
        }
      }
      entry = { count: 0, resetAt: currentTime + model.windowMs };
      model.windows.set(this.clientIp, entry);
    }
    entry.count += 1;

    const resetEpochSec = String(Math.ceil(entry.resetAt / 1000));
    assert.strictEqual(response.headers.get('x-ratelimit-limit'), String(model.limit));
    assert.strictEqual(response.headers.get('x-ratelimit-reset'), resetEpochSec);

    if (entry.count > model.limit) {
      const expectedRetryAfter = String(
        Math.max(0, Math.ceil((entry.resetAt - currentTime) / 1000))
      );
      assert.strictEqual(response.status, 429);
      assert.ok((response.headers.get('content-type') ?? '').includes(PROBLEM_CONTENT_TYPE));
      assert.strictEqual(response.headers.get('x-ratelimit-remaining'), '0');
      assert.strictEqual(response.headers.get('retry-after'), expectedRetryAfter);
      assert.strictEqual(real.allowedCount.value, model.allowedCount);
    } else {
      model.allowedCount += 1;
      assert.strictEqual(
        response.headers.get('x-ratelimit-remaining'),
        String(model.limit - entry.count)
      );
      assert.strictEqual(response.status, 200);
      assert.strictEqual(real.allowedCount.value, model.allowedCount);
    }

    assert.ok(model.windows.size <= model.maxEntries);
  }

  toString(): string {
    return `Request(${this.clientIp})`;
  }
}

class AdvanceRateClockCommand implements fc.AsyncCommand<RateModel, RateReal> {
  constructor(readonly deltaMs: number) {}

  check(): boolean {
    return true;
  }

  async run(model: RateModel, real: RateReal): Promise<void> {
    model.now += this.deltaMs;
    real.clock.now += this.deltaMs;
  }

  toString(): string {
    return `AdvanceClock(+${this.deltaMs}ms)`;
  }
}

// ---------------------------------------------------------------------------
// Test suites
// ---------------------------------------------------------------------------

describe('idempotency middleware stateful properties', () => {
  it('matches TTL + LRU reference model across arbitrary unsafe, bypass, and clock-advance sequences', async () => {
    const configArb = fc.record({
      ttlMs: fc.integer({ min: 100, max: 600 }),
      maxEntries: fc.integer({ min: 1, max: 3 }),
    });

    await expect(
      fc.assert(
        fc.asyncProperty(
          configArb.chain(({ ttlMs, maxEntries }) => {
            const commandArbs: fc.Arbitrary<fc.AsyncCommand<IdemModel, IdemReal>>[] = [
              fc
                .tuple(
                  fc.constantFrom<UnsafeMethod>('POST', 'PUT', 'PATCH'),
                  fc.constantFrom<'/items' | '/other'>('/items', '/other'),
                  fc.constantFrom<'' | '?v=1' | '?v=2'>('', '?v=1', '?v=2'),
                  fc.constantFrom('k1', 'k2', 'k3', 'k4'),
                  fc.constantFrom<200 | 201 | 204 | 400 | 500>(200, 201, 204, 400, 500)
                )
                .map(
                  ([method, path, search, key, status]) =>
                    new UnsafeIdemRequestCommand(method, path, search, key, status)
                ),
              fc.oneof(
                fc
                  .tuple(
                    fc.constantFrom<'GET' | 'DELETE'>('GET', 'DELETE'),
                    fc.constantFrom(undefined, 'k1', '   ')
                  )
                  .map(([method, key]) => new BypassIdemRequestCommand(method, key)),
                fc
                  .constantFrom(undefined, '', '   ')
                  .map((key) => new BypassIdemRequestCommand('POST', key))
              ),
              fc
                .oneof(
                  fc.constant(0),
                  fc.integer({ min: 1, max: Math.max(1, ttlMs - 1) }),
                  fc.constant(ttlMs),
                  fc.integer({ min: ttlMs + 1, max: ttlMs + 200 })
                )
                .map((delta) => new AdvanceIdemClockCommand(delta)),
            ];

            return fc.tuple(
              fc.constant({ ttlMs, maxEntries }),
              fc.commands(commandArbs, { maxCommands: 25 })
            );
          }),
          async ([{ ttlMs, maxEntries }, commands]) => {
            await fc.asyncModelRun(() => createIdemSystem(ttlMs, maxEntries), commands);
          }
        ),
        { numRuns: 60 }
      )
    ).resolves.toBeUndefined();
  });

  it('coalesces concurrent in-flight requests cleanly under arbitrary scheduler interleavings', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.integer({ min: 2, max: 5 }),
        fc.integer({ min: 0, max: 4 }),
        async (scheduler, concurrency, rawFailures) => {
          const failCount = rawFailures % concurrency;
          let executions = 0;

          const app = new Hono();
          app.use('*', idempotency());
          app.post('/jobs', async (c) => {
            executions += 1;
            const current = executions;
            await scheduler.schedule(Promise.resolve(), `handler-${current}`);
            if (current <= failCount) {
              return c.json({ failedAttempt: current }, 500);
            }
            return c.json({ winner: current }, 201);
          });

          const requestPromises = Array.from({ length: concurrency }, (_, idx) =>
            scheduler.schedule(Promise.resolve(), `start-${idx}`).then(() =>
              app.request('/jobs', {
                method: 'POST',
                headers: { 'Idempotency-Key': 'shared-key' },
              })
            )
          );

          const actualResponses = await scheduler.waitFor(Promise.all(requestPromises));
          const failures = actualResponses.filter((r) => r.status === 500);
          const successes = actualResponses.filter((r) => r.status === 201);
          const replayedSuccesses = successes.filter(
            (r) => r.headers.get(REPLAYED_HEADER) === 'true'
          );
          const initialSuccesses = successes.filter((r) => r.headers.get(REPLAYED_HEADER) === null);

          expect(executions).toBe(failCount + 1);
          expect(failures).toHaveLength(failCount);
          expect(successes).toHaveLength(concurrency - failCount);
          expect(initialSuccesses).toHaveLength(1);
          expect(replayedSuccesses).toHaveLength(concurrency - failCount - 1);

          for (const res of successes) {
            expect(await res.json()).toEqual({ winner: failCount + 1 });
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});

describe('rateLimit middleware stateful and algebraic properties', () => {
  it('matches bounded fixed-window + FIFO eviction reference model across arbitrary client/clock sequences', async () => {
    const configArb = fc.record({
      limit: fc.integer({ min: 1, max: 4 }),
      windowMs: fc.integer({ min: 1_000, max: 4_000 }),
      maxEntries: fc.integer({ min: 2, max: 4 }),
    });

    await expect(
      fc.assert(
        fc.asyncProperty(
          configArb.chain(({ limit, windowMs, maxEntries }) => {
            const commandArbs: fc.Arbitrary<fc.AsyncCommand<RateModel, RateReal>>[] = [
              fc
                .constantFrom('10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4', '10.0.0.5')
                .map((ip) => new RateClientRequestCommand(ip)),
              fc
                .oneof(
                  fc.constant(0),
                  fc.integer({ min: 1, max: windowMs - 1 }),
                  fc.constant(windowMs),
                  fc.integer({ min: windowMs + 1, max: windowMs + 1_000 })
                )
                .map((delta) => new AdvanceRateClockCommand(delta)),
            ];

            return fc.tuple(
              fc.constant({ limit, windowMs, maxEntries }),
              fc.commands(commandArbs, { maxCommands: 30 })
            );
          }),
          async ([{ limit, windowMs, maxEntries }, commands]) => {
            await fc.asyncModelRun(() => createRateSystem(limit, windowMs, maxEntries), commands);
          }
        ),
        { numRuns: 60 }
      )
    ).resolves.toBeUndefined();
  });

  it('guarantees per-client burst caps, strict key isolation, and monotonic window restoration', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1_000, max: 10_000 }),
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 5_000 }),
        async (limit, windowMs, extraRequests, extraWaitMs) => {
          let now = 50_000;
          const app = new Hono();
          app.use(
            '*',
            rateLimit({
              limit,
              windowMs,
              maxEntries: 100,
              trustProxy: true,
              now: () => now,
            })
          );
          app.get('/ping', (c) => c.text('ok'));

          // Burst client A beyond limit: exactly `limit` succeed, all subsequent return 429.
          let clientAOk = 0;
          for (let i = 0; i < limit + extraRequests; i += 1) {
            const res = await app.request('/ping', { headers: { 'x-real-ip': '198.51.100.1' } });
            const allowed = i < limit;
            expect(res.status).toBe(allowed ? 200 : 429);
            expect(res.headers.get('x-ratelimit-remaining')).toBe(
              String(Math.max(0, limit - i - 1))
            );
            clientAOk += allowed ? 1 : 0;
          }
          expect(clientAOk).toBe(limit);

          // Client B remains completely unaffected while client A is throttled.
          const clientBRes = await app.request('/ping', {
            headers: { 'x-real-ip': '198.51.100.2' },
          });
          expect(clientBRes.status).toBe(200);
          expect(clientBRes.headers.get('x-ratelimit-remaining')).toBe(String(limit - 1));

          // Advancing time by at least windowMs restores full allowance for client A.
          now += windowMs + extraWaitMs;
          const restoredRes = await app.request('/ping', {
            headers: { 'x-real-ip': '198.51.100.1' },
          });
          expect(restoredRes.status).toBe(200);
          expect(restoredRes.headers.get('x-ratelimit-remaining')).toBe(String(limit - 1));
        }
      ),
      { numRuns: 60 }
    );
  });

  it('ipMatchesCidr obeys reflexivity, IPv4-mapped IPv6 equivalence, and prefix monotonicity', () => {
    const ipv4Arb = fc
      .tuple(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 })
      )
      .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`);

    fc.assert(
      fc.property(
        ipv4Arb,
        ipv4Arb,
        fc.integer({ min: 0, max: 32 }),
        fc.integer({ min: 0, max: 32 }),
        (ip, net, pA, pB) => {
          const pSmall = Math.min(pA, pB);
          const pLarge = Math.max(pA, pB);

          // Reflexivity and catch-all /0.
          expect(ipMatchesCidr(ip, ip)).toBe(true);
          expect(ipMatchesCidr(ip, `${ip}/32`)).toBe(true);
          expect(ipMatchesCidr(ip, '0.0.0.0/0')).toBe(true);

          // IPv4-mapped IPv6 equivalence for both candidate IP and CIDR notation.
          const direct = ipMatchesCidr(ip, `${net}/${pLarge}`);
          expect(ipMatchesCidr(`::ffff:${ip}`, `${net}/${pLarge}`)).toBe(direct);
          expect(ipMatchesCidr(ip, `::ffff:${net}/${pLarge + 96}`)).toBe(direct);

          // Prefix monotonicity: matching a more specific prefix implies matching any broader prefix.
          expect(!direct || ipMatchesCidr(ip, `${net}/${pSmall}`)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});
