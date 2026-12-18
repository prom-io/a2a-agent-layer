import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '../../common/auth/roles.enum';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CAPABILITY_MANIFEST_SCHEMA, ManifestValidation } from './capability-manifest';
import { CapabilityManifestService, ManifestCaller, StoredManifest } from './capability-manifest.service';
import { DelegationScope, RequireScope } from '../delegation/delegation-scopes';

/**
 * Manifest bodies are free-form JSON validated against the manifest schema,
 * so they are taken as `unknown` instead of a DTO class: the global
 * ValidationPipe skips non-class types and the schema does the work.
 */
@ApiTags('manifests')
@Controller()
export class CapabilityManifestController {
  constructor(private readonly manifests: CapabilityManifestService) {}

  @Get('manifests/schema')
  @ApiOperation({ summary: 'The JSON Schema capability manifests are validated against' })
  schema(): unknown {
    return CAPABILITY_MANIFEST_SCHEMA;
  }

  @Post('manifests/validate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Validate a capability manifest without storing it' })
  @ApiBody({ description: 'Capability manifest', schema: { type: 'object' } })
  @ApiResponse({ status: 200, description: '{ valid, errors[] } with a JSON pointer per error' })
  validate(@Body() manifest: unknown): ManifestValidation {
    return this.manifests.validate(manifest);
  }

  @Get('agents/:id/manifest')
  @ApiOperation({ summary: 'The capability manifest an agent published' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiResponse({ status: 404, description: 'Agent not found' })
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<StoredManifest> {
    return this.manifests.get(id);
  }

  @Put('agents/:id/manifest')
  @RequireScope(DelegationScope.MANIFEST_WRITE)
  @Roles(Role.AGENT, Role.OPERATOR, Role.ADMIN)
  @ApiOperation({ summary: 'Publish or replace the capability manifest of an agent' })
  @ApiParam({ name: 'id', description: 'Agent UUID' })
  @ApiBody({ description: 'Capability manifest', schema: { type: 'object' } })
  @ApiResponse({ status: 200, description: 'Stored manifest' })
  @ApiResponse({ status: 403, description: 'An agent publishing for another agent' })
  @ApiResponse({ status: 422, description: 'Validation errors, one JSON pointer each, under details' })
  async publish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() manifest: unknown,
    @CurrentUser() caller: ManifestCaller,
  ): Promise<StoredManifest> {
    return this.manifests.publish(id, manifest, caller ?? {});
  }
}
