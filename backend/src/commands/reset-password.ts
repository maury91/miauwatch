/**
 * Prints a link that sets a new password for a profile, for when no administrator can sign in:
 *
 *   docker compose exec miauwatch reset-password <email>
 *   ./dist/miauwatch reset-password <email>
 *
 * It runs beside the server, so it writes its few rows over a connection of its own: opening the
 * database as the server does would run migrations and clear the streams the server has open.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { Database } from 'bun:sqlite';

import { hashToken } from '@utils/token-hash.util';

const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** A failure to print as it is. */
class CommandError extends Error {}

/** As TypeORM stores dates. */
const stored = (date: Date): string => date.toISOString().replace('T', ' ').replace('Z', '');

/**
 * Store a new reset link for the profile, replacing any earlier one. Upper and lower case may differ
 * from the address as stored, while only one profile fits.
 */
function createResetToken(databasePath: string, email: string): { email: string; token: string } {
  const now = new Date();
  if (!existsSync(databasePath))
    throw new CommandError(
      `There is no Miauwatch database at ${databasePath}. Set DATA_DIR to the server's data directory.`
    );
  const db = new Database(databasePath, { readwrite: true, create: false });
  try {
    // The server may be writing
    db.run('PRAGMA busy_timeout = 10000');
    db.run('PRAGMA foreign_keys = ON');
    if (!db.query(`SELECT 1 FROM sqlite_master WHERE name = 'password_reset'`).get())
      throw new CommandError('Start this version of Miauwatch once, then run the command again.');

    const token = randomBytes(32).toString('base64url');
    const profile = db
      .transaction(() => {
        const users = db
          .query<
            { id: string; email: string; status: string },
            [string]
          >('SELECT id, email, status FROM users WHERE lower(email) = lower(?)')
          .all(email);
        const user = users.find(match => match.email === email) ?? users[0];
        if (users.length > 1 && user.email !== email)
          throw new CommandError(
            `Several profiles use ${email}. Type one exactly: ${users.map(match => match.email).join(', ')}`
          );
        if (!user) {
          const administrators = db
            .query<{ email: string }, []>(`SELECT email FROM users WHERE role = 'admin'`)
            .all()
            .map(administrator => administrator.email);
          throw new CommandError(
            `No profile uses ${email}. Administrators: ${administrators.join(', ') || 'none'}`
          );
        }
        if (user.status !== 'active')
          throw new CommandError(
            `${user.email} is blocked or deleted: an administrator has to unblock or restore it first.`
          );
        db.query('DELETE FROM password_reset WHERE userId = ?').run(user.id);
        db.query(
          `INSERT INTO password_reset (id, tokenHash, userId, createdBy, expiresAt, createdAt)
         VALUES (?, ?, ?, NULL, ?, ?)`
        ).run(
          randomUUID(),
          hashToken(token),
          user.id,
          stored(new Date(now.getTime() + LINK_LIFETIME_MS)),
          stored(now)
        );
        db.query(
          `INSERT INTO audit_logs (id, eventType, severity, description, metadata, createdAt)
         VALUES (?, 'PASSWORD_RESET_REQUEST', 'WARNING', ?, ?, ?)`
        ).run(
          randomUUID(),
          'Password reset link created on the server',
          JSON.stringify({ action: 'reset_link_created', targetUserId: user.id }),
          stored(now)
        );
        return user.email;
      })
      .immediate();
    return { email: profile, token };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const [typed, ...rest] = process.argv.slice(2);
  try {
    if (!typed || typed.startsWith('-') || rest.length)
      throw new CommandError('Usage: reset-password <email>');
    const { email, token } = createResetToken(
      resolve(process.env.DATA_DIR || 'data', 'database.sqlite'),
      typed
    );
    /* eslint-disable no-console */
    console.log(`Open this page on your Miauwatch address to choose a new password for ${email}:`);
    console.log(`\n  /reset-password#${token}\n`);
    console.log(`For example: http://localhost:3000/reset-password#${token}`);
    console.log('It works once, for 24 hours.');
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    console.error(error.message);
    /* eslint-enable no-console */
    process.exit(1);
  }
}
