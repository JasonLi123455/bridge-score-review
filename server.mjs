import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import archive from './dist/archive.js';

const run = promisify(execFile);
const root = fileURLToPath(new URL('./', import.meta.url));
const webRoot = await realpath(join(root, 'dist'));
const templatePath = resolve(process.env.BRIDGE_TEMPLATE || join(root, '计分表_empty.xls'));
const draftRoot = resolve(process.env.BRIDGE_DRAFT_DIR || join(root, 'drafts'));
const exportTemp = await realpath(tmpdir());
const host = process.env.BRIDGE_HOST || process.env.HOST || '127.0.0.1';
const port = Number(process.env.BRIDGE_PORT || process.env.PORT || 8787);
const sharedDrafts = process.env.BRIDGE_SHARED_DRAFTS !== '0';
const pendingDraftWrites = new Set();
const lanUrls = () => ['0.0.0.0', '::'].includes(host)
  ? Object.values(networkInterfaces()).flat().filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => 'http://' + address.address + ':' + server.address().port + '/')
  : [];
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.gz': 'application/gzip',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};
let exporting = false;

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

async function receiveJson(request, maxBytes) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new HttpError(415, '请求须使用 JSON。');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) {
      request.resume();
      throw new HttpError(413, '请求内容过大。');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON 格式无效。');
  }
}

function validateExport(data) {
  const { roster, scores, mode = 'mean', trimThreshold = 3, format = 'imp', title } = data ?? {};
  if (!Array.isArray(scores) || scores.length < 1 || scores.length > 8 ||
      !Array.isArray(roster) || roster.length !== scores.length ||
      !['mean', 'trim'].includes(mode) || !['imp', 'mp'].includes(format) ||
      !Number.isSafeInteger(trimThreshold) || trimThreshold < 3 ||
      (title != null && (typeof title !== 'string' || title.length > 100))) {
    throw new HttpError(400, '原版模板导出需要 1–8 桌、对应的名单和有效的计分方式。');
  }
  const boards = scores[0]?.length;
  if (!Number.isInteger(boards) || boards < 1 || boards > 24) {
    throw new HttpError(400, '原版模板支持 1–24 副。');
  }
  const normalizedScores = scores.map((table, tableIndex) => {
    const names = roster[tableIndex];
    if (!Array.isArray(table) || table.length !== boards ||
        !Array.isArray(names) || names.length !== 4 ||
        names.some((name) => name != null && (typeof name !== 'string' || name.length > 80))) {
      throw new HttpError(400, `第 ${tableIndex + 1} 桌的成绩或名单长度有误。`);
    }
    return table.map((entry, boardIndex) => {
      if (entry === null) return null;
      const failure = () => new HttpError(400, `第 ${tableIndex + 1} 桌第 ${boardIndex + 1} 副格式无效。`);
      if (!Array.isArray(entry) || entry.length !== 6) throw failure();
      if (entry[1] === 'AP') return [null, 'AP', null, null, null, null];
      const [declarer, rawLevel, strain, doubling, lead, delta] = entry;
      const level = Number(rawLevel);
      if (!['N', 'S', 'E', 'W'].includes(declarer) || !['number', 'string'].includes(typeof rawLevel) ||
          !Number.isInteger(level) || level < 1 || level > 7 ||
          !['C', 'D', 'H', 'S', 'NT'].includes(strain) ||
          ![null, '', 'x', 'xx'].includes(doubling) ||
          (lead != null && (typeof lead !== 'string' || lead.length > 24)) ||
          !Number.isInteger(delta) || level + 6 + delta < 0 || level + 6 + delta > 13) {
        throw failure();
      }
      return [declarer, level, strain, doubling, lead ?? null, delta];
    });
  });
  return { roster, scores: normalizedScores, mode, format, trimThreshold, title: title ?? '' };
}

