export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

/** A device a profile is signed in on. `id` names the row; it can't be used to act as the session. */
export interface DeviceSession {
  id: string;
  /** The session that asked. */
  current: boolean;
  userAgent: string | null;
  lastIpAddress: string | null;
  lastAccessedAt: string;
  createdAt: string;
}
