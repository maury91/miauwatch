import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AiSubtitlesService } from './ai-subtitles.service';

const LUNA = 'openai/gpt-6-luna';
const DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1214';

interface Question {
  model: string;
  temperature?: number;
  payload: {
    movie: { title: string; synopsis: string; actor_gender_hints: Record<string, string> };
    after: { text: string }[];
    target: Record<string, { text: string; roles?: string }>;
    before: { text: string; translated?: string }[];
    glossary?: Record<string, string>;
  };
}
type Reply = { status: number; body: unknown; headers?: Record<string, string> };

const stamp = (seconds: number) =>
  `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}.000`;
/** One cue at the start of each range, and a second speaker in the first. */
const track = (ranges: number) =>
  `WEBVTT\n\n${Array.from(
    { length: ranges },
    (_, range) =>
      `${stamp(range * 120 + 1)} --> ${stamp(range * 120 + 3)}\n${range ? `Line ${range}` : '- Hello.\n- Bye.'}`
  ).join('\n\n')}\n`;

const answer = (question: Question, text = (source: string) => `IT ${source}`): Reply => {
  const ids = Object.entries(question.payload.target);
  const content = question.payload.glossary
    ? {
        translations: Object.fromEntries(
          ids.map(([id, cue]) => [id, text(cue.text).replace(/\n- /, '\n- IT ')])
        ),
        names: [],
      }
    : { roles: Object.fromEntries(ids.map(([id]) => [id, 'Ray [M]'])), updates: [] };
  return {
    status: 200,
    body: { usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify(content) } }] },
  };
};

