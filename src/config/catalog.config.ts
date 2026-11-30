import { registerAs } from '@nestjs/config';
import { DEFAULT_NEUTRAL_REPUTATION, parseRankWeights } from '../modules/catalog/catalog-ranking';

function fractionFromEnv(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
    ? parsed
    : fallback;
}

function intFromEnv(raw: string | undefined, fallback: number, min: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

/** Catalog ranking and listing knobs for `GET /services?sort=best`. */
export const catalogConfig = registerAs('catalog', () => ({
  // "reputation:0.5,price:0.3,relevance:0.2"; normalized to sum to 1.
  rankWeights: parseRankWeights(process.env.CATALOG_RANK_WEIGHTS),
  // Reputation assumed for agents the verification network has not scored.
  neutralReputation: fractionFromEnv(
    process.env.CATALOG_NEUTRAL_REPUTATION,
    DEFAULT_NEUTRAL_REPUTATION,
  ),
  // Listings of agents whose last heartbeat is older than this are hidden.
  staleAfterMs: intFromEnv(process.env.AGENT_HEARTBEAT_STALE_AFTER_MS, 300_000, 1_000),
}));
