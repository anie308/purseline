import { createParamDecorator, Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { UserError } from '../errors';
import { OwnerService } from '../owner/owner';

function bearer(context: ExecutionContext): string {
  const header: unknown = context.switchToHttp().getRequest().headers.authorization;
  const token = typeof header === 'string' ? /^Bearer (\S+)$/i.exec(header)?.[1] : undefined;
  if (!token) throw new UserError('Send your token as "Authorization: Bearer <token>".', 401);
  return token;
}

@Injectable()
export class AgentGuard implements CanActivate {
  constructor(@Inject(OwnerService) private readonly owners: OwnerService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const id = await this.owners.findAgentByToken(bearer(context));
    if (!id) throw new UserError('This agent token is not valid.', 401);
    context.switchToHttp().getRequest().callerId = id;
    return true;
  }
}

@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(@Inject(OwnerService) private readonly owners: OwnerService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const id = await this.owners.findOwnerByToken(bearer(context));
    if (!id) throw new UserError('This owner token is not valid.', 401);
    context.switchToHttp().getRequest().callerId = id;
    return true;
  }
}

/** The id of the agent or owner the guard recognised. */
export const CallerId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => context.switchToHttp().getRequest().callerId,
);
