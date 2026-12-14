import { formatPrice, parsePrice, priceFlat, PriceTier, priceTiered } from './tiered-pricing';

/**
 * Property tests: priceTiered against a deliberately naive reference model on
 * a few thousand generated tariffs. The reference walks the units one at a
 * time, which is obviously correct and far too slow for production, so any
 * disagreement is a bug in the fast path.
 *
 * The generator is a seeded PRNG (mulberry32) instead of a property-testing
 * library: runs are reproducible, and a failure message carries the seed and
 * the case so it can be replayed by hand.
 */

const SEED = 0x70726f6d; // "prom", the same seed the contract fuzzing uses
const CASES = 400;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Gen {
  int(min: number, max: number): number;
  price(): string;
  tiers(options?: { discounting?: boolean; maxBound?: number }): PriceTier[];
}

function generator(seed: number): Gen {
  const random = mulberry32(seed);
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  // 0 to 9.99999999 with a random number of decimals, zero included on purpose.
  const priceScaled = () => BigInt(int(0, 999_999_999)) / 10n ** BigInt(int(0, 8));
  const price = () => formatPrice(priceScaled());
  return {
    int,
    price,
    tiers({ discounting = false, maxBound = 2_000 } = {}) {
      const count = int(1, 6);
      const tiers: PriceTier[] = [];
      let bound = 0;
      let last = discounting ? parsePrice('10') : 0n;
      for (let i = 0; i < count; i += 1) {
        const isLast = i === count - 1;
        bound += int(1, Math.max(1, Math.floor(maxBound / count)));
        let unit = parsePrice(price());
        if (discounting) {
          unit = unit > last ? last : unit;
          last = unit;
        }
        tiers.push({ upTo: isLast ? null : bound, unitPrice: formatPrice(unit) });
      }
      return tiers;
    },
  };
}

/** Reference: tier of a single unit (1-based), found by scanning. */
function tierOfUnit(tiers: PriceTier[], unit: number): PriceTier {
  for (const tier of tiers) {
    if (tier.upTo === null || unit <= tier.upTo) return tier;
  }
  return tiers[tiers.length - 1];
}

function referenceGraduated(tiers: PriceTier[], units: number): bigint {
  let total = 0n;
  for (let unit = 1; unit <= units; unit += 1) total += parsePrice(tierOfUnit(tiers, unit).unitPrice);
  return total;
}

function referenceVolume(tiers: PriceTier[], units: number): bigint {
  if (units === 0) return 0n;
  return parsePrice(tierOfUnit(tiers, units).unitPrice) * BigInt(units);
}

/** A second, closed-form model for quantities too large to walk unit by unit. */
function closedFormGraduated(tiers: PriceTier[], units: bigint): bigint {
  let total = 0n;
  let lower = 0n;
  for (const tier of tiers) {
    const upper = tier.upTo === null ? units : BigInt(tier.upTo);
    const span = (upper < units ? upper : units) - lower;
    if (span > 0n) total += span * parsePrice(tier.unitPrice);
    lower = upper;
    if (lower >= units) break;
  }
  return total;
}

function forAll(name: string, check: (gen: Gen, index: number) => void): void {
  it(name, () => {
    const gen = generator(SEED);
    for (let index = 0; index < CASES; index += 1) {
      try {
        check(gen, index);
      } catch (error) {
        throw new Error(`${name}: case ${index} (seed ${SEED}) failed: ${(error as Error).message}`);
      }
    }
  });
}

function assertEqual(actual: unknown, expected: unknown, context: unknown): void {
  if (actual !== expected) {
    throw new Error(`expected ${String(expected)}, got ${String(actual)} for ${JSON.stringify(context)}`);
  }
}

