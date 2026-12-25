// Preloaded into the broker, whose stdin is a pipe that only the app holds: the system closes it
// however the app ends, SIGKILL included, when the app's own exit handler does not run.
process.stdin.on('close', () => process.kill(process.pid, 'SIGTERM'));
process.stdin.resume();
