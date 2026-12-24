import { createMockSourceMetadata } from '@__test-utils__/mocks/movie.mock';
import { configureFakerSeed } from '@__test-utils__/utils';

import { normalizeInfoHash, providerSourcesToEntities } from './transformers.util';

describe('providerSourcesToEntities', () => {
  beforeAll(() => {
    configureFakerSeed();
  });

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('maps provider metadata without tying the row to a movie', () => {
    const metadata = createMockSourceMetadata();

    const [row] = providerSourcesToEntities([metadata], 'indexer-a');

    expect(row.hash).toBe(metadata.hash);
    expect(row.source).toBe(metadata.provider);
    expect(row.url).toBeNull();
    expect(row).not.toHaveProperty('movieId');
  });

  it('maps a torrent with its .torrent reference and a stats check due now', () => {
    const metadata = createMockSourceMetadata({ fileRef: 'sealed-torrent' });
    const [row] = providerSourcesToEntities([metadata], 'indexer-a');
    expect(row).toMatchObject({ transport: 'torrent', url: 'sealed-torrent', filename: null });
    expect(row.nextStatsCheckAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('maps an http source with its link reference and file name, and no stats check', () => {
    const metadata = createMockSourceMetadata({
      transport: 'http',
      httpRef: 'sealed-link',
      filename: 'Episode 01.mp4',
      magnetLink: 'magnet:?ignored',
      fileRef: 'ignored',
    });
    const [row] = providerSourcesToEntities([metadata], 'addon');
    expect(row).toMatchObject({
      transport: 'http',
      url: 'sealed-link',
      filename: 'Episode 01.mp4',
      magnetLink: '',
    });
    expect(row.nextStatsCheckAt.getFullYear()).toBe(9999);
  });

  it('estimates the release languages when the title context is known', () => {
    const metadata = {
      ...createMockSourceMetadata(),
      releaseName: '[AnoZu] Show S01E04 1080p CR WEB-DL Dual-Audio DDP 2.0 H.264',
    };

    const [estimated] = providerSourcesToEntities([metadata], undefined, {
      anime: true,
      originalLanguage: 'ja',
    });
    const [unknown] = providerSourcesToEntities([metadata]);

    expect(estimated.audioLangEstimate).toEqual(['ja', 'en']);
    expect(estimated.subLangEstimate).toEqual(['en']);
    expect(unknown).not.toHaveProperty('audioLangEstimate');
  });

  it('takes a direct link to have the languages it names alone', () => {
    const metadata = {
      ...createMockSourceMetadata(),
      releaseName: 'Dark City 1998 720p ITA',
    };
    const context = { anime: false, originalLanguage: 'en' };
    const estimate = (transport: 'http' | 'torrent', releaseName = metadata.releaseName) =>
      providerSourcesToEntities([{ ...metadata, transport, releaseName }], 'addon', context)[0]
        .audioLangEstimate;

    expect(estimate('torrent')).toEqual(['it', 'en']);
    expect(estimate('http')).toEqual(['it']);
    expect(estimate('http', 'Dark City 1998 720p ITA ENG')).toEqual(['it', 'en']);
    expect(estimate('http', 'Dark City 1998 720p')).toEqual(['en']);
  });

  it('reads the languages a direct link names before the title context is known', () => {
    const estimate = (releaseName: string, title: string, transport: 'http' | 'torrent' = 'http') =>
      providerSourcesToEntities(
        [createMockSourceMetadata({ transport, releaseName })],
        'addon',
        null,
        title
      )[0].audioLangEstimate;

    expect(estimate('Se7en 1995 1080p [Hindi DDP 2.0 + English DD 5.1].mkv', 'Se7en')).toEqual([
      'hi',
      'en',
    ]);
    // Left for later: no language named, one in the title alone, or the original implied
    expect(estimate('Se7en 1995 1080p.mkv', 'Se7en')).toBeUndefined();
    expect(estimate('The English Patient 1996 1080p', 'The English Patient')).toBeUndefined();
    expect(estimate('Film 2020 Dual Audio Hindi', 'Film')).toBeUndefined();
    // Only the title says "Multi"
    const multiverse = 'Doctor Strange in the Multiverse of Madness';
    const release = 'Doctor.Strange.in.the.Multiverse.of.Madness.2022.1080p';
    expect(estimate(`${release}.Hindi.mkv`, multiverse)).toEqual(['hi']);
    expect(estimate(`${release}.MULTi.Hindi.mkv`, multiverse)).toBeUndefined();
    expect(estimate('Se7en 1995 1080p English', 'Se7en', 'torrent')).toBeUndefined();
  });

  it('treats the epoch as an unknown upload date, so it is not scored as ancient', () => {
    const known = createMockSourceMetadata({ uploadDate: new Date() });
    const unknown = createMockSourceMetadata({ ...known, uploadDate: new Date(0) });
    const [withDate] = providerSourcesToEntities([known], 'indexer-a');
    const [withoutDate] = providerSourcesToEntities([unknown], 'indexer-a');
    expect(withDate.sourceUploadedAt).toEqual(known.uploadDate);
    expect(withoutDate.sourceUploadedAt).toBeUndefined();
    // Unknown (x0.9) beats ancient (x0.7).
    expect(withoutDate.streamingScore).toBeGreaterThan(
      providerSourcesToEntities([{ ...unknown, uploadDate: new Date(1) }], 'indexer-a')[0]
        .streamingScore
    );
  });
});

describe('normalizeInfoHash', () => {
  it('trims and lowercases provider hashes', () => {
    expect(normalizeInfoHash(' ABCDEF1234567890ABCDEF1234567890ABCDEF12 ')).toBe(
      'abcdef1234567890abcdef1234567890abcdef12'
    );
  });

  it('is idempotent for already normalized hashes', () => {
    const hash = 'abcdef1234567890abcdef1234567890abcdef12';
    expect(normalizeInfoHash(normalizeInfoHash(hash))).toBe(hash);
  });
});
