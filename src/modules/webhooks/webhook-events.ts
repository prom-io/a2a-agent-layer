/** Events a subscription can ask for. The string is what goes over the wire. */
export enum WebhookEvent {
  AGENT_REGISTERED = 'agent.registered',
  AGENT_UPDATED = 'agent.updated',
  AGENT_DEACTIVATED = 'agent.deactivated',
  USAGE_RECORDED = 'usage.recorded',
  RECEIPT_ISSUED = 'receipt.issued',
  QUOTA_EXCEEDED = 'quota.exceeded',
}

export const WEBHOOK_EVENTS = Object.values(WebhookEvent);

/** Body of every delivery. `id` is the delivery id, stable across redeliveries. */
export interface WebhookEnvelope {
  id: string;
  event: WebhookEvent;
  createdAt: string;
  data: Record<string, unknown>;
}

/**
 * Payload builders. Each event carries a fixed, documented set of fields
 * instead of the raw entity, so adding a column never leaks it to every
 * subscriber.
 */
export function agentEventData(agent: {
  id: string;
  agentDid: string;
  owner: string;
  endpoint: string;
  status: string;
}): Record<string, unknown> {
  return {
    agentId: agent.id,
    agentDid: agent.agentDid,
    owner: agent.owner,
    endpoint: agent.endpoint,
    status: agent.status,
  };
}

export function usageEventData(record: {
  id: string;
  sessionId: string;
  agentId: string;
  consumerId?: string | null;
  tokensUsed: number;
  cpuMs: number;
  bytesIn: string | number;
  bytesOut: string | number;
  toolCallsCount?: number;
}): Record<string, unknown> {
  return {
    usageId: record.id,
    sessionId: record.sessionId,
    agentId: record.agentId,
    consumerId: record.consumerId ?? null,
    tokensUsed: record.tokensUsed,
    cpuMs: record.cpuMs,
    bytesIn: String(record.bytesIn),
    bytesOut: String(record.bytesOut),
    toolCallsCount: record.toolCallsCount ?? 0,
  };
}

export function receiptEventData(receipt: {
  id: string;
  sessionId: string;
  requestHash: string;
  resultHash: string | null;
  priceComputed: string;
  nonce: string;
  signature: string;
}): Record<string, unknown> {
  return {
    receiptId: receipt.id,
    sessionId: receipt.sessionId,
    requestHash: receipt.requestHash,
    resultHash: receipt.resultHash,
    priceComputed: receipt.priceComputed,
    nonce: receipt.nonce,
    signature: receipt.signature,
  };
}
