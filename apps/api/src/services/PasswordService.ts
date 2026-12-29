import argon2 from 'argon2';

export interface PasswordParams {
  memoryKib: number;
  timeCost: number;
}

/** argon2id. Passwords are NFKC-normalized so visually identical Unicode forms hash the same. */
export class PasswordService {
  private dummy: Promise<string> | null = null;

  constructor(private readonly params: PasswordParams) {}

  private opts() {
    return {
      type: argon2.argon2id as 2,
      memoryCost: this.params.memoryKib,
      timeCost: this.params.timeCost,
      parallelism: 1,
    };
  }

  hash(password: string): Promise<string> {
    return argon2.hash(password.normalize('NFKC'), this.opts());
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password.normalize('NFKC'));
    } catch {
      return false;
    }
  }

  needsRehash(hash: string): boolean {
    return argon2.needsRehash(hash, this.opts());
  }

  /** Spends the same CPU as a real verify, so unknown emails cannot be told apart by timing. */
  async burn(password: string): Promise<void> {
    this.dummy ??= this.hash('dummy-password-for-timing-equalisation');
    await this.verify(await this.dummy, password);
  }
}
