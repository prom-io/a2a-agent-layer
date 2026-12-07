// The retry worker is driven by hand below; its own timer would race it.
process.env.WEBHOOK_RETRY_ENABLED = 'false';
process.env.WEBHOOK_RETRY_BASE_DELAY_MS = '1000';

import { createE2eApp, E2eApp, registerAgent, runId } from './helpers/e2e-app';
import { WebhookReceiver } from './helpers/webhook-receiver';
import { Role } from '../src/common/auth/roles.enum';
import { WebhooksService } from '../src/modules/webhooks/webhooks.service';
import { WebhookRetryService } from '../src/modules/webhooks/webhook-retry.service';
import { SIGNATURE_HEADER, verifySignatureHeader } from '../src/modules/webhooks/webhook-signature';

/**
 * Webhooks end to end: a real HTTP subscriber, signatures checked over the
 * raw bytes the way a receiver must, retries driven through the worker and
 * the delivery rows read back through the API.
 */
describe('webhooks (e2e)', () => {
  let e2e: E2eApp;
  let receiver: WebhookReceiver;
  let webhooks: WebhooksService;
  let retry: WebhookRetryService;
  let operator: string;
  let subscriptionId: string;
  let secret: string;
  const run = runId();
  const owner = `e2e-webhook-owner-${run}`;

  const verify = (hook: { headers: Record<string, unknown>; rawBody: string }, key = secret) =>
    verifySignatureHeader({
      secret: key,
      header: hook.headers[SIGNATURE_HEADER.toLowerCase()] as string,
      body: hook.rawBody,
    });

  const deliveries = async () => {
    const res = await e2e
      .http()
      .get(`/webhooks/${subscriptionId}/deliveries`)
      .set('Authorization', operator)
      .expect(200);
    return res.body as Array<Record<string, unknown>>;
  };

  const recordUsage = async (sessionId: string) => {
    await e2e
      .http()
      .post('/usage')
      .set('Authorization', e2e.bearer(Role.AGENT))
      .send({
        sessionId,
        agentId: `did:prom:e2e-webhook-provider-${run}`,
        tokensUsed: 42,
        cpuMs: 7,
        bytesIn: '100',
        bytesOut: '200',
      })
      .expect(201);
    await webhooks.drain();
  };

  beforeAll(async () => {
    receiver = new WebhookReceiver();
    await receiver.start();
    e2e = await createE2eApp();
    webhooks = e2e.moduleRef.get(WebhooksService);
    retry = e2e.moduleRef.get(WebhookRetryService);
    operator = e2e.bearer(Role.OPERATOR, owner);
  });

  afterAll(async () => {
    await e2e?.close();
    await receiver?.stop();
  });

  describe('subscriptions', () => {
    it('validates the request and the role', async () => {
      await e2e
        .http()
        .post('/webhooks')
        .set('Authorization', operator)
        .send({ url: receiver.url, events: ['agent.exploded'] })
        .expect(400);
      await e2e
        .http()
        .post('/webhooks')
        .set('Authorization', operator)
        .send({ url: 'ftp://example.com', events: ['usage.recorded'] })
        .expect(400);
      await e2e
        .http()
        .post('/webhooks')
        .set('Authorization', e2e.bearer(Role.AGENT))
        .send({ url: receiver.url, events: ['usage.recorded'] })
        .expect(403);
    });

    it('returns the signing secret once, on creation', async () => {
      const res = await e2e
        .http()
        .post('/webhooks')
        .set('Authorization', operator)
        .send({
          url: receiver.url,
          events: ['agent.registered', 'usage.recorded'],
          description: 'e2e',
        })
        .expect(201);

      expect(res.body.secret).toMatch(/^[0-9a-f]{64}$/);
      subscriptionId = res.body.id;
      secret = res.body.secret;

      const listed = await e2e.http().get('/webhooks').set('Authorization', operator).expect(200);
      expect(listed.body).toHaveLength(1);
      expect(listed.body[0]).not.toHaveProperty('secret');
    });

    it("hides a subscription from other callers", async () => {
      const stranger = e2e.bearer(Role.OPERATOR, `e2e-stranger-${run}`);

      const listed = await e2e.http().get('/webhooks').set('Authorization', stranger).expect(200);
      expect(listed.body).toEqual([]);
      await e2e
        .http()
        .get(`/webhooks/${subscriptionId}/deliveries`)
        .set('Authorization', stranger)
        .expect(404);
      await e2e.http().delete(`/webhooks/${subscriptionId}`).set('Authorization', stranger).expect(404);
    });
  });

  describe('signed delivery', () => {
    it('delivers agent.registered with a signature over the raw body', async () => {
      const agent = await registerAgent(e2e, `did:prom:e2e-webhook-agent-${run}`);
      await webhooks.drain();

      const hook = receiver.ofEvent('agent.registered').find((h) => h.body.data.agentId === agent.id);
      expect(hook).toBeDefined();
      expect(verify(hook!)).toMatchObject({ valid: true });
      expect(hook!.headers['x-prom-event']).toBe('agent.registered');
      expect(hook!.headers['x-prom-delivery']).toBe(hook!.body.id);
      expect(hook!.body.data).toEqual({
        agentId: agent.id,
        agentDid: agent.agentDid,
        owner: agent.owner.address.toLowerCase(),
        endpoint: 'http://test-agent:8080',
        status: 'active',
      });
    });

    it('fails verification for a tampered body or a foreign secret', () => {
      const [hook] = receiver.ofEvent('agent.registered');

      expect(verify({ ...hook, rawBody: hook.rawBody.replace('active', 'inactive') }).valid).toBe(false);
      expect(verify(hook, 'f'.repeat(64)).valid).toBe(false);
    });

    it('records the delivery as delivered', async () => {
      const rows = await deliveries();

      expect(rows[0]).toMatchObject({
        event: 'agent.registered',
        status: 'delivered',
        attempts: 1,
        responseStatus: 204,
        nextAttemptAt: null,
      });
    });

    it('does not send events the subscription did not ask for', async () => {
      const before = receiver.received.length;
      const agent = await registerAgent(e2e, `did:prom:e2e-webhook-other-${run}`);
      await e2e
        .http()
        .delete(`/agents/${agent.id}`)
        .set('Authorization', e2e.bearer(Role.ADMIN))
        .expect(200);
      await webhooks.drain();

      expect(receiver.received.slice(before).map((h) => h.body.event)).toEqual(['agent.registered']);
    });
  });

  describe('retries', () => {
    it('retries a failed delivery with the same id and a fresh signature', async () => {
      receiver.answerNext(500);
      await recordUsage(`e2e-webhook-retry-${run}`);

      const [failed] = await deliveries();
      expect(failed).toMatchObject({
        event: 'usage.recorded',
        status: 'failed',
        attempts: 1,
        responseStatus: 500,
        lastError: 'subscriber answered 500',
      });
      const due = new Date(failed.nextAttemptAt as string).getTime();
      // base delay 1s, shortened by at most 10% jitter
      expect(due - Date.parse(failed.createdAt as string)).toBeGreaterThan(800);

      const early = await retry.processDue(new Date(due - 1));
      expect(early.attempted).toBe(0);

      const result = await retry.processDue(new Date(due + 1));
      expect(result).toMatchObject({ ran: true, attempted: 1, delivered: 1 });

      const attempts = receiver.ofEvent('usage.recorded').filter((h) => h.body.id === failed.id);
      expect(attempts).toHaveLength(2);
      expect(attempts.every((h) => verify(h).valid)).toBe(true);
      expect(attempts[1].body.data).toMatchObject({ tokensUsed: 42, bytesIn: '100' });

      const [delivered] = await deliveries();
      expect(delivered).toMatchObject({ id: failed.id, status: 'delivered', attempts: 2 });
    });

    it('pauses the subscription when the endpoint answers 410 and resumes on replay', async () => {
      receiver.answerNext(410);
      await recordUsage(`e2e-webhook-gone-${run}`);

      const [gone] = await deliveries();
      expect(gone).toMatchObject({ status: 'exhausted', responseStatus: 410, nextAttemptAt: null });
      const listed = await e2e.http().get('/webhooks').set('Authorization', operator).expect(200);
      expect(listed.body[0].active).toBe(false);

      // Paused: nothing is sent.
      const before = receiver.received.length;
      await recordUsage(`e2e-webhook-paused-${run}`);
      expect(receiver.received.length).toBe(before);

      const replayed = await e2e
        .http()
        .post(`/webhooks/${subscriptionId}/deliveries/${gone.id}/replay`)
        .set('Authorization', operator)
        .expect(201);
      expect(replayed.body).toMatchObject({ status: 'delivered', attempts: 1 });
      await e2e
        .http()
        .post(`/webhooks/${subscriptionId}/deliveries/${gone.id}/replay`)
        .set('Authorization', operator)
        .expect(409);
    });
  });

  describe('secret rotation', () => {
    it('signs with the new secret only', async () => {
      const res = await e2e
        .http()
        .post(`/webhooks/${subscriptionId}/rotate-secret`)
        .set('Authorization', operator)
        .expect(201);
      const rotated = res.body.secret as string;
      expect(rotated).not.toBe(secret);

      await recordUsage(`e2e-webhook-rotated-${run}`);
      const hook = receiver.received[receiver.received.length - 1];

      expect(verify(hook, rotated).valid).toBe(true);
      expect(verify(hook, secret).valid).toBe(false);
      expect(
        verifySignatureHeader({
          secret: [secret, rotated],
          header: hook.headers['x-prom-signature'] as string,
          body: hook.rawBody,
        }).valid,
      ).toBe(true);
    });

    it('removes the subscription and its history', async () => {
      await e2e.http().delete(`/webhooks/${subscriptionId}`).set('Authorization', operator).expect(204);
      await e2e
        .http()
        .get(`/webhooks/${subscriptionId}/deliveries`)
        .set('Authorization', operator)
        .expect(404);
    });
  });
});
