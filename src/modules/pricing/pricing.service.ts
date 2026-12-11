import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Tariff } from './entities/tariff.entity';
import { CreateTariffDto } from './dto/create-tariff.dto';
import { priceFlat, priceTiered, TieredQuote, validateTiers } from './tiered-pricing';

export interface TariffQuote extends TieredQuote {
  tariffId: string;
  currency: string;
  tiered: boolean;
}

@Injectable()
export class PricingService {
  constructor(
    @InjectRepository(Tariff)
    private readonly tariffRepo: Repository<Tariff>,
  ) {}

  /**
   * Creates a tariff. Tiers are checked as a whole (ascending bounds, one
   * unbounded last tier) before anything is written; without an explicit
   * basePrice a tiered tariff lists at its first tier's unit price.
   */
  async create(data: CreateTariffDto): Promise<Tariff> {
    if (data.tiers) {
      const problems = validateTiers(data.tiers);
      if (problems.length > 0) throw new BadRequestException(problems);
    } else if (data.tierMode) {
      throw new BadRequestException('tierMode needs tiers');
    }
    const tariff = this.tariffRepo.create({
      ...data,
      basePrice: data.basePrice ?? data.tiers?.[0].unitPrice,
      tiers: data.tiers ?? null,
      tierMode: data.tiers ? (data.tierMode ?? 'graduated') : null,
    });
    return this.tariffRepo.save(tariff);
  }

  /** Exact price of `units` under a tariff, line by line. */
  async quote(id: string, units: string): Promise<TariffQuote> {
    const tariff = await this.tariffRepo.findOneBy({ id });
    if (!tariff) throw new NotFoundException(`Tariff ${id} not found`);
    const quote = tariff.tiers
      ? priceTiered(units, tariff.tiers, tariff.tierMode ?? 'graduated')
      : priceFlat(units, tariff.basePrice);
    return { tariffId: tariff.id, currency: tariff.currency, tiered: tariff.tiers !== null, ...quote };
  }

  /**
   * Lists tariffs, newest first. Pass `serviceId` to price one service without
   * downloading the whole tariff table and filtering on the client.
   */
  async findAll(filter: { serviceId?: string } = {}): Promise<Tariff[]> {
    return this.tariffRepo.find({
      where: filter.serviceId ? { serviceId: filter.serviceId } : {},
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string): Promise<Tariff | null> {
    return this.tariffRepo.findOneBy({ id });
  }

  /**
   * Tariffs for many services in one query, grouped by service id.
   *
   * This is the batched replacement for calling a per-service lookup in a
   * loop. Ids are de-duplicated and an empty input does not touch the
   * database at all.
   */
  async findByServiceIds(serviceIds: string[]): Promise<Map<string, Tariff[]>> {
    const grouped = new Map<string, Tariff[]>();
    const ids = Array.from(new Set(serviceIds));
    if (ids.length === 0) return grouped;

    const tariffs = await this.tariffRepo.find({
      where: { serviceId: In(ids) },
      order: { createdAt: 'DESC' },
    });
    for (const tariff of tariffs) {
      const bucket = grouped.get(tariff.serviceId);
      if (bucket) bucket.push(tariff);
      else grouped.set(tariff.serviceId, [tariff]);
    }
    return grouped;
  }
}
