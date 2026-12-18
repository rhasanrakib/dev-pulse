import type { Role, Access } from '../../../common/interfaces/access.interface';

export interface UserInput {
  email?: unknown;
  name?: unknown;
  role?: unknown;
  access?: unknown;
}

export interface CleanUserInput {
  email: string;
  name: string | null;
  role: Role;
  access: Access;
}
