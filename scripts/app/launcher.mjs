import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { constants, homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import archive from './runtime.tar.xz' with { type: 'file' };

const isRunning = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

// A launcher that was killed could not remove its workspace: its name holds the launcher's pid.
for (const name of readdirSync(tmpdir())) {
  const pid = Number(/^miauwatch-(\d+)-/.exec(name)?.[1]);
  if (!pid || (pid !== process.pid && isRunning(pid))) continue;
  try {
    rmSync(join(tmpdir(), name), { recursive: true, force: true });
  } catch {
    // Another user's, in a shared temp directory.
  }
}

// Handled before anything is extracted, so that every way out reaches the cleanup below.
let app;
let stoppedBy;
const signals = ['SIGINT', 'SIGTERM'];
// nohup redirects the output and ignores SIGHUP: a handler would undo that.
if (process.stdout.isTTY) signals.push('SIGHUP');
for (const signal of signals)
  process.on(signal, () => {
    stoppedBy ??= signal;
    app?.kill('SIGTERM');
  });

// Native addons, TypeORM decorators and migrations need a real workspace on disk.
// Extract to a private per-run directory. Only user data survives an upgrade.
process.umask(0o077);
const cwd = mkdtempSync(join(tmpdir(), `miauwatch-${process.pid}-`));
try {
  const unpack = Bun.spawn(['tar', '-xJf', '-', '-C', cwd], {
    stdin: Bun.file(archive),
    stderr: 'inherit',
  });
  const failed = await unpack.exited;
  if (stoppedBy) {
    process.exitCode = 128 + constants.signals[stoppedBy];
  } else {
    if (failed) throw new Error('Failed to extract Miauwatch');
    app = Bun.spawn([process.execPath, 'scripts/app/host.mjs', '--standalone'], {
      cwd,
      env: {
        ...process.env,
        BUN_BE_BUN: '1',
        ...(process.env.DOWNLOAD_PATH && { DOWNLOAD_PATH: resolve(process.env.DOWNLOAD_PATH) }),
        DATA_DIR: resolve(process.env.DATA_DIR || join(homedir(), '.miauwatch')),
      },
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    });
    process.exitCode = await app.exited;
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
