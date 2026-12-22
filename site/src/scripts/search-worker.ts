import {
  RegistryError,
  parseStrictJSON,
  validateDocument,
  verifyReference,
} from '../../../src/protocol/index.mjs';
import {
  mergeScoredLists,
  prepareCardIndex,
  prepareSearchPlan,
  scoreIndexedCards,
} from '../lib/search-core.mjs';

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

const pageCache = new Map<string, ReturnType<typeof prepareCardIndex>[]>();
const directoryCache = new Map<string, { pages: { page: { sha256: string; bytes: number } }[] }>();
let activeRequestId = 0;
const PROGRESS_EMIT_INTERVAL_MS = 80;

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

    const plan = prepareSearchPlan({ query: msg.query, filters: msg.filters });
    let accumulated: { card: any; score: number }[] = [];
    let lastEmitAt = performance.now();

    for (let i = 0; i < totalShards; i++) {
      if (activeRequestId !== reqId) return;
      const pageRef = dirDoc.pages[i].page;
      let indexed = pageCache.get(pageRef.sha256);
      if (!indexed) {
        const pageDoc = await fetchVerifiedJson(pageRef, 'catalog-page');
        indexed = pageDoc.items.map(prepareCardIndex);
        pageCache.set(pageRef.sha256, indexed);
      }
      if (activeRequestId !== reqId) return;

      const shardScored = scoreIndexedCards(indexed, plan);
      accumulated = mergeScoredLists(accumulated, shardScored);

      const isFinal = i + 1 === totalShards;
      const now = performance.now();
      if (isFinal || now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
        lastEmitAt = now;
        self.postMessage({
          type: 'progress',
          requestId: reqId,
          scannedShards: i + 1,
          totalShards,
          items: accumulated.map(item => item.card),
          complete: isFinal,
        });
      }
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
