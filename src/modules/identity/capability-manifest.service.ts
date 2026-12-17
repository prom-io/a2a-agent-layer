import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from '../../common/auth/roles.enum';
import { CapabilityManifest, ManifestValidation, validateManifest } from './capability-manifest';
import { Agent } from './entities/agent.entity';

export interface ManifestCaller {
  did?: string;
  role?: string;
}

export interface StoredManifest {
  agentId: string;
  agentDid: string;
  manifest: CapabilityManifest | null;
  updatedAt: string | null;
}

@Injectable()
export class CapabilityManifestService {
  constructor(
    @InjectRepository(Agent)
    private readonly agents: Repository<Agent>,
  ) {}

  validate(manifest: unknown): ManifestValidation {
    return validateManifest(manifest);
  }

  async get(agentId: string): Promise<StoredManifest> {
    return this.view(await this.load(agentId));
  }

  /**
   * Publishes a manifest for an agent. It must validate and name the agent's
   * own DID; an agent may only publish its own manifest, operators and
   * admins may publish for any agent.
   */
  async publish(agentId: string, manifest: unknown, caller: ManifestCaller, now = new Date()): Promise<StoredManifest> {
    const agent = await this.load(agentId);

    const privileged = caller.role === Role.OPERATOR || caller.role === Role.ADMIN;
    if (!privileged && caller.did !== agent.agentDid) {
      throw new ForbiddenException('An agent can only publish its own capability manifest');
    }

    const result = validateManifest(manifest, agent.agentDid);
    if (!result.valid) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        error: 'Unprocessable Entity',
        message: 'Capability manifest does not validate',
        details: result.errors,
      });
    }

    agent.capabilityManifest = manifest as CapabilityManifest;
    agent.manifestUpdatedAt = now;
    await this.agents.update(
      { id: agentId },
      { capabilityManifest: agent.capabilityManifest as never, manifestUpdatedAt: now },
    );
    return this.view(agent);
  }

  /** The manifest column is not selected by default; ask for it explicitly. */
  private async load(agentId: string): Promise<Agent> {
    const agent = await this.agents.findOne({
      where: { id: agentId },
      select: { id: true, agentDid: true, manifestUpdatedAt: true, capabilityManifest: true },
    });
    if (!agent) throw new NotFoundException(`Agent ${agentId} not found`);
    return agent;
  }

  private view(agent: Agent): StoredManifest {
    return {
      agentId: agent.id,
      agentDid: agent.agentDid,
      manifest: agent.capabilityManifest ?? null,
      updatedAt: agent.manifestUpdatedAt ? agent.manifestUpdatedAt.toISOString() : null,
    };
  }
}
