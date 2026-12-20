export type ScriptCall = {
  code: string;
  settings: Record<string, unknown>;
  args: unknown[];
  test: boolean;
};
export function execute(
  call: ScriptCall,
  signal: AbortSignal,
  request: (input: unknown, stop: AbortSignal) => Promise<unknown>
): Promise<unknown[]> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./worker.ts', import.meta.url).href);
  const timeout = AbortSignal.timeout(15000);
  const stop = AbortSignal.any([signal, timeout]);
  let requests = 0;
  return new Promise<unknown[]>((resolve, reject) => {
    const failed = () => reject(new Error('Script failed or exceeded its limits'));
    stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    worker.onerror = failed;
    worker.onmessage = async ({ data }) => {
      if (data?.request) {
        if (++requests > 20) return failed();
        try {
          worker.postMessage(await request(data.request, stop));
        } catch (error) {
          reject(error);
        }
      } else if (Array.isArray(data?.streams)) resolve(data.streams);
      else failed();
    };
    worker.postMessage(call);
  }).finally(() => worker.terminate());
}
