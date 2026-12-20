import { getQuickJS } from 'quickjs-emscripten';

// Only JSON crosses the VM boundary. In particular no host Promise, Error or
// Response object is visible to the bundle. Pump queued jobs between IO turns.
const bootstrap = `
globalThis.module = { exports: {} };
globalThis.exports = module.exports;
globalThis.console = {log(){},warn(){},error(){},debug(){},info(){}};
const queue = [];
let outcome;
globalThis.fetch = (url, init = {}) => new Promise((resolve,reject) => {
  queue.push({url, init, resolve, reject});
});
globalThis.http = {request: async (url,init) => {
  const r = await fetch(url,init);
  return {status:r.status,headers:r.fields,text:await r.text()};
}};
function reply(r) {
  const task = queue.shift();
  if (!r) return task.reject(new Error('Request failed'));
  task.resolve({status:r.status,ok:r.status>=200 && r.status<300,url:r.url,
    fields:r.headers,headers:{get:k=>r.headers[String(k).toLowerCase()] ?? null},
    text:async()=>r.text,json:async()=>JSON.parse(r.text)});
}
function poll() {
  if (outcome) return JSON.stringify(outcome);
  if (!queue.length) throw Error('Unsettled promise');
  const {url,init} = queue[0];
  return JSON.stringify({request:{url,method:init.method,headers:init.headers}});
}
`;
const port = self as unknown as Worker;
port.onmessage = async ({ data }) => {
  try {
    const vm = (await getQuickJS()).newContext();
    try {
      const runtime = vm.runtime;
      runtime.setMemoryLimit(64 * 1024 * 1024);
      runtime.setMaxStackSize(512 * 1024);
      let remaining = 5000;
      let start = performance.now();
      runtime.setInterruptHandler(() => performance.now() - start >= remaining);
      function evaluate(source: string) {
        const result = vm.evalCode(source);
        if (result.error) {
          result.error.dispose();
          throw Error();
        }
        try {
          return vm.typeof(result.value) === 'string' ? vm.getString(result.value) : '';
        } finally {
          result.value.dispose();
        }
      }
      evaluate(bootstrap);
      evaluate(
        'globalThis.SCRAPER_SETTINGS=JSON.parse(' +
          JSON.stringify(JSON.stringify(data.settings)) +
          ');'
      );
      evaluate('(function(module,exports){\n' + data.code + '\n})(module,exports)');
      evaluate(`const run = module.exports.getStreams || globalThis.getStreams;
        if(typeof run !== 'function') throw Error();
        ${
          data.test
            ? 'outcome={streams:[]}'
            : `Promise.resolve(run(...JSON.parse(${JSON.stringify(JSON.stringify(data.args))}))).then(
          streams => {outcome={streams}}, () => {outcome={failed:true}})`
        }`);
      for (;;) {
        const jobs = runtime.executePendingJobs(1000);
        if (jobs.error) {
          jobs.error.dispose();
          throw Error();
        }
        if (performance.now() - start >= remaining) throw Error();
        if (jobs.value === 1000) continue;
        const message = evaluate('poll()');
        if (message.length > 512 * 1024) throw Error();
        const parsed = JSON.parse(message);
        if (!parsed.request) {
          port.postMessage(parsed);
          break;
        }
        remaining -= performance.now() - start;
        const response = await new Promise(resolve => {
          port.onmessage = event => resolve(event.data);
          port.postMessage(parsed);
        });
        start = performance.now();
        evaluate('reply(JSON.parse(' + JSON.stringify(JSON.stringify(response)) + '))');
      }
    } finally {
      vm.dispose();
    }
  } catch {
    port.postMessage({ failed: true });
  }
};
