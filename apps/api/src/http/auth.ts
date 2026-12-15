import { createParamDecorator, Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { UserError } from '../errors';
import { OwnerService } from '../owner/owner';

function bearer(context: ExecutionContext): string {
  const header: unknown = context.switchToHttp().getRequest().headers.authorization;
  const token = typeof header === 'string' ? /^Bearer (\S+)$/i.exec(header)?.[1] : undefined;
  if (!token) throw new UserError('Send your token as "Authorization: Bearer <token>".', 401);
  return token;
}

function refuse(owners: OwnerService, token: string, who: string): never {
  const mode = /^aw[ot]_live_/.test(token) ? 'live' : 'test';
  throw new UserError(
    mode === owners.mode
      ? `This ${who} token is not valid.`
      : `This is a ${mode} token, but this Purseline is in ${owners.mode} mode. Check the address and the token.`,
    401,
  );
}

@Injectable()
export class AgentGuard implements CanActivate {
  constructor(@Inject(OwnerService) private readonly owners: OwnerService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const token = bearer(context);
    const id = await this.owners.findAgentByToken(token);
    if (!id) refuse(this.owners, token, 'agent');
    context.switchToHttp().getRequest().callerId = id;
    return true;
  }
}

@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(@Inject(OwnerService) private readonly owners: OwnerService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const token = bearer(context);
    const id = await this.owners.findOwnerByToken(token);
    if (!id) refuse(this.owners, token, 'owner');
    context.switchToHttp().getRequest().callerId = id;
    return true;
  }
}

/** The id of the agent or owner the guard recognised. */
export const CallerId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => context.switchToHttp().getRequest().callerId,
);
