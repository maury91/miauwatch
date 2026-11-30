// Stand-in for `storybook/test` in the TV's story runner: stories import `fn` for their args and
// the rest for play functions, which only the web's Storybook runs.
const noop = () => undefined;

export const fn = <T extends (...args: never[]) => unknown>(implementation?: T) =>
  implementation ?? (noop as unknown as T);
export const expect = noop;
export const userEvent = {};
export const within = () => ({});
export const waitFor = noop;
export const screen = {};
export const spyOn = noop;
export const fireEvent = {};
export const mocked = <T>(value: T) => value;
