import { createHash } from 'node:crypto';

/** Part of every cache name: raise it when a prompt or the text handling below changes. */
export const PROMPT_VERSION = 1;
/** Cues are translated in fixed ranges of the media clock, each holding the cues starting in it. */
export const RANGE_SECONDS = 120;
/** Cues around a range given as read-only context, on each side. */
export const CONTEXT_CUES = 10;
/** Reading speed a translation should stay within, in characters per second. */
const MAX_CPS = 17;
const MAX_LINE = 42;

/**
 * The languages a translation can be written in, as the prompt names them: every European one the
 * app offers for subtitles (`MEDIA_LANGUAGES` in the frontend). The name settles the variety or
 * script where a language has several.
 */
export const TARGET_LANGUAGES = {
  bg: 'Bulgarian',
  bs: 'Bosnian (Latin script)',
  ca: 'Catalan',
  cs: 'Czech',
  da: 'Danish',
  de: 'German',
  el: 'Greek',
  es: 'European Spanish',
  et: 'Estonian',
  eu: 'Basque',
  fi: 'Finnish',
  fr: 'French',
  ga: 'Irish',
  gl: 'Galician',
  hr: 'Croatian',
  hu: 'Hungarian',
  is: 'Icelandic',
  it: 'Italian',
  lt: 'Lithuanian',
  lv: 'Latvian',
  mk: 'Macedonian',
  mt: 'Maltese',
  nl: 'Dutch',
  no: 'Norwegian Bokmål',
  pl: 'Polish',
  pt: 'European Portuguese',
  ro: 'Romanian',
  ru: 'Russian',
  sk: 'Slovak',
  sl: 'Slovenian',
  sq: 'Albanian',
  sr: 'Serbian (Latin script)',
  sv: 'Swedish',
  tr: 'Turkish',
  uk: 'Ukrainian',
} as const;
export type TargetLanguage = keyof typeof TARGET_LANGUAGES;

export const isTargetLanguage = (language: string): language is TargetLanguage =>
  Object.hasOwn(TARGET_LANGUAGES, language);

export interface SourceCue {
  /** Seconds. */
  start: number;
  end: number;
  text: string;
}

export interface MovieContext {
  title: string;
  synopsis: string;
  /** Actor genders by character: `F`, `M`, `nonbinary` or `?`. */
  actor_gender_hints: Record<string, string>;
}

export const ROLES_PROMPT = `Work out who speaks, who is addressed and who is talked about in film subtitles.
Return {"roles":{"id":"speaker [F] > listener [M] (about person [?])"},"updates":[{"name":"name","value":"short fact"}]}.
Give every target ID its own entry with only that cue's roles. Separate the turns within one cue with semicolons.
After every person write [F], [M], [group] or [?] for their gender. Follow the exchange: replies, names used to
address someone, self-introductions, relationships and what is said before and after show who is talking.
When you can't name a person, write unknown but still give the gender if the dialogue shows it.
Prefer the best supported person over unknown; use unknown [?] when nothing points to anyone.
Keep canonical cast names. Actor genders are weak hints, particularly for voices.
Use dialogue evidence over hints. In updates include only durable explicit facts about
names, aliases, pronouns or relationships newly established by target dialogue. Otherwise [].
Never assume speaker continuity across scene changes.`;

export const translatePrompt = (
  language: string
): string => `Translate every target cue into natural ${language} film subtitles.
Preserve meaning, tone, speaker changes, emphasis and register.
Each target's roles give, per turn, speaker [gender] > listener [gender] (about person [gender]).
Make every gendered word agree with them: first-person forms with the speaker, second-person forms with
the listener, third-person forms with the person talked about. Only clear dialogue evidence overrides
them. Where the gender is [?], choose natural wording that shows no gender.
No labels or timestamps. Keep each translation within its max_chars, counting spaces: condense as a
professional subtitler would, dropping filler and repetition but no meaning. At most two lines of 42 characters.
Use the established glossary and preserve proper names unless an established localization
exists. Inflect names naturally for grammatical case. Never translate person names literally.
Return {"translations":{"id":"text"},"names":[{"name":"English name","value":"rendered name"}]}.
Include only new names present on both sides of a single cue. Include unchanged names too.
Use an empty names list if none.`;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  lrm: '',
  rlm: '',
};

