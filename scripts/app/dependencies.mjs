import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { platform } = process;

/** The programs Miauwatch runs that the executable does not include. */
const TOOLS = [
  // macOS's own tar reads XZ archives.
  ...(platform === 'darwin' ? [] : [{ name: 'xz', use: 'to unpack Miauwatch', required: true }]),
  { name: 'tar', use: 'to unpack Miauwatch', required: true },
  { name: 'ffmpeg', use: 'to convert audio and video your device cannot play, and for subtitles' },
  { name: 'ffprobe', use: 'to read the audio and subtitle tracks of a video' },
  { name: 'git', use: 'to add source providers from a repository' },
  { name: 'mpv', use: 'for faster previews while seeking' },
];

// Without a "yes" flag: the package manager still shows what it adds and asks for itself.
const MANAGERS = [
  { program: 'brew', on: 'darwin', install: 'brew install' },
  { program: 'port', on: 'darwin', install: 'port install', root: true },
  {
    program: 'apt-get',
    on: 'linux',
    refresh: 'apt-get update',
    install: 'apt-get install --no-install-recommends',
    packages: { xz: 'xz-utils' },
    root: true,
  },
  {
    program: 'dnf',
    on: 'linux',
    install: 'dnf install',
    // Fedora's own build. The full one is in RPM Fusion.
    packages: { ffmpeg: 'ffmpeg-free' },
    root: true,
  },
  { program: 'pacman', on: 'linux', install: 'pacman -S --needed', root: true },
  { program: 'zypper', on: 'linux', install: 'zypper install', root: true },
];

/** What a manager calls the package with a tool; ffprobe always comes with ffmpeg. */
const packageOf = (manager, tool) => {
  const name = tool === 'ffprobe' ? 'ffmpeg' : tool;
  return manager.packages?.[name] ?? name;
};

const isInstalled = ({ name }) => {
  const path = Bun.which(name);
  // Without the developer tools, macOS's git only offers to install them.
  if (platform === 'darwin' && path === '/usr/bin/git')
    return Bun.spawnSync(['xcode-select', '-p'], { stdout: 'ignore', stderr: 'ignore' }).success;
  return path !== null;
};

export const missingTools = () => TOOLS.filter(tool => !isInstalled(tool));

/** The shell command that installs `tools` here, or null without a package manager we know. */
export const installCommand = tools => {
  const manager = MANAGERS.find(({ program, on }) => on === platform && Bun.which(program));
  if (!manager) return null;
  const packages = [...new Set(tools.map(({ name }) => packageOf(manager, name)))];
  const sudo = manager.root && process.getuid() !== 0 ? 'sudo ' : '';
  return [manager.refresh, `${manager.install} ${packages.join(' ')}`]
    .filter(Boolean)
    .map(command => sudo + command)
    .join(' && ');
};

const describe = tools => {
  const width = Math.max(...tools.map(({ name }) => name.length));
  return tools
    .map(
      ({ name, use, required }) => `  ${name.padEnd(width)}  ${use}${required ? ' (required)' : ''}`
    )
    .join('\n');
};

/**
 * Reports missing programs and, in a terminal, offers to install them. Returns whether Miauwatch can
 * start: only unpacking it needs any of them. "Don't ask again" is remembered in `dataDir`.
 */
export function checkDependencies(dataDir) {
  let missing = missingTools();
  if (!missing.length) return true;
  const canStart = () => !missing.some(({ required }) => required);

  const silenced = join(dataDir, '.skip-dependency-prompt');
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const command = installCommand(missing);
  const names = () => missing.map(({ name }) => name).join(', ');

  if (canStart() && existsSync(silenced)) {
    console.warn(`Not installed: ${names()}.${command ? ` To install: ${command}` : ''}`);
    return true;
  }

  console.warn(`Miauwatch uses these programs, which are not installed:\n\n${describe(missing)}\n`);
  if (!command) {
    console.warn(
      platform === 'darwin'
        ? 'Install Homebrew from https://brew.sh, then start Miauwatch again to install them.'
        : "Install them with your system's package manager."
    );
  } else {
    console.warn(`To install them:\n\n  ${command}\n`);
    if (interactive) {
      const never = canStart() ? ", or [d]on't ask again" : '';
      // Reads one line and leaves the terminal alone: the app's setup wizard uses it next.
      const answer = (prompt(`Run this command now? [y]es, [n]o${never}:`) ?? '')
        .trim()
        .toLowerCase();
      if (answer === 'y' || answer === 'yes') {
        Bun.spawnSync(['sh', '-c', command], { stdio: ['inherit', 'inherit', 'inherit'] });
        missing = missingTools();
        console.warn(missing.length ? `\nStill not installed: ${names()}.` : '\nAll installed.');
      } else if (never && (answer === 'd' || answer === "don't ask again")) {
        mkdirSync(dataDir, { recursive: true });
        writeFileSync(silenced, '');
      }
    }
  }

  if (!canStart()) console.error('Miauwatch cannot start without the required programs.');
  return canStart();
}
