import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import JSZip from 'jszip';

// 스토어프론트의 Next.js가 사용하는 sharp를 재사용한다.
const require = createRequire(new URL('../web/almondyoung-storefront/package.json', import.meta.url));
const sharp = require('sharp');
const MOBILE_MARK = '/* AY mobile textures v1 */';
const MANIFEST = /globalThis\.__AY_OFFLINE_FILES=(\{[^\n]+\});/;
const align = (size) => Math.ceil(size / 4) * 4;

export async function mobileModel(input) {
  assert(input.length >= 28 && input.toString('ascii', 0, 4) === 'glTF', 'GLB 파일이 아닙니다');
  assert(input.readUInt32LE(4) === 2 && input.readUInt32LE(8) === input.length, '잘못된 GLB 헤더');

  const jsonSize = input.readUInt32LE(12);
  const binHeader = 20 + jsonSize;

  assert(binHeader + 8 <= input.length && input.readUInt32LE(16) === 0x4e4f534a, '잘못된 JSON 청크');
  assert(input.readUInt32LE(binHeader + 4) === 0x004e4942, 'BIN 청크가 없습니다');
  assert(binHeader + 8 + input.readUInt32LE(binHeader) === input.length, '지원하지 않는 GLB 청크');

  const model = JSON.parse(input.subarray(20, binHeader).toString());
  const binary = input.subarray(binHeader + 8);

  assert(model.buffers?.length === 1 && !model.buffers[0].uri, '내장 버퍼 하나만 지원합니다');
  assert(model.buffers[0].byteLength <= binary.length, '잘못된 버퍼 크기');

  const replacements = new Map();

  for (const image of model.images ?? []) {
    assert(!image.uri && Number.isInteger(image.bufferView), '내장 텍스처만 지원합니다');
    assert(['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType), 'JPEG·PNG·WebP 텍스처만 지원합니다');

    const view = model.bufferViews[image.bufferView];

    assert(view && view.buffer === 0, '잘못된 이미지 버퍼');
    assert((view.byteOffset ?? 0) + view.byteLength <= binary.length, '이미지 버퍼 범위 초과');

    const bytes = binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    const metadata = await sharp(bytes).metadata();

    if (metadata.width <= 1024 && metadata.height <= 1024) continue;

    const resized = sharp(bytes).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true });
    const output = await (
      image.mimeType === 'image/jpeg'
        ? resized.jpeg({ quality: 85, chromaSubsampling: '4:4:4' })
        : image.mimeType === 'image/webp'
          ? resized.webp({ quality: 85 })
          : resized.png()
    ).toBuffer();

    if (output.length < bytes.length) replacements.set(image.bufferView, output);
  }

  if (!replacements.size) return input;

  // 조명 extras도 bufferView 번호를 직접 참조하므로 번호와 비이미지 바이트를 보존한다.
  const chunks = [];
  let offset = 0;

  for (const [index, view] of model.bufferViews.entries()) {
    const start = view.byteOffset ?? 0;

    assert(view.buffer === 0 && start >= 0 && start + view.byteLength <= binary.length, '잘못된 버퍼 범위');

    const bytes = replacements.get(index) ?? binary.subarray(start, start + view.byteLength);

    view.byteOffset = offset;
    view.byteLength = bytes.length;
    chunks.push(bytes, Buffer.alloc(align(bytes.length) - bytes.length));
    offset += align(bytes.length);
  }

  model.buffers[0].byteLength = offset;

  const json = Buffer.from(JSON.stringify(model));
  const header = Buffer.alloc(20);
  const bin = Buffer.alloc(8);

  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + align(json.length) + offset, 8);
  header.writeUInt32LE(align(json.length), 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  bin.writeUInt32LE(offset);
  bin.writeUInt32LE(0x004e4942, 4);

  const result = Buffer.concat([header, json, Buffer.alloc(align(json.length) - json.length, 32), bin, ...chunks]);

  return result.length < input.length ? result : input;
}