async function nativeAvailable() {
  if (process.platform !== 'win32') return false;
  try {
    await Promise.all([
      access(templatePath),
      run('reg.exe', ['query', 'HKEY_CLASSES_ROOT\\KET.Application\\CLSID'], {
        timeout: 3000,
        windowsHide: true,
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}

async function exportNative(request, response, workbookOnly) {
  const data = validateExport(await receiveJson(request, 192 * 1024));
  if (!workbookOnly && (data.format === 'mp' || data.mode === 'trim')) {
    throw new HttpError(400, '请在新版网页中使用「下载三份文件（ZIP）」生成 MP 或自适应成绩。');
  }
  if (!await nativeAvailable()) {
    throw new HttpError(503, '原版模板导出需在安装 WPS 表格的 Windows 电脑运行，并配置计分表_empty.xls。');
  }
  if (exporting) throw new HttpError(409, '另一份原版计分表正在导出，请稍后重试。');
  exporting = true;
  let scratch;
  try {
    scratch = await mkdtemp(join(exportTemp, 'bridge-score-'));
    const input = join(scratch, 'input.json');
    const output = join(scratch, 'output');
    await writeFile(input, JSON.stringify(data), 'utf8');
    try {
      await run(process.env.BRIDGE_POWERSHELL || 'powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'native_export.ps1'),
        '-InputJson', input, '-Template', templatePath, '-OutputDir', output,
        ...(workbookOnly ? ['-WorkbookOnly'] : []),
      ], { timeout: 90_000, windowsHide: true, maxBuffer: 64 * 1024 });
    } catch (error) {
      console.error('Native workbook export failed:', error.code || error.signal || 'unknown');
      throw new HttpError(503, 'WPS 未能导出原版计分文件。请检查主机的 WPS 和模板，再重试。');
    }
    const workbook = await readFile(join(output, 'scores.xls'));
    const files = workbookOnly ? [] : await Promise.all(['datum.pdf', 'board-comparison.pdf']
      .map(async (name) => [name, await readFile(join(output, name))]));
    const content = workbookOnly ? workbook : Buffer.concat(archive.zipParts([['scores.xls', workbook], ...files]));
    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Disposition': workbookOnly ? 'attachment; filename="scores.xls"' : 'attachment; filename="bridge-score-reports.zip"',
      'Content-Length': content.length,
      'Content-Type': workbookOnly ? 'application/vnd.ms-excel' : 'application/zip',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(content);
  } finally {
    exporting = false;
    if (scratch && dirname(scratch) === exportTemp && basename(scratch).startsWith('bridge-score-')) {
      await rm(scratch, { recursive: true, force: true }).catch(() => {
        console.error('Could not clean up the native export working directory.');
      });
    }
  }
}

async function readDraft(filename) {
  try {
    return JSON.parse(await readFile(filename, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function handleDraft(request, response, id) {
  if (!sharedDrafts) throw new HttpError(404, '此主机未打开共享草稿。');
  const filename = join(draftRoot, `${id}.json`);
  if (request.method === 'GET') {
    const existing = await readDraft(filename);
    if (!existing) throw new HttpError(404, '未找到这份共享草稿。');
    return sendJson(response, 200, existing);
  }
  if (request.method !== 'PUT') throw new HttpError(405, '草稿支持 GET 和 PUT。');
  const input = await receiveJson(request, 8 * 1024 * 1024);
  if (!Number.isSafeInteger(input?.revision) || input.revision < 0 ||
      !input.draft || typeof input.draft !== 'object' || Array.isArray(input.draft)) {
    throw new HttpError(400, '保存草稿需要 revision 和 draft。');
  }
  if (pendingDraftWrites.has(id)) throw new HttpError(409, '这份草稿正在保存，请等待后重试。');
  pendingDraftWrites.add(id);
  let temporary;
  try {
    const existing = await readDraft(filename);
    const revision = existing?.revision ?? 0;
    if (input.revision !== revision) {
      throw new HttpError(409, '这份草稿已在另一台设备更新，请先重新读取。', { revision });
    }
    const next = { id, revision: revision + 1, draft: input.draft };
    await mkdir(draftRoot, { recursive: true });
    temporary = join(draftRoot, `.${id}-${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(next), { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, filename);
    temporary = undefined;
    sendJson(response, 200, next);
  } finally {
    pendingDraftWrites.delete(id);
    if (temporary) await rm(temporary, { force: true }).catch(() => {});
  }
}

async function staticFile(request, response, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, '请求方式无效。');
  const parts = pathname === '/' ? ['index.html'] : pathname.slice(1).split('/');
  if (parts.some((part) => !part || part.startsWith('.') || /[\\:\0]/u.test(part))) {
    throw new HttpError(404, '未找到文件。');
  }
  let file;
  let metadata;
  try {
    file = await realpath(join(webRoot, ...parts));
    const fromRoot = relative(webRoot, file);
    if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) {
      throw new HttpError(404, '未找到文件。');
    }
    metadata = await stat(file);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EINVAL'].includes(error.code)) {
      throw new HttpError(404, '未找到文件。');
    }
    throw error;
  }
  if (!metadata.isFile()) throw new HttpError(404, '未找到文件。');
  response.writeHead(200, {
    'Cache-Control': 'no-cache',
    'Content-Length': metadata.size,
    'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(file);
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}

const server = createServer(async (request, response) => {
  try {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://bridge-score.local').pathname);
    } catch {
      throw new HttpError(400, '网址格式无效。');
    }
    if (pathname === '/api/health' && request.method === 'GET') {
      return sendJson(response, 200, { app: 'bridge-club-scoring', ok: true, nativeExport: await nativeAvailable(),
        advancedExport: true, sharedDrafts, lanUrls: lanUrls() });
    }
    if (['/api/export', '/api/export-workbook'].includes(pathname) && request.method === 'POST') {
      return await exportNative(request, response, pathname === '/api/export-workbook');
    }
    const draft = pathname.match(/^\/api\/drafts\/([a-f0-9]{32})$/);
    if (draft) return await handleDraft(request, response, draft[1]);
    if (pathname.startsWith('/api/')) throw new HttpError(404, '未找到这个接口。');
    await staticFile(request, response, pathname);
  } catch (error) {
    if (response.headersSent) return response.destroy();
    if (!(error instanceof HttpError)) console.error('Bridge score server error:', error.code || error.name);
    sendJson(response, error.status ?? 500, {
      error: error instanceof HttpError ? error.message : '桥协计分服务器暂时无法处理此请求。',
      ...error.extra,
    });
  }
});

if (process.env.BRIDGE_LAUNCHER_PIPE === '1') {
  const control = createInterface({ input: process.stdin, terminal: false });
  control.on('line', (line) => {
    if (line === 'stop') control.close();
  });
  control.on('close', () => {
    process.stdin.pause();
    server.close();
  });
}

server.listen(port, host, () => {
  const address = server.address();
  const local = 'http://127.0.0.1:' + address.port + '/';
  console.log('电脑打开  ' + local);
  for (const url of lanUrls()) console.log('同一网络的手机打开  ' + url);
  console.log('保持窗口打开可继续使用。按 Ctrl+C 退出。');
  if (process.platform === 'win32' && process.env.BRIDGE_OPEN_BROWSER === '1') {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', local], {windowsHide: true}, () => {});
  }
  console.log(`Bridge scoring app is listening on http://${host}:${address.port}`);
});
