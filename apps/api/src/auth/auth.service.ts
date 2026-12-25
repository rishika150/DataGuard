import { Inject, Injectable } from '@nestjs/common';
import type { UserDto } from '@dataguard/contracts';
import jwt from 'jsonwebtoken';
import { writeAudit } from '../audit/audit';
import { CONFIG, type Config } from '../common/config';
import { Db } from '../common/db';
import { AppError, notFound, tooMany } from '../common/errors';
import { RateLimiter } from '../common/limiter';
import { hashPassword, verifyPassword } from './password';

const ISSUER = 'dataguard';
const WINDOW_MS = 15 * 60_000;
export const DEMO_VIEWER_EMAIL = 'demo-viewer@dataguard.local';

@Injectable()
export class AuthService {
  private readonly byAccount: RateLimiter;
  private readonly byIp: RateLimiter;
  /** Verified against for unknown accounts so response time does not reveal which emails exist. */
  private readonly decoy = hashPassword('decoy-password-never-valid');

  constructor(
    private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.byAccount = new RateLimiter(config.LOGIN_MAX_FAILURES, WINDOW_MS);
    this.byIp = new RateLimiter(config.LOGIN_MAX_FAILURES * 5, WINDOW_MS);
  }

  private get secret(): string {
    if (!this.config.JWT_SECRET) throw new Error('JWT_SECRET is not configured');
    return this.config.JWT_SECRET;
  }

  async login(email: string, password: string, ip: string, requestId: string): Promise<{ user: UserDto; token: string }> {
    const normalized = email.toLowerCase();
    const accountKey = `${ip}|${normalized}`;
    // Counted before the slow hash so that parallel guesses cannot slip under the limit.
    const allowed = [this.byAccount.hit(accountKey), this.byIp.hit(ip)].every(Boolean);
    if (!allowed) throw tooMany('Too many login attempts; try again later');
    const [row] = await this.db.query<UserDto & { password_hash: string }>(
      'SELECT id, email, role, password_hash FROM users WHERE email = $1 AND enabled',
      [normalized],
    );
    const ok = await verifyPassword(password, row?.password_hash ?? (await this.decoy));
    if (!row || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password');
    this.byAccount.clear(accountKey);
    return this.startSession({ id: row.id, email: row.email, role: row.role }, 'LOGIN', requestId);
  }

  async demoLogin(ip: string, requestId: string) {
    if (!this.config.DEMO_MODE) throw notFound('Route');
    if (!this.byIp.hit(`demo|${ip}`)) throw tooMany('Too many login attempts; try again later');
    const [user] = await this.db.query<UserDto>(
      `SELECT id, email, role FROM users WHERE email = $1 AND role = 'VIEWER' AND enabled`,
      [DEMO_VIEWER_EMAIL],
    );
    if (!user) throw notFound('Demo viewer');
    return this.startSession(user, 'DEMO_LOGIN', requestId);
  }

  private async startSession(user: UserDto, action: string, requestId: string) {
    await writeAudit(this.db, {
      actorId: user.id,
      action,
      entityType: 'SESSION',
      entityId: user.id,
      summary: `${user.role} signed in`,
      requestId,
    });
    const token = jwt.sign({}, this.secret, {
      algorithm: 'HS256',
      subject: user.id,
      issuer: ISSUER,
      audience: ISSUER,
      expiresIn: this.config.SESSION_TTL_MINUTES * 60,
    });
    return { user, token };
  }

  /** Role and enabled state come from the database on every request, so revocation is immediate. */
  async authenticate(token: unknown): Promise<UserDto | null> {
    if (typeof token !== 'string' || token.length > 2048) return null;
    let subject: string | undefined;
    try {
      const claims = jwt.verify(token, this.secret, { algorithms: ['HS256'], issuer: ISSUER, audience: ISSUER });
      subject = typeof claims === 'string' ? undefined : claims.sub;
    } catch {
      return null;
    }
    if (!subject) return null;
    const [user] = await this.db.query<UserDto>('SELECT id, email, role FROM users WHERE id::text = $1 AND enabled', [subject]);
    return user ?? null;
  }
}
