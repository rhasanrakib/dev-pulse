import type { Access, Role } from '../../../common/interfaces/access.interface';

export type UserStatus = 'invited' | 'active';

/** What the session keeps about the signed-in User. */
export interface SessionUser {
  id: string;
  email: string | null;
  name: string | null;
  /** The User's sessionVersion when signing in; a different one signs out. */
  v: number;
  /** Signed in with an old username: must add an email first. */
  needsEmail?: boolean;
}

/** The signed-in User as the guard loads it on each request. */
export interface CurrentUser extends SessionUser {
  role: Role;
  access: Access;
}
