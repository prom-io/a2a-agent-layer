import { Controller, Post, Body, UseInterceptors, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiHeader } from '@nestjs/swagger';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency.interceptor';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { DelegationScope, RequireScope } from '../delegation/delegation-scopes';
import { ProtocolService } from './protocol.service';
import { A2aRequestDto } from './dto/a2a-request.dto';

@ApiTags('a2a')
@Controller('a2a')
export class ProtocolController {
  constructor(private readonly protocolService: ProtocolService) {}

  @Post('request')
  @RequireScope(DelegationScope.A2A_INVOKE)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Retrying with the same key and body returns the stored response (Idempotency-Replayed: true) ' +
      'instead of processing, metering and billing the request again',
  })
  @ApiResponse({ status: 409, description: 'Nonce replayed, or the same Idempotency-Key is still in progress' })
  @ApiResponse({ status: 422, description: 'Idempotency-Key reused with a different body' })
  @ApiOperation({ summary: 'Send A2A request and get processed response with signed receipt' })
  @ApiResponse({ status: 201, description: 'A2A response with receipt' })
  @ApiResponse({ status: 400, description: 'Invalid envelope or signature' })
  @ApiResponse({ status: 403, description: 'Policy denied the request' })
  async handleRequest(
    @Body() dto: A2aRequestDto,
    @CurrentUser() caller?: { did?: string; delegationId?: string },
  ) {
    // A sub-key acts as its agent and only as its agent.
    if (caller?.delegationId && dto.agentFromId !== caller.did) {
      throw new ForbiddenException('A delegated key can only send requests as its own agent');
    }
    return this.protocolService.handleRequest(dto);
  }
}
