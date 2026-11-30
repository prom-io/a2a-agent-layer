import { createE2eApp, E2eApp, registerAgent, runId } from './helpers/e2e-app';
import { DataSource } from 'typeorm';
import { Role } from '../src/common/auth/roles.enum';

describe('agent heartbeat and stale listings (e2e)', () => {
  let e2e: E2eApp;
  let db: DataSource;
  const run = runId();
  const token = `hb${run}`;
  let worker: { id: string; agentDid: string };
  let silent: { id: string; agentDid: string };
  const services: Record<string, string> = {};

  const listedKeys = async (query: Record<string, unknown> = {}) => {
    const res = await e2e
      .http()
      .get('/services')
      .query({ q: token, ...query })
      .set('Authorization', e2e.bearer(Role.AGENT))
      .expect(200);
    return res.body
      .map((row: { id: string }) => Object.keys(services).find((key) => services[key] === row.id))
      .sort();
  };

  beforeAll(async () => {
    e2e = await createE2eApp();
    db = e2e.moduleRef.get(DataSource);
    worker = await registerAgent(e2e, `did:prom:e2e-hb-worker-${run}`);
    silent = await registerAgent(e2e, `did:prom:e2e-hb-silent-${run}`);
    for (const [key, agent] of [
      ['worker', worker],
      ['silent', silent],
    ] as const) {
      const res = await e2e
        .http()
        .post('/services')
        .set('Authorization', e2e.bearer(Role.OPERATOR))
        .send({ agentId: agent.id, name: `${key} listing`, description: `Heartbeat ${token}` })
        .expect(201);
      services[key] = res.body.id;
    }
  });

  afterAll(async () => {
    await e2e?.close();
  });

  it('accepts a heartbeat from the agent itself', async () => {
    const res = await e2e
      .http()
      .post(`/agents/${worker.id}/heartbeat`)
      .set('Authorization', e2e.bearer(Role.AGENT, worker.agentDid.replace('did:prom:', '')))
      .expect(201);

    expect(res.body.agentId).toBe(worker.id);
    expect(res.body.staleAfterMs).toBe(300_000);
    expect(Date.parse(res.body.staleAt) - Date.parse(res.body.lastHeartbeatAt)).toBe(300_000);
  });

  it('rejects a heartbeat sent with another agent token', async () => {
    await e2e
      .http()
      .post(`/agents/${worker.id}/heartbeat`)
      .set('Authorization', e2e.bearer(Role.AGENT, 'someone-else'))
      .expect(403);
  });

  it('answers 404 for an unknown agent', async () => {
    await e2e
      .http()
      .post('/agents/00000000-0000-4000-8000-000000000000/heartbeat')
      .set('Authorization', e2e.bearer(Role.OPERATOR))
      .expect(404);
  });

  it('lists fresh agents and agents that never reported', async () => {
    expect(await listedKeys()).toEqual(['silent', 'worker']);
  });

  it('hides the listings of an agent whose heartbeat went stale', async () => {
    await db.query(`UPDATE "agents" SET "lastHeartbeatAt" = now() - interval '10 minutes' WHERE "id" = $1`, [
      worker.id,
    ]);

    expect(await listedKeys()).toEqual(['silent']);
    expect(await listedKeys({ includeStale: true })).toEqual(['silent', 'worker']);
  });

  it('lists the agent again as soon as it reports', async () => {
    await e2e
      .http()
      .post(`/agents/${worker.id}/heartbeat`)
      .set('Authorization', e2e.bearer(Role.SERVICE))
      .expect(201);

    expect(await listedKeys()).toEqual(['silent', 'worker']);
  });

  it('refuses heartbeats from a deactivated agent', async () => {
    await e2e
      .http()
      .delete(`/agents/${silent.id}`)
      .set('Authorization', e2e.bearer(Role.ADMIN))
      .expect(200);

    await e2e
      .http()
      .post(`/agents/${silent.id}/heartbeat`)
      .set('Authorization', e2e.bearer(Role.OPERATOR))
      .expect(409);
  });
});
