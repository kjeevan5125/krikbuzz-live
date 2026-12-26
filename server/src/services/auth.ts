import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Db } from '../db.js';
import { ApiError } from '../errors.js';

export interface User { id: number; email: string; name: string; role: 'fan' | 'admin' }
declare module 'express-serve-static-core' {
  interface Request { user?: User }
}

const N = 16384;
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => scryptCallback(password, salt, 64, { N, r: 8, p: 1 }, (e, key) => (e ? reject(e) : resolve(key))));

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${N}$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [, , salt, hash] = stored.split('$');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64')), Buffer.from(hash, 'base64'));
}

export class Auth {
  private decoy = hashPassword(randomBytes(12).toString('hex'));
  constructor(private db: Db, private secret: string) {}

  private session(user: User) {
    return { token: jwt.sign({ sub: String(user.id) }, this.secret, { algorithm: 'HS256', expiresIn: '7d' }), user };
  }

  async signup(email: string, password: string, name: string) {
    const hash = await hashPassword(password);
    // The role is never read from the request. New accounts are always fans.
    const { rows } = await this.db.query(
      `INSERT INTO users (email, name, password_hash) VALUES (lower($1), $2, $3) ON CONFLICT (lower(email)) DO NOTHING RETURNING id, email, name, role`,
      [email, name, hash]);
    if (!rows[0]) throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Log in instead.');
    return this.session(rows[0]);
  }

  async login(email: string, password: string) {
    const { rows } = await this.db.query('SELECT id, email, name, role, password_hash FROM users WHERE lower(email) = lower($1)', [email]);
    // Hash either way, so response time does not reveal which emails exist.
    const ok = await verifyPassword(password, rows[0]?.password_hash ?? (await this.decoy));
    if (!rows[0] || !ok) throw new ApiError(401, 'BAD_CREDENTIALS', 'That email and password do not match.');
    const { password_hash: _, ...user } = rows[0];
    return this.session(user);
  }

  /** Creates or refreshes an account from environment variables. This is the only way to become an admin. */
  async ensureAccount(email: string, password: string, name: string, role: User['role']) {
    await this.db.query(
      `INSERT INTO users (email, name, password_hash, role) VALUES (lower($1), $2, $3, $4)
       ON CONFLICT (lower(email)) DO UPDATE SET password_hash = excluded.password_hash, role = excluded.role`,
      [email, name, await hashPassword(password), role]);
  }

  /** The role comes from the database on every request, so a demotion takes effect at once. */
  private async identify(req: Request): Promise<User | null> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    let id: number;
    try {
      id = Number((jwt.verify(header.slice(7), this.secret, { algorithms: ['HS256'] }) as jwt.JwtPayload).sub);
    } catch {
      throw new ApiError(401, 'BAD_TOKEN', 'Your session has expired. Log in again.');
    }
    const { rows } = await this.db.query('SELECT id, email, name, role FROM users WHERE id = $1', [id]);
    if (!rows[0]) throw new ApiError(401, 'BAD_TOKEN', 'This account no longer exists.');
    return rows[0];
  }

  required = async (req: Request, _res: Response, next: NextFunction) => {
    const user = await this.identify(req);
    if (!user) throw new ApiError(401, 'LOGIN_REQUIRED', 'Log in to do this.');
    req.user = user;
    next();
  };

  admin = async (req: Request, _res: Response, next: NextFunction) => {
    const user = await this.identify(req);
    if (!user) throw new ApiError(401, 'LOGIN_REQUIRED', 'Log in to do this.');
    if (user.role !== 'admin') throw new ApiError(403, 'ADMIN_ONLY', 'Only admins can do this.');
    req.user = user;
    next();
  };
}
