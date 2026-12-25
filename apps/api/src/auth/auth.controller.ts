import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { type LoginRequest, loginRequest, type UserDto } from '@dataguard/contracts';
import type { CookieOptions, Response } from 'express';
import { CONFIG, type Config } from '../common/config';
import { type Actor, type AppRequest, ZodPipe } from '../common/http';
import { AuthService } from './auth.service';
import { CurrentActor, Public, SESSION_COOKIE } from './guard';

@Controller('api/v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private cookie(): CookieOptions {
    return { httpOnly: true, sameSite: 'lax', secure: this.config.secureCookies, path: '/' };
  }

  private respond(res: Response, session: { user: UserDto; token: string }): { user: UserDto } {
    res.cookie(SESSION_COOKIE, session.token, { ...this.cookie(), maxAge: this.config.SESSION_TTL_MINUTES * 60_000 });
    return { user: session.user };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(loginRequest, 'body')) body: LoginRequest,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, await this.auth.login(body.email, body.password, req.ip ?? 'unknown', req.requestId));
  }

  @Public()
  @Post('demo')
  @HttpCode(200)
  async demo(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.demoLogin(req.ip ?? 'unknown', req.requestId));
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, this.cookie());
  }

  @Get('me')
  me(@CurrentActor() actor: Actor): { user: UserDto } {
    return { user: actor.user };
  }
}
