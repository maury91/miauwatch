import {
  lowerCaseTags,
  mergeLanguages,
  probedLanguages,
  streamLanguageCode,
} from './stream-language.util';

describe('streamLanguageCode', () => {
  it.each([
    ['jpn', 'ja'],
    ['eng', 'en'],
    ['fre', 'fr'],
    ['ger', 'de'],
    ['chi', 'zh'],
    ['ja-JP', 'ja'],
    ['pt_BR', 'pt'],
    ['EN', 'en'],
    ['es-419', 'es'],
    ['nob', 'no'],
    ['nn-NO', 'no'],
    ['mac', 'mk'],
    ['alb', 'sq'],
    ['ice', 'is'],
    ['baq', 'eu'],
  ])('reads %s as %s', (tag, code) => {
    expect(streamLanguageCode(tag)).toBe(code);
  });

  it('reads missing and undetermined tags as und', () => {
    expect(streamLanguageCode(undefined)).toBe('und');
    expect(streamLanguageCode('')).toBe('und');
    expect(streamLanguageCode('und')).toBe('und');
    expect(streamLanguageCode('zxx')).toBe('und');
    // Separators only: no primary subtag, so no language
    expect(streamLanguageCode('_')).toBe('und');
    expect(streamLanguageCode('-')).toBe('und');
    expect(streamLanguageCode('ja_JP')).toBe('ja');
  });

  it('keeps a code it has no two-letter form for', () => {
    expect(streamLanguageCode('fil')).toBe('fil');
  });

  it("keeps tags named like Object's own properties as written", () => {
    expect(streamLanguageCode('constructor')).toBe('constructor');
  });
});

describe('lowerCaseTags', () => {
  it('reads tags however the file spells their names', () => {
    const probe = {
      streams: [
        { codec_type: 'video' },
        { codec_type: 'audio', tags: { title: 'Stereo', LANGUAGE: 'hin' } },
        { codec_type: 'audio', tags: { LANGUAGE: 'und', language: 'eng' } },
      ],
      chapters: [{ tags: { TITLE: 'Intro' } }],
    };
    expect(lowerCaseTags(probe)).toBe(true);
    expect(probe.streams[1]!.tags as unknown).toEqual({ title: 'Stereo', language: 'hin' });
    expect(probedLanguages(probe).audio).toEqual(['hi', 'en']);
    expect(probe.chapters[0]!.tags as unknown).toEqual({ title: 'Intro' });
    expect(lowerCaseTags(probe)).toBe(false);
  });

  it('keeps a tag named as something every object has', () => {
    const tags = JSON.parse('{"CONSTRUCTOR":"x","__PROTO__":"y","LANGUAGE":"ita"}') as object;
    const probe = { streams: [{ codec_type: 'audio', tags }] };
    expect(lowerCaseTags(probe)).toBe(true);
    expect(JSON.parse(JSON.stringify(probe.streams[0]!.tags)) as unknown).toEqual(
      JSON.parse('{"constructor":"x","__proto__":"y","language":"ita"}')
    );
  });

  it('leaves alone what is no probe', () => {
    expect(lowerCaseTags(null)).toBe(false);
    expect(lowerCaseTags({})).toBe(false);
  });
});

describe('probedLanguages', () => {
  it('lists audio and subtitle languages once each, in track order, without commentaries', () => {
    expect(
      probedLanguages({
        streams: [
          { codec_type: 'video' },
          { codec_type: 'audio', tags: { language: 'jpn', title: 'Japanese' } },
          { codec_type: 'audio', tags: { language: 'eng' } },
          { codec_type: 'audio', tags: { language: 'eng', title: "Director's Commentary" } },
          { codec_type: 'audio', tags: { language: 'jpn', title: '5.1' } },
          // A commentary marked by its disposition only
          { codec_type: 'audio', tags: { language: 'fin' }, disposition: { comment: 1 } },
          { codec_type: 'subtitle', tags: { language: 'eng', title: 'Signs' } },
          { codec_type: 'subtitle', tags: { language: 'eng' } },
          { codec_type: 'subtitle', tags: { language: 'spa' } },
          { codec_type: 'attachment', tags: { language: 'ita' } },
        ],
      })
    ).toEqual({ audio: ['ja', 'en'], subtitles: ['en', 'es'] });
  });

  it('reads an untagged track as und', () => {
    expect(probedLanguages({ streams: [{ codec_type: 'audio' }] })).toEqual({
      audio: ['und'],
      subtitles: [],
    });
  });
});

describe('mergeLanguages', () => {
  it('appends the languages missing', () => {
    expect(mergeLanguages(['ja'], ['ja', 'en'])).toEqual(['ja', 'en']);
  });

  it('records that a file has none, and keeps unknown as null', () => {
    expect(mergeLanguages(null, [])).toBeNull();
    expect(mergeLanguages([], [])).toEqual([]);
    expect(mergeLanguages(null, ['en'])).toEqual(['en']);
  });
});
