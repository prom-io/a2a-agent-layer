import { ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { Role } from '../../common/auth/roles.enum';
import { lintSchema } from '../../common/json-schema/json-schema.validator';
import { CAPABILITY_MANIFEST_SCHEMA, validateManifest } from './capability-manifest';
import { CapabilityManifestService } from './capability-manifest.service';
import { Agent } from './entities/agent.entity';

const manifest = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: '1.0',
  agentDid: 'did:prom:translator-7',
  name: 'Contract translator',
  capabilities: [
    {
      id: 'translate.legal',
      version: '2.1.0',
      inputSchema: {
        type: 'object',
        required: ['text', 'target'],
        properties: { text: { type: 'string', maxLength: 100000 }, target: { enum: ['de', 'en'] } },
      },
      outputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      sla: { latencyP95Ms: 1500, uptime: 0.995 },
      pricing: { tariffId: '11111111-1111-4111-8111-111111111111', currency: 'PROM' },
    },
  ],
  ...overrides,
});

const errorPaths = (value: unknown, did?: string) => validateManifest(value, did).errors.map((e) => e.path);

describe('validateManifest', () => {
  it('accepts a complete manifest', () => {
    expect(validateManifest(manifest())).toEqual({ valid: true, errors: [] });
  });

  it('is itself a schema the validator fully understands', () => {
    expect(lintSchema(CAPABILITY_MANIFEST_SCHEMA)).toEqual([]);
  });

  it('requires the version, the DID and at least one capability', () => {
    expect(errorPaths({})).toEqual(['/schemaVersion', '/agentDid', '/capabilities']);
    expect(errorPaths(manifest({ capabilities: [] }))).toEqual(['/capabilities']);
    expect(errorPaths(manifest({ schemaVersion: '2.0' }))).toEqual(['/schemaVersion']);
  });

  it('rejects unknown fields instead of ignoring them', () => {
    expect(errorPaths(manifest({ pricePerToken: 1 }))).toEqual(['/pricePerToken']);
  });

  it('checks every capability', () => {
    const bad = manifest({
      capabilities: [
        { id: 'Translate Legal', version: '2' },
        { id: 'ocr', version: '1.0.0', sla: { uptime: 99.9 } },
      ],
    });

    expect(errorPaths(bad)).toEqual([
      '/capabilities/0/id',
      '/capabilities/0/version',
      '/capabilities/1/sla/uptime',
    ]);
  });

  it('rejects duplicate capability ids', () => {
    const twice = manifest({
      capabilities: [
        { id: 'ocr', version: '1.0.0' },
        { id: 'ocr', version: '2.0.0' },
      ],
    });

    expect(validateManifest(twice).errors).toEqual([
      { path: '/capabilities/1/id', message: 'duplicates capability 0 ("ocr")' },
    ]);
  });

  it('rejects input and output schemas that could not be enforced', () => {
    const loose = manifest({
      capabilities: [{ id: 'ocr', version: '1.0.0', inputSchema: { type: 'object', if: { type: 'null' } } }],
    });

    expect(errorPaths(loose)).toEqual(['/capabilities/0/inputSchema/if']);
  });

  it('binds the manifest to the agent when asked', () => {
    expect(errorPaths(manifest(), 'did:prom:someone-else')).toEqual(['/agentDid']);
  });

  it('refuses oversized manifests before validating them', () => {
    const huge = manifest({ description: 'x'.repeat(300 * 1024) });
    expect(validateManifest(huge).errors[0].message).toContain('larger than');
  });
});

describe('CapabilityManifestService', () => {
  let agents: Record<string, jest.Mock>;
  let service: CapabilityManifestService;
  const AGENT_ID = '22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    agents = {
      findOne: jest.fn(async () => ({
        id: AGENT_ID,
        agentDid: 'did:prom:translator-7',
        manifestUpdatedAt: null,
        capabilityManifest: null,
      })),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    service = new CapabilityManifestService(agents as unknown as Repository<Agent>);
  });

  it('stores a valid manifest published by the agent itself', async () => {
    const now = new Date('2026-12-17T12:00:00Z');

    const stored = await service.publish(
      AGENT_ID,
      manifest(),
      { did: 'did:prom:translator-7', role: Role.AGENT },
      now,
    );

    expect(stored).toEqual({
      agentId: AGENT_ID,
      agentDid: 'did:prom:translator-7',
      manifest: manifest(),
      updatedAt: '2026-12-17T12:00:00.000Z',
    });
    expect(agents.update).toHaveBeenCalledWith({ id: AGENT_ID }, { capabilityManifest: manifest(), manifestUpdatedAt: now });
    expect(agents.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ capabilityManifest: true }) }),
    );
  });

  it('lets operators publish for any agent but not other agents', async () => {
    await expect(service.publish(AGENT_ID, manifest(), { role: Role.OPERATOR })).resolves.toBeDefined();
    await expect(
      service.publish(AGENT_ID, manifest(), { did: 'did:prom:other', role: Role.AGENT }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('answers 422 with the validation errors and stores nothing', async () => {
    const error = await service
      .publish(AGENT_ID, manifest({ agentDid: 'did:prom:wrong' }), { role: Role.ADMIN })
      .catch((e) => e);

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error.getResponse().details).toEqual([
      { path: '/agentDid', message: 'must be the DID of this agent (did:prom:translator-7)' },
    ]);
    expect(agents.update).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown agent', async () => {
    agents.findOne.mockResolvedValue(null);

    await expect(service.get(AGENT_ID)).rejects.toThrow(NotFoundException);
  });

  it('validates without storing', () => {
    expect(service.validate({}).valid).toBe(false);
  });
});
