import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UsageRecord } from './entities/usage-record.entity';
import { Receipt } from './entities/receipt.entity';
import { BlockchainService } from '../../common/blockchain/blockchain.service';
import { randomUUID } from 'crypto';
import { WebhooksService } from '../webhooks/webhooks.service';
import { receiptEventData, usageEventData, WebhookEvent } from '../webhooks/webhook-events';

@Injectable()
export class MeteringService {
  private readonly logger = new Logger(MeteringService.name);

  constructor(
    @InjectRepository(UsageRecord)
    private readonly usageRepo: Repository<UsageRecord>,
    @InjectRepository(Receipt)
    private readonly receiptRepo: Repository<Receipt>,
    private readonly blockchainService: BlockchainService,
    @Optional() private readonly webhooks?: WebhooksService,
  ) {}

  async recordUsage(data: Partial<UsageRecord>): Promise<UsageRecord> {
    const record = await this.usageRepo.save(this.usageRepo.create(data));
    this.webhooks?.publish(WebhookEvent.USAGE_RECORDED, usageEventData(record));
    return record;
  }

  async getUsageBySession(sessionId: string): Promise<UsageRecord[]> {
    return this.usageRepo.find({ where: { sessionId } });
  }

  async createSignedReceipt(params: {
    sessionId: string;
    requestHash: string;
    resultHash?: string;
    usageMetrics: Record<string, unknown>;
    priceComputed: string;
  }): Promise<Receipt> {
    const nonce = randomUUID();
    const messageToSign = JSON.stringify({
      sessionId: params.sessionId,
      requestHash: params.requestHash,
      resultHash: params.resultHash ?? null,
      usageMetrics: params.usageMetrics,
      priceComputed: params.priceComputed,
      nonce,
    });

    const signature = await this.blockchainService.signMessage(messageToSign);

    const receipt = this.receiptRepo.create({
      sessionId: params.sessionId,
      requestHash: params.requestHash,
      resultHash: params.resultHash ?? null,
      usageMetrics: params.usageMetrics,
      priceComputed: params.priceComputed,
      nonce,
      signature,
    });

    const saved = await this.receiptRepo.save(receipt);
    this.webhooks?.publish(WebhookEvent.RECEIPT_ISSUED, receiptEventData(saved));
    this.logger.log(`Receipt created for session ${params.sessionId}, nonce: ${nonce}`);
    return saved;
  }

  async createReceipt(data: Partial<Receipt>): Promise<Receipt> {
    const receipt = this.receiptRepo.create(data);
    return this.receiptRepo.save(receipt);
  }

  async getReceiptsBySession(sessionId: string): Promise<Receipt[]> {
    return this.receiptRepo.find({ where: { sessionId } });
  }
}
