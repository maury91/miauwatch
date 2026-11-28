import { isSpecialFileFor, matchChosenFile, matchEpisodeFile } from './episode-file-matcher';

describe('matchChosenFile', () => {
  it('takes a video naming no episode as the episode itself', () => {
    expect(matchChosenFile('Pack/Video 2.mkv', 1, 8, false)).toEqual({
      videoFilePath: 'Pack/Video 2.mkv',
      matchKind: 'single',
    });
  });

  it('takes a video naming that episode alone as single', () => {
    expect(matchChosenFile('Show.S01E08.mkv', 1, 8, false)?.matchKind).toBe('single');
  });

  it('uses a video holding several episodes only when combined files are allowed', () => {
    expect(matchChosenFile('Show.S01E08E09.mkv', 1, 8, false)).toBeNull();
    expect(matchChosenFile('Show.S01E08-09.mkv', 1, 8, true)).toEqual({
      videoFilePath: 'Show.S01E08-09.mkv',
      matchKind: 'combined',
    });
  });

  it('refuses a video naming other episodes, and files that are not videos', () => {
    expect(matchChosenFile('Show.S01E05.mkv', 1, 8, true)).toBeNull();
    expect(matchChosenFile('Pack/notes.txt', 1, 8, true)).toBeNull();
  });

  it('refuses a special, OVA or recap chosen for a regular episode', () => {
    const special =
      'Gintama Complete Series (001-367+Movies)/New folder/[Anime Time] Gintama Special - The Semi-Final - 01.mkv';
    expect(matchChosenFile(special, 1, 1, false)).toBeNull();
    expect(matchChosenFile('Pack/[Group] Show OVA 2 [1080p].mkv', 1, 2, false)).toBeNull();
    // TMDB keeps specials in season 0
    expect(matchChosenFile(special, 0, 1, false)?.matchKind).toBe('single');
  });
});

describe('isSpecialFileFor', () => {
  it('judges the file by its own name, not its folder', () => {
    expect(isSpecialFileFor('Show (001-367+Specials)/[Group] Show - 001.mkv', 1)).toBe(false);
    expect(isSpecialFileFor('[Group] Show - SP01.mkv', 1)).toBe(true);
    expect(isSpecialFileFor('[Group] Show Specials - 03.mkv', 2)).toBe(true);
    expect(isSpecialFileFor('[Group] Show - Recap.mkv', 1)).toBe(true);
    expect(isSpecialFileFor('[Group] Spectacle - 01.mkv', 1)).toBe(false);
  });
});

describe('matchEpisodeFile', () => {
  it('skips specials numbered like the episode in a pack', () => {
    const source = {
      files: ['Pack/[Group] Show - 01.mkv', 'Pack/Specials/[Group] Show Special - 01.mkv'],
      episodeAliases: [{ episode: 1 }],
    } as Parameters<typeof matchEpisodeFile>[0];
    expect(matchEpisodeFile(source, 1, 1)?.videoFilePath).toBe('Pack/[Group] Show - 01.mkv');
  });
});
