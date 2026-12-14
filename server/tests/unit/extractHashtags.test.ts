import { describe, expect, it } from 'vitest';
import { extractHashtags } from '../../src/utilities/extractHashtags.js';

// ───── HASHTAG EXTRACTION ──────────────────────────────

describe('extractHashtags', () => {
  it('extracts lowercase unique hashtags in document order and skips non-standalone markers', () => {
    const input =
      'Hello #TypeScript_5! Revisit #typescript_5, skip https://example.com/docs#section, #anchor check https://example.com/#top, ignore ##double and foo#bar, keep #Node20.';

    expect(extractHashtags(input)).toEqual(['typescript_5', 'anchor', 'node20']);
  });

  it('enforces the 2 to 50 character length bounds', () => {
    const len1 = 'a';
    const len2 = 'ab';
    const len50 = 'x'.repeat(50);
    const len51 = 'y'.repeat(51);

    expect(extractHashtags(`#${len1} #${len2} #${len50} #${len51}`)).toEqual([len2, len50]);
  });

  it('caps output at the first 10 unique hashtags without counting duplicates against the cap', () => {
    const tags = Array.from({ length: 12 }, (_, index) => `#tag${index + 1}`);
    const input = `#Tag1 ${tags.join(' ')} #TAG2`;

    expect(extractHashtags(input)).toEqual(
      Array.from({ length: 10 }, (_, index) => `tag${index + 1}`),
    );
  });

  it.each([
    { label: 'empty string', input: '' },
    { label: 'plain text without hashtags', input: 'No tags in this post at all.' },
    { label: 'only URL fragments', input: 'https://example.com/a#b https://example.com/#c' },
  ])('returns an empty list for $label', ({ input }) => {
    expect(extractHashtags(input)).toEqual([]);
  });
});
