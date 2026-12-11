import * as JSZip from 'jszip';
import { BadRequestError } from '@app/shared';
import { contentTypeOf } from '../storage/content-types';
import { optimizeTourScript } from './optimize-tour-script';

export interface SiteFile {
  path: string;
  body: Buffer;
  contentType: string;
}

export interface SiteArchiveLimits {
  maxFiles: number;
  maxTotalBytes: number;
}

interface EntryStream {
  on(event: 'data', handler: (chunk: Buffer) => void): EntryStream;
  on(event: 'error', handler: (error: Error) => void): EntryStream;
  on(event: 'end', handler: () => void): EntryStream;
  pause(): EntryStream;
  resume(): EntryStream;
}

interface InternalStreamSource {
  internalStream(type: 'nodebuffer'): EntryStream;
}

export const SITE_MAX_TOTAL_BYTES = 314572800;
export const SITE_MAX_FILES = 2000;

const HTML_TAG_URL =
  /<(?:script|link|img|iframe|source|video|audio)\b[^>]*\b(?:src|href)\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]*)/gi;
const IMPORT_MAP_BLOCK = /<script\b[^>]*type\s*=\s*["']?importmap["']?[^>]*>([\s\S]*?)<\/script>/gi;
const OUTSIDE_URL = /^(?:https?:)?\/\//;
const JS_URL_PATTERNS = [
  /\bfrom\s*["'](https?:\/\/[^"'\s]*)/g,
  /\bimport\s*\(\s*["'`](https?:\/\/[^"'`\s]*)/g,
  /\bimport\s*["'](https?:\/\/[^"'\s]*)/g,
  /\bfetch\s*\(\s*["'`](https?:\/\/[^"'`\s]*)/g,
];
const JS_BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const JS_LINE_COMMENT_START = /(?:^|[^:])\/\//;
// 모바일에서 꾹 누르면 글자가 선택돼 화면을 돌릴 수 없게 된다
const NO_SELECT_STYLE =
  '<style>html,body{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}</style>';
const HEAD_CLOSE = /<\/head>/i;
const CLOUDFLARE_SCRIPT =
  /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?\/cdn-cgi\/challenge-platform\/(?:(?!<\/script>)[\s\S])*?<\/script>/gi;
const BUNDLE_MARK = 'globalThis.__AY_OFFLINE_FILES={';
const BUNDLE_ENTRY = /"([^"\\]+)":\{"type":"([^"\\]+)","length":(\d+),"base64":"[A-Za-z0-9+/=]*"\}/g;
const BUNDLE_RESPONSE = 'return new Response(';
const BUNDLE_IMAGE_DATA = "'data:' + entry.type + ';base64,' + entry.base64";

export async function readSiteArchive(
  zip: Buffer,
  limits: SiteArchiveLimits = { maxFiles: SITE_MAX_FILES, maxTotalBytes: SITE_MAX_TOTAL_BYTES },
): Promise<SiteFile[]> {
  const loaded = await loadZip(zip);
  const entries = collectEntries(loaded, limits.maxFiles);

  if (!entries.some(({ path }) => path === 'index.html')) {
    throw new BadRequestError('압축 파일 맨 위에 index.html 이 있어야 합니다');
  }

  const files = await unpack(entries, limits.maxTotalBytes);

  rejectOutsideUrls(files);

  return slimOfflineBundle(files).map((file) => {
    if (file.path === 'index.html') return prepareIndex(file);
    if (file.path !== 'tour.js') return file;

    return { ...file, body: Buffer.from(optimizeTourScript(file.body.toString('utf8')), 'utf8') };
  });
}

// 파일로 열 때 쓰는 묶음은 자산 전체를 base64 로 품어 수십 MB 다. 같은 파일이 zip 에 낱개로도 있으면 주소만 남긴다
function slimOfflineBundle(files: SiteFile[]): SiteFile[] {
  const sizes = new Map(files.map((file) => [file.path, file.body.length]));

  return files.map((file) => {
    if (!file.path.endsWith('.js') || !file.body.subarray(0, 4096).includes(BUNDLE_MARK)) return file;

    const text = file.body.toString('utf8');

    if (!text.includes(BUNDLE_RESPONSE) || !text.includes(BUNDLE_IMAGE_DATA)) return file;

    let everyFileShipped = true;
    const slim = text.replace(BUNDLE_ENTRY, (_match, path: string, type: string, length: string) => {
      if (sizes.get(path.replace(/^\.\//, '')) !== Number(length)) everyFileShipped = false;

      return `"${path}":{"type":"${type}","length":${length},"url":"${path}"}`;
    });

    if (!everyFileShipped || slim.includes('"base64":"')) return file;

    const rewired = slim
      .replace(BUNDLE_RESPONSE, `return nativeFetch(entry.url, options); ${BUNDLE_RESPONSE}`)
      .replace(BUNDLE_IMAGE_DATA, 'entry.url');

    return { ...file, body: Buffer.from(rewired, 'utf8') };
  });
}

async function loadZip(zip: Buffer): Promise<JSZip> {
  try {
    return await JSZip.loadAsync(zip);
  } catch {
    throw new BadRequestError('zip 파일을 읽을 수 없습니다');
  }
}

function collectEntries(loaded: JSZip, maxFiles: number): Array<{ path: string; entry: JSZip.JSZipObject }> {
  const entries: Array<{ path: string; entry: JSZip.JSZipObject }> = [];

  for (const entry of Object.values(loaded.files)) {
    if (entry.dir) continue;

    const originalName = entry.unsafeOriginalName ?? entry.name;
    const path = originalName.replace(/\\/g, '/');
    const pieces = path.split('/');

    if (pieces[0] === '__MACOSX' || pieces[pieces.length - 1] === '.DS_Store') continue;

    assertSafePath(path, originalName);

    entries.push({ path, entry });

    if (entries.length > maxFiles) {
      throw new BadRequestError(`파일이 너무 많습니다 (최대 ${maxFiles}개)`);
    }
  }

  return stripCommonFolder(entries);
}

function assertSafePath(path: string, shown: string): void {
  if (path === '' || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.split('/').includes('..')) {
    throw new BadRequestError(`허용되지 않는 경로입니다: ${shown}`);
  }
}

function stripCommonFolder(entries: Array<{ path: string; entry: JSZip.JSZipObject }>) {
  if (entries.length === 0) return entries;

  const top = entries[0].path.split('/')[0];
  const sharedFolder = entries.every(({ path }) => path.includes('/') && path.split('/')[0] === top);

  if (!sharedFolder) return entries;

  return entries.map(({ path, entry }) => {
    const stripped = path.slice(top.length + 1);
    assertSafePath(stripped, path);

    return { path: stripped, entry };
  });
}

async function unpack(
  entries: Array<{ path: string; entry: JSZip.JSZipObject }>,
  maxTotalBytes: number,
): Promise<SiteFile[]> {
  const files: SiteFile[] = [];
  const budget = { used: 0 };

  for (const { path, entry } of entries) {
    const body = await readEntry(entry, budget, maxTotalBytes);
    files.push({ path, body, contentType: contentTypeOf(path) });
  }

  return files;
}

function readEntry(entry: JSZip.JSZipObject, budget: { used: number }, maxTotalBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [];
    let settled = false;
    const stream = (entry as JSZip.JSZipObject & InternalStreamSource).internalStream('nodebuffer');

    const fail = (error: BadRequestError) => {
      if (settled) return;

      settled = true;
      chunks = [];
      stream.pause();
      reject(error);
    };

    stream.on('data', (chunk: Buffer) => {
      if (settled) return;

      budget.used += chunk.length;

      if (budget.used > maxTotalBytes) {
        fail(new BadRequestError(`압축을 푼 크기가 너무 큽니다 (최대 ${maxTotalBytes} 바이트)`));

        return;
      }

      chunks.push(chunk);
    });
    stream.on('error', () => fail(new BadRequestError('zip 파일을 읽을 수 없습니다')));
    stream.on('end', () => {
      if (settled) return;

      settled = true;
      resolve(Buffer.concat(chunks));
    });
    stream.resume();
  });
}

function matchAll(text: string, pattern: RegExp): string[] {
  return Array.from(text.matchAll(pattern), (match) => match[1]);
}

function outsideImportMapUrls(block: string, path: string): string[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(block);
  } catch {
    throw new BadRequestError(`importmap 을 읽을 수 없습니다: ${path}`);
  }

  const urls: string[] = [];
  const walkValues = (node: unknown) => {
    if (typeof node === 'string') urls.push(node);
    else if (node && typeof node === 'object') Object.values(node).forEach(walkValues);
  };
  const map = (parsed && typeof parsed === 'object' ? parsed : {}) as { imports?: unknown; scopes?: unknown };

  walkValues(map.imports);
  walkValues(map.scopes);

  return urls.filter((url) => OUTSIDE_URL.test(url));
}

function matchOutsideLineComment(text: string, pattern: RegExp): string[] {
  return Array.from(text.matchAll(pattern))
    .filter((match) => !JS_LINE_COMMENT_START.test(text.slice(text.lastIndexOf('\n', match.index) + 1, match.index)))
    .map((match) => match[1]);
}

// ponytail: 주석 제거는 근사다. 문자열 안의 // 나 /* 가 바깥 주소를 가릴 수 있다. 이 검사가 보안 경계가 되면 진짜 JS 토크나이저로 올린다(지금 경계는 샌드박스와 별도 origin).
function outsideUrlsOf(file: SiteFile): string[] {
  const lower = file.path.toLowerCase();

  if (lower.endsWith('.html')) {
    const text = file.body.toString('utf8');
    const importMaps = matchAll(text, IMPORT_MAP_BLOCK).flatMap((block) => outsideImportMapUrls(block, file.path));

    return [...matchAll(text, HTML_TAG_URL), ...importMaps];
  }

  if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
    const text = file.body.toString('utf8').replace(JS_BLOCK_COMMENT, ' ');

    return JS_URL_PATTERNS.flatMap((pattern) => matchOutsideLineComment(text, pattern));
  }

  return [];
}

function rejectOutsideUrls(files: SiteFile[]): void {
  const found = files.flatMap((file) => outsideUrlsOf(file).map((url) => `${file.path} → ${url}`));

  if (found.length > 0) {
    throw new BadRequestError(`바깥 주소를 불러오는 코드가 있습니다: ${found.join(', ')}`);
  }
}

function prepareIndex(file: SiteFile): SiteFile {
  const html = file.body.toString('utf8').replace(CLOUDFLARE_SCRIPT, '');
  const styled = HEAD_CLOSE.test(html) ? html.replace(HEAD_CLOSE, `${NO_SELECT_STYLE}</head>`) : NO_SELECT_STYLE + html;

  return { ...file, body: Buffer.from(styled, 'utf8') };
}
