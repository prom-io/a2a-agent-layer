import { Controller, Get, Post, Patch, Delete, Param, Body, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { IdentityService } from './identity.service';
import { Agent } from './entities/agent.entity';
import { RegisterAgentDto } from './dto/register-agent.dto';
import { UpdateAgentDto } from './dto/update-agent.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/auth/roles.enum';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AgentHeartbeatService, HeartbeatAck, HeartbeatCaller } from './agent-heartbeat.service';
import { DelegationScope, RequireScope } from '../delegation/delegation-scopes';

@ApiTags('agents')
@Controller('agents')
export class IdentityController {
  constructor(
    private readonly identityService: IdentityService,
    private readonly heartbeats: AgentHeartbeatService,
  ) {}

  @Post()
  @Roles(Role.OPERATOR, Role.ADMIN)
  @ApiOperation({ summary: 'Register a new agent' })
  @ApiResponse({ status: 403, description: 'Caller lacks the operator or admin role' })
  @ApiResponse({ status: 201, description: 'Agent registered (and on-chain if AGENT_REGISTRY_ADDRESS set)' })
  @ApiResponse({ status: 400, description: 'Invalid agent payload' })
  @ApiResponse({ status: 409, description: 'Agent with this DID already exists' })
  async register(@Body() body: RegisterAgentDto): Promise<Agent> {
    return this.identityService.register(body);
  }

  @Get()
  @ApiOperation({ summary: 'List all agents' })
  @ApiResponse({ status: 200, description: 'List of agents' })
  async findAll(): Promise<Agent[]> {
    return this.identityService.findAll();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get agent by ID' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiResponse({ status: 200, description: 'Agent found' })
  @ApiResponse({ status: 404, description: 'Agent not found' })
  async findOne(@Param('id', ParseUUIDPipe) id: string): Promise<Agent> {
    return this.identityService.findOne(id);
  }

  @Post(':id/heartbeat')
  @RequireScope(DelegationScope.HEARTBEAT)
  @Roles(Role.AGENT, Role.OPERATOR, Role.ADMIN, Role.SERVICE)
  @ApiOperation({
    summary: 'Report that the agent is alive; listings of agents that stop reporting are hidden',
  })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiResponse({ status: 201, description: 'Heartbeat recorded, with the deadline for the next one' })
  @ApiResponse({ status: 403, description: 'An agent token for a different agent' })
  @ApiResponse({ status: 404, description: 'Agent not found' })
  @ApiResponse({ status: 409, description: 'Agent is inactive' })
  async heartbeat(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: HeartbeatCaller,
  ): Promise<HeartbeatAck> {
    return this.heartbeats.beat(id, user ?? {});
  }

  @Patch(':id')
  @Roles(Role.OPERATOR, Role.ADMIN)
  @ApiOperation({ summary: 'Update an agent' })
  @ApiResponse({ status: 403, description: 'Caller lacks the operator or admin role' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiResponse({ status: 200, description: 'Agent updated' })
  @ApiResponse({ status: 404, description: 'Agent not found' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAgentDto,
  ): Promise<Agent> {
    return this.identityService.update(id, body);
  }

  @Delete(':id')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Deactivate an agent' })
  @ApiResponse({ status: 403, description: 'Caller lacks the admin role' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiResponse({ status: 200, description: 'Agent deactivated' })
  @ApiResponse({ status: 404, description: 'Agent not found' })
  async deactivate(@Param('id', ParseUUIDPipe) id: string): Promise<Agent> {
    return this.identityService.deactivate(id);
  }
}
