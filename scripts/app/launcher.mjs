import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { dlopen, FFIType } from 'bun:ffi';

import archive from './runtime.tar.xz' with { type: 'file' };

// The app's pid, in its workspace: the app outlives a launcher that is killed.
const APP_PID_FILE = 'app.pid';

const isRunning = pid => {
  // Recorded by an earlier run: this process only reuses the number.
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

const appPid = workspace => {
  try {
    return Number(readFileSync(join(workspace, APP_PID_FILE), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return 0; // killed before the app started
    throw error;
  }
};

// nohup starts a program with SIGHUP ignored, which a handler would undo. There is no JavaScript API
// to read that; where the output goes does not tell, as it can be redirected without nohup.
const ignoresHangup = () => {
  try {
    const { symbols } = dlopen(process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6', {
      sigaction: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    });
    // Larger than any platform's `struct sigaction`, which starts with the handler.
    const current = new BigUint64Array(32);
    const SIG_IGN = 1n;
    return (
      symbols.sigaction(constants.signals.SIGHUP, null, current) === 0 && current[0] === SIG_IGN
    );
  } catch {
    return !process.stdout.isTTY; // No such libc (musl): nohup redirects the output.
  }
};

// A launcher that was killed could not remove its workspace: its name holds the launcher's pid.
for (const name of readdirSync(tmpdir())) {
  const pid = Number(/^miauwatch-(\d+)-/.exec(name)?.[1]);
  if (!pid || isRunning(pid)) continue;
  const workspace = join(tmpdir(), name);
  try {
    if (!isRunning(appPid(workspace))) rmSync(workspace, { recursive: true, force: true });
  } catch {
    // Another user's, in a shared temp directory.
  }
}

// Handled before anything is extracted, so that every way out reaches the cleanup below.
let app;
let stoppedBy;
const signals = ['SIGINT', 'SIGTERM'];
const nohup = ignoresHangup();
if (!nohup) signals.push('SIGHUP');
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
    // Bun.spawn restores the default SIGHUP action in a child. In a session of its own, a hangup
    // does not reach it.
    detached: nohup,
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
      detached: nohup,
    });
    try {
      writeFileSync(join(cwd, APP_PID_FILE), String(app.pid));
    } catch (error) {
      // Likely a full disk. The cleanup below must not take the workspace from a running app.
      app.kill('SIGTERM');
      await app.exited;
      throw error;
    }
    process.exitCode = await app.exited;
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
