/**
 * Tiered pricing with volume breakpoints.
 *
 *   tiers: [{ upTo: 1000, unitPrice: "0.002" },
 *           { upTo: 10000, unitPrice: "0.0015" },
 *           { upTo: null, unitPrice: "0.001" }]
 *
 * graduated  every unit is priced by the tier it falls into: the first 1 000
 *            units at 0.002, the next 9 000 at 0.0015, the rest at 0.001.
 * volume     all units are priced at the rate of the tier the total falls
 *            into: 5 000 units cost 5 000 x 0.0015.
 *
 * Prices are decimal strings with at most 8 fractional digits (the scale of
 * the tariffs table) and all arithmetic is integer arithmetic on bigint
 * scaled by 10^8, so a quote is exact for any number of units.
 */

export type TierMode = 'graduated' | 'volume';
export const TIER_MODES: readonly TierMode[] = ['graduated', 'volume'];

export interface PriceTier {
  /** Inclusive upper bound in units; null for the last, unbounded tier. */
  upTo: number | null;
  unitPrice: string;
}

export interface QuoteLine {
  tier: number;
  /** First and last unit priced by this line, 1-based and inclusive. */
  fromUnit: string;
  toUnit: string;
  units: string;
  unitPrice: string;
  amount: string;
}

export interface TieredQuote {
  mode: TierMode;
  units: string;
  total: string;
  lines: QuoteLine[];
}

export const PRICE_DECIMALS = 8;
export const MAX_TIERS = 20;
const SCALE = 10n ** BigInt(PRICE_DECIMALS);
const PRICE_PATTERN = /^\d{1,10}(\.\d{1,8})?$/;

/** "0.0015" -> 150000n (scaled by 10^8). */
export function parsePrice(value: string): bigint {
  if (!PRICE_PATTERN.test(value)) {
    throw new TypeError(`Invalid price "${value}": up to 10 integer and 8 fractional digits`);
  }
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(PRICE_DECIMALS, '0'));
}

/** 150000n -> "0.00150000", the way numeric(18,8) prints it. */
export function formatPrice(scaled: bigint): string {
  const negative = scaled < 0n;
  const absolute = negative ? -scaled : scaled;
  const fraction = (absolute % SCALE).toString().padStart(PRICE_DECIMALS, '0');
  return `${negative ? '-' : ''}${absolute / SCALE}.${fraction}`;
}

/** Units as a non-negative integer; accepts numbers, numeric strings and bigint. */
export function parseUnits(units: number | string | bigint): bigint {
  if (typeof units === 'bigint') {
    if (units < 0n) throw new RangeError('units must not be negative');
    return units;
  }
  const text = String(units).trim();
  if (!/^\d{1,18}$/.test(text)) {
    throw new RangeError(`Invalid units "${units}": expected a non-negative integer`);
  }
  return BigInt(text);
}

/**
 * Returns the problems with a tier list; empty when it is valid. Tiers must
 * have strictly increasing positive bounds and end with exactly one unbounded
 * tier, so every quantity has a price.
 */
export function validateTiers(tiers: PriceTier[]): string[] {
  const problems: string[] = [];
  if (!Array.isArray(tiers) || tiers.length === 0) return ['at least one tier is required'];
  if (tiers.length > MAX_TIERS) problems.push(`at most ${MAX_TIERS} tiers`);

  let previous = 0;
  tiers.forEach((tier, index) => {
    const last = index === tiers.length - 1;
    if (!PRICE_PATTERN.test(String(tier?.unitPrice))) {
      problems.push(`tier ${index + 1}: unitPrice must be a decimal with at most 8 fractional digits`);
    }
    if (last) {
      if (tier?.upTo !== null) problems.push(`tier ${index + 1}: the last tier must have upTo null`);
      return;
    }
    if (!Number.isSafeInteger(tier?.upTo) || (tier.upTo as number) <= previous) {
      problems.push(`tier ${index + 1}: upTo must be an integer above ${previous}`);
      return;
    }
    previous = tier.upTo as number;
  });
  return problems;
}

/** Index of the tier that `quantity` (>= 1) falls into. */
function tierIndexOf(tiers: PriceTier[], quantity: bigint): number {
  const index = tiers.findIndex((tier) => tier.upTo === null || quantity <= BigInt(tier.upTo));
  return index === -1 ? tiers.length - 1 : index;
}

/** Prices `units` against validated tiers. */
export function priceTiered(
  unitsInput: number | string | bigint,
  tiers: PriceTier[],
  mode: TierMode = 'graduated',
): TieredQuote {
  const problems = validateTiers(tiers);
  if (problems.length > 0) throw new RangeError(`Invalid tiers: ${problems.join('; ')}`);
  const units = parseUnits(unitsInput);
  const lines: QuoteLine[] = [];
  // Summed as scaled integers: line amounts can exceed what a tariff price
  // may be, so they are never parsed back from their printed form.
  let total = 0n;
  const add = (index: number, from: bigint, to: bigint) => {
    const price = parsePrice(tiers[index].unitPrice);
    total += price * (to - from + 1n);
    lines.push(line(index, from, to, price));
  };

  if (units > 0n && mode === 'volume') {
    add(tierIndexOf(tiers, units), 1n, units);
  } else if (units > 0n) {
    let lower = 0n;
    for (let index = 0; index < tiers.length && lower < units; index += 1) {
      const bound = tiers[index].upTo;
      const upper = bound === null || BigInt(bound) > units ? units : BigInt(bound);
      if (upper > lower) add(index, lower + 1n, upper);
      lower = upper;
    }
  }

  return { mode, units: units.toString(), total: formatPrice(total), lines };
}

function line(index: number, from: bigint, to: bigint, price: bigint): QuoteLine {
  const count = to - from + 1n;
  return {
    tier: index + 1,
    fromUnit: from.toString(),
    toUnit: to.toString(),
    units: count.toString(),
    unitPrice: formatPrice(price),
    amount: formatPrice(price * count),
  };
}

/** Flat price for tariffs without tiers: basePrice x units. */
export function priceFlat(unitsInput: number | string | bigint, basePrice: string): TieredQuote {
  const units = parseUnits(unitsInput);
  const price = parsePrice(normalizePrice(basePrice));
  return {
    mode: 'graduated',
    units: units.toString(),
    total: formatPrice(price * units),
    lines: units > 0n ? [line(0, 1n, units, price)] : [],
  };
}

/** "0.50000000" from Postgres or "0.5" from a client both parse; trailing zeros past 8 digits are dropped. */
export function normalizePrice(value: string): string {
  const text = String(value).trim();
  const [whole, fraction = ''] = text.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return trimmed ? `${whole}.${trimmed}` : whole;
}
