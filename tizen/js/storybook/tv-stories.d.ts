// The story files tagged `tv`, from tizen/js/stories.mjs. An import type, not an import
// declaration: an ambient module can't name another module through a relative path.
declare module 'tv-stories' {
  const files: readonly import('./csf').StoryFile[];
  export default files;
}
