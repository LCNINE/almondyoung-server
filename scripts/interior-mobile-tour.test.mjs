import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import JSZip from 'jszip';
import { mobileModel, mobileTour } from './interior-mobile-tour.mjs';

const require = createRequire(new URL('../web/almondyoung-storefront/package.json', import.meta.url));
const sharp = require('sharp');
const align = (size) => Math.ceil(size / 4) * 4;

function parse(input) {
  const size = input.readUInt32LE(12);

  return { json: JSON.parse(input.subarray(20, 20 + size)), binary: input.subarray(28 + size) };
}

async function fixture(width = 2048) {
  const pixels = Buffer.alloc(width * 256 * 3);

  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 31 + Math.floor(i / 97)) % 256;

  const image = await sharp(pixels, { raw: { width, height: 256, channels: 3 } })
    .png()
    .toBuffer();
  const geometryAndLight = Buffer.from('geometry and custom radiance bytes');
  const binary = Buffer.concat([image, Buffer.alloc(align(image.length) - image.length), geometryAndLight]);
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0', extras: { AY_room_radiance: { lobby: 1 } } },
      buffers: [{ byteLength: binary.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: image.length },
        { buffer: 0, byteOffset: align(image.length), byteLength: geometryAndLight.length },
      ],
      images: [{ bufferView: 0, mimeType: 'image/png', name: 'lightmap' }],
      textures: [{ source: 0 }],
      materials: [{ normalTexture: { index: 0 } }],
    }),
  );
  const header = Buffer.alloc(20);
  const binHeader = Buffer.alloc(8);

  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + align(json.length) + align(binary.length), 8);
  header.writeUInt32LE(align(json.length), 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  binHeader.writeUInt32LE(align(binary.length));
  binHeader.writeUInt32LE(0x004e4942, 4);

  return Buffer.concat([
    header,
    json,
    Buffer.alloc(align(json.length) - json.length, 32),
    binHeader,
    binary,
    Buffer.alloc(align(binary.length) - binary.length),
  ]);
}

test('큰 텍스처만 줄이고 형상·조명 바이트와 참조 번호를 보존한다', async () => {
  const source = await fixture();
  const output = await mobileModel(source);
  const before = parse(source);
  const after = parse(output);
  const imageView = after.json.bufferViews[0];
  const metadata = await sharp(
    after.binary.subarray(imageView.byteOffset, imageView.byteOffset + imageView.byteLength),
  ).metadata();

  assert(output.length < source.length);
  assert.equal(output.readUInt32LE(8), output.length);
  assert.equal(metadata.width, 1024);
  assert.equal(metadata.height, 128);

  for (const key of ['asset', 'images', 'textures', 'materials']) assert.deepEqual(after.json[key], before.json[key]);

  const oldView = before.json.bufferViews[1];
  const newView = after.json.bufferViews[1];

  assert.equal(newView.byteOffset % 4, 0);
  assert.deepEqual(
    after.binary.subarray(newView.byteOffset, newView.byteOffset + newView.byteLength),
    before.binary.subarray(oldView.byteOffset, oldView.byteOffset + oldView.byteLength),
  );
});

test('작은 텍스처는 원본 그대로 반환하고 깨진 GLB는 거절한다', async () => {
  const source = await fixture(256);

  assert.equal(await mobileModel(source), source);
  await assert.rejects(mobileModel(source.subarray(0, 24)));

  const invalid = Buffer.from(source);

  invalid.writeUInt32LE(0xffffffff, 12);
  await assert.rejects(mobileModel(invalid));
});

test('ZIP의 PC 모델을 보존하고 모바일에서만 URL을 선택한다', async () => {
  const model = await fixture();
  const zip = new JSZip();
  const manifest = {
    './assets/room.glb': { type: 'model/gltf-binary', length: model.length, url: './assets/room.glb' },
  };

  zip.file('tour/index.html', '<canvas></canvas>');
  zip.file(
    'tour/offline-data.js',
    `globalThis.__AY_OFFLINE_FILES=${JSON.stringify(manifest)};\nglobalThis.selected=globalThis.__AY_OFFLINE_FILES['./assets/room.glb'].url;`,
  );
  zip.file('tour/assets/room.glb', model);

  const result = await mobileTour(await zip.generateAsync({ type: 'nodebuffer' }));
  const archive = await JSZip.loadAsync(result.zip, { checkCRC32: true });
  const script = await archive.file('tour/offline-data.js').async('string');

  assert.deepEqual(await archive.file('tour/assets/room.glb').async('nodebuffer'), model);
  assert.equal(await archive.file('tour/index.html').async('string'), '<canvas></canvas>');

  for (const touch of [true, false]) {
    const context = { matchMedia: () => ({ matches: touch }) };

    runInNewContext(script, context);
    assert.equal(context.selected, touch ? './assets/room.mobile.glb' : './assets/room.glb');
  }

  assert.equal((await archive.file('tour/assets/room.mobile.glb').async('nodebuffer')).length, result.sizes[0].mobile);
  await assert.rejects(mobileTour(result.zip), /이미 모바일용/);
});

test('base64 오프라인 ZIP도 새 모델의 크기와 바이트를 함께 기록한다', async () => {
  const model = await fixture();
  const zip = new JSZip();
  const manifest = {
    './model.glb': { type: 'model/gltf-binary', length: model.length, base64: model.toString('base64') },
  };

  zip.file('offline-data.js', `globalThis.__AY_OFFLINE_FILES=${JSON.stringify(manifest)};`);
  zip.file('model.glb', model);

  const result = await mobileTour(await zip.generateAsync({ type: 'nodebuffer' }));
  const archive = await JSZip.loadAsync(result.zip);
  const context = { matchMedia: () => ({ matches: true }) };

  runInNewContext(await archive.file('offline-data.js').async('string'), context);

  const entry = context.__AY_OFFLINE_FILES['./model.glb'];

  assert.equal(entry.length, result.sizes[0].mobile);
  assert.deepEqual(Buffer.from(entry.base64, 'base64'), await archive.file('model.mobile.glb').async('nodebuffer'));
});
