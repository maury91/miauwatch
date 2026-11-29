import { isTorrentFile } from './torrent-file.util';

const bytes = (text: string) => Buffer.from(text, 'latin1');

describe('isTorrentFile', () => {
  it('takes a dictionary with a top-level info dictionary', () => {
    expect(isTorrentFile(bytes('d8:announce3:abc4:infod4:name1:a6:lengthi5eee'))).toBe(true);
  });

  it('refuses "info" found anywhere else, and bytes that are no dictionary', () => {
    expect(isTorrentFile(bytes('d7:comment6:4:infoe'))).toBe(false);
    expect(isTorrentFile(bytes('d4:infoi1ee'))).toBe(false);
    expect(isTorrentFile(bytes('100,56,58,52'))).toBe(false);
    expect(isTorrentFile(bytes('d4:infod' + 'l'.repeat(500)))).toBe(false);
    expect(isTorrentFile(null)).toBe(false);
  });
});
