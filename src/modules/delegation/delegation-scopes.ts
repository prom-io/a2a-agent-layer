import { SetMetadata } from '@nestjs/common';

/**
 * What a delegated sub-key may do. A key carries a subset; an endpoint states
 * the one scope it needs with @RequireScope. Endpoints without a scope are
 * closed to delegated keys altogether, so a new endpoint is never reachable
 * with a sub-key by accident.
 */
export enum DelegationScope {
  A2A_INVOKE = 'a2a:invoke',
  USAGE_WRITE = 'usage:write',
  USAGE_READ = 'usage:read',
  CATALOG_READ = 'catalog:read',
  HEARTBEAT = 'agents:heartbeat',
  MANIFEST_WRITE = 'manifest:write',
}

export const DELEGATION_SCOPES = Object.values(DelegationScope);

export const REQUIRED_SCOPE_KEY = 'delegation:requiredScope';

/** Lets delegated keys holding `scope` call the endpoint. */
export const RequireScope = (scope: DelegationScope) => SetMetadata(REQUIRED_SCOPE_KEY, scope);

/** What the delegation guard attaches to a request authenticated by a sub-key. */
export interface DelegatedUser {
  userId: string;
  did: string;
  role: string;
  delegationId: string;
  agentId: string;
  scopes: DelegationScope[];
}
