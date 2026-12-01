// React Native's Platform. OS is 'tizen'; select() also takes 'tv' and 'native', in that order
// after 'tizen', then 'default'.
import { getHost } from '../renderer/bridge';

/** React Native's platforms, plus this one: shared code also runs on react-native-web ('web'). */
export type PlatformOSType = 'tizen' | 'ios' | 'android' | 'macos' | 'windows' | 'web' | 'native';

type Spec<T> = { tizen?: T; tv?: T; native?: T; default?: T } & Record<string, T | undefined>;

export const Platform = {
  OS: 'tizen' as PlatformOSType,
  isTV: true,
  isTesting: false,
  get Version(): string {
    return getHost().platformVersion?.() ?? '';
  },
  select<T>(spec: Spec<T>): T | undefined {
    return 'tizen' in spec
      ? spec.tizen
      : 'tv' in spec
        ? spec.tv
        : 'native' in spec
          ? spec.native
          : spec.default;
  },
};
