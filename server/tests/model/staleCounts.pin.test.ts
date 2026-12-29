import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  bookmark_model,
  comment_model,
  follow_model,
  like_model,
  post_model,
  share_model,
  user_model,
} from '../../src/controllers/factory.js';
import { mapWithConcurrentLimit, poolConcurrency } from '../helpers/concurrency.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { at, createPost, createUsers } from '../helpers/fixtures.js';

// ───── COUNTER MAINTENANCE BY DATABASE TRIGGERS ──────────────────────────────

useTestDatabase();

type TPostCounters = {
  number_of_likes: number;
  number_of_comments: number;
  number_of_bookmarks: number;
  number_of_shares: number;
};

type TUserCounters = { number_of_followers: number; number_of_followings: number };

const postCounters = (postId: string): Promise<TPostCounters | null> =>
  queryOne<TPostCounters>(
    `SELECT number_of_likes, number_of_comments, number_of_bookmarks, number_of_shares
     FROM posts WHERE post_id = $1`,
    [postId],
  );

const postRowCounts = (postId: string): Promise<TPostCounters | null> =>
  queryOne<TPostCounters>(
    `SELECT
       (SELECT count(*)::int FROM likes WHERE post_id = $1) AS number_of_likes,
       (SELECT count(*)::int FROM comments WHERE post_id = $1) AS number_of_comments,
       (SELECT count(*)::int FROM bookmarks WHERE post_id = $1) AS number_of_bookmarks,
       (SELECT count(*)::int FROM shares WHERE original_post_id = $1) AS number_of_shares`,
    [postId],
  );

const userCounters = (userId: string): Promise<TUserCounters | null> =>
  queryOne<TUserCounters>(
    'SELECT number_of_followers, number_of_followings FROM users WHERE user_id = $1',
    [userId],
  );

const userRowCounts = (userId: string): Promise<TUserCounters | null> =>
  queryOne<TUserCounters>(
    `SELECT
       (SELECT count(*)::int FROM follows WHERE user_id_followed = $1) AS number_of_followers,
       (SELECT count(*)::int FROM follows WHERE user_id_following = $1) AS number_of_followings`,
    [userId],
  );

const createTag = async (name: string): Promise<string> => {
  const tagId = randomUUID();
  await queryOne('INSERT INTO tags (tag_id, name) VALUES ($1, $2)', [tagId, name]);
  return tagId;
};

const addTagToPost = (postId: string, tagId: string) =>
  queryOne('INSERT INTO post_tags (post_id, tag_id) VALUES ($1, $2)', [postId, tagId]);

const tagPostCounts = async (names: string[]): Promise<Record<string, number>> => {
  const rows = await queryRows<{ name: string; post_count: number }>(
    'SELECT name, post_count FROM tags WHERE name = ANY($1::text[])',
    [names],
  );
  return Object.fromEntries(rows.map((row) => [row.name, row.post_count]));
};

const updatedAt = async (
  table: 'posts' | 'users',
  idColumn: 'post_id' | 'user_id',
  id: string,
): Promise<string | undefined> =>
  (
    await queryOne<{ updated_at: Date }>(`SELECT updated_at FROM ${table} WHERE ${idColumn} = $1`, [
      id,
    ])
  )?.updated_at.toISOString();

