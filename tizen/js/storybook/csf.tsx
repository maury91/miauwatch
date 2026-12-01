// Component Story Format, read the way Storybook does for what the TV's story runner needs: ids,
// names, args, `render` and decorators. Play functions, controls and docs stay web-only.
import { type ComponentType, createElement, type ReactElement, type ReactNode } from 'react';

type Args = Record<string, unknown>;
interface Context {
  id: string;
  name: string;
  title: string;
  args: Args;
  parameters: Record<string, unknown>;
}
type Render = (args: Args, context: Context) => ReactNode;
type Decorator = (story: ComponentType, context: Context) => ReactNode;

interface Annotations {
  args?: Args;
  render?: Render;
  decorators?: Decorator | Decorator[];
  parameters?: Record<string, unknown>;
  tags?: string[];
}

interface Meta extends Annotations {
  title?: string;
  component?: ComponentType<Args>;
  includeStories?: string[] | RegExp;
  excludeStories?: string[] | RegExp;
}

type StoryExport = (Annotations & { name?: string; storyName?: string }) | Render;

export interface StoryFile {
  file: string;
  module: Record<string, unknown>;
  /** The named exports in source order. */
  order: readonly string[];
}

export interface Story {
  id: string;
  /** The story's display name. */
  name: string;
  /** The component's title: 'Design System/Controls/Button'. */
  title: string;
  file: string;
  render(): ReactElement;
}

/** Storybook's id sanitizer (storybook/internal/csf `sanitize`). */
export function sanitize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ ’–—―′¿'`~!@#$%^&*()_|+\-=?;:'",.<>{}[\]\\/]/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

/**
 * Storybook's export name → story name (storybook/internal/csf `toStartCaseStr`):
 * `StatesOnSolid` → `States On Solid`, `Size2xl` → `Size 2 Xl`.
 */
export function storyNameFromExport(key: string): string {
  return key
    .replace(/_/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\./g, ' ')
    .replace(/([^\n])([A-Z])([a-z])/g, '$1 $2$3')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-z])(\d)/gi, '$1 $2')
    .replace(/(\d)([a-z])/gi, '$1 $2')
    .replace(/(\s|^)(\w)/g, (_, space: string, letter: string) => space + letter.toUpperCase())
    .replace(/ +/g, ' ')
    .trim();
}

const matches = (name: string, pattern: string[] | RegExp | undefined) =>
  pattern === undefined
    ? undefined
    : Array.isArray(pattern)
      ? pattern.includes(name)
      : // As Storybook does: `match` starts from the beginning even for a global expression,
        // where `test` would carry on from the last match's end
        name.match(pattern) !== null;

const list = <T,>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

/** Tags as Storybook combines them: the meta's, then the story's, `!tag` removing one. */
function combinedTags(...sets: (string[] | undefined)[]): Set<string> {
  const tags = new Set<string>();
  for (const set of sets)
    for (const tag of set ?? []) {
      if (tag.startsWith('!')) tags.delete(tag.slice(1));
      else tags.add(tag);
    }
  return tags;
}

/** The stories tagged `tv`, in file order and each file's export order. */
export function tvStories(files: readonly StoryFile[]): Story[] {
  const stories: Story[] = [];
  for (const { file, module, order: sourceOrder } of files) {
    const meta = (module['default'] ?? {}) as Meta;
    const title = meta.title ?? file.replace(/^.*\//, '').replace(/\.stories\.tsx$/, '');
    const order = (module['__namedExportsOrder'] as string[] | undefined) ?? sourceOrder;
    for (const key of order) {
      if (key === 'default' || key === '__namedExportsOrder') continue;
      const value = module[key] as StoryExport | undefined;
      if (value === undefined || (typeof value !== 'object' && typeof value !== 'function'))
        continue;
      if (matches(key, meta.includeStories) === false || matches(key, meta.excludeStories))
        continue;
      const story: Annotations & { name?: string; storyName?: string } =
        // A CSF 2 function keeps its annotations (`Primary.args = …`); its own `name` (the
        // function's, not enumerable) is never the story's
        typeof value === 'function' ? { ...value, render: value } : value;
      if (!combinedTags(meta.tags, story.tags).has('tv')) continue;
      const id = `${sanitize(title)}--${sanitize(storyNameFromExport(key))}`;
      const name = story.name ?? story.storyName ?? storyNameFromExport(key);
      stories.push({
        id,
        name,
        title,
        file,
        render: () => renderStory(meta, story, { id, name, title }),
      });
    }
  }
  return stories;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/**
 * Parameters as Storybook combines them (`combineParameters`): plain objects merge key by key, so
 * a story overriding one field keeps the meta's others; anything else (arrays included) replaces,
 * and an undefined value leaves the inherited one.
 */
export function mergeParameters(
  ...sets: (Record<string, unknown> | undefined)[]
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const set of sets)
    for (const [key, value] of Object.entries(set ?? {})) {
      if (value === undefined) continue;
      const inherited = merged[key];
      merged[key] =
        isPlainObject(value) && isPlainObject(inherited)
          ? mergeParameters(inherited, value)
          : isPlainObject(value)
            ? mergeParameters(value)
            : value;
    }
  return merged;
}

function renderStory(
  meta: Meta,
  story: Annotations,
  names: Pick<Context, 'id' | 'name' | 'title'>
) {
  const args = { ...meta.args, ...story.args };
  const context: Context = {
    ...names,
    args,
    parameters: mergeParameters(meta.parameters, story.parameters),
  };
  const render: Render =
    story.render ??
    meta.render ??
    (storyArgs => (meta.component ? createElement(meta.component, storyArgs) : null));
  // The story's decorators wrap it first, then the meta's, as in Storybook
  let Current: ComponentType = function StoryRoot() {
    return <>{render(context.args, context)}</>;
  };
  for (const decorator of [...list(story.decorators), ...list(meta.decorators)]) {
    const Inner: ComponentType = Current;
    Current = function Decorated(): ReactNode {
      return <>{decorator(Inner, context)}</>;
    };
  }
  return createElement(Current);
}
