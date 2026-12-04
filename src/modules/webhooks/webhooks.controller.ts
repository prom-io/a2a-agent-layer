import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '../../common/auth/roles.enum';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CreateWebhookDto } from './dto/create-webhook.dto';
import { WebhookDelivery } from './entities/webhook-delivery.entity';
import { WebhookSubscription } from './entities/webhook-subscription.entity';
import { WebhookSubscriptionView, WebhooksService } from './webhooks.service';

interface Caller {
  userId: string;
}

@ApiTags('webhooks')
@Controller('webhooks')
@Roles(Role.OPERATOR, Role.ADMIN, Role.SERVICE)
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Post()
  @ApiOperation({ summary: 'Subscribe a URL to agent and usage events' })
  @ApiResponse({
    status: 201,
    description: 'Subscription created; the response carries the signing secret, shown only once',
  })
  @ApiResponse({ status: 400, description: 'Invalid URL or unknown event' })
  @ApiResponse({ status: 409, description: 'Subscription limit reached' })
  async create(
    @CurrentUser() caller: Caller,
    @Body() dto: CreateWebhookDto,
  ): Promise<WebhookSubscription> {
    return this.webhooks.create(caller.userId, dto);
  }

  @Get()
  @ApiOperation({ summary: "List the caller's subscriptions" })
  async list(@CurrentUser() caller: Caller): Promise<WebhookSubscriptionView[]> {
    return this.webhooks.list(caller.userId);
  }

  @Post(':id/rotate-secret')
  @ApiOperation({ summary: 'Replace the signing secret; the new one is returned once' })
  @ApiParam({ name: 'id', description: 'Subscription UUID' })
  @ApiResponse({ status: 201, description: 'Subscription with the new secret' })
  @ApiResponse({ status: 404, description: 'No such subscription for this caller' })
  async rotateSecret(
    @CurrentUser() caller: Caller,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<WebhookSubscription> {
    return this.webhooks.rotateSecret(id, caller.userId);
  }

  @Get(':id/deliveries')
  @ApiOperation({ summary: 'Recent deliveries of a subscription, newest first' })
  @ApiParam({ name: 'id', description: 'Subscription UUID' })
  @ApiResponse({ status: 404, description: 'No such subscription for this caller' })
  async deliveries(
    @CurrentUser() caller: Caller,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ): Promise<WebhookDelivery[]> {
    return this.webhooks.listDeliveries(id, caller.userId, limit);
  }

  @Post(':id/deliveries/:deliveryId/replay')
  @ApiOperation({ summary: 'Send a failed or exhausted delivery again now' })
  @ApiParam({ name: 'id', description: 'Subscription UUID' })
  @ApiParam({ name: 'deliveryId', description: 'Delivery UUID' })
  @ApiResponse({ status: 201, description: 'The delivery after the new attempt' })
  @ApiResponse({ status: 404, description: 'No such subscription or delivery for this caller' })
  @ApiResponse({ status: 409, description: 'The delivery already succeeded' })
  async replay(
    @CurrentUser() caller: Caller,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deliveryId', ParseUUIDPipe) deliveryId: string,
  ): Promise<WebhookDelivery> {
    return this.webhooks.replay(id, deliveryId, caller.userId);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a subscription and its delivery history' })
  @ApiParam({ name: 'id', description: 'Subscription UUID' })
  @ApiResponse({ status: 204, description: 'Removed' })
  @ApiResponse({ status: 404, description: 'No such subscription for this caller' })
  async remove(
    @CurrentUser() caller: Caller,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.webhooks.remove(id, caller.userId);
  }
}
