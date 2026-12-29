jest.mock('@logger');

import { ContractError } from '@miauwatch/contract';

import { SourcesClientService } from './sources-client.service';

const setupTest = () => {
  // Only the client is needed: the connection behind it is `RemoteService`'s
  const service = Object.create(SourcesClientService.prototype) as SourcesClientService;
  const client = { sourceFile: jest.fn(), torrentFile: jest.fn() };
  Object.defineProperty(service, 'client', { value: client });
  return { service, client };
};
const request = { hash: 'a'.repeat(40), fileRef: 'sealed' };
const file = Buffer.from('file');

describe('SourcesClientService.sourceFile', () => {
  it('gives the file, or why there is none', async () => {
    const { service, client } = setupTest();
    client.sourceFile.mockResolvedValueOnce({
      outcome: 'found',
      file: file.toString('base64'),
      retryInMs: null,
    });
    expect(await service.sourceFile(request)).toEqual({ outcome: 'found', file, retryInMs: null });
    const pending = { outcome: 'pending', file: null, retryInMs: 1000 };
    client.sourceFile.mockResolvedValueOnce(pending);
    expect(await service.sourceFile(request)).toEqual(pending);
  });

  it('asks a sources service that does not know the call the old way', async () => {
    const { service, client } = setupTest();
    client.sourceFile.mockRejectedValue(new ContractError('unsupported', 'older'));
    client.torrentFile.mockResolvedValueOnce(file.toString('base64')).mockResolvedValueOnce(null);
    expect((await service.sourceFile(request)).file).toEqual(file);
    expect((await service.sourceFile(request)).outcome).toBe('missing');
    expect(client.torrentFile).toHaveBeenCalledWith(request);
  });
});
