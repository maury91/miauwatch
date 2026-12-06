import { mergeLanguages, probedLanguages, streamLanguageCode } from './stream-language.util';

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
  ])('reads %s as %s', (tag, code) => {
    expect(streamLanguageCode(tag)).toBe(code);
  });

  it('reads missing and undetermined tags as und', () => {
    expect(streamLanguageCode(undefined)).toBe('und');
    expect(streamLanguageCode('')).toBe('und');
    expect(streamLanguageCode('und')).toBe('und');
    expect(streamLanguageCode('zxx')).toBe('und');
  });

  it('keeps a code it has no two-letter form for', () => {
    expect(streamLanguageCode('fil')).toBe('fil');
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
