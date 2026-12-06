import {
  RegistryError,
  parseStrictJSON,
  validateDocument,
  verifyReference,
} from '../../../src/protocol/index.mjs';
import { filterAndRankCards } from '../lib/search-core.mjs';

interface SearchRequestMessage {
  type: 'search';
  requestId: number;
  directoryRef: { sha256: string; bytes: number };
  query: string;
  filters: {
    categories?: string[];
    kinds?: string[];
    environments?: string[];
    tags?: string[];
    includeUnlisted?: boolean;
  };
}

const pageCache = new Map<string, any[]>();
const directoryCache = new Map<string, { pages: { page: { sha256: string; bytes: number } }[] }>();
let activeRequestId = 0;

async function fetchVerifiedJson(ref: { sha256: string; bytes: number }, kind: string): Promise<any> {
  const hex = ref.sha256.slice(7);
  const url = `/v1/objects/sha256/${hex}.json`;
  const res = await fetch(url, {
    mode: 'cors',
    credentials: 'omit',
    cache: 'force-cache',
    redirect: 'error',
  });
  if (!res.ok) {
    throw new RegistryError('NETWORK_ERROR', `HTTP ${res.status} fetching ${kind}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  await verifyReference(bytes, ref);
  const doc = parseStrictJSON(bytes, { canonical: true, maxBytes: Math.max(ref.bytes, 1024) });
  validateDocument(doc, { kind });
  return doc;
}

self.addEventListener('message', async (event: MessageEvent<SearchRequestMessage>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'search') return;

  const reqId = msg.requestId;
  activeRequestId = reqId;

  try {
    let dirDoc = directoryCache.get(msg.directoryRef.sha256);
    if (!dirDoc) {
      dirDoc = await fetchVerifiedJson(msg.directoryRef, 'catalog-directory');
      directoryCache.set(msg.directoryRef.sha256, dirDoc);
    }

    if (activeRequestId !== reqId) return;

    const totalShards = dirDoc.pages.length;
    if (totalShards === 0) {
      self.postMessage({
        type: 'progress',
        requestId: reqId,
        scannedShards: 0,
        totalShards: 0,
        items: [],
        complete: true,
      });
      return;
    }

    const collected: any[] = [];
    for (let i = 0; i < totalShards; i++) {
      if (activeRequestId !== reqId) return;
      const pageRef = dirDoc.pages[i].page;
      let items = pageCache.get(pageRef.sha256);
      if (!items) {
        const pageDoc = await fetchVerifiedJson(pageRef, 'catalog-page');
        items = pageDoc.items;
        pageCache.set(pageRef.sha256, items);
      }
      collected.push(...items);

      if (activeRequestId !== reqId) return;
      const ranked = filterAndRankCards(collected, {
        query: msg.query,
        filters: msg.filters,
      });
      self.postMessage({
        type: 'progress',
        requestId: reqId,
        scannedShards: i + 1,
        totalShards,
        items: ranked,
        complete: i + 1 === totalShards,
      });
    }
  } catch (err) {
    if (activeRequestId !== reqId) return;
    const code = err instanceof RegistryError ? err.code : 'SEARCH_FAILED';
    self.postMessage({
      type: 'error',
      requestId: reqId,
      code,
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