describe('tiered pricing properties', () => {
  forAll('graduated pricing matches the unit-by-unit reference', (gen) => {
    const tiers = gen.tiers();
    const units = gen.int(0, 3_000);
    assertEqual(priceTiered(units, tiers, 'graduated').total, formatPrice(referenceGraduated(tiers, units)), {
      tiers,
      units,
    });
  });

  forAll('volume pricing matches the reference', (gen) => {
    const tiers = gen.tiers();
    const units = gen.int(0, 3_000);
    assertEqual(priceTiered(units, tiers, 'volume').total, formatPrice(referenceVolume(tiers, units)), {
      tiers,
      units,
    });
  });

  forAll('graduated pricing matches the closed form for huge quantities', (gen) => {
    const tiers = gen.tiers({ maxBound: 1_000_000_000 });
    const units = BigInt(gen.int(0, 2_000_000_000)) * BigInt(gen.int(1, 1_000_000));
    assertEqual(priceTiered(units, tiers).total, formatPrice(closedFormGraduated(tiers, units)), {
      tiers,
      units: units.toString(),
    });
  });

  forAll('one more unit costs exactly the price of the tier it lands in', (gen) => {
    const tiers = gen.tiers();
    const units = gen.int(0, 2_500);
    const marginal = parsePrice(priceTiered(units + 1, tiers).total) - parsePrice(priceTiered(units, tiers).total);
    assertEqual(marginal, parsePrice(tierOfUnit(tiers, units + 1).unitPrice), { tiers, units });
  });

  forAll('graduated lines are contiguous, start at unit 1 and add up', (gen) => {
    const tiers = gen.tiers();
    const units = gen.int(1, 3_000);
    const quote = priceTiered(units, tiers);
    let next = 1n;
    let sum = 0n;
    let counted = 0n;
    for (const line of quote.lines) {
      assertEqual(BigInt(line.fromUnit), next, { tiers, units, line });
      assertEqual(BigInt(line.units), BigInt(line.toUnit) - BigInt(line.fromUnit) + 1n, line);
      assertEqual(parsePrice(line.amount), parsePrice(line.unitPrice) * BigInt(line.units), line);
      next = BigInt(line.toUnit) + 1n;
      sum += parsePrice(line.amount);
      counted += BigInt(line.units);
    }
    assertEqual(counted, BigInt(units), { tiers, units });
    assertEqual(formatPrice(sum), quote.total, { tiers, units });
  });

  forAll('graduated totals never decrease as usage grows', (gen) => {
    const tiers = gen.tiers();
    const a = gen.int(0, 3_000);
    const b = a + gen.int(0, 3_000);
    const lower = parsePrice(priceTiered(a, tiers).total);
    const higher = parsePrice(priceTiered(b, tiers).total);
    if (higher < lower) throw new Error(`${b} units cost less than ${a}: ${JSON.stringify(tiers)}`);
  });

  forAll('with discounting tiers, volume pricing never costs more than graduated', (gen) => {
    const tiers = gen.tiers({ discounting: true });
    const units = gen.int(0, 3_000);
    const volume = parsePrice(priceTiered(units, tiers, 'volume').total);
    const graduated = parsePrice(priceTiered(units, tiers, 'graduated').total);
    if (volume > graduated) throw new Error(`volume ${volume} > graduated ${graduated}: ${JSON.stringify({ tiers, units })}`);
  });

  forAll('a single unbounded tier is a flat price in both modes', (gen) => {
    const unitPrice = gen.price();
    const tiers = [{ upTo: null, unitPrice }];
    const units = gen.int(0, 1_000_000);
    const flat = priceFlat(units, unitPrice).total;
    assertEqual(priceTiered(units, tiers, 'graduated').total, flat, { unitPrice, units });
    assertEqual(priceTiered(units, tiers, 'volume').total, flat, { unitPrice, units });
  });

  it('the generator is deterministic for a seed', () => {
    const first = generator(SEED);
    const second = generator(SEED);
    expect(Array.from({ length: 5 }, () => first.tiers())).toEqual(Array.from({ length: 5 }, () => second.tiers()));
  });
});
