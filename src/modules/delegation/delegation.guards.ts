import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { DelegatedUser, DelegationScope, REQUIRED_SCOPE_KEY } from './delegation-scopes';
import { DelegationService } from './delegation.service';

export interface DelegatedRequest extends Request {
  user?: DelegatedUser | Record<string, unknown>;
  delegated?: boolean;
}

/**
 * Authenticates callers presenting a delegated sub-key.
 *
 * Runs before JwtAuthGuard. Without the header it does nothing. With it, the
 * key must be valid: an explicit credential that is wrong, expired or revoked
 * is answered with 401 rather than falling through to other schemes, so a
 * revoked key never quietly works through some other path.
 */
@Injectable()
export class DelegationKeyGuard implements CanActivate {
  constructor(
    private readonly delegations: DelegationService,
    private readonly config: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<DelegatedRequest>();
    const header = this.config.get<string>('security.delegation.header', 'x-delegation-key');
    const presented = request.headers[header];
    if (presented === undefined) return true;

    const value = Array.isArray(presented) ? presented[0] : presented;
    const user = value ? await this.delegations.authenticate(value) : null;
    if (!user) throw new UnauthorizedException('Delegation key is invalid, expired or revoked');

    request.user = user;
    request.delegated = true;
    return true;
  }
}

/**
 * Confines delegated callers to the endpoints that declare a scope with
 * @RequireScope, and to the scopes their key carries. Every other caller is
 * left to the role checks.
 */
@Injectable()
export class DelegationScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<DelegatedRequest>();
    if (!request.delegated) return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const required = this.reflector.getAllAndOverride<DelegationScope | undefined>(REQUIRED_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) {
      throw new ForbiddenException('Delegated keys cannot call this endpoint');
    }
    const scopes = (request.user as DelegatedUser).scopes ?? [];
    if (!scopes.includes(required)) {
      throw new ForbiddenException(`Delegated key lacks the ${required} scope`);
    }
    return true;
  }
}
