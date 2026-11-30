import { jest } from '@jest/globals';
import { AdminAuthService } from './admin-auth.service';
import * as argon2 from 'argon2';

describe('AdminAuthService', () => {
  let service: AdminAuthService;
  let mockUserModel: any;

  beforeEach(async () => {
    const passwordHash = await argon2.hash('correctPassword123');
    mockUserModel = {
      findOne: jest.fn().mockImplementation(({ username }: any) => {
        if (username === 'admin') {
          return Promise.resolve({
            username: 'admin',
            passwordHash,
            save: jest.fn(() => Promise.resolve(true)),
          });
        }
        return Promise.resolve(null);
      }),
    };

    service = new AdminAuthService(mockUserModel as any);
  });

  it('validates a correct password using argon2', async () => {
    const user = await service.validateUser('admin', 'correctPassword123');
    expect(user).not.toBeNull();
    expect(user?.username).toBe('admin');
  });

  it('rejects an incorrect password', async () => {
    const user = await service.validateUser('admin', 'wrongPassword');
    expect(user).toBeNull();
  });

  it('rejects a non-existent user', async () => {
    const user = await service.validateUser('unknown', 'anyPassword');
    expect(user).toBeNull();
  });

  it('changes password successfully when current password matches', async () => {
    const result = await service.changePassword(
      'admin',
      'correctPassword123',
      'newSecurePassword456',
    );
    expect(result).toBe(true);
  });

  it('fails to change password when current password does not match', async () => {
    const result = await service.changePassword(
      'admin',
      'wrongCurrentPassword',
      'newSecurePassword456',
    );
    expect(result).toBe(false);
  });
});
