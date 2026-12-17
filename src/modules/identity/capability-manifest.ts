import { CAPABILITY_PATTERN } from '../catalog/catalog-filters';
import { JsonSchema, lintSchema, SchemaError, validateJson } from '../../common/json-schema/json-schema.validator';

export const MANIFEST_SCHEMA_VERSION = '1.0';

/**
 * JSON Schema of a capability manifest: what an agent can do, in which
 * version, with which request and result shapes and service levels.
 *
 *   {
 *     "schemaVersion": "1.0",
 *     "agentDid": "did:prom:translator-7",
 *     "name": "Contract translator",
 *     "capabilities": [{
 *       "id": "translate.legal",
 *       "version": "2.1.0",
 *       "inputSchema":  { "type": "object", "required": ["text"], ... },
 *       "outputSchema": { "type": "object", ... },
 *       "sla": { "latencyP95Ms": 1500, "uptime": 0.995 }
 *     }]
 *   }
 */
export const CAPABILITY_MANIFEST_SCHEMA: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://schemas.prom.dev/a2a/capability-manifest/1.0.json',
  type: 'object',
  required: ['schemaVersion', 'agentDid', 'capabilities'],
  additionalProperties: false,
  properties: {
    schemaVersion: { const: MANIFEST_SCHEMA_VERSION },
    agentDid: { type: 'string', pattern: '^did:[a-z0-9]+:[a-zA-Z0-9._%-]+$' },
    name: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', maxLength: 4000 },
    homepage: { type: 'string', format: 'uri', maxLength: 2048 },
    capabilities: {
      type: 'array',
      minItems: 1,
      maxItems: 64,
      items: { $ref: '#/definitions/capability' },
    },
  },
  definitions: {
    capability: {
      type: 'object',
      required: ['id', 'version'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', pattern: CAPABILITY_PATTERN.source },
        version: { type: 'string', format: 'semver' },
        description: { type: 'string', maxLength: 2000 },
        inputSchema: { type: ['object', 'boolean'] },
        outputSchema: { type: ['object', 'boolean'] },
        tags: {
          type: 'array',
          maxItems: 16,
          uniqueItems: true,
          items: { type: 'string', pattern: CAPABILITY_PATTERN.source },
        },
        pricing: {
          type: 'object',
          additionalProperties: false,
          properties: {
            tariffId: { type: 'string', format: 'uuid' },
            currency: { type: 'string', minLength: 1, maxLength: 16 },
          },
        },
        sla: {
          type: 'object',
          additionalProperties: false,
          properties: {
            latencyP95Ms: { type: 'number', minimum: 0 },
            uptime: { type: 'number', minimum: 0, maximum: 1 },
            maxConcurrency: { type: 'integer', minimum: 1 },
            throughputRpm: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
  },
};

export interface CapabilityManifest {
  schemaVersion: string;
  agentDid: string;
  name?: string;
  description?: string;
  homepage?: string;
  capabilities: Array<{
    id: string;
    version: string;
    description?: string;
    inputSchema?: Record<string, unknown> | boolean;
    outputSchema?: Record<string, unknown> | boolean;
    tags?: string[];
    pricing?: { tariffId?: string; currency?: string };
    sla?: Record<string, number>;
  }>;
}

export interface ManifestValidation {
  valid: boolean;
  errors: SchemaError[];
}

/** Manifests above this size are rejected before any parsing work. */
export const MAX_MANIFEST_BYTES = 256 * 1024;

/**
 * Validates a manifest: the structure against CAPABILITY_MANIFEST_SCHEMA,
 * then what a schema cannot express. Capability ids must be unique, and the
 * input and output schemas the agent publishes must themselves be schemas
 * this layer can enforce. Pass `expectedDid` to also require that the
 * manifest describes that agent.
 */
export function validateManifest(manifest: unknown, expectedDid?: string): ManifestValidation {
  const size = Buffer.byteLength(JSON.stringify(manifest ?? null), 'utf8');
  if (size > MAX_MANIFEST_BYTES) {
    return { valid: false, errors: [{ path: '', message: `manifest is larger than ${MAX_MANIFEST_BYTES} bytes` }] };
  }

  const errors = validateJson(CAPABILITY_MANIFEST_SCHEMA, manifest);
  if (errors.length > 0) return { valid: false, errors };

  const typed = manifest as CapabilityManifest;
  if (expectedDid !== undefined && typed.agentDid !== expectedDid) {
    errors.push({ path: '/agentDid', message: `must be the DID of this agent (${expectedDid})` });
  }
  const seen = new Map<string, number>();
  typed.capabilities.forEach((capability, index) => {
    const first = seen.get(capability.id);
    if (first !== undefined) {
      errors.push({
        path: `/capabilities/${index}/id`,
        message: `duplicates capability ${first} ("${capability.id}")`,
      });
    } else {
      seen.set(capability.id, index);
    }
    for (const key of ['inputSchema', 'outputSchema'] as const) {
      if (capability[key] !== undefined) {
        errors.push(...lintSchema(capability[key], `/capabilities/${index}/${key}`));
      }
    }
  });
  return { valid: errors.length === 0, errors };
}