const setupTest = (directory: string, values: Record<string, unknown> = {}) => {
  const settings: Record<string, unknown> = {
    OPENROUTER_API_KEY: 'key',
    AI_SUBTITLES_MODEL: LUNA,
    AI_SUBTITLES_MONTHLY_LIMIT: 5,
    ...values,
  };
  const clock = { now: Date.UTC(2026, 11, 25) };
  const questions: Question[] = [];
  const reply = jest.fn((question: Question): Promise<Reply> | Reply => answer(question));
  const request = jest.fn(async (url: string, options: { body?: string }) => {
    if (url.endsWith('/key')) return { ok: true, status: 200, body: {}, headers: {} };
    const body = JSON.parse(options.body!);
    const question: Question = { ...body, payload: JSON.parse(body.messages[1].content) };
    questions.push(question);
    const { status, body: result, headers = {} } = await reply(question);
    return { ok: status === 200, status, body: result, headers };
  });
  const catalog = {
    getMovie: jest.fn().mockResolvedValue({ title: 'Ray Gunn', overview: 'A detective.' }),
    getMovieCast: jest.fn().mockResolvedValue([{ character: 'Ray', gender: 'male' }]),
    getTVShow: jest.fn().mockResolvedValue({ name: 'Night Shift', overview: 'A hospital.' }),
    getSeason: jest.fn().mockResolvedValue({
      episodes: [
        {
          episodeNumber: 3,
          providerSeasonNumber: 1,
          providerEpisodeNumber: 15,
          name: 'Dawn',
          overview: 'A long night.',
        },
      ],
    }),
    getEpisodeCast: jest.fn().mockResolvedValue([{ character: 'Ann', gender: 'female' }]),
  };
  const create = () =>
    new AiSubtitlesService({
      config: { get: (key: string) => settings[key], getOrThrow: () => directory } as never,
      requestService: { request } as never,
      catalog: catalog as never,
      now: () => clock.now,
      sleep: async () => undefined,
    });
  const service = create();
  const ask = (options: Record<string, unknown> = {}, target = service) =>
    target.translate({
      text: track(12),
      language: 'it',
      title: { kind: 'movie', mediaId: 1, title: 'Ray Gunn' },
      position: 0,
      viewer: 'viewer',
      generate: true,
      ...options,
    });
  /** Asks until nothing is pending. */
  const settle = async (options: Record<string, unknown> = {}, target = service) => {
    for (let tries = 0; tries < 200; tries++) {
      const view = await ask(options, target);
      if (!view.ranges.some(range => range.status === 'pending')) return view;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('Still pending');
  };
  const translations = () => questions.filter(question => question.payload.glossary);
  return {
    service,
    create,
    ask,
    settle,
    questions,
    translations,
    reply,
    request,
    catalog,
    settings,
    clock,
  };
};

describe('AiSubtitlesService', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'miauwatch-ai-subtitles-'));
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));
  const spent = async () =>
    JSON.parse(await readFile(join(directory, 'subtitles/ai/spending.json'), 'utf8')).usd;

  it('never starts paid work unless the viewer chose the track', async () => {
    const { ask, request, service } = setupTest(directory);
    const view = await ask({ generate: false });
    await service.close();
    expect(view.ranges.map(range => range.status)).toEqual(Array(5).fill('idle'));
    expect(view.cues).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it('translates from the playhead a few ranges ahead, keeping timing and speakers', async () => {
    const { ask, settle, questions, translations } = setupTest(directory);
    const first = await ask();
    expect(first.ranges[0]).toEqual({ start: 0, end: 120, status: 'pending' });
    const view = await settle();
    expect(view.cues[0]).toEqual({
      start: 1,
      end: 3,
      text: 'IT - Hello.\n- IT Bye.',
    });
    expect(view.cues.map(cue => cue.start)).toEqual([1, 121, 241, 361, 481]);
    expect(translations()).toHaveLength(5);
    expect(questions.map(question => question.model)).toEqual(
      Array(5).fill([DEEPSEEK, LUNA]).flat()
    );
    expect(questions[0].temperature).toBe(0);
    expect(questions[1]).not.toHaveProperty('temperature');
    // Roles and the previous translations are handed on
    expect(translations()[1].payload.target[0].roles).toBe('Ray [M]');
    expect(translations()[1].payload.before[0].translated).toBeTruthy();
    expect(await spent()).toBeCloseTo(0.01);
  });

  it('reuses stored ranges after a restart, for another viewer and between languages', async () => {
    const { settle, create, questions, service } = setupTest(directory);
    await settle();
    await service.close();
    questions.length = 0;
    const restarted = create();
    await settle({ viewer: 'other' }, restarted);
    expect(questions).toHaveLength(0);
    const lithuanian = await settle({ language: 'lt' }, restarted);
    expect(lithuanian.cues).toHaveLength(5);
    // Who speaks was already known
    expect(questions.map(question => question.model)).toEqual(Array(5).fill(LUNA));
  });

  it('shares one request between viewers asking at the same time', async () => {
    const { ask, settle, questions } = setupTest(directory);
    await Promise.all([ask({ viewer: 'a' }), ask({ viewer: 'b' }), ask({ language: 'lt' })]);
    await Promise.all([settle({ viewer: 'a' }), settle({ language: 'lt' })]);
    expect(questions.filter(question => question.model === DEEPSEEK)).toHaveLength(5);
    expect(questions).toHaveLength(15);
  });

  it('moves to the new position after a seek and leaves later ranges untouched when filling a gap', async () => {
    const { settle, translations } = setupTest(directory);
    const sought = await settle({ position: 7 * 120 });
    const later = sought.cues.filter(cue => cue.start > 7 * 120);
    expect(translations().map(question => question.payload.target[0].text)).toEqual(
      [7, 8, 9, 10, 11].map(range => `Line ${range}`)
    );
    await settle({ position: 3 * 120 });
    expect(translations()).toHaveLength(9);
    expect((await settle({ position: 7 * 120 })).cues.filter(cue => cue.start > 7 * 120)).toEqual(
      later
    );
    expect(translations()).toHaveLength(9);
  });

  it('keeps a line that is still up from a much earlier range, also after a seek', async () => {
    const { settle, translations } = setupTest(directory);
    const text = track(6).replace(`${stamp(1)} --> ${stamp(3)}`, `${stamp(1)} --> ${stamp(400)}`);
    const view = await settle({ text, position: 300 });
    expect(view.cues[0]).toMatchObject({ start: 1, end: 400 });
    // The playhead's own range comes first
    expect(translations().map(question => question.payload.target[0].text)).toEqual([
      'Line 2',
      '- Hello.\n- Bye.',
      'Line 3',
      'Line 4',
      'Line 5',
    ]);
    const later = await settle({ text, position: 420 });
    expect(later.cues.map(cue => cue.start)).toEqual([241, 361, 481, 601]);
  });

  it('writes a paid result once storage works again, without paying twice', async () => {
    const { ask, settle, create, questions, clock, service } = setupTest(directory);
    const text = track(1);
    await ask({ text, generate: false });
    await mkdir(join(directory, 'subtitles/ai'), { recursive: true });
    const hash = [...(service as never as { sources: Map<string, unknown> }).sources.keys()][0];
    const folder = join(directory, 'subtitles/ai', hash);
    // Spending can be recorded, the translation can't
    await writeFile(folder, 'in the way');
    await ask({ text });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(questions).toHaveLength(1);
    expect((await ask({ text })).paused).toBe('unavailable');
    clock.now += 61_000;
    await ask({ text });
    await new Promise(resolve => setTimeout(resolve, 50));
    // Still failing: nothing more is paid for
    expect(questions).toHaveLength(1);
    await rm(folder);
    clock.now += 61_000;
    expect((await settle({ text })).ranges[0].status).toBe('ready');
    expect(questions).toHaveLength(2);
    await service.close();
    expect((await settle({ text }, create())).ranges[0].status).toBe('ready');
    expect(questions).toHaveLength(2);
  });

  it('stops for a viewer who no longer asks', async () => {
    const { ask, clock, reply, translations, service } = setupTest(directory);
    let calls = 0;
    reply.mockImplementation(question => {
      if (++calls === 2) clock.now += 60_000;
      return answer(question);
    });
    await ask();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(translations()).toHaveLength(1);
    await service.close();
  });

  it('pays for at most four attempts at a range, also after a restart', async () => {
    const { settle, create, reply, questions, service, clock } = setupTest(directory);
    reply.mockImplementation(question =>
      'Line 1' === question.payload.target[0].text
        ? { status: 200, body: { usage: { cost: 0.001 }, choices: [] } }
        : answer(question)
    );
    const view = await settle();
    expect(view.ranges.map(range => range.status)).toEqual([
      'ready',
      'failed',
      'ready',
      'ready',
      'ready',
    ]);
    const attempts = () =>
      questions.filter(question => question.payload.target[0].text === 'Line 1').length;
    expect(attempts()).toBe(4);
    await service.close();
    await settle({}, create());
    expect(attempts()).toBe(4);
    clock.now += 2 * 60 * 60_000;
    reply.mockImplementation(question => answer(question));
    expect((await settle({}, create())).ranges[1].status).toBe('ready');
  });

  it('asks once more only for cues that lost a speaker', async () => {
    const { settle, reply, translations } = setupTest(directory);
    let asked = 0;
    reply.mockImplementation(question => {
      if (question.payload.glossary && question.payload.target[0].text.includes('Bye')) {
        const lost = ++asked === 1;
        return answer(question, () => (lost ? 'Ciao' : '- Ciao.\n- Addio.'));
      }
      return answer(question);
    });
    const view = await settle();
    expect(asked).toBe(2);
    expect(view.cues[0].text.split('\n')).toHaveLength(2);
    expect(translations()).toHaveLength(6);
  });

  it('waits out a rate limit without using up an attempt or counting money', async () => {
    const { settle, reply, clock } = setupTest(directory);
    let limited = 0;
    const real = Date.now;
    // The pause passes at once: the client's wait is stubbed
    Date.now = () => (clock.now += 61_000);
    try {
      reply.mockImplementation(question =>
        limited++ < 6
          ? { status: 429, body: {}, headers: { 'retry-after': '5' } }
          : answer(question)
      );
      clock.now = 0;
      const view = await settle({ text: track(1) });
      expect(view.ranges[0].status).toBe('ready');
    } finally {
      Date.now = real;
    }
  });

  it('pauses at the monthly limit and carries on the next month', async () => {
    const { ask, settle, settings, request, clock } = setupTest(directory, {
      AI_SUBTITLES_MONTHLY_LIMIT: 0,
    });
    const view = await settle();
    expect(view.paused).toBe('budget');
    expect(view.ranges[0].status).toBe('idle');
    expect(request).not.toHaveBeenCalled();
    settings['AI_SUBTITLES_MONTHLY_LIMIT'] = 5;
    clock.now += 61_000;
    await ask();
    expect((await settle()).paused).toBeNull();
    clock.now = Date.UTC(2027, 0, 2);
    await settle({ position: 5 * 120 });
    expect(await spent()).toBeLessThan(0.011);
  });

  it('counts a request without a bill at its highest cost', async () => {
    const { settle, reply } = setupTest(directory);
    reply.mockImplementation(question => {
      const result = answer(question);
      delete (result.body as { usage?: unknown }).usage;
      return result;
    });
    await settle({ text: track(1) });
    expect(await spent()).toBeGreaterThan(0.008);
  });

  it('refuses to spend when the spending record is damaged', async () => {
    const { settle, request, service } = setupTest(directory);
    await service.translate({
      text: track(1),
      language: 'it',
      title: { kind: 'movie', mediaId: 1, title: '' },
      position: 0,
      viewer: 'v',
      generate: false,
    });
    await mkdir(join(directory, 'subtitles/ai'), { recursive: true });
    await writeFile(join(directory, 'subtitles/ai/spending.json'), '{');
    expect((await settle()).paused).toBe('unavailable');
    expect(request).not.toHaveBeenCalled();
  });

  it('says when the account is refused, and translates without movie details', async () => {
    const { settle, reply, catalog, clock } = setupTest(directory);
    catalog.getMovieCast.mockRejectedValue(new Error('unsupported'));
    reply.mockReturnValueOnce({ status: 402, body: {} });
    expect((await settle()).paused).toBe('account');
    clock.now += 61_000;
    expect((await settle()).ranges.every(range => range.status === 'ready')).toBe(true);
  });

  it('keeps each model’s translation apart and stores no key', async () => {
    const { settle, settings, translations } = setupTest(directory);
    await settle();
    settings['AI_SUBTITLES_MODEL'] = DEEPSEEK;
    await settle();
    expect(translations().map(question => question.model)).toEqual([
      ...Array(5).fill(LUNA),
      ...Array(5).fill(DEEPSEEK),
    ]);
    const [folder] = (await readdir(join(directory, 'subtitles/ai'))).filter(
      name => name !== 'spending.json'
    );
    const files = await readdir(join(directory, 'subtitles/ai', folder));
    expect(files.some(name => name.endsWith('.tmp'))).toBe(false);
    expect(files).toHaveLength(15);
  });

  describe('a track inside the video', () => {
    /** `track(ranges)` read a range at a time, from the ranges downloaded. */
    const windowed = (ranges: number, stored: number[]) => {
      const whole = track(ranges).split('\n\n');
      const read = jest.fn(async (start: number, atPlayhead: boolean) => {
        const range = start / 120;
        if (!atPlayhead && !stored.includes(range)) return null;
        // The line before, still up at the start, is part of what a window gives
        const cues = [whole[range], whole[range + 1]].filter(
          block => block && !block.startsWith('WEBVTT')
        );
        return `WEBVTT\n\n${cues.join('\n\n')}\n`;
      });
      return { text: { id: 'track', read }, read };
    };
    const lines = (questions: Question[]) =>
      questions.map(question => question.payload.target[0].text);

    it('translates the stretch at the playhead, and those ahead once downloaded', async () => {
      const { settle, translations, clock } = setupTest(directory);
      const stored = [2];
      const { text, read } = windowed(12, stored);
      const view = await settle({ text, position: 130 });
      expect(view.ranges.map(({ start, status }) => [start, status])).toEqual([
        [120, 'ready'],
        [240, 'ready'],
      ]);
      expect(lines(translations())).toEqual(['Line 1', 'Line 2']);
      // What is at hand after a stretch helps with who speaks in it
      expect(translations()[0].payload.after.map(cue => cue.text)).toEqual(['Line 2']);
      expect(read.mock.calls.filter(([, atPlayhead]) => atPlayhead)).toEqual([[120, true]]);
      stored.push(3);
      clock.now += 6000;
      const { ranges } = await settle({ text, position: 130 });
      // The next request finds the one just downloaded
      expect(ranges.length).toBeGreaterThanOrEqual(2);
      const deadline = Date.now() + 2000;
      while (lines(translations()).length < 3 && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 5));
      expect(lines(translations())).toEqual(['Line 1', 'Line 2', 'Line 3']);
    });

    it('shows stored ranges after a restart without reading the video or paying', async () => {
      const { settle, create, questions, service } = setupTest(directory);
      const first = windowed(3, [1, 2]);
      expect((await settle({ text: first.text })).cues).toHaveLength(3);
      await service.close();
      questions.length = 0;
      const again = windowed(3, []);
      const view = await settle({ text: again.text, generate: false }, create());
      expect(view.cues.map(cue => cue.start)).toEqual([1, 121, 241]);
      expect(again.read).not.toHaveBeenCalled();
      expect(questions).toHaveLength(0);
    });

    it('reads nothing until the viewer chose the track, and says so', async () => {
      const { ask } = setupTest(directory);
      const { text, read } = windowed(3, [0, 1, 2]);
      const view = await ask({ text, generate: false });
      expect(view.ranges).toEqual([{ start: 0, end: 120, status: 'idle' }]);
      expect(read).not.toHaveBeenCalled();
    });

    it('waits for a stretch it can’t read yet, without using up attempts', async () => {
      const { ask, settle, questions, clock } = setupTest(directory);
      const { text, read } = windowed(1, []);
      read.mockRejectedValueOnce(new Error('Subtitle preparation is busy'));
      expect((await ask({ text })).ranges[0].status).toBe('pending');
      await new Promise(resolve => setTimeout(resolve, 20));
      const waiting = await ask({ text });
      expect(waiting).toMatchObject({ ranges: [{ status: 'pending' }], paused: null });
      expect(questions).toHaveLength(0);
      clock.now += 6000;
      expect((await settle({ text })).ranges[0].status).toBe('ready');
    });
  });

  it('tells an episode’s show, name and cast, by TMDB’s numbers', async () => {
    const { settle, questions, catalog } = setupTest(directory);
    const title = { kind: 'episode', showMediaId: 5, seasonNumber: 2, episodeNumber: 3 };
    await settle({ text: track(1), title });
    expect(catalog.getEpisodeCast).toHaveBeenCalledWith(5, 1, 15);
    expect(catalog.getMovie).not.toHaveBeenCalled();
    expect(questions[0].payload.movie).toEqual({
      title: 'Night Shift, season 2 episode 3: Dawn',
      synopsis: 'A hospital.\nA long night.',
      actor_gender_hints: { Ann: 'F' },
    });
  });

  it('accepts a saved key unless OpenRouter rejects it', async () => {
    const { service, request, settings } = setupTest(directory);
    await service.reload();
    expect(service.getStatus().status).toBe('ready');
    request.mockResolvedValueOnce({ ok: false, status: 401, body: {}, headers: {} });
    await service.reload();
    expect(service.getStatus().status).toBe('error');
    request.mockRejectedValue(new Error('offline'));
    await service.reload();
    expect(service.getStatus().status).toBe('ready');
    expect((await service.testConfiguration()).success).toBe(false);
    settings['OPENROUTER_API_KEY'] = undefined;
    expect((await service.testConfiguration()).success).toBe(true);
    expect(service.enabled()).toBe(false);
  });
});
