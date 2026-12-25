/**
 * Three-letter codes media files carry (ISO 639-2, bibliographic and terminology forms) for the
 * languages whose ISO 639-1 code Intl.Locale doesn't give.
 */
const ISO_639_2: Record<string, string> = {
  ara: 'ar',
  chi: 'zh',
  zho: 'zh',
  cze: 'cs',
  ces: 'cs',
  dan: 'da',
  dut: 'nl',
  nld: 'nl',
  eng: 'en',
  fin: 'fi',
  fre: 'fr',
  fra: 'fr',
  ger: 'de',
  deu: 'de',
  gre: 'el',
  ell: 'el',
  heb: 'he',
  hin: 'hi',
  hun: 'hu',
  ind: 'id',
  ita: 'it',
  jpn: 'ja',
  kor: 'ko',
  lit: 'lt',
  may: 'ms',
  msa: 'ms',
  nor: 'no',
  pol: 'pl',
  por: 'pt',
  rum: 'ro',
  ron: 'ro',
  rus: 'ru',
  slo: 'sk',
  slk: 'sk',
  spa: 'es',
  swe: 'sv',
  tha: 'th',
  tur: 'tr',
  ukr: 'uk',
  vie: 'vi',
  ice: 'is',
  isl: 'is',
  bul: 'bg',
  hrv: 'hr',
  scr: 'hr',
  srp: 'sr',
  scc: 'sr',
  slv: 'sl',
  bos: 'bs',
  mac: 'mk',
  mkd: 'mk',
  alb: 'sq',
  sqi: 'sq',
  est: 'et',
  lav: 'lv',
  cat: 'ca',
  glg: 'gl',
  baq: 'eu',
  eus: 'eu',
  gle: 'ga',
  mlt: 'mt',
  // Norwegian's written forms, Bokmål and Nynorsk, are one spoken language
  nb: 'no',
  nn: 'no',
  nno: 'no',
  nob: 'no',
};

/** Tags that name no language: undetermined, no linguistic content, uncoded. */
const NO_LANGUAGE = new Set(['und', 'zxx', 'mis', 'mul']);

/**
 * A stream's language tag as an ISO 639-1 code (`jpn`, `ja-JP` → `ja`); a code with none stays
 * as written (lowercase). `und` when the tag names no language or is missing.
 */
export function streamLanguageCode(tag: string | null | undefined): string {
  const code = tag?.trim().toLowerCase().replace(/_/g, '-');
  if (!code) return 'und';
  let primary = code;
  try {
    primary = new Intl.Locale(code).language;
  } catch {
    primary = code.split('-')[0]!;
  }
  // A tag of only separators (`_`, `-`) has no primary subtag either
  if (!primary || NO_LANGUAGE.has(primary)) return 'und';
  // Own codes only: a tag like `constructor` isn't looked up on Object's prototype
  return Object.hasOwn(ISO_639_2, primary) ? ISO_639_2[primary]! : primary;
}

/** The parts of an ffprobe result that languages are read from. */
export interface ProbedStreams {
  streams?: Array<{
    codec_type?: string;
    tags?: { language?: string; title?: string };
    disposition?: { comment?: number };
  }>;
}

type Tagged = { tags?: Record<string, string | undefined> };

/**
 * An ffprobe result with its tag names in lowercase. ffprobe matches the asked names in any case
 * but prints each as the file spells it, and some Matroska muxers write `LANGUAGE`. Changes the
 * result in place; true when a name was changed.
 */
export function lowerCaseTags(probe: unknown): boolean {
  if (!probe || typeof probe !== 'object') return false;
  const { streams, chapters, format } = probe as {
    streams?: Tagged[];
    chapters?: Tagged[];
    format?: Tagged;
  };
  let changed = false;
  for (const item of [...(streams ?? []), ...(chapters ?? []), ...(format ? [format] : [])]) {
    const names = Object.keys(item.tags ?? {});
    if (names.every(name => name === name.toLowerCase())) continue;
    // No prototype: a tag named `constructor` or `__proto__` is a tag like any other
    const tags: Record<string, string | undefined> = Object.create(null);
    for (const name of names) {
      const key = name.toLowerCase();
      // Spelled both ways, the lowercase one counts
      if (name === key || !(key in tags)) tags[key] = item.tags![name];
    }
    item.tags = tags;
    changed = true;
  }
  return changed;
}

/** Commentary tracks speak the title's language but are not a way to watch it. */
const COMMENTARY = /commentary|commento|kommentar|commentaire|comentario/i;

/**
 * The audio and subtitle languages of a probed file, each once, in track order. An untagged
 * track is `und`: the file has a track, but doesn't say in which language.
 */
export function probedLanguages(probe: ProbedStreams): { audio: string[]; subtitles: string[] } {
  const audio = new Set<string>();
  const subtitles = new Set<string>();
  for (const stream of probe.streams ?? []) {
    if (stream.codec_type === 'audio') {
      if (stream.disposition?.comment === 1 || COMMENTARY.test(stream.tags?.title ?? '')) continue;
      audio.add(streamLanguageCode(stream.tags?.language));
    } else if (stream.codec_type === 'subtitle') {
      subtitles.add(streamLanguageCode(stream.tags?.language));
    }
  }
  return { audio: [...audio], subtitles: [...subtitles] };
}

/** `current` with the languages of `added` it lacks appended; null stays null when nothing is added. */
export function mergeLanguages(
  current: readonly string[] | null | undefined,
  added: readonly string[]
): string[] | null {
  if (!current && !added.length) return null;
  return [...new Set([...(current ?? []), ...added])];
}
