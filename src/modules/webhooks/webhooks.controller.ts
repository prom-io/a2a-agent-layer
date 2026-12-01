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
import { WebhooksService } from './webhooks.service';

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
  @ApiResponse({ status: 201, description: 'Subscription created' })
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
  async list(@CurrentUser() caller: Caller): Promise<WebhookSubscription[]> {
    return this.webhooks.list(caller.userId);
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
