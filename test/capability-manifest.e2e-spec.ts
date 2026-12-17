import { createE2eApp, E2eApp, registerAgent, runId } from './helpers/e2e-app';
import { Role } from '../src/common/auth/roles.enum';

describe('capability manifests (e2e)', () => {
  let e2e: E2eApp;
  let agent: { id: string; agentDid: string };
  const run = runId();

  const manifest = (overrides: Record<string, unknown> = {}) => ({
    schemaVersion: '1.0',
    agentDid: agent.agentDid,
    name: 'OCR worker',
    capabilities: [
      {
        id: 'ocr.invoice',
        version: '1.4.0',
        inputSchema: { type: 'object', required: ['pdfUrl'], properties: { pdfUrl: { type: 'string', format: 'uri' } } },
        sla: { latencyP95Ms: 2500 },
      },
    ],
    ...overrides,
  });
  const asAgent = () => e2e.bearer(Role.AGENT, agent.agentDid.replace('did:prom:', ''));

  beforeAll(async () => {
    e2e = await createE2eApp();
    agent = await registerAgent(e2e, `did:prom:e2e-manifest-${run}`);
  });

  afterAll(async () => {
    await e2e?.close();
  });

  it('publishes the schema manifests are checked against', async () => {
    const res = await e2e.http().get('/manifests/schema').set('Authorization', asAgent()).expect(200);
    expect(res.body.required).toEqual(['schemaVersion', 'agentDid', 'capabilities']);
  });

  it('validates a manifest without storing it', async () => {
    const ok = await e2e.http().post('/manifests/validate').set('Authorization', asAgent()).send(manifest()).expect(200);
    expect(ok.body).toEqual({ valid: true, errors: [] });

    const bad = await e2e
      .http()
      .post('/manifests/validate')
      .set('Authorization', asAgent())
      .send(manifest({ capabilities: [{ id: 'OCR', version: 'latest' }] }))
      .expect(200);
    expect(bad.body.valid).toBe(false);
    expect(bad.body.errors.map((e: { path: string }) => e.path)).toEqual([
      '/capabilities/0/id',
      '/capabilities/0/version',
    ]);
  });

  it('has no manifest until one is published', async () => {
    const res = await e2e.http().get(`/agents/${agent.id}/manifest`).set('Authorization', asAgent()).expect(200);
    expect(res.body).toMatchObject({ agentId: agent.id, manifest: null, updatedAt: null });
  });

  it('stores a valid manifest published by the agent and returns it', async () => {
    await e2e.http().put(`/agents/${agent.id}/manifest`).set('Authorization', asAgent()).send(manifest()).expect(200);

    const res = await e2e.http().get(`/agents/${agent.id}/manifest`).set('Authorization', asAgent()).expect(200);
    expect(res.body.manifest).toEqual(manifest());
    expect(Date.parse(res.body.updatedAt)).not.toBeNaN();
  });

  it('keeps the manifest out of agent listings', async () => {
    const res = await e2e.http().get(`/agents/${agent.id}`).set('Authorization', asAgent()).expect(200);
    expect(res.body).not.toHaveProperty('capabilityManifest');
  });

  it('rejects an invalid manifest with 422 and keeps the previous one', async () => {
    const res = await e2e
      .http()
      .put(`/agents/${agent.id}/manifest`)
      .set('Authorization', asAgent())
      .send(manifest({ agentDid: 'did:prom:somebody-else' }))
      .expect(422);
    expect(res.body.details).toEqual([
      { path: '/agentDid', message: `must be the DID of this agent (${agent.agentDid})` },
    ]);

    const stored = await e2e.http().get(`/agents/${agent.id}/manifest`).set('Authorization', asAgent()).expect(200);
    expect(stored.body.manifest.agentDid).toBe(agent.agentDid);
  });

  it('only lets an agent publish its own manifest', async () => {
    await e2e
      .http()
      .put(`/agents/${agent.id}/manifest`)
      .set('Authorization', e2e.bearer(Role.AGENT, 'someone-else'))
      .send(manifest())
      .expect(403);
    await e2e
      .http()
      .put(`/agents/${agent.id}/manifest`)
      .set('Authorization', e2e.bearer(Role.OPERATOR))
      .send(manifest({ name: 'Renamed by ops' }))
      .expect(200);
  });
});
