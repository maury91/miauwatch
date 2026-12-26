import {
  characterLimit,
  cueRanges,
  isTargetLanguage,
  normalizeText,
  parseSourceCues,
  rememberFacts,
  rememberNames,
  restoreTurns,
  sourceHash,
  TARGET_LANGUAGES,
  turns,
  withGenders,
  wrapText,
} from './ai-subtitle-text';
import { toWebVtt } from './subtitles.util';

describe('AI subtitle text', () => {
  it('reads cues as plain text in start order, without empty ones', () => {
    const cues = parseSourceCues(
      toWebVtt(
        '2\n00:02:01,500 --> 00:02:03,000\n<i>Tom &amp; Ann</i>\n\n1\n00:00:01,000 --> 00:00:02,000\n- Hi\n- Bye\n\n3\n00:03:00,000 --> 00:03:01,000\n<i></i>\n'
      )
    );
    expect(cues).toEqual([
      { start: 1, end: 2, text: '- Hi\n- Bye' },
      { start: 121.5, end: 123, text: 'Tom & Ann' },
    ]);
    expect([...cueRanges(cues)]).toEqual([
      [0, [cues[0]]],
      [1, [cues[1]]],
    ]);
    expect(sourceHash(cues)).not.toBe(sourceHash([cues[0], { ...cues[1], end: 124 }]));
  });

  it('joins a line drawn frame by frame and leaves out vector drawings', () => {
    const cue = (start: string, end: string, text: string) =>
      `00:00:${start} --> 00:00:${end}\n${text}`;
    const body = [
      cue('01.000', '01.040', 'SIGN'),
      cue('01.040', '01.080', 'SIGN'),
      cue('01.080', '02.000', 'SIGN'),
      cue('01.500', '02.000', 'm 0 0 l 100 0 100 50'),
      cue('09.000', '10.000', 'SIGN'),
    ];
    expect(parseSourceCues(`WEBVTT\n\n${body.join('\n\n')}\n`)).toEqual([
      { start: 1, end: 2, text: 'SIGN' },
      { start: 9, end: 10, text: 'SIGN' },
    ]);
  });

  it('turns escaped and HTML line breaks into real ones and drops markup', () => {
    expect(normalizeText('- Ciao\\n- Addio<br/><i>Va bene</i>')).toBe('- Ciao\n- Addio\nVa bene');
    expect(normalizeText('5 < 6 > 2')).toBe('5 < 6 > 2');
    // Removing the inner tag must not leave another
    expect(normalizeText('<<i>script>Ciao</<i>script>')).toBe('Ciao');
  });

  it('puts each speaker back on a line only when the parts match the source', () => {
    expect(restoreTurns('- Hi.\n- Bye.', 'Ciao. - Addio.')).toBe('- Ciao.\n- Addio.');
    expect(restoreTurns('- Hi.\n- Bye.', 'Ciao.\nAddio.')).toBe('- Ciao.\n- Addio.');
    expect(restoreTurns('- Hi.\n- Bye.\n- Go.', 'Ciao. - Addio.')).toBe('Ciao. - Addio.');
    expect(restoreTurns('Well-known', 'Ben noto - davvero')).toBe('Ben noto - davvero');
    // A Greek question ends in `;`, and German closes a quote with “
    expect(restoreTurns('- Coming?\n- Yes.', 'Έρχεσαι; - Ναι.')).toBe('- Έρχεσαι;\n- Ναι.');
    expect(restoreTurns('- "Hi."\n- Bye.', '„Hallo.“ - Tschüss.')).toBe('- „Hallo.“\n- Tschüss.');
    expect(restoreTurns('- "Hi"?\n- Bye.', '„Hallo“ - Tschüss.')).toBe('- „Hallo“\n- Tschüss.');
  });

  it('does not take a dash after a quote for a new speaker when the lines tell otherwise', () => {
    const source = '- "Hi," he said.\n- Fine.';
    expect(restoreTurns(source, '„Labas“ – tarė jis.\nGerai.')).toBe(
      '- „Labas“ – tarė jis.\n- Gerai.'
    );
    expect(restoreTurns(source, '„Eik!“ – sušuko jis.\nGerai.')).toBe(
      '- „Eik!“ – sušuko jis.\n- Gerai.'
    );
    expect(restoreTurns(source, '„Titanikas“ – Camerono filmas.\nSutinku.')).toBe(
      '- „Titanikas“ – Camerono filmas.\n- Sutinku.'
    );
    // A line break inside a sentence is only wrapping
    expect(restoreTurns(source, 'Jis sakė\n„Labas“ - Gerai.')).toBe('- Jis sakė „Labas“\n- Gerai.');
    expect(restoreTurns(source, '„Labas“ – tarė jis.')).toBe('„Labas“ – tarė jis.');
  });

  it('translates into every European language the app offers, and only those', () => {
    for (const language of ['it', 'lt', 'fr', 'es', 'de', 'nl', 'el', 'uk', 'mt', 'no'])
      expect(isTargetLanguage(language)).toBe(true);
    for (const language of ['en', 'ja', 'ko', 'zh', 'constructor'])
      expect(isTargetLanguage(language)).toBe(false);
    expect(Object.keys(TARGET_LANGUAGES)).toHaveLength(35);
    // A translation's ID holds a two-letter code
    for (const language of Object.keys(TARGET_LANGUAGES)) expect(language).toMatch(/^[a-z]{2}$/);
  });

  it('wraps a long line near its middle and never merges speakers', () => {
    const wrapped = wrapText('Questa è una frase abbastanza lunga, che non sta su una riga sola');
    expect(wrapped.split('\n')).toHaveLength(2);
    expect(wrapped.split('\n').every(line => line.length <= 42)).toBe(true);
    expect(turns(wrapText('- Uno.\n- Due.\n- Tre.'))).toHaveLength(3);
    expect(wrapText('x'.repeat(100))).toBe('x'.repeat(100));
  });

  it('allows a translation the time there is, or the length of the source', () => {
    expect(characterLimit({ start: 0, end: 2, text: 'Hi' })).toBe(34);
    expect(characterLimit({ start: 0, end: 1, text: 'x'.repeat(30) })).toBe(30);
  });

  it('fills missing genders from the cast, longest name first', () => {
    const cast = { Mary: 'F', 'Mary Ann': 'F', Ray: 'M', Robot: '?' };
    expect(withGenders('Mary Ann [?] > Ray (about Robot [?])', cast)).toBe(
      'Mary Ann [F] > Ray [M] (about Robot [?])'
    );
    expect(withGenders('Ray [F] > Raymond', cast)).toBe('Ray [F] > Raymond');
  });

  it('never reads a name inside a longer one, whatever gender that has', () => {
    const cast = { Mary: 'F', 'Mary Ann': 'F' };
    expect(withGenders('Mary Ann [F]', cast)).toBe('Mary Ann [F]');
    expect(withGenders('Mary Ann [M] > Mary', cast)).toBe('Mary Ann [M] > Mary [F]');
    expect(withGenders('Mary Ann [?] > Mary [?]', cast)).toBe('Mary Ann [F] > Mary [F]');
    expect(withGenders('Mary Ann [?] > Mary', { ...cast, 'Mary Ann': '?' })).toBe(
      'Mary Ann [?] > Mary [F]'
    );
  });

  it('remembers only what the dialogue mentions, and keeps the first rendering of a name', () => {
    expect(rememberFacts({}, { Venus: 'a singer', Zed: 'a cop' }, ['Venus sings'])).toEqual({
      Venus: 'a singer',
    });
    const names = rememberNames({}, { Rome: 'Roma', Paris: 'Parigi' }, ['To Rome'], ['A Roma']);
    expect(names).toEqual({ Rome: 'Roma' });
    expect(rememberNames(names, { Rome: 'Romos' }, ['Rome'], ['Romos'])).toEqual({ Rome: 'Roma' });
  });
});