describe('counter maintenance by database triggers', () => {
  it('keeps every counter exact when a deleted user takes their likes, comments, bookmarks, follows and tags with them', async () => {
    const [survivor, doomed] = await createUsers(2);
    const survivorPost = await createPost({ user_id: survivor.user_id });
    const doomedPost = await createPost({ user_id: doomed.user_id });
    const tagId = await createTag('deleted_user_tag');

    await like_model.like({ user_id: doomed.user_id, post_id: survivorPost.post_id });
    const doomedComment = await comment_model.create({
      post_id: survivorPost.post_id,
      user_id: doomed.user_id,
      content: 'Gone with its author',
    });
    // A reply falls with its parent comment, whoever wrote it.
    for (const content of ['first reply', 'second reply']) {
      await comment_model.create({
        post_id: survivorPost.post_id,
        user_id: survivor.user_id,
        content,
        parent_comment_id: doomedComment.comment_id,
      });
    }
    await bookmark_model.toggle(doomed.user_id, survivorPost.post_id);
    await follow_model.follow(doomed.user_id, survivor.user_id);
    await follow_model.follow(survivor.user_id, doomed.user_id);
    await addTagToPost(doomedPost.post_id, tagId);

    expect(await postCounters(survivorPost.post_id)).toEqual({
      number_of_likes: 1,
      number_of_comments: 3,
      number_of_bookmarks: 1,
      number_of_shares: 0,
    });
    expect(await userCounters(survivor.user_id)).toEqual({
      number_of_followers: 1,
      number_of_followings: 1,
    });
    expect(await userCounters(doomed.user_id)).toEqual({
      number_of_followers: 1,
      number_of_followings: 1,
    });
    expect(await tagPostCounts(['deleted_user_tag'])).toEqual({ deleted_user_tag: 1 });

    await user_model.delete(doomed.user_id);

    expect(await postCounters(survivorPost.post_id)).toEqual({
      number_of_likes: 0,
      number_of_comments: 0,
      number_of_bookmarks: 0,
      number_of_shares: 0,
    });
    expect(await postCounters(survivorPost.post_id)).toEqual(
      await postRowCounts(survivorPost.post_id),
    );
    expect(await userCounters(survivor.user_id)).toEqual({
      number_of_followers: 0,
      number_of_followings: 0,
    });
    expect(await userCounters(survivor.user_id)).toEqual(await userRowCounts(survivor.user_id));
    expect(await tagPostCounts(['deleted_user_tag'])).toEqual({ deleted_user_tag: 0 });
  });

  it('hands a deleted post back to its tag and leaves the post beside it untouched', async () => {
    const [author, reader] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const survivingPost = await createPost({ user_id: author.user_id });
    const tagId = await createTag('deleted_post_tag');

    await like_model.like({ user_id: reader.user_id, post_id: post.post_id });
    await comment_model.create({
      post_id: post.post_id,
      user_id: reader.user_id,
      content: 'Goes with the post',
    });
    await bookmark_model.toggle(reader.user_id, post.post_id);
    await share_model.share(reader.user_id, post.post_id, 'look');
    await addTagToPost(post.post_id, tagId);
    await addTagToPost(survivingPost.post_id, tagId);

    expect(await postCounters(post.post_id)).toEqual({
      number_of_likes: 1,
      number_of_comments: 1,
      number_of_bookmarks: 1,
      number_of_shares: 1,
    });
    expect(await tagPostCounts(['deleted_post_tag'])).toEqual({ deleted_post_tag: 2 });

    await post_model.delete(post.post_id as string);

    expect(await tagPostCounts(['deleted_post_tag'])).toEqual({ deleted_post_tag: 1 });
    expect(await postCounters(survivingPost.post_id)).toEqual({
      number_of_likes: 0,
      number_of_comments: 0,
      number_of_bookmarks: 0,
      number_of_shares: 0,
    });
  });

  it('drops the comment count by a parent comment and by each of its three replies', async () => {
    const [author, commenter, replier] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });
    const parent = await comment_model.create({
      post_id: post.post_id,
      user_id: commenter.user_id,
      content: 'Parent',
    });
    for (const n of [1, 2, 3]) {
      await comment_model.create({
        post_id: post.post_id,
        user_id: replier.user_id,
        content: `Reply ${n}`,
        parent_comment_id: parent.comment_id,
      });
    }
    const commentCount = async (): Promise<number | undefined> =>
      (await postCounters(post.post_id))?.number_of_comments;

    expect(await commentCount()).toBe(4);

    await comment_model.delete(parent.comment_id as string, commenter.user_id);

    expect(await commentCount()).toBe(0);
    expect(
      await queryRows('SELECT comment_id FROM comments WHERE post_id = $1', [post.post_id]),
    ).toEqual([]);
  });

  it('moves each tag count when an edit swaps the tags of a post, and none when they stay', async () => {
    const [author] = await createUsers(1);
    const post = await post_model.create({
      user_id: author.user_id,
      description: 'First #alpha #beta',
    });
    expect(await tagPostCounts(['alpha', 'beta'])).toEqual({ alpha: 1, beta: 1 });

    const edited = await post_model.update(post.post_id as string, {
      user_id: author.user_id,
      description: 'Edited #beta #gamma',
      updated_at: at(9),
    });
    expect(await tagPostCounts(['alpha', 'beta', 'gamma'])).toEqual({
      alpha: 0,
      beta: 1,
      gamma: 1,
    });

    await post_model.update(edited.post_id as string, {
      user_id: author.user_id,
      description: 'Edited again #gamma #beta',
      updated_at: at(10),
    });
    expect(await tagPostCounts(['alpha', 'beta', 'gamma'])).toEqual({
      alpha: 0,
      beta: 1,
      gamma: 1,
    });
  });

  it('changes no counter twice when a write is repeated, and none when there is nothing to remove', async () => {
    const [author, actor, stranger] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });
    const likeCount = async (): Promise<number | undefined> =>
      (await postCounters(post.post_id))?.number_of_likes;
    const shareCount = async (): Promise<number | undefined> =>
      (await postCounters(post.post_id))?.number_of_shares;
    const bookmarkCount = async (): Promise<number | undefined> =>
      (await postCounters(post.post_id))?.number_of_bookmarks;

    await like_model.like({ user_id: actor.user_id, post_id: post.post_id });
    // Neither changes a row, so neither may move the counter.
    await queryOne(
      `INSERT INTO likes (user_id, post_id) VALUES ($1, $2)
       ON CONFLICT (user_id, post_id) DO NOTHING`,
      [actor.user_id, post.post_id],
    );
    await queryOne('DELETE FROM likes WHERE user_id = $1 AND post_id = $2', [
      stranger.user_id,
      post.post_id,
    ]);
    expect(await likeCount()).toBe(1);
    await like_model.like({ user_id: actor.user_id, post_id: post.post_id });
    expect(await likeCount()).toBe(0);

    await bookmark_model.toggle(actor.user_id, post.post_id);
    await bookmark_model.toggle(actor.user_id, post.post_id);
    expect(await bookmarkCount()).toBe(0);

    await share_model.share(actor.user_id, post.post_id, 'first');
    expect(await share_model.share(actor.user_id, post.post_id, 'second')).toEqual({
      share: null,
      action: 'already_shared',
    });
    expect(await share_model.unshare(stranger.user_id, post.post_id)).toEqual({
      action: 'unshared',
    });
    expect(await shareCount()).toBe(1);
    await share_model.unshare(actor.user_id, post.post_id);
    expect(await shareCount()).toBe(0);

    await follow_model.follow(actor.user_id, author.user_id);
    expect(await follow_model.follow(actor.user_id, author.user_id)).toEqual({
      message: 'Already Following this User!',
      action: 'already_following',
    });
    await follow_model.unFollow(stranger.user_id, author.user_id);
    expect(await userCounters(author.user_id)).toEqual({
      number_of_followers: 1,
      number_of_followings: 0,
    });
    await follow_model.unFollow(actor.user_id, author.user_id);
    expect(await userCounters(author.user_id)).toEqual({
      number_of_followers: 0,
      number_of_followings: 0,
    });
  });

  it('ends at exactly 100 and then exactly 0 when 100 users like and unlike one post at once', async () => {
    const [author] = await createUsers(1);
    const likers = await createUsers(100);
    const post = await createPost({ user_id: author.user_id });

    await mapWithConcurrentLimit(likers, poolConcurrency(), (liker) =>
      like_model.like({ user_id: liker.user_id, post_id: post.post_id }),
    );
    expect(await postCounters(post.post_id)).toEqual({
      number_of_likes: 100,
      number_of_comments: 0,
      number_of_bookmarks: 0,
      number_of_shares: 0,
    });

    await mapWithConcurrentLimit(likers, poolConcurrency(), (liker) =>
      like_model.like({ user_id: liker.user_id, post_id: post.post_id }),
    );
    expect(await postCounters(post.post_id)).toEqual(await postRowCounts(post.post_id));
    expect(await postCounters(post.post_id)).toEqual({
      number_of_likes: 0,
      number_of_comments: 0,
      number_of_bookmarks: 0,
      number_of_shares: 0,
    });
  });

  it('floors a decrement at zero under a counter that reads too low, and refuses a negative or a NULL counter', async () => {
    const [author, liker, follower, followed] = await createUsers(4);
    const post = await createPost({ user_id: author.user_id });

    await like_model.like({ user_id: liker.user_id, post_id: post.post_id });
    await follow_model.follow(follower.user_id, followed.user_id);
    await queryOne('UPDATE posts SET number_of_likes = 0 WHERE post_id = $1', [post.post_id]);
    await queryOne('UPDATE users SET number_of_followers = 0 WHERE user_id = $1', [
      followed.user_id,
    ]);

    await like_model.like({ user_id: liker.user_id, post_id: post.post_id });
    await follow_model.unFollow(follower.user_id, followed.user_id);

    expect((await postCounters(post.post_id))?.number_of_likes).toBe(0);
    expect((await userCounters(followed.user_id))?.number_of_followers).toBe(0);

    const refusals: readonly [sql: string, id: string, code: string][] = [
      ['UPDATE posts SET number_of_likes = -1 WHERE post_id = $1', post.post_id, '23514'],
      ['UPDATE posts SET number_of_likes = NULL WHERE post_id = $1', post.post_id, '23502'],
      ['UPDATE users SET number_of_followers = -1 WHERE user_id = $1', followed.user_id, '23514'],
      ['UPDATE users SET number_of_followers = NULL WHERE user_id = $1', followed.user_id, '23502'],
    ];
    for (const [sql, id, code] of refusals) {
      await expect(queryOne(sql, [id]), sql).rejects.toMatchObject({ code });
    }
  });

  it('leaves the update time of a post and of a user untouched while their counters move, so a liked post keeps its place in the feed', async () => {
    const [author, actor] = await createUsers(2, { updated_at: at(8) });
    const older = await createPost({ user_id: author.user_id, updated_at: at(5) });
    const newer = await createPost({ user_id: author.user_id, updated_at: at(7) });
    const feedOrder = async (): Promise<(string | undefined)[]> =>
      (await post_model.feed(author.user_id, 11)).data.map((item) => item.activity_id);
    expect(await feedOrder()).toEqual([newer.post_id, older.post_id]);

    await like_model.like({ user_id: actor.user_id, post_id: older.post_id });
    await bookmark_model.toggle(actor.user_id, older.post_id);
    await comment_model.create({ post_id: older.post_id, user_id: actor.user_id, content: 'Nice' });
    await follow_model.follow(author.user_id, actor.user_id);
    await follow_model.unFollow(author.user_id, actor.user_id);

    expect([
      await updatedAt('posts', 'post_id', older.post_id),
      await updatedAt('posts', 'post_id', newer.post_id),
    ]).toEqual([at(5).toISOString(), at(7).toISOString()]);
    expect([
      await updatedAt('users', 'user_id', author.user_id),
      await updatedAt('users', 'user_id', actor.user_id),
    ]).toEqual([at(8).toISOString(), at(8).toISOString()]);
    expect(await feedOrder()).toEqual([newer.post_id, older.post_id]);
  });

  it('lets two users unfollow each other at once without a deadlock and with exact counters', async () => {
    for (let round = 0; round < 3; round++) {
      const [first, second] = await createUsers(2);
      await follow_model.follow(first.user_id, second.user_id);
      await follow_model.follow(second.user_id, first.user_id);

      await Promise.all([
        follow_model.unFollow(first.user_id, second.user_id),
        follow_model.unFollow(second.user_id, first.user_id),
      ]);

      for (const user of [first, second]) {
        expect(await userCounters(user.user_id)).toEqual({
          number_of_followers: 0,
          number_of_followings: 0,
        });
      }
    }
  });

  it('leaves exact counters when two users are deleted at once and their cascades meet on the same post', async () => {
    const [author, first, second] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });

    await like_model.like({ user_id: first.user_id, post_id: post.post_id });
    await like_model.like({ user_id: second.user_id, post_id: post.post_id });
    await follow_model.follow(first.user_id, second.user_id);
    await follow_model.follow(second.user_id, first.user_id);

    const outcomes = await Promise.allSettled([
      user_model.delete(first.user_id),
      user_model.delete(second.user_id),
    ]);
    const deleted = outcomes.filter((outcome) => outcome.status === 'fulfilled').length;

    // The one refusal the database may give two deleting transactions is its deadlock verdict.
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toMatchObject({ cause: { code: '40P01' } });
      }
    }

    expect(await postCounters(post.post_id)).toEqual({
      number_of_likes: 2 - deleted,
      number_of_comments: 0,
      number_of_bookmarks: 0,
      number_of_shares: 0,
    });
    expect(await postCounters(post.post_id)).toEqual(await postRowCounts(post.post_id));
    for (const user of [author, first, second]) {
      const counters = await userCounters(user.user_id);
      if (counters !== null) {
        expect(counters).toEqual(await userRowCounts(user.user_id));
      }
    }
  });
});
