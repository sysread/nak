import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs has no declarations, test behavior only
import { parseBucketList } from '../scripts/lib/storage-buckets.mjs';

describe('parseBucketList', () => {
  it('parses the line-per-bucket shape (older CLI versions)', () => {
    expect(parseBucketList('attachments/\nrecipe-images/\ndocuments/')).toEqual([
      'attachments',
      'recipe-images',
      'documents',
    ]);
  });

  it('parses the JSON-blob shape (observed on the pinned CLI 2.115.0)', () => {
    // The shape that reached production: storage ls printed a single
    // JSON object, which line parsing turned into one garbage bucket
    // name and skipped every bucket.
    expect(
      parseBucketList(
        '{"paths":["attachments/","recipe-images/","wiki-record-files/"],"message":""}'
      )
    ).toEqual(['attachments', 'recipe-images', 'wiki-record-files']);
  });

  it('strips trailing slashes and blanks', () => {
    expect(parseBucketList('a/\n\nb/\n')).toEqual(['a', 'b']);
    expect(parseBucketList('')).toEqual([]);
    expect(parseBucketList('\n')).toEqual([]);
  });

  it('falls back to line parsing on malformed JSON', () => {
    expect(parseBucketList('{not json')).toEqual(['{not json']);
  });

  it('falls back to line parsing on JSON without a paths array', () => {
    expect(parseBucketList('{"message":"unexpected"}')).toEqual(['{"message":"unexpected"}']);
  });
});
