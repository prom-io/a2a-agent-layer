import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Repository } from 'typeorm';
import { CreateTariffDto, QuoteDto } from './dto/create-tariff.dto';
import { Tariff, TariffType } from './entities/tariff.entity';
import { PricingService } from './pricing.service';
import {
  formatPrice,
  normalizePrice,
  parsePrice,
  parseUnits,
  priceFlat,
  PriceTier,
  priceTiered,
  validateTiers,
} from './tiered-pricing';

const tiers: PriceTier[] = [
  { upTo: 1000, unitPrice: '0.002' },
  { upTo: 10000, unitPrice: '0.0015' },
  { upTo: null, unitPrice: '0.001' },
];

describe('fixed-point helpers', () => {
  it('round-trips prices at 8 decimals', () => {
    expect(parsePrice('0.0015')).toBe(150_000n);
    expect(formatPrice(parsePrice('12.5'))).toBe('12.50000000');
    expect(formatPrice(-1n)).toBe('-0.00000001');
  });

  it.each(['', '-1', '1e-3', '0.000000001', '1,5', '12345678901'])('rejects the price %p', (price) => {
    expect(() => parsePrice(price)).toThrow(TypeError);
  });

  it('accepts units as number, string or bigint', () => {
    expect(parseUnits(5)).toBe(5n);
    expect(parseUnits(' 12 ')).toBe(12n);
    expect(parseUnits(10n ** 15n)).toBe(10n ** 15n);
    expect(() => parseUnits(-1)).toThrow(RangeError);
    expect(() => parseUnits(1.5)).toThrow(RangeError);
    expect(() => parseUnits(-1n)).toThrow(RangeError);
  });

  it('normalizes what Postgres prints', () => {
    expect(normalizePrice('0.50000000')).toBe('0.5');
    expect(normalizePrice('3.00000000')).toBe('3');
  });
});

describe('validateTiers', () => {
  it('accepts ascending bounds ending with an unbounded tier', () => {
    expect(validateTiers(tiers)).toEqual([]);
    expect(validateTiers([{ upTo: null, unitPrice: '1' }])).toEqual([]);
  });

  it('reports every problem', () => {
    expect(
      validateTiers([
        { upTo: 100, unitPrice: '0.1' },
        { upTo: 100, unitPrice: 'cheap' },
        { upTo: 50, unitPrice: '0.05' },
      ]),
    ).toEqual([
      'tier 2: unitPrice must be a decimal with at most 8 fractional digits',
      'tier 2: upTo must be an integer above 100',
      'tier 3: the last tier must have upTo null',
    ]);
  });

  it('needs at least one and at most twenty tiers', () => {
    expect(validateTiers([])).toEqual(['at least one tier is required']);
    const many = Array.from({ length: 21 }, (_, i) => ({ upTo: i === 20 ? null : i + 1, unitPrice: '1' }));
    expect(validateTiers(many)).toContain('at most 20 tiers');
  });
});

describe('priceTiered', () => {
  it('prices each unit by its own tier in graduated mode', () => {
    const quote = priceTiered(25_000, tiers, 'graduated');

    // 1000 x 0.002 + 9000 x 0.0015 + 15000 x 0.001
    expect(quote.total).toBe('30.50000000');
    expect(quote.lines).toEqual([
      { tier: 1, fromUnit: '1', toUnit: '1000', units: '1000', unitPrice: '0.00200000', amount: '2.00000000' },
      { tier: 2, fromUnit: '1001', toUnit: '10000', units: '9000', unitPrice: '0.00150000', amount: '13.50000000' },
      { tier: 3, fromUnit: '10001', toUnit: '25000', units: '15000', unitPrice: '0.00100000', amount: '15.00000000' },
    ]);
  });

  it('prices every unit at the reached tier in volume mode', () => {
    const quote = priceTiered(5_000, tiers, 'volume');

    expect(quote.total).toBe('7.50000000');
    expect(quote.lines).toHaveLength(1);
    expect(quote.lines[0]).toMatchObject({ tier: 2, units: '5000' });
  });

  it('treats a breakpoint as the last unit of its tier', () => {
    expect(priceTiered(1000, tiers, 'volume').lines[0].tier).toBe(1);
    expect(priceTiered(1001, tiers, 'volume').lines[0].tier).toBe(2);
    expect(priceTiered(1000, tiers).lines).toHaveLength(1);
    expect(priceTiered(1001, tiers).lines.map((l) => l.units)).toEqual(['1000', '1']);
  });

  it('costs nothing for zero units', () => {
    expect(priceTiered(0, tiers)).toEqual({ mode: 'graduated', units: '0', total: '0.00000000', lines: [] });
  });

  it('stays exact far beyond Number.MAX_SAFE_INTEGER', () => {
    const quote = priceTiered('900000000000000000', [{ upTo: null, unitPrice: '0.00000001' }]);
    expect(quote.total).toBe('9000000000.00000000');
  });

  it('refuses invalid tiers', () => {
    expect(() => priceTiered(1, [{ upTo: 5, unitPrice: '1' }])).toThrow('Invalid tiers');
  });
});

