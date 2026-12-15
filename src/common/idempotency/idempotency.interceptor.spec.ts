import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lastValueFrom, of, throwError } from 'rxjs';
import { Repository } from 'typeorm';
import { IdempotencyRecord, IdempotencyStatus } from './entities/idempotency-record.entity';
import { hashBody, IdempotencyInterceptor } from './idempotency.interceptor';

describe('IdempotencyInterceptor', () => {
  let store: Map<string, IdempotencyRecord>;
  let records: Record<string, jest.Mock>;
  let interceptor: IdempotencyInterceptor;
  let response: { statusCode: number; setHeader: jest.Mock; status: jest.Mock };
  let handled: number;

  const keyOf = (r: Pick<IdempotencyRecord, 'caller' | 'scope' | 'key'>) => `${r.caller}|${r.scope}|${r.key}`;

  const context = (headers: Record<string, string>, body: unknown, user = { userId: 'agent-1' }) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers, body, user, method: 'POST', path: '/a2a/request' }),
        getResponse: () => response,
      }),
    }) as unknown as ExecutionContext;

  const handler = (result: unknown = { status: 'completed', receipt: { id: 'r-1' } }): CallHandler => ({
    handle: () => {
      handled += 1;
      return of(result);
    },
  });

  const run = (ctx: ExecutionContext, next: CallHandler = handler()) =>
    lastValueFrom(interceptor.intercept(ctx, next));

  beforeEach(() => {
    store = new Map();
    handled = 0;
    response = { statusCode: 201, setHeader: jest.fn(), status: jest.fn() };
    records = {
      findOne: jest.fn(async ({ where }) => store.get(keyOf(where)) ?? null),
      create: jest.fn((data) => data),
      save: jest.fn(async (row) => {
        const saved = { id: row.id ?? `rec-${store.size + 1}`, ...row };
        if (!row.id && store.has(keyOf(saved))) throw { code: '23505' };
        store.set(keyOf(saved), saved);
        return saved;
      }),
      delete: jest.fn(async (where) => {
        for (const [k, v] of store) if (where.id && v.id === where.id) store.delete(k);
        return { affected: 1 };
      }),
    };
    interceptor = new IdempotencyInterceptor(
      records as unknown as Repository<IdempotencyRecord>,
      { get: (_: string, fallback: unknown) => fallback } as unknown as ConfigService,
    );
  });

  it('passes requests without a key straight through', async () => {
    await expect(run(context({}, { a: 1 }))).resolves.toEqual({ status: 'completed', receipt: { id: 'r-1' } });
    expect(records.findOne).not.toHaveBeenCalled();
  });

  it('runs the handler once and replays the stored response with its status', async () => {
    const body = { sessionId: 's-1', nonce: 'n-1' };
    const first = await run(context({ 'idempotency-key': 'k-1' }, body));
    const second = await run(context({ 'idempotency-key': 'k-1' }, { nonce: 'n-1', sessionId: 's-1' }));

    expect(handled).toBe(1);
    expect(second).toEqual(first);
    expect(response.setHeader).toHaveBeenCalledWith('Idempotency-Replayed', 'true');
    expect(response.status).toHaveBeenCalledWith(201);
    expect([...store.values()][0]).toMatchObject({
      status: IdempotencyStatus.COMPLETED,
      responseStatus: 201,
      caller: 'agent-1',
      scope: 'POST /a2a/request',
    });
  });

  it('refuses the same key with a different body', async () => {
    await run(context({ 'idempotency-key': 'k-1' }, { amount: 1 }));

    await expect(run(context({ 'idempotency-key': 'k-1' }, { amount: 2 }))).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('answers 409 while the first request is still running', async () => {
    store.set('agent-1|POST /a2a/request|k-1', {
      id: 'rec-x',
      key: 'k-1',
      caller: 'agent-1',
      scope: 'POST /a2a/request',
      requestHash: hashBody({ a: 1 }),
      status: IdempotencyStatus.IN_PROGRESS,
      expiresAt: new Date(Date.now() + 60_000),
    } as IdempotencyRecord);

    await expect(run(context({ 'idempotency-key': 'k-1' }, { a: 1 }))).rejects.toThrow(ConflictException);
  });

  it('turns a lost insert race into 409', async () => {
    records.findOne.mockResolvedValueOnce(null);
    store.set('agent-1|POST /a2a/request|k-1', { key: 'k-1', caller: 'agent-1', scope: 'POST /a2a/request' } as IdempotencyRecord);

    await expect(run(context({ 'idempotency-key': 'k-1' }, {}))).rejects.toThrow(ConflictException);
  });

  it('releases the key when the handler fails, so the retry runs for real', async () => {
    const failing: CallHandler = { handle: () => throwError(() => new Error('policy service down')) };

    await expect(run(context({ 'idempotency-key': 'k-1' }, {}), failing)).rejects.toThrow('policy service down');
    expect(store.size).toBe(0);

    await run(context({ 'idempotency-key': 'k-1' }, {}));
    expect(handled).toBe(1);
  });

  it('keeps keys of different callers apart', async () => {
    await run(context({ 'idempotency-key': 'k-1' }, { a: 1 }, { userId: 'agent-1' }));
    await run(context({ 'idempotency-key': 'k-1' }, { a: 2 }, { userId: 'agent-2' }));

    expect(handled).toBe(2);
  });

  it('starts over once a stored key has expired', async () => {
    await run(context({ 'idempotency-key': 'k-1' }, {}));
    [...store.values()][0].expiresAt = new Date(Date.now() - 1);

    await run(context({ 'idempotency-key': 'k-1' }, {}));

    expect(handled).toBe(2);
  });

  it.each(['', 'has space', 'x'.repeat(256), 'ключ'])('rejects the key %p', async (key) => {
    expect(() => interceptor.intercept(context({ 'idempotency-key': key }, {}), handler())).toThrow(
      BadRequestException,
    );
  });

  it('hashes bodies independently of key order', () => {
    expect(hashBody({ a: 1, b: { c: 2, d: 3 } })).toBe(hashBody({ b: { d: 3, c: 2 }, a: 1 }));
    expect(hashBody(undefined)).toBe(hashBody(null));
    expect(hashBody([1, 2])).not.toBe(hashBody([2, 1]));
  });
});
