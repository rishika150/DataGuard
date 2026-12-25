import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES, type Role } from '@dataguard/contracts';
import { CONFIG, type Config } from '../common/config';
import { AppError, forbidden, unauthorized } from '../common/errors';
import type { Actor, AppRequest } from '../common/http';
import { AuthService } from './auth.service';

export const SESSION_COOKIE = 'dg_session';
const PUBLIC = 'dg:public';
const MIN_ROLE = 'dg:min-role';

export const Public = () => SetMetadata(PUBLIC, true);
/** Minimum role; ADMIN includes OPERATOR includes VIEWER. */
export const RequireRole = (role: Role) => SetMetadata(MIN_ROLE, role);

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  if (!req.user) throw unauthorized();
  return { user: req.user, requestId: req.requestId };
});

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Global guard: same-origin check on mutations, then session, then role. Deny by default. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (!SAFE_METHODS.has(req.method) && req.headers.origin !== this.config.origin) {
      throw new AppError(403, 'ORIGIN_REJECTED', 'Request origin is not allowed');
    }
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const user = await this.auth.authenticate(cookies?.[SESSION_COOKIE]);
    if (!user) throw unauthorized();
    req.user = user;
    // A mutation without an explicit role is treated as OPERATOR rather than silently open.
    const fallback: Role = SAFE_METHODS.has(req.method) ? 'VIEWER' : 'OPERATOR';
    const required = this.reflector.getAllAndOverride<Role | undefined>(MIN_ROLE, targets) ?? fallback;
    if (ROLES.indexOf(user.role) < ROLES.indexOf(required)) throw forbidden();
    return true;
  }
}
