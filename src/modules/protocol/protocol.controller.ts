import { Controller, Post, Body, UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiHeader } from '@nestjs/swagger';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency.interceptor';
import { ProtocolService } from './protocol.service';
import { A2aRequestDto } from './dto/a2a-request.dto';

@ApiTags('a2a')
@Controller('a2a')
export class ProtocolController {
  constructor(private readonly protocolService: ProtocolService) {}

  @Post('request')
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
  async handleRequest(@Body() dto: A2aRequestDto) {
    return this.protocolService.handleRequest(dto);
  }
}
