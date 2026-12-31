import { Hono } from 'hono';
import { serveStatic } from 'hono/bun';
import { compress } from 'hono/compress';

/**
 * The web app's built files, served from `frontendDir` for a single container that serves both the
 * API and the app. Mount it after the API: any other path gets `index.html`.
 *
 * Text files are compressed: the script alone is over 1.5 MB. A proxy in front leaves them as they
 * are, since they already have a `Content-Encoding`.
 */
export function createFrontendRoutes(frontendDir: string) {
  const files = serveStatic({ root: frontendDir });
  return new Hono()
    .use(compress())
    .get('/assets/*', files)
    .get('/favicon.svg', files)
    .get('/favicon.png', files)
    .get('/favicon.ico', files)
    .get('/robots.txt', files)
    .get('*', serveStatic({ root: frontendDir, rewriteRequestPath: () => '/index.html' }));
}
