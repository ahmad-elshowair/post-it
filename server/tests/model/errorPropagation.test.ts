import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  bookmark_model,
  like_model,
  message_model,
  post_model,
  share_model,
} from '../../src/controllers/factory.js';
import { AppError } from '../../src/utilities/appError.js';
import { classifyPgError } from '../../src/utilities/pgError.js';
import { useTestDatabase } from '../helpers/db.js';
import { createPost, createUser, createUsers } from '../helpers/fixtures.js';

// ───── DATABASE ERROR CAUSE PROPAGATION ──────────────────────────────

useTestDatabase();

const captureError = async (fn: () => Promise<unknown>): Promise<Error> => {
  try {
    await fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected operation to reject');
};

describe('database error cause propagation across models (FR-025)', () => {
  it('share_model preserves 23514 (self-share) and 23503 (missing post) in its cause chain', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const selfShareErr = await captureError(() =>
      share_model.share(author.user_id, post.post_id, null),
    );
    expect(classifyPgError(selfShareErr)).toMatchObject({
      pgCode: '23514',
      httpStatus: 422,
    });

    const missingPostErr = await captureError(() =>
      share_model.share(author.user_id, randomUUID(), null),
    );
    expect(classifyPgError(missingPostErr)).toMatchObject({
      pgCode: '23503',
      httpStatus: 400,
    });
  });

  it('post_model preserves 23503 (missing author) in its cause chain', async () => {
    const err = await captureError(() =>
      post_model.create({
        user_id: randomUUID(),
        description: 'orphan post',
        image: '',
      }),
    );

    expect(classifyPgError(err)).toMatchObject({
      pgCode: '23503',
      httpStatus: 400,
    });
  });

  it('like_model preserves 22P02 (invalid UUID syntax) in its cause chain', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const err = await captureError(() =>
      like_model.like({ user_id: 'not-a-uuid', post_id: post.post_id }),
    );

    expect(classifyPgError(err)).toMatchObject({
      pgCode: '22P02',
      httpStatus: 500,
    });
  });

  it('bookmark_model preserves 22P02 (invalid UUID syntax) in its cause chain', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const err = await captureError(() => bookmark_model.toggle('not-a-uuid', post.post_id));

    expect(classifyPgError(err)).toMatchObject({
      pgCode: '22P02',
      httpStatus: 500,
    });
  });

  it('message_model preserves 23514 raised inside a transaction as cause on AppError 422', async () => {
    const [sender, recipient] = await createUsers(2);

    const err = await captureError(() =>
      message_model.sendMessage({
        senderId: sender.user_id,
        recipientId: recipient.user_id,
        content: '',
      }),
    );

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(422);
    expect(classifyPgError(err)).toMatchObject({
      pgCode: '23514',
      httpStatus: 422,
    });
  });
});
