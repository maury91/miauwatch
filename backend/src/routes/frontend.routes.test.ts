import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { Hono } from 'hono';
import { tmpdir } from 'os';
import path from 'path';
import { gunzipSync } from 'zlib';

import { createFrontendRoutes } from './frontend.routes';

const script = 'console.log("miauwatch");\n'.repeat(200);
const page = `<!doctype html><title>Miauwatch</title>${'<p>Home</p>'.repeat(200)}`;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'miauwatch-frontend-'));
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'assets/index-abc.js'), script);
  writeFileSync(path.join(dir, 'assets/logo.png'), Buffer.alloc(4096, 1));
  writeFileSync(path.join(dir, 'index.html'), page);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const setupTest = () => {
  const app = new Hono()
    .get('/api/health', c => c.json({ status: 'ok', padding: 'x'.repeat(4096) }))
    .route('/', createFrontendRoutes(dir));
  return (url: string, encoding = 'gzip, deflate, br') =>
    app.request(url, { headers: { 'Accept-Encoding': encoding } });
};

const unzipped = async (response: Response) =>
  gunzipSync(Buffer.from(await response.arrayBuffer())).toString();

describe('createFrontendRoutes', () => {
  it('compresses scripts and pages for browsers that accept it', async () => {
    const get = setupTest();
    const asset = await get('/assets/index-abc.js');
    expect(asset.headers.get('Content-Encoding')).toBe('gzip');
    expect(asset.headers.get('Vary')).toContain('Accept-Encoding');
    expect(asset.headers.get('Content-Type')).toContain('javascript');
    expect(await unzipped(asset)).toBe(script);

    const fallback = await get('/settings/storage');
    expect(fallback.headers.get('Content-Encoding')).toBe('gzip');
    expect(await unzipped(fallback)).toBe(page);
  });

  it('sends files as they are to clients that take no compression', async () => {
    const response = await setupTest()('/assets/index-abc.js', 'identity');
    expect(response.headers.get('Content-Encoding')).toBeNull();
    expect(await response.text()).toBe(script);
  });

  it('leaves images and the API alone', async () => {
    const get = setupTest();
    expect((await get('/assets/logo.png')).headers.get('Content-Encoding')).toBeNull();
    expect((await get('/api/health')).headers.get('Content-Encoding')).toBeNull();
  });
});
