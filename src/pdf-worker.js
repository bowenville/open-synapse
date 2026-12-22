// Runs in a worker thread: a hostile PDF can only hang or exhaust this worker, never the server.
// Text extraction only, with pdf.js's eval path switched off.
import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy, extractText } from 'unpdf';

try {
  const doc = await getDocumentProxy(new Uint8Array(workerData), { isEvalSupported: false, disableFontFace: true });
  if (doc.numPages > 300) throw new Error('more than 300 pages');
  const { text } = await extractText(doc, { mergePages: true });
  parentPort.postMessage({ text });
} catch (e) { parentPort.postMessage({ error: e.message }); }
