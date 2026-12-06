/**
 * 纯前端与 Worker 共享目录查询、NFKC 标准化与中英文分词排序逻辑。
 */

export function normalizeSearchText(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase();
}

function isCjkChar(code) {
  return (code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff);
}

/**
 * 提取拉丁词片段、CJK 双字切片以及单字子串检索词。
 * @param {string} text
 * @returns {{ bigramsAndLatin: string[], singleCjk: string[], allTokens: string[] }}
 */
export function tokenizeText(text) {
  const norm = normalizeSearchText(text);
  const bigramsAndLatin = [];
  const singleCjk = [];
  const seen = new Set();

  const latinMatches = norm.match(/[a-z0-9._-]+/g) ?? [];
  for (const tok of latinMatches) {
    if (!seen.has(tok)) {
      seen.add(tok);
      bigramsAndLatin.push(tok);
    }
  }

  let run = '';
  const flushRun = () => {
    if (!run) return;
    if (run.length === 1) {
      if (!seen.has(run)) {
        seen.add(run);
        singleCjk.push(run);
      }
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        const bg = run.slice(i, i + 2);
        if (!seen.has(bg)) {
          seen.add(bg);
          bigramsAndLatin.push(bg);
        }
      }
    }
    run = '';
  };

  for (const ch of norm) {
    if (isCjkChar(ch.codePointAt(0) ?? 0)) {
      run += ch;
    } else {
      flushRun();
    }
  }
  flushRun();

  return {
    bigramsAndLatin,
    singleCjk,
    allTokens: [...bigramsAndLatin, ...singleCjk],
  };
}

/**
 * 判定单个 CatalogCard 是否命中筛选条件：
 * 分类、类型、环境组内并集、组间交集；标签要求全命中；全撤架项默认隐藏，精确 ID 查询可直达。
 */
export function matchesFilters(card, filters = {}, normalizedQuery = '') {
  const categories = Array.isArray(filters.categories) ? filters.categories.filter(Boolean) : [];
  const kinds = Array.isArray(filters.kinds) ? filters.kinds.filter(Boolean) : [];
  const environments = Array.isArray(filters.environments) ? filters.environments.filter(Boolean) : [];
  const tags = Array.isArray(filters.tags) ? filters.tags.filter(Boolean) : [];
  const includeUnlisted = Boolean(filters.includeUnlisted);

  const exactIdMatch = Boolean(normalizedQuery) && normalizeSearchText(card.id) === normalizedQuery;
  if (!card.listed && !includeUnlisted && !exactIdMatch) {
    return false;
  }
  if (categories.length > 0 && !categories.includes(card.category)) {
    return false;
  }
  if (kinds.length > 0 && !kinds.includes(card.kind)) {
    return false;
  }
  if (environments.length > 0) {
    const envs = Array.isArray(card.environments) ? card.environments : [];
    if (!environments.some(env => envs.includes(env))) {
      return false;
    }
  }
  if (tags.length > 0) {
    const cardTags = new Set((card.tags ?? []).map(normalizeSearchText));
    for (const tag of tags) {
      if (!cardTags.has(normalizeSearchText(tag))) return false;
    }
  }
  return true;
}

/**
 * 计算检索相关度得分：完整 ID > 名称/ID 前缀 > 标签精确命中 > 分片双字与拉丁词相似度。
 * 返回 0 表示不匹配。
 */
export function scoreCard(card, query = '') {
  const q = normalizeSearchText(query).trim();
  if (!q) return 1;

  const idNorm = normalizeSearchText(card.id);
  const nameNorm = normalizeSearchText(card.name);
  const summaryNorm = normalizeSearchText(card.summary);
  const tagsNorm = (card.tags ?? []).map(normalizeSearchText);

  if (idNorm === q) return 10000;

  let score = 0;
  if (idNorm.startsWith(q)) score += 6000;
  else if (idNorm.includes(q)) score += 2200;

  if (nameNorm === q) score += 5500;
  else if (nameNorm.startsWith(q)) score += 5000;
  else if (nameNorm.includes(q)) score += 1800;

  if (tagsNorm.includes(q)) score += 3000;
  else if (tagsNorm.some(t => t.includes(q))) score += 1200;

  if (summaryNorm.includes(q)) score += 700;

  const { allTokens } = tokenizeText(q);
  if (allTokens.length > 0) {
    const idTokens = new Set(tokenizeText(idNorm).allTokens);
    const nameTokens = new Set(tokenizeText(nameNorm).allTokens);
    const tagTokens = new Set(tagsNorm.flatMap(t => tokenizeText(t).allTokens));
    const sumTokens = new Set(tokenizeText(summaryNorm).allTokens);

    let matchedTokenCount = 0;
    let tokenScore = 0;

    for (const tok of allTokens) {
      let matchedHere = false;
      if (idTokens.has(tok) || idNorm.includes(tok)) {
        tokenScore += 180;
        matchedHere = true;
      }
      if (nameTokens.has(tok) || nameNorm.includes(tok)) {
        tokenScore += 140;
        matchedHere = true;
      }
      if (tagTokens.has(tok) || tagsNorm.some(t => t.includes(tok))) {
        tokenScore += 110;
        matchedHere = true;
      }
      if (sumTokens.has(tok) || summaryNorm.includes(tok)) {
        tokenScore += 50;
        matchedHere = true;
      }
      if (matchedHere) matchedTokenCount++;
    }

    if (matchedTokenCount > 0) {
      const coverageBonus = matchedTokenCount === allTokens.length ? 400 : 0;
      score += tokenScore + coverageBonus + matchedTokenCount * 20;
    }
  }

  return score;
}

/**
 * 综合过滤并排序，同分按 ASCII ID 升序。
 */
export function filterAndRankCards(cards, options = {}) {
  const query = options.query ?? '';
  const normQuery = normalizeSearchText(query).trim();
  const filters = options.filters ?? {};
  const scored = [];

  for (const card of cards) {
    if (!matchesFilters(card, filters, normQuery)) continue;
    const score = scoreCard(card, normQuery);
    if (score <= 0) continue;
    scored.push({ card, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.card.id < b.card.id ? -1 : a.card.id > b.card.id ? 1 : 0;
  });

  return scored.map(item => item.card);
}
