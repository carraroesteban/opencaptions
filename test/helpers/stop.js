// Stops a server a test started and waits until it has exited: it still writes files while it closes, so deleting its
// folder right after kill() fails now and then ("directory not empty"; on Windows, "busy").
/** @param {import('node:child_process').ChildProcess | undefined} proc */
export async function stop(proc) {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) return;
  const force = setTimeout(() => proc.kill('SIGKILL'), 10_000);
  await new Promise((r) => { proc.once('exit', r); proc.kill(); });
  clearTimeout(force);
}
