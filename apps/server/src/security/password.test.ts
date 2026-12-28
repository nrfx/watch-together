import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';

describe('password hashing (scrypt)', () => {
  it('hashes with salt and verifies matching password', async () => {
    const hash = await hashPassword('секретный-пароль');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain('секретный-пароль');
    expect(await verifyPassword('секретный-пароль', hash)).toBe(true);
    expect(await verifyPassword('другой-пароль', hash)).toBe(false);
  });

  it('produces unique hashes for identical passwords', async () => {
    const h1 = await hashPassword('same');
    const h2 = await hashPassword('same');
    expect(h1).not.toBe(h2);
  });

  it('returns false on malformed stored hashes', async () => {
    expect(await verifyPassword('abc', 'invalid')).toBe(false);
    expect(await verifyPassword('abc', 'scrypt$salt$not-hex')).toBe(false);
  });
});