const toSeconds = (stamp: string): number =>
  stamp.split(':').reduce((total, part) => total * 60 + Number(part), 0);

/** `text` without what `tag` matches, also where removing one tag joins the parts of another. */
function withoutTags(text: string, tag: RegExp): string {
  let previous: string;
  do {
    previous = text;
    text = text.replace(tag, '');
  } while (text !== previous);
  return text;
}

/** An ASS vector drawing (a sign's background) that a conversion left as text. */
const DRAWING = /^m\s+-?[\d.]+\s+-?[\d.]+(?:\s+(?:[mnlbspc]|-?[\d.]+))*$/i;
/** Cues of the same text this close (seconds) are one, drawn frame by frame. */
const SAME_CUE_GAP = 0.05;

/** The cues of a normalized WebVTT track as plain text, in start order. */
export function parseSourceCues(vtt: string): SourceCue[] {
  const cues: SourceCue[] = [];
  for (const block of vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const timing = lines.findIndex(line => line.includes('-->'));
    if (timing < 0) continue;
    const [start, end] = lines[timing]
      .split('-->')
      .map(value => toSeconds(value.trim().split(/\s+/)[0]));
    const text = withoutTags(lines.slice(timing + 1).join('\n'), /<[^>]*>/g)
      .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/gi, (_, name: string) => ENTITIES[name.toLowerCase()])
      .trim();
    if (
      text &&
      !DRAWING.test(text) &&
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      end > start
    )
      cues.push({ start, end, text });
  }
  const latest = new Map<string, SourceCue>();
  return cues
    .sort((left, right) => left.start - right.start)
    .filter(cue => {
      const same = latest.get(cue.text);
      if (same && cue.start <= same.end + SAME_CUE_GAP) {
        same.end = Math.max(same.end, cue.end);
        return false;
      }
      latest.set(cue.text, cue);
      return true;
    });
}

/** Identifies a track by what it says and when: the same text from two providers is one track. */
export const sourceHash = (cues: readonly SourceCue[]): string =>
  createHash('sha256').update(JSON.stringify(cues)).digest('hex').slice(0, 40);

export const rangeOf = (seconds: number): number =>
  Math.floor(Math.max(0, seconds) / RANGE_SECONDS);

/** The cues of each range that has any. */
export function cueRanges(cues: readonly SourceCue[]): Map<number, SourceCue[]> {
  const ranges = new Map<number, SourceCue[]>();
  for (const cue of cues) {
    const range = ranges.get(rangeOf(cue.start));
    if (range) range.push(cue);
    else ranges.set(rangeOf(cue.start), [cue]);
  }
  return ranges;
}

const DASH = /^[-–—]/;

/** The speaker turns of a cue: a line starting with a dash begins a new one. */
export function turns(text: string): string[] {
  const found: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (found.length && !DASH.test(line)) found[found.length - 1] += ` ${line}`;
    else found.push(line);
  }
  return found;
}

/** A model's text without markup, with real line breaks where it wrote a literal `\n` or `<br>`. */
export const normalizeText = (text: string): string =>
  withoutTags(
    text.replace(/(?:\\r)?\\n/gi, '\n').replace(/<br\s*\/?>/gi, '\n'),
    /<\/?[a-z][^<>]*>/gi
  )
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');

/**
 * Each speaker on their own dashed line, when a translation has every turn but not the layout.
 * Only when its parts match the source's turns exactly; otherwise the text is left alone.
 */
