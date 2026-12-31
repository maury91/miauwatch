import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

/** A fingerprint of all that decides how Plushies are drawn. */
function fingerprint() {
  const hash = createHash('sha256');
  for (const folder of ['src', 'sprites']) {
    const from = path.join(root, folder);
    if (!existsSync(from)) continue;
    for (const file of readdirSync(from).sort())
      if (!file.includes('.test.')) hash.update(readFileSync(path.join(from, file)));
  }
  return hash.digest('hex').slice(0, 12);
}

/**
 * For apps that draw Plushies: tells the drawings a device keeps (src/keptDrawings.ts) how these
 * were made, so an update that changes that, and only such an update, draws them afresh. Without
 * it nothing is kept.
 *
 * @returns {import('vite').Plugin}
 */
export function plushies() {
  return {
    name: 'miauwatch-plushies',
    config: () => ({
      define: { 'import.meta.env.VITE_PLUSHIE_DRAWING': JSON.stringify(fingerprint()) },
    }),
  };
}