describe('priceFlat', () => {
  it('multiplies the base price', () => {
    expect(priceFlat(3, '0.50000000')).toMatchObject({ total: '1.50000000', units: '3' });
    expect(priceFlat(0, '1').lines).toEqual([]);
  });
});

describe('PricingService tiers', () => {
  let tariffs: Record<string, jest.Mock>;
  let pricing: PricingService;
  const base = {
    agentId: '11111111-1111-4111-8111-111111111111',
    serviceId: '22222222-2222-4222-8222-222222222222',
    type: TariffType.PER_TOKEN,
  };

  beforeEach(() => {
    tariffs = {
      create: jest.fn((data) => data),
      save: jest.fn(async (row) => ({ id: 't-1', currency: 'PROM', ...row })),
      findOneBy: jest.fn(),
    };
    pricing = new PricingService(tariffs as unknown as Repository<Tariff>);
  });

  it('stores tiers in graduated mode by default and lists at the first tier price', async () => {
    const created = await pricing.create({ ...base, tiers });

    expect(created).toMatchObject({ basePrice: '0.002', tierMode: 'graduated', tiers });
  });

  it('keeps flat tariffs flat', async () => {
    const created = await pricing.create({ ...base, basePrice: '0.4' });

    expect(created).toMatchObject({ basePrice: '0.4', tiers: null, tierMode: null });
  });

  it('rejects broken breakpoints and a mode without tiers', async () => {
    await expect(
      pricing.create({ ...base, tiers: [{ upTo: 10, unitPrice: '1' }] }),
    ).rejects.toThrow(BadRequestException);
    await expect(pricing.create({ ...base, basePrice: '1', tierMode: 'volume' })).rejects.toThrow(
      'tierMode needs tiers',
    );
    expect(tariffs.save).not.toHaveBeenCalled();
  });

  it('quotes tiered and flat tariffs', async () => {
    tariffs.findOneBy.mockResolvedValueOnce({ id: 't-1', currency: 'PROM', tiers, tierMode: 'volume', basePrice: '0.002' });
    expect(await pricing.quote('t-1', '20000')).toMatchObject({
      tariffId: 't-1',
      currency: 'PROM',
      tiered: true,
      mode: 'volume',
      total: '20.00000000',
    });

    tariffs.findOneBy.mockResolvedValueOnce({ id: 't-2', currency: 'PROM', tiers: null, tierMode: null, basePrice: '0.50000000' });
    expect(await pricing.quote('t-2', '4')).toMatchObject({ tiered: false, total: '2.00000000' });
  });

  it('answers 404 for an unknown tariff', async () => {
    tariffs.findOneBy.mockResolvedValue(null);
    await expect(pricing.quote('nope', '1')).rejects.toThrow(NotFoundException);
  });
});

describe('tariff DTOs', () => {
  const errors = (cls: new () => object, plain: Record<string, unknown>) =>
    validateSync(plainToInstance(cls, plain) as object).map((e) => e.property);

  const valid = {
    agentId: '11111111-1111-4111-8111-111111111111',
    serviceId: '22222222-2222-4222-8222-222222222222',
    type: 'per_token',
  };

  it('needs a base price only without tiers', () => {
    expect(errors(CreateTariffDto, valid)).toEqual(['basePrice']);
    expect(errors(CreateTariffDto, { ...valid, tiers })).toEqual([]);
    expect(errors(CreateTariffDto, { ...valid, basePrice: '0.5' })).toEqual([]);
  });

  it('validates every tier', () => {
    expect(
      errors(CreateTariffDto, { ...valid, tiers: [{ upTo: 0, unitPrice: '1' }, { upTo: null, unitPrice: 'x' }] }),
    ).toEqual(['tiers']);
  });

  it('accepts units as a number or a string', () => {
    expect(errors(QuoteDto, { units: 25000 })).toEqual([]);
    expect(errors(QuoteDto, { units: '25000' })).toEqual([]);
    expect(errors(QuoteDto, { units: -5 })).toEqual(['units']);
    expect(errors(QuoteDto, { units: '1.5' })).toEqual(['units']);
  });
});
