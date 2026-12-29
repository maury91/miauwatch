import type { UserRole, UserStatus } from '@entities/user.entity';

import { AppError } from './base.error';
import { HttpError } from './http.error';

export class LoginError extends AppError {
  constructor(public email: string) {
    super('Invalid credentials', 'auth', 'invalid_credentials');
  }
}

export class RoleError extends AppError {
  constructor(
    public role: UserRole,
    public email: string
  ) {
    super('Insufficient permissions', 'auth', 'insufficient_permissions');
  }
}

export class AuthError extends AppError {
  constructor() {
    super('Authentication required', 'auth', 'unauthorized');
  }
}

export class InvalidTokenError extends AppError {
  constructor() {
    super('Invalid token', 'auth', 'invalid_token');
  }
}

/** Said only to someone who proved the account is theirs (its password, or an approved QR code). */
export class ProfileInactiveError extends HttpError {
  constructor(status: Exclude<UserStatus, 'active'>) {
    super(
      403,
      status === 'blocked'
        ? 'This profile is blocked. Ask an administrator to unblock it.'
        : 'This profile is waiting to be deleted. Ask an administrator to restore it.',
      { code: status === 'blocked' ? 'profile_blocked' : 'profile_pending_deletion' }
    );
  }
}

/** The change needs a profile that isn't waiting to be deleted. */
export class ProfilePendingDeletionError extends HttpError {
  constructor(message = 'This profile is waiting to be deleted. Restore it first.') {
    super(409, message, { code: 'profile_pending_deletion' });
  }
}

/** Erasing has begun (parts of the profile may be gone), so it can't be restored. */
export class ProfileBeingDeletedError extends HttpError {
  constructor() {
    super(409, 'This profile is already being deleted.', { code: 'profile_being_deleted' });
  }
}

export class EmailTakenError extends HttpError {
  constructor() {
    super(409, 'An account with this email already exists', { code: 'email_taken' });
  }
}

/** Not 401, which clients take for an expired session. */
export class WrongPasswordError extends HttpError {
  constructor() {
    super(403, 'The current password is wrong', { code: 'wrong_password' });
  }
}

export class LastAdministratorError extends HttpError {
  constructor() {
    super(409, 'This is the only active administrator. Make another profile one first.', {
      code: 'last_administrator',
    });
  }
}

export class UserAlreadyExistsError extends AppError {
  constructor() {
    super('User already exists', 'auth', 'user_already_exists');
  }
}

export class AdminAlreadyExistsError extends AppError {
  constructor() {
    super('Admin user already exists', 'auth', 'admin_already_exists');
  }
}
