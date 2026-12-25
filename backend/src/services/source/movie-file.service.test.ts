import { MovieFileService } from './movie-file.service';

const pack = [
  { path: 'P/Harry Potter e la camera dei segreti.mkv', length: 100 },
  { path: 'P/Harry Potter e il calice di fuoco.mkv', length: 200 },
];

describe('MovieFileService', () => {
  const setup = () => {
    const movies = {
      findById: jest.fn().mockResolvedValue({
        mediaId: 672,
        title: 'Harry Potter and the Chamber of Secrets',
        releaseDate: '2002-11-13',
      }),
    };
    const titles = {
      titlesFor: jest.fn().mockResolvedValue(['Harry Potter e la camera dei segreti']),
    };
    return { movies, titles, service: new MovieFileService(movies, titles) };
  };

  it('finds the film of a pack by its localized titles, looked up once', async () => {
    const { service, titles } = setup();
    await expect(service.pathIn(7, pack)).resolves.toBe(pack[0].path);
    await service.pathIn(7, pack);
    expect(titles.titlesFor).toHaveBeenCalledTimes(1);
    expect(titles.titlesFor).toHaveBeenCalledWith(
      'movie',
      672,
      'Harry Potter and the Chamber of Secrets',
      undefined,
      expect.any(Function)
    );
  });

  it('does not rule a pack out while a title could not be looked up', async () => {
    const { service, titles } = setup();
    titles.titlesFor.mockImplementationOnce(
      async (_kind, _id, _title, _only, onFailure: () => void) => {
        onFailure();
        return [];
      }
    );
    await expect(service.pathIn(7, pack)).rejects.toMatchObject({
      status: 'source_file_unavailable',
    });
    await expect(service.pathIn(7, pack)).resolves.toBe(pack[0].path);
  });

  it('looks no titles up for a source with one film', async () => {
    const { service, movies } = setup();
    await expect(service.pathIn(7, pack.slice(1))).resolves.toBe(pack[1].path);
    expect(movies.findById).not.toHaveBeenCalled();
  });

  it('looks the titles up again after a failure', async () => {
    const { service, movies } = setup();
    movies.findById.mockRejectedValueOnce(new Error('busy'));
    await expect(service.pathIn(7, pack)).rejects.toThrow('busy');
    await expect(service.pathIn(7, pack)).resolves.toBe(pack[0].path);
  });
});
