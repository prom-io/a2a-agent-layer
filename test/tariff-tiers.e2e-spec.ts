import { createE2eApp, E2eApp, registerAgent, runId } from './helpers/e2e-app';
import { Role } from '../src/common/auth/roles.enum';

describe('tiered tariffs (e2e)', () => {
  let e2e: E2eApp;
  let operator: string;
  let agentId: string;
  let serviceId: string;
  const run = runId();

  const createTariff = (body: Record<string, unknown>) =>
    e2e
      .http()
      .post('/tariffs')
      .set('Authorization', operator)
      .send({ agentId, serviceId, type: 'per_token', ...body });

  const quote = (tariffId: string, units: unknown) =>
    e2e.http().post(`/tariffs/${tariffId}/quote`).set('Authorization', e2e.bearer(Role.AGENT)).send({ units });

  beforeAll(async () => {
    e2e = await createE2eApp();
    operator = e2e.bearer(Role.OPERATOR);
    agentId = (await registerAgent(e2e, `did:prom:e2e-tiers-${run}`)).id;
    const service = await e2e
      .http()
      .post('/services')
      .set('Authorization', operator)
      .send({ agentId, name: 'Tiered LLM', description: `Tokens ${run}` })
      .expect(201);
    serviceId = service.body.id;
  });

  afterAll(async () => {
    await e2e?.close();
  });

  it('stores breakpoints and quotes graduated and volume pricing exactly', async () => {
    const tiers = [
      { upTo: 1000, unitPrice: '0.002' },
      { upTo: 10000, unitPrice: '0.0015' },
      { upTo: null, unitPrice: '0.001' },
    ];
    const graduated = await createTariff({ tiers }).expect(201);
    const volume = await createTariff({ tiers, tierMode: 'volume' }).expect(201);

    expect(graduated.body).toMatchObject({ tierMode: 'graduated', basePrice: '0.002', tiers });

    const g = await quote(graduated.body.id, 25000).expect(201);
    expect(g.body).toMatchObject({ tiered: true, mode: 'graduated', total: '30.50000000', currency: 'PROM' });
    expect(g.body.lines).toHaveLength(3);

    const v = await quote(volume.body.id, '25000').expect(201);
    expect(v.body).toMatchObject({ mode: 'volume', total: '25.00000000' });
  });

  it('quotes a flat tariff from the stored decimal', async () => {
    const flat = await createTariff({ basePrice: '0.33333333' }).expect(201);

    const res = await quote(flat.body.id, 3).expect(201);
    expect(res.body).toMatchObject({ tiered: false, total: '0.99999999' });
  });

  it('rejects broken breakpoints and bad quantities', async () => {
    await createTariff({ tiers: [{ upTo: 10, unitPrice: '1' }] }).expect(400);
    await createTariff({ tiers: [{ upTo: 10, unitPrice: '1' }, { upTo: 5, unitPrice: '1' }, { upTo: null, unitPrice: '1' }] }).expect(400);
    await createTariff({ basePrice: '1', tierMode: 'volume' }).expect(400);
    await createTariff({}).expect(400);

    const flat = await createTariff({ basePrice: '1' }).expect(201);
    await quote(flat.body.id, -1).expect(400);
    await quote(flat.body.id, 'many').expect(400);
    await quote('00000000-0000-4000-8000-000000000000', 1).expect(404);
  });
});
