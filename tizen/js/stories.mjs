// The story files the TV's story runner shows (tizen/js/storybook): every frontend
// `*.stories.tsx` that tags a story or its meta `tv`. They are bundled as the virtual module
// `tv-stories`: an array of { file, module, order }, sorted by file. Which of a file's stories show is
// decided at runtime from the CSF tags (`tv` on the meta or the story, `!tv` to leave one out).
import fs from 'node:fs';
import path from 'node:path';

const TV_TAG = /tags\s*:\s*\[[^\]]*['"]tv['"]/;

/** Every story file under `dir`, and every directory visited on the way (`dir` included). */
function scan(dir, found = { files: [], dirs: [] }) {
  found.dirs.push(dir);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) scan(file, found);
    else if (entry.name.endsWith('.stories.tsx')) found.files.push(file);
  }
  return found;
}

/**
 * The story files tagged `tv` under `root`, relative to `repo`, and what a watch build watches to
 * see that change: every story file (one gaining the tag is not imported) and every directory.
 */
export function scanTvStories(root, repo) {
  const { files, dirs } = scan(root);
  return {
    files: files
      .filter(file => TV_TAG.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(repo, file))
      .sort(),
    watchFiles: files,
    watchDirs: dirs,
  };
}

/** The story files tagged `tv` under `root`, relative to `repo`. */
export function tvStoryFiles(root, repo) {
  return scanTvStories(root, repo).files;
}

/** esbuild plugin: `import stories from 'tv-stories'`. */
export function tvStories({ root, repo }) {
  return {
    name: 'tv-stories',
    setup(build) {
      build.onResolve({ filter: /^tv-stories$/ }, () => ({
        path: 'tv-stories',
        namespace: 'tv-stories',
      }));
      build.onLoad({ filter: /.*/, namespace: 'tv-stories' }, () => {
        const { files, watchFiles, watchDirs } = scanTvStories(root, repo);
        const imports = files.map(
          (file, i) => `import * as s${i} from ${JSON.stringify(path.join(repo, file))};`
        );
        // Storybook lists a file's stories in source order (its `__namedExportsOrder`); a module
        // namespace's keys are sorted, so the order comes from the source
        const list = files.map((file, i) => {
          const source = fs.readFileSync(path.join(repo, file), 'utf8');
          const order = [
            ...source.matchAll(/^export (?:const|let|var|(?:async )?function\*?) +(\w+)/gm),
          ].map(match => match[1]);
          return `{ file: ${JSON.stringify(file)}, module: s${i}, order: ${JSON.stringify(order)} }`;
        });
        return {
          contents: `${imports.join('\n')}\nexport default [${list.join(', ')}];\n`,
          loader: 'js',
          resolveDir: repo,
          // A file that gains (or loses) the tag, or a new one anywhere under root, rebuilds
          watchFiles,
          watchDirs,
        };
      });
    },
  };
}