export async function mobileTour(input) {
  const zip = await JSZip.loadAsync(input, { checkCRC32: true });
  const scripts = Object.values(zip.files).filter((file) => !file.dir && /(^|\/)offline-data\.js$/.test(file.name));

  assert(scripts.length === 1, 'offline-data.js가 하나 있어야 합니다');

  const script = scripts[0];
  const source = await script.async('string');

  assert(!source.includes(MOBILE_MARK), '이미 모바일용 모델을 준비한 ZIP입니다');

  const match = source.match(MANIFEST);

  assert(match, '알려진 오프라인 투어 형식이 아닙니다');

  const manifest = JSON.parse(match[1]);
  const folder = script.name.slice(0, -'offline-data.js'.length);
  const switches = [];
  const sizes = [];
  const compressedUrls = [];
  const mobilePaths = [];

  for (const [path, entry] of Object.entries(manifest)) {
    const packedModel = path.endsWith('.glb.gz');
    const model = packedModel || path.endsWith('.glb');
    // shortcut: 알려진 일반 재질·정원 이미지만 축소한다. 새 내보내기 형식은 조명 데이터 여부를 확인하고 추가한다.
    const texture =
      /\/textures\/finish\/.*\.(webp|png|jpg)$/.test(path) ||
      /\/assets\/(velour-garden|limestone(?:-normal)?|stone|weave|courtyard|outlook|shopping-street(?:-mobile)?)\.(webp|png|jpg)$/.test(
        path,
      );

    if (!model && !texture) continue;

    assert(!path.includes('..') && path.startsWith('./'), '모델은 투어 내부 상대 경로여야 합니다');

    const file = zip.file(folder + path.slice(2));

    assert(file, `모델 파일이 없습니다: ${path}`);

    const original = await file.async('nodebuffer');

    assert(original.length === entry.length, `모델 크기가 manifest와 다릅니다: ${path}`);

    let mobile;
    let decompress = false;

    if (model) {
      const source = packedModel ? gunzipSync(original, { maxOutputLength: 314572800 }) : original;
      const resized = await mobileModel(source);

      mobile = packedModel ? gzipSync(resized) : resized;

      if (!packedModel && resized === original) {
        mobile = gzipSync(original);
        decompress = true;
      }
    } else {
      const metadata = await sharp(original).metadata();

      if (metadata.width <= 1024 && metadata.height <= 1024) continue;

      mobile = await sharp(original)
        .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
        .toBuffer();
    }

    if (mobile.length >= original.length) continue;

    const mobilePath = model
      ? path.replace(/\.glb(?:\.gz)?$/, `.mobile.glb${packedModel || decompress ? '.gz' : ''}`)
      : path.replace(/(\.[^.]+)$/, '.mobile$1');

    assert(!manifest[mobilePath] && !zip.file(folder + mobilePath.slice(2)), '모바일 파일이 이미 존재합니다');
    zip.file(folder + mobilePath.slice(2), mobile);
    manifest[mobilePath] = {
      type: entry.type,
      length: mobile.length,
      ...(entry.base64 ? { base64: mobile.toString('base64') } : { url: mobilePath }),
    };
    const assignment = `files[${JSON.stringify(path)}]=files[${JSON.stringify(mobilePath)}];`;

    switches.push(
      decompress ? `if(location.protocol!=='file:'&&'DecompressionStream' in globalThis){${assignment}}` : assignment,
    );

    if (decompress) compressedUrls.push(mobilePath);

    mobilePaths.push([path, mobilePath]);
    sizes.push({ path, original: original.length, mobile: mobile.length });
  }

  assert(sizes.length, '줄일 수 있는 모델 텍스처가 없습니다');

  // lookup 맵을 만들기 전에 교체해 PC 원본과 모바일 모델을 중복 요청하지 않는다.
  const selection = `${MOBILE_MARK}\nif(matchMedia('(pointer: coarse)').matches){const files=globalThis.__AY_OFFLINE_FILES;${switches.join('')}}`;
  const decoding = compressedUrls.length
    ? `\n(()=>{const packed=new Set(${JSON.stringify(compressedUrls)}.map(p=>new URL(p,document.baseURI).href));const fetch=globalThis.fetch.bind(globalThis);globalThis.fetch=async(...args)=>{const r=await fetch(...args);if(!r.ok||!packed.has(r.url))return r;return new globalThis.Response(r.body.pipeThrough(new DecompressionStream('gzip')),{status:r.status,headers:{'Content-Type':'model/gltf-binary'}});};})();`
    : '';

  zip.file(
    script.name,
    source.replace(
      MANIFEST,
      () => `globalThis.__AY_OFFLINE_FILES=${JSON.stringify(manifest)};\n${selection}${decoding}`,
    ),
  );

  const runtime = zip.file(folder + 'tour-runtime.js');

  if (runtime) {
    const source = await runtime.async('string');
    const anchor = 'for (const path of paths) byURL.set(clean(path), clean(path));';

    assert(source.includes(anchor) && !source.includes(MOBILE_MARK), '알려진 HTTP 로더 형식이 아닙니다');
    assert(!compressedUrls.length, 'HTTP 전용 로더의 GLB 압축은 지원하지 않습니다');
    zip.file(
      runtime.name,
      source.replace(
        anchor,
        () =>
          `${anchor}\n${MOBILE_MARK}\nif(matchMedia('(pointer: coarse)').matches){for(const [path,mobile] of ${JSON.stringify(mobilePaths)})byURL.set(clean(path),clean(mobile));}`,
      ),
    );
  }

  return { zip: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), sizes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , input, output] = process.argv;

  assert(input && output, '사용법: node scripts/interior-mobile-tour.mjs 원본.zip 모바일포함.zip');

  const result = await mobileTour(await readFile(input));

  await writeFile(output, result.zip, { flag: 'wx' });
  console.table(result.sizes);
}
