import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';

import { SourceMetadataFileService } from './source-metadata-file.service';

const hash = 'a'.repeat(40);
const magnet = `magnet:?xt=urn:btih:${hash}`;
const setupTest = () => {
  const download = {
    getSourceMetadataFile: jest.fn().mockResolvedValue(Buffer.from('metadata')),
  };
  const service = new SourceMetadataFileService(download as unknown as MediaLoadClientService);
  return { service, download };
};

describe('SourceMetadataFileService', () => {
  it('gets swarm stats from the media-load service', async () => {
    const swarmStats = jest.fn().mockResolvedValue({ broadcasters: 5, watchers: 1 });
    const service = new SourceMetadataFileService({
      swarmStats,
    } as unknown as MediaLoadClientService);
    await expect(service.getStats(hash)).resolves.toEqual({ broadcasters: 5, watchers: 1 });
    expect(swarmStats).toHaveBeenCalledWith(hash, []);
    // The magnet's own trackers go along
    const tracker = 'udp://tracker.example:6969/announce';
    await service.getStats(hash, `magnet:?xt=urn:btih:${hash}&tr=${encodeURIComponent(tracker)}`);
    expect(swarmStats).toHaveBeenLastCalledWith(hash, [tracker]);
  });

  it('looks up five playback torrents side by side; another waits for a free slot', async () => {
    const { service, download } = setupTest();
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    download.getSourceMetadataFile.mockImplementation(async () => {
      await gate;
      return Buffer.from('metadata');
    });

    const lookups = ['a', 'b', 'c', 'd', 'e', 'f'].map(digit =>
      service.getPlaybackTorrentMetadataFile(magnet, digit.repeat(40))
    );
    await Promise.resolve();
    expect(download.getSourceMetadataFile).toHaveBeenCalledTimes(5);
    release();
    await expect(Promise.all(lookups)).resolves.toEqual(lookups.map(() => Buffer.from('metadata')));
    expect(download.getSourceMetadataFile).toHaveBeenCalledTimes(6);
  });

  it('keeps every waiting lookup until it had its slot, when they free one at a time', async () => {
    const { service, download } = setupTest();
    const pending: Array<() => void> = [];
    download.getSourceMetadataFile.mockImplementation(
      () => new Promise<Buffer>(resolve => pending.push(() => resolve(Buffer.from('metadata'))))
    );
    const lookups = [...'0123456789'].map(digit =>
      service.getPlaybackTorrentMetadataFile(magnet, digit.repeat(40))
    );
    for (let turn = 0; turn < 10; turn++) {
      expect(pending).toHaveLength(1 + Math.min(4, 9 - turn));
      pending.shift()!();
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
    }
    await expect(Promise.all(lookups)).resolves.toEqual(lookups.map(() => Buffer.from('metadata')));
    expect(download.getSourceMetadataFile).toHaveBeenCalledTimes(10);
  });
});
