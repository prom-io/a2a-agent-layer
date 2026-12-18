import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '../../common/auth/roles.enum';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CreateDelegationDto } from './dto/create-delegation.dto';
import {
  DelegationCaller,
  DelegationService,
  DelegationView,
  IssuedDelegation,
} from './delegation.service';

/**
 * Managing delegations needs the agent's own token or an operator's; a
 * delegated key cannot mint or revoke keys (no @RequireScope here).
 */
@ApiTags('delegations')
@Controller('agents/:id/delegations')
@Roles(Role.AGENT, Role.OPERATOR, Role.ADMIN)
export class DelegationController {
  constructor(private readonly delegations: DelegationService) {}

  @Post()
  @ApiOperation({ summary: 'Issue a scoped sub-key that acts as the agent until it expires' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiResponse({ status: 201, description: 'The key is in the response, shown only once' })
  @ApiResponse({ status: 403, description: 'Caller is neither the agent nor an operator' })
  @ApiResponse({ status: 409, description: 'Agent inactive or too many live delegations' })
  async issue(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDelegationDto,
    @CurrentUser() caller: DelegationCaller,
  ): Promise<IssuedDelegation> {
    return this.delegations.issue(id, dto, caller ?? {});
  }

  @Get()
  @ApiOperation({ summary: 'Delegations of an agent, newest first, without their keys' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  async list(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: DelegationCaller,
  ): Promise<DelegationView[]> {
    return this.delegations.list(id, caller ?? {});
  }

  @Delete(':delegationId')
  @ApiOperation({ summary: 'Revoke a delegation; the key stops working immediately' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiParam({ name: 'delegationId', description: 'Delegation UUID' })
  @ApiResponse({ status: 404, description: 'No such delegation for this agent' })
  async revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('delegationId', ParseUUIDPipe) delegationId: string,
    @CurrentUser() caller: DelegationCaller,
  ): Promise<DelegationView> {
    return this.delegations.revoke(id, delegationId, caller ?? {});
  }
}
