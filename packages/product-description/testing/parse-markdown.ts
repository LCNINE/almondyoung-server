import { join } from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import type { DescriptionNode } from '../description-layout';

const MODULES = join(__dirname, '../../../apps/admin-web/node_modules');
const WORKER = `
const { workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
const load = (name) => import(pathToFileURL(workerData.modules + '/' + name + '/index.js').href);
Promise.all(['unified', 'remark-parse', 'remark-gfm', 'remark-directive'].map(load)).then(
  ([{ unified }, parse, gfm, directive]) => {
    const processor = unified().use(parse.default).use(gfm.default).use(directive.default);
    workerData.port.on('message', (markdown) => {
      workerData.port.postMessage(JSON.stringify(processor.parse(markdown)));
      Atomics.add(workerData.signal, 0, 1);
      Atomics.notify(workerData.signal, 0);
    });
  },
);
`;
const TIMEOUT_MS = 20_000;

const signal = new Int32Array(new SharedArrayBuffer(4));
const { port1, port2 } = new MessageChannel();
const worker = new Worker(WORKER, {
  eval: true,
  workerData: { modules: MODULES, port: port2, signal },
  transferList: [port2],
});

worker.unref();

export function parseMarkdown(markdown: string): DescriptionNode {
  const before = Atomics.load(signal, 0);

  port1.postMessage(markdown);
  Atomics.wait(signal, 0, before, TIMEOUT_MS);

  const received = receiveMessageOnPort(port1);

  if (!received) {
    throw new Error('markdown parser did not answer');
  }

  return JSON.parse(received.message);
}
