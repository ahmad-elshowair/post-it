import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import RefreshTokenModel from '../../src/models/refreshToken.js';
import { queryRows, useTestDatabase } from '../helpers/db.js';
import { createUser, createUsers } from '../helpers/fixtures.js';

// ───── REFRESH TOKEN ROTATION ──────────────────────────────

useTestDatabase();

const model = new RefreshTokenModel();

const REVOKE_STATEMENT = /^\s*UPDATE\s+refresh_tokens\b/i;
const SUCCESSOR_STATEMENT = /^\s*INSERT\s+INTO\s+refresh_tokens\b/i;

const inOneMinute = (): Date => new Date(Date.now() + 60_000);

const inThePast = (): Date => new Date(Date.now() - 60_000);

type TStoredToken = { token_id: string; fingerprint_hash: string; is_revoked: boolean };

const tokensOf = (userId: string): Promise<TStoredToken[]> =>
  queryRows<TStoredToken>(
    `SELECT token_id, fingerprint_hash, is_revoked
     FROM refresh_tokens
     WHERE user_id = $1
     ORDER BY created_at, fingerprint_hash`,
    [userId],
  );

type TRealQuery = (this: Client, text: unknown, ...args: unknown[]) => unknown;

// Every statement still reaches PostgreSQL; the one a case names is the only one that rejects.
const wrapClientQuery = (
  shouldReject: (client: Client, text: string) => boolean,
  rejection: string,
) => {
  const realQuery = Client.prototype.query as unknown as TRealQuery;

  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: Client,
    text: unknown,
    ...args: unknown[]
  ) {
    if (typeof text === 'string' && shouldReject(this, text.trim())) {
      return Promise.reject(new Error(rejection));
    }

    return realQuery.call(this, text, ...args);
  } as unknown as typeof Client.prototype.query);

  return spy;
};

/** Fail the first statement that matches `statement`, whichever connection runs it. */
const failStatement = (statement: RegExp): ReturnType<typeof wrapClientQuery> => {
  let failed = false;

  return wrapClientQuery((_client, text) => {
    if (!failed && statement.test(text)) {
      failed = true;
      return true;
    }
    return false;
  }, `injected: ${statement.source} failed`);
};

/** Fail the first `COMMIT` of the connection that ran `statement`: the end of that transaction. */
const failCommitOf = (statement: RegExp): ReturnType<typeof wrapClientQuery> => {
  const inThatTransaction = new WeakSet<Client>();

  return wrapClientQuery((client, text) => {
    if (statement.test(text)) {
      inThatTransaction.add(client);
    }
    return text.toUpperCase() === 'COMMIT' && inThatTransaction.has(client);
  }, 'injected: COMMIT failed');
};

describe('RefreshTokenModel.rotateToken', () => {
  it('revokes the consumed token and issues its successor', async () => {
    const user = await createUser();
    const consumedHash = randomUUID();
    const successorHash = randomUUID();
    await model.createToken(user.user_id, consumedHash, inOneMinute());

    const successorId = await model.rotateToken(
      user.user_id,
      consumedHash,
      successorHash,
      inOneMinute(),
    );

    const stored = await tokensOf(user.user_id);
    expect(stored).toEqual([
      { token_id: expect.any(String), fingerprint_hash: consumedHash, is_revoked: true },
      { token_id: successorId, fingerprint_hash: successorHash, is_revoked: false },
    ]);
  });

  it.each([
    { step: 'the revocation', fail: () => failStatement(REVOKE_STATEMENT) },
    { step: 'the successor', fail: () => failStatement(SUCCESSOR_STATEMENT) },
    { step: 'the commit', fail: () => failCommitOf(REVOKE_STATEMENT) },
  ])('leaves the consumed token valid and no successor when $step fails', async ({ fail }) => {
    const user = await createUser();
    const consumedHash = randomUUID();
    await model.createToken(user.user_id, consumedHash, inOneMinute());

    const spy = fail();
    try {
      await expect(
        model.rotateToken(user.user_id, consumedHash, randomUUID(), inOneMinute()),
      ).rejects.toThrow('injected:');
    } finally {
      spy.mockRestore();
    }

    expect(await tokensOf(user.user_id)).toEqual([
      { token_id: expect.any(String), fingerprint_hash: consumedHash, is_revoked: false },
    ]);
  });
});

// ───── REUSE DETECTION ──────────────────────────────

describe('RefreshTokenModel.verifyTokenStatus', () => {
  it("answers 'valid' for a token that is neither revoked nor expired", async () => {
    const user = await createUser();
    const hash = randomUUID();
    await model.createToken(user.user_id, hash, inOneMinute());

    expect(await model.verifyTokenStatus(user.user_id, hash)).toBe('valid');
  });

  it("answers 'revoked' for a token that a rotation consumed", async () => {
    const user = await createUser();
    const consumedHash = randomUUID();
    await model.createToken(user.user_id, consumedHash, inOneMinute());
    await model.rotateToken(user.user_id, consumedHash, randomUUID(), inOneMinute());

    expect(await model.verifyTokenStatus(user.user_id, consumedHash)).toBe('revoked');
  });

  it("answers 'revoked' for a token that revoking every session turned off", async () => {
    const user = await createUser();
    const hash = randomUUID();
    await model.createToken(user.user_id, hash, inOneMinute());

    await model.revokeAllUserTokens(user.user_id);

    expect(await model.verifyTokenStatus(user.user_id, hash)).toBe('revoked');
  });

  it.each(['an unknown fingerprint', 'an expired token that was never revoked'])(
    "answers 'invalid' for %s",
    async (caseName) => {
      const user = await createUser();
      const hash = randomUUID();
      await model.createToken(user.user_id, hash, inThePast());

      const presented = caseName === 'an unknown fingerprint' ? randomUUID() : hash;

      expect(await model.verifyTokenStatus(user.user_id, presented)).toBe('invalid');
    },
  );

  it("answers 'invalid' for a user who has no token", async () => {
    expect(await model.verifyTokenStatus(randomUUID(), randomUUID())).toBe('invalid');
  });
});

describe('RefreshTokenModel.revokeAllUserTokens', () => {
  it('revokes every active token of the user and no token of another user', async () => {
    const [user, other] = await createUsers(2);
    for (let index = 0; index < 3; index++) {
      await model.createToken(user.user_id, randomUUID(), inOneMinute());
    }
    const otherHash = randomUUID();
    await model.createToken(other.user_id, otherHash, inOneMinute());

    expect(await model.revokeAllUserTokens(user.user_id)).toBe(3);

    const stored = await tokensOf(user.user_id);
    expect(stored).toHaveLength(3);
    expect(stored.every((token) => token.is_revoked)).toBe(true);
    expect(await tokensOf(other.user_id)).toEqual([
      { token_id: expect.any(String), fingerprint_hash: otherHash, is_revoked: false },
    ]);
  });
});
