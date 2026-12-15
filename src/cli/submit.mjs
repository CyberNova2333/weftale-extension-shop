/**
 * 零克隆 GitHub REST API 提单提交器：
 * 离线完成规范 JCS 与 ML-DSA-65 预检后，通过 Fork（或同仓分支）仅上传单个 submissions/<ns>/<req>.json 并发起 PR。
 * 与 pr-check.yml 的 PR_ACTOR_ID 与后量子签名门禁保持 100% 一致，全程绝不在命令参数、错误或输出中回显任何令牌。
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  RegistryError, canonicalize, parseStrictJSON, validateDocument,
  verifyProposal, verifySignature,
} from '../protocol/index.mjs';
import { fail } from '../protocol/errors.mjs';
import { nodeVerifyFallback, sha256Digest } from './crypto.mjs';
import {
  BRANCH_NAME_RE, DEFAULT_SHOP_REPO, REPO_SLUG_RE, deriveSubmissionTarget,
} from './submission-path.mjs';

const OWNER_FILE_PATH_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function encodeContentsPath(relPath) {
  return relPath.split('/').map(seg => encodeURIComponent(seg)).join('/');
}

function normalizeApiBase(rawUrl, allowNonHttps) {
  let url;
  try {
    url = new URL(rawUrl ?? 'https://api.github.com');
  } catch {
    fail('CLI_USAGE', `GitHub API 基地址无效：${String(rawUrl)}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    fail('CLI_USAGE', 'GitHub API 地址不得包含凭据、查询参数或片段');
  }
  if (allowNonHttps) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      fail('CLI_USAGE', 'GitHub API 地址协议必须为 https 或 http');
    }
  } else if (url.protocol !== 'https:') {
    fail('CLI_USAGE', '生产 GitHub API 地址必须使用 https://');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function resolveGitHubToken({ env = process.env, execFileSyncImpl = execFileSync } = {}) {
  const fromGhToken = typeof env?.GH_TOKEN === 'string' ? env.GH_TOKEN.trim() : '';
  if (fromGhToken) return fromGhToken;
  const fromGithubToken = typeof env?.GITHUB_TOKEN === 'string' ? env.GITHUB_TOKEN.trim() : '';
  if (fromGithubToken) return fromGithubToken;

  try {
    const fromGhCli = execFileSyncImpl('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const clean = typeof fromGhCli === 'string' ? fromGhCli.trim() : '';
    if (clean) return clean;
  } catch {
    // 忽略 gh 未安装或未登录错误，统一走 AUTH_REQUIRED 提示。
  }

  fail('AUTH_REQUIRED', '未检测到 GitHub 认证凭据，请先执行 gh auth login 或设置 GH_TOKEN 环境变量');
}

function safeApiMessage(payload, status) {
  const raw = typeof payload?.message === 'string' ? payload.message : `HTTP ${status}`;
  return raw.replace(/[\r\n]+/g, ' ').slice(0, 140);
}

async function ghRequest(fetchImpl, baseUrl, token, method, path, body, { allowStatus = [] } = {}) {
  const url = `${baseUrl}${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'weftale-shop-cli',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers,
      redirect: 'error',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    fail('NETWORK_ERROR', `请求 GitHub API 失败 (${method} ${path})：${err instanceof Error ? err.message : String(err)}`);
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text.slice(0, 140) };
    }
  }

  if (!res.ok && !allowStatus.includes(res.status)) {
    fail('GITHUB_API_ERROR', `GitHub API ${method} ${path} 失败 (${res.status})：${safeApiMessage(data, res.status)}`);
  }
  return { status: res.status, data };
}

function buildPrBody({ action, target, submissionSha256, publisherKeyId, doc }) {
  const lines = [
    '<!-- Submitted via weftale-shop submit (zero-clone API PR) -->',
    `## Weftale Extension Submission (${action})`,
    '',
    `- **Action**: \`${action}\``,
    `- **Extension ID**: \`${target.id}\``,
  ];
  if (action === 'publish') {
    const signed = doc.proposal.signed;
    lines.push(
      `- **Version**: \`${signed.version}\``,
      `- **Kind / Category**: \`${signed.kind}\` / \`${signed.category}\``,
      `- **License**: \`${signed.license}\``,
      `- **Source Repository**: ${signed.source.repository}`,
      `- **Source Commit**: \`${signed.source.commit}\``,
      `- **Archive SHA-256**: \`${signed.artifact.sha256}\` (${signed.artifact.bytes} bytes)`,
    );
  } else {
    const signed = doc.request.signed;
    lines.push(
      `- **Versions**: ${signed.versions.map(v => `\`${v}\``).join(', ')}`,
      `- **Reason**: \`${signed.reason}\``,
    );
  }
  lines.push(
    `- **Submission Path**: \`${target.targetPath}\``,
    `- **Submission SHA-256**: \`${submissionSha256}\``,
    `- **Publisher Key ID**: \`${publisherKeyId}\``,
  );
  return lines.join('\n');
}

export async function submitSubmission({
  submissionBytes,
  repo = DEFAULT_SHOP_REPO,
  base = 'main',
  requestId,
  branch,
  title,
  direct = false,
  dryRun = false,
  token,
  apiBaseUrl = 'https://api.github.com',
  fetchImpl = globalThis.fetch,
  sleepImpl = defaultSleep,
  execFileSyncImpl = execFileSync,
  env = process.env,
} = {}) {
  if (typeof repo !== 'string' || !REPO_SLUG_RE.test(repo)) {
    fail('CLI_USAGE', `仓库格式无效，应为 owner/repo：${String(repo)}`);
  }
  if (typeof base !== 'string' || !BRANCH_NAME_RE.test(base)) {
    fail('CLI_USAGE', `基线分支名称无效：${String(base)}`);
  }
  if (branch !== undefined && (typeof branch !== 'string' || !BRANCH_NAME_RE.test(branch))) {
    fail('CLI_USAGE', `目标分支名称无效：${String(branch)}`);
  }

  const isCustomFetch = fetchImpl !== globalThis.fetch;
  const cleanApiBase = normalizeApiBase(apiBaseUrl, isCustomFetch);

  let rawBytes;
  if (submissionBytes instanceof Uint8Array) {
    rawBytes = new Uint8Array(submissionBytes);
  } else if (submissionBytes instanceof ArrayBuffer) {
    rawBytes = new Uint8Array(submissionBytes);
  } else if (typeof submissionBytes === 'string') {
    rawBytes = new Uint8Array(Buffer.from(submissionBytes, 'utf8'));
  } else {
    fail('INVALID_SUBMISSION', 'submitSubmission 需要提单字节或文本输入');
  }

  const parsed = parseStrictJSON(rawBytes, { canonical: false });
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !Object.hasOwn(parsed, 'action') && parsed.signed?.type === 'manifest') {
    fail('INVALID_SUBMISSION', '输入为裸 proposal 对象，请传入 weftale-shop propose --out 生成的完整 submission JSON');
  }
  validateDocument(parsed, { kind: 'submission' });

  let publisherKeyId;
  if (parsed.action === 'publish') {
    await verifyProposal(parsed.proposal, { fallback: nodeVerifyFallback });
    publisherKeyId = parsed.proposal.signed.publisher.key.keyId;
  } else {
    const sig = parsed.request.signatures[0];
    if (!sig || sig.alg !== 'ml-dsa-65' || sig.role !== 'publisher') {
      fail('SIGNATURE_INVALID', '撤架请求签名必须使用 ml-dsa-65 publisher 角色');
    }
    publisherKeyId = sig.keyId;
  }

  const canonicalText = canonicalize(parsed);
  const canonicalBytes = new Uint8Array(Buffer.from(canonicalText, 'utf8'));
  const submissionSha256 = sha256Digest(canonicalBytes);
  const hashHex = submissionSha256.slice(7);

  const target = deriveSubmissionTarget(parsed, { requestId, hashHex });
  const defaultBranch = `submit/${target.requestId.slice(0, 60)}-${hashHex.slice(0, 8)}`;
  let branchName = branch ?? defaultBranch;
  if (!BRANCH_NAME_RE.test(branchName)) {
    fail('CLI_USAGE', `推导分支名无效：${branchName}`);
  }

  const prTitle = (typeof title === 'string' && title.trim())
    ? title.trim()
    : target.action === 'publish'
      ? `publish(${target.namespace}): ${target.id}@${target.version}`
      : `yank(${target.namespace}): ${target.id} [${target.versions.join(', ')}]`;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      repo,
      base,
      targetPath: target.targetPath,
      branch: branchName,
      title: prTitle,
      action: target.action,
      id: target.id,
      ...(target.version !== undefined ? { version: target.version } : { versions: target.versions }),
      submissionSha256,
      publisherKeyId,
      bytes: canonicalBytes.byteLength,
    };
  }

  const authToken = token ?? resolveGitHubToken({ env, execFileSyncImpl });
  const [upstreamOwner, upstreamRepo] = repo.split('/');

  // 1. 核对当前认证账户
  const { data: user } = await ghRequest(fetchImpl, cleanApiBase, authToken, 'GET', '/user');
  const login = user?.login;
  const actorId = user?.id;
  if (typeof login !== 'string' || !login || !Number.isSafeInteger(actorId) || actorId <= 0) {
    fail('GITHUB_API_ERROR', 'GitHub /user 返回的用户标识无效');
  }

  // 2. 确认上游仓库存在
  await ghRequest(
    fetchImpl, cleanApiBase, authToken, 'GET',
    `/repos/${encodeURIComponent(upstreamOwner)}/${encodeURIComponent(upstreamRepo)}`,
  );

  // 3. 禁止覆盖或重复提交同一提单路径
  const checkExisting = await ghRequest(
    fetchImpl, cleanApiBase, authToken, 'GET',
    `/repos/${encodeURIComponent(upstreamOwner)}/${encodeURIComponent(upstreamRepo)}/contents/${encodeContentsPath(target.targetPath)}?ref=${encodeURIComponent(base)}`,
    undefined,
    { allowStatus: [404] },
  );
  if (checkExisting.status === 200) {
    fail('SUBMISSION_EXISTS', `目标提单文件已存在且禁止覆盖：${target.targetPath}`);
  }

  // 4. 只读查询命名空间所有权登记（用于诊断提示；若为 yank 且已有已登记公钥则提前验证）
  const ownerCheck = { registered: false, actorMatched: false, keyMatched: false };
  if (OWNER_FILE_PATH_RE.test(target.namespace)) {
    const ownerRes = await ghRequest(
      fetchImpl, cleanApiBase, authToken, 'GET',
      `/repos/${encodeURIComponent(upstreamOwner)}/${encodeURIComponent(upstreamRepo)}/contents/policy/owners/${encodeURIComponent(target.namespace)}.json?ref=${encodeURIComponent(base)}`,
      undefined,
      { allowStatus: [404] },
    );
    if (ownerRes.status === 200 && typeof ownerRes.data?.content === 'string') {
      try {
        const ownerRaw = Buffer.from(ownerRes.data.content.replace(/\s+/g, ''), 'base64').toString('utf8');
        const ownerDoc = JSON.parse(ownerRaw);
        if (ownerDoc && ownerDoc.namespace === target.namespace && Array.isArray(ownerDoc.owners)) {
          ownerCheck.registered = true;
          const matchedOwner = ownerDoc.owners.find(o => o?.githubId === actorId);
          ownerCheck.actorMatched = Boolean(matchedOwner);
          const actorKey = matchedOwner?.keys?.find(k => k?.keyId === publisherKeyId);
          ownerCheck.keyMatched = Boolean(actorKey);

          let yankVerifyKey = actorKey;
          if (!yankVerifyKey && target.action === 'yank') {
            for (const o of ownerDoc.owners) {
              const found = o?.keys?.find(k => k?.keyId === publisherKeyId);
              if (found) {
                yankVerifyKey = found;
                break;
              }
            }
          }
          if (target.action === 'yank' && yankVerifyKey) {
            await verifySignature(
              parsed.request.signed,
              parsed.request.signatures[0],
              yankVerifyKey,
              { fallback: nodeVerifyFallback },
            );
          }
        }
      } catch (err) {
        if (err instanceof RegistryError) throw err;
      }
    }
  }

  // 5. 确定头分支仓库（同仓直建或个人 Fork）
  let headOwner = upstreamOwner;
  let headRepo = upstreamRepo;
  let usedFork = false;

  if (!direct && login.toLowerCase() !== upstreamOwner.toLowerCase()) {
    usedFork = true;
    headOwner = login;
    const forkCheck = await ghRequest(
      fetchImpl, cleanApiBase, authToken, 'GET',
      `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(upstreamRepo)}`,
      undefined,
      { allowStatus: [404] },
    );
    if (forkCheck.status === 200) {
      if (!forkCheck.data?.fork || forkCheck.data?.parent?.full_name?.toLowerCase() !== repo.toLowerCase()) {
        fail('GITHUB_FORK_CONFLICT', `账户 ${headOwner} 下已存在非目标 Fork 同名仓库 ${upstreamRepo}`);
      }
      headRepo = forkCheck.data.name || upstreamRepo;
    } else {
      const forkCreate = await ghRequest(
        fetchImpl, cleanApiBase, authToken, 'POST',
        `/repos/${encodeURIComponent(upstreamOwner)}/${encodeURIComponent(upstreamRepo)}/forks`,
        { default_branch_only: true },
      );
      headRepo = forkCreate.data?.name || upstreamRepo;

      let ready = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        const probeRef = await ghRequest(
          fetchImpl, cleanApiBase, authToken, 'GET',
          `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(headRepo)}/git/ref/heads/${encodeURIComponent(base)}`,
          undefined,
          { allowStatus: [404, 409] },
        );
        if (probeRef.status === 200) {
          ready = true;
          break;
        }
        await sleepImpl(1500);
      }
      if (!ready) {
        fail('GITHUB_FORK_TIMEOUT', `Fork ${headOwner}/${headRepo} 初始化超时，请稍后重试`);
      }
    }

    await ghRequest(
      fetchImpl, cleanApiBase, authToken, 'POST',
      `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(headRepo)}/merge-upstream`,
      { branch: base },
      { allowStatus: [404, 409, 422] },
    );
  }

  // 6. 获取目标基线分支最新 commit SHA
  const refRes = await ghRequest(
    fetchImpl, cleanApiBase, authToken, 'GET',
    `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(headRepo)}/git/ref/heads/${encodeURIComponent(base)}`,
  );
  const baseSha = refRes.data?.object?.sha;
  if (typeof baseSha !== 'string' || !/^[0-9a-f]{40}$/i.test(baseSha)) {
    fail('GITHUB_API_ERROR', `基线分支 ${base} 返回的提交 SHA 无效`);
  }

  // 7. 创建提交分支（仅在未显式指定 --branch 且遇到重名 422 时追加随机后缀重试一次）
  const createRefRes = await ghRequest(
    fetchImpl, cleanApiBase, authToken, 'POST',
    `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(headRepo)}/git/refs`,
    { ref: `refs/heads/${branchName}`, sha: baseSha },
    { allowStatus: branch === undefined ? [422] : [] },
  );
  if (createRefRes.status === 422 && branch === undefined) {
    branchName = `${defaultBranch.slice(0, 118)}-${randomBytes(3).toString('hex')}`;
    await ghRequest(
      fetchImpl, cleanApiBase, authToken, 'POST',
      `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(headRepo)}/git/refs`,
      { ref: `refs/heads/${branchName}`, sha: baseSha },
    );
  }

  // 8. 通过 Contents API 仅上传该单个规范 JCS 提单文件
  const commitMessage = target.action === 'publish'
    ? `submissions(${target.namespace}): publish ${target.id}@${target.version}`
    : `submissions(${target.namespace}): yank ${target.id} (${target.versions.join(', ')})`;

  await ghRequest(
    fetchImpl, cleanApiBase, authToken, 'PUT',
    `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(headRepo)}/contents/${encodeContentsPath(target.targetPath)}`,
    {
      message: commitMessage,
      content: Buffer.from(canonicalBytes).toString('base64'),
      branch: branchName,
    },
  );

  // 9. 向上游发起 Pull Request
  const prHead = usedFork ? `${headOwner}:${branchName}` : branchName;
  const prBody = buildPrBody({
    action: target.action,
    target,
    submissionSha256,
    publisherKeyId,
    doc: parsed,
  });
  const { data: pr } = await ghRequest(
    fetchImpl, cleanApiBase, authToken, 'POST',
    `/repos/${encodeURIComponent(upstreamOwner)}/${encodeURIComponent(upstreamRepo)}/pulls`,
    {
      title: prTitle,
      head: prHead,
      base,
      body: prBody,
      maintainer_can_modify: true,
    },
  );

  return {
    ok: true,
    prUrl: pr?.html_url,
    prNumber: pr?.number,
    repo,
    base,
    headRepo: `${headOwner}/${headRepo}`,
    usedFork,
    branch: branchName,
    targetPath: target.targetPath,
    action: target.action,
    id: target.id,
    ...(target.version !== undefined ? { version: target.version } : { versions: target.versions }),
    submissionSha256,
    publisherKeyId,
    actorId,
    actorLogin: login,
    ownerCheck,
  };
}