export function restoreTurns(source: string, text: string): string {
  const count = turns(source).length;
  if (count < 2 || turns(text).length >= count) return text;
  const inline = text
    .split(/\s+/)
    .join(' ')
    // `;` ends a Greek question, and “ closes a quote in German and others. A dash between a quote
    // and a lowercase word continues the sentence: „Labas“ – tarė jis.
    .split(
      /(?<=[.!?…;\u037e])\s*[-–—]\s+|(?<=[.!?…;\u037e])\s+[-–—](?=\S)|(?<=["”“»])\s*[-–—]\s+(?!\p{Ll})|(?<=["”“»])\s+[-–—](?=[^\s\p{Ll}])/u
    );
  const lines = text.split('\n');
  // Nor does a quote that ends no sentence say much („Titanikas“ – Camerono filmas): the model's
  // own lines come first when they do.
  const linesFirst =
    inline.slice(0, -1).some(part => /[^.!?…;\u037e]["”“»]$/.test(part)) &&
    lines.slice(0, -1).every(line => /[.!?…;\u037e]["”“»]?$/.test(line));
  for (const candidate of linesFirst ? [lines, inline] : [inline, lines]) {
    const parts = candidate.map(part =>
      part
        .trim()
        .replace(/^[-–—]+/, '')
        .trim()
    );
    if (parts.length === count && parts.every(Boolean))
      return parts.map(part => `- ${part}`).join('\n');
  }
  return text;
}

/** Keeps authored line breaks when they fit. Never truncates a cue or merges speaker turns. */
export function wrapText(text: string): string {
  const lines = text.split('\n');
  if (lines.length <= 2 && lines.every(line => line.length <= MAX_LINE)) return text;
  const speakers = turns(text);
  if (speakers.length > 1) return speakers.join('\n');
  const joined = lines.join(' ');
  let best = -1;
  let bestScore = Infinity;
  for (let index = 0; index < joined.length; index++) {
    if (joined[index] !== ' ' || Math.max(index, joined.length - index - 1) > MAX_LINE) continue;
    // A second line starting with a dash reads as a new speaker
    if (DASH.test(joined.slice(index + 1))) continue;
    const score =
      Math.abs(2 * index - joined.length) - (/[.,?!:;]/.test(joined[index - 1] ?? '') ? 8 : 0);
    if (score < bestScore) [best, bestScore] = [index, score];
  }
  return best < 0 ? text : `${joined.slice(0, best)}\n${joined.slice(best + 1)}`;
}

/** Characters that can be read in time, or the source's length when that is already longer. */
export const characterLimit = (cue: SourceCue): number =>
  Math.max(Math.floor((cue.end - cue.start) * MAX_CPS), cue.text.replace(/\n/g, '').length);

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD = '[\\p{L}\\p{N}_]';

const mentions = (term: string, text: string): boolean =>
  new RegExp(`(?<!${WORD})${escapeRegExp(term)}(?!${WORD})`, 'iu').test(text);

/** The roles with the cast's gender where the analysis gave a named person none. */
export function withGenders(roles: string, cast: Readonly<Record<string, string>>): string {
  // The longest name first, so "Mary Ann" isn't read as "Mary"; those of unknown gender too
  const known = Object.keys(cast).sort((left, right) => right.length - left.length);
  if (!known.length) return roles;
  const names = known.map(escapeRegExp).join('|');
  // A name is taken together with the gender it has, which stays unless it is unknown
  return roles.replace(
    new RegExp(`(?<!${WORD})(${names})(?!${WORD})( ?\\[[^\\]]*\\])?`, 'gu'),
    (found, name: string, gender?: string) =>
      (cast[name] === 'F' || cast[name] === 'M') && (!gender || gender.trim() === '[?]')
        ? `${name} [${cast[name]}]`
        : found
  );
}

const usable = (value: string, limit: number): boolean =>
  !!value.trim() && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value);

/** `memory` with the facts whose name is in the range's own dialogue. */
export function rememberFacts(
  memory: Readonly<Record<string, string>>,
  additions: Readonly<Record<string, string>>,
  sources: readonly string[]
): Record<string, string> {
  const next = { ...memory };
  for (const [name, value] of Object.entries(additions))
    if (usable(name, 64) && usable(value, 150) && sources.some(text => mentions(name, text)))
      next[name] = value;
  return next;
}

/**
 * `glossary` with the names found on both sides of one cue. The first rendering of a name stays:
 * a later one may only be another case ending.
 */
export function rememberNames(
  glossary: Readonly<Record<string, string>>,
  additions: Readonly<Record<string, string>>,
  sources: readonly string[],
  translations: readonly string[]
): Record<string, string> {
  const next = { ...glossary };
  for (const [name, value] of Object.entries(additions)) {
    if (Object.hasOwn(next, name) || !usable(name, 64) || !usable(value, 64)) continue;
    if (name[0] === name[0].toLowerCase()) continue;
    const both = sources.some(
      (text, index) => mentions(name, text) && mentions(value, translations[index])
    );
    if (both) next[name] = value;
  }
  return next;
}
