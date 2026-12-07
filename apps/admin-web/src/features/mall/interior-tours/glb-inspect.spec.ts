import {
  INTERIOR_GLB_MAX_BYTES,
  glbChecks,
  inspectGlb,
  interiorGlbProblem,
} from './glb-inspect';

interface GlbOverrides {
  magic?: number;
  version?: number;
  totalLength?: number;
  chunkLength?: number;
}

function buildGlb(json: object, overrides: GlbOverrides | number = {}): ArrayBuffer {
  const { magic = 0x46546c67, version = 2, totalLength, chunkLength } =
    typeof overrides === 'number' ? { magic: overrides } : overrides;
  const raw = new TextEncoder().encode(JSON.stringify(json));
  const padded = new Uint8Array(Math.ceil(raw.length / 4) * 4).fill(0x20);
  padded.set(raw);
  const buffer = new ArrayBuffer(12 + 8 + padded.length);
  const view = new DataView(buffer);
  view.setUint32(0, magic, true);
  view.setUint32(4, version, true);
  view.setUint32(8, totalLength ?? buffer.byteLength, true);
  view.setUint32(12, chunkLength ?? padded.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(buffer, 20).set(padded);

  return buffer;
}

function sceneJson(extra: object = {}, nodeExtra: object = {}) {
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...nodeExtra }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [0, 0, 0], max: [820, 290, 640] }],
    ...extra,
  };
}

describe('inspectGlb', () => {
  it('meshopt 확장이 있으면 압축됨이다', () => {
    const result = inspectGlb(buildGlb(sceneJson({ extensionsUsed: ['EXT_meshopt_compression'] })));

    expect(result.compressed).toBe(true);
  });

  it('확장이 없으면 압축되지 않았다', () => {
    expect(inspectGlb(buildGlb(sceneJson())).compressed).toBe(false);
  });

  it('노드 scale 을 곱한 크기를 구한다', () => {
    const result = inspectGlb(buildGlb(sceneJson({}, { scale: [0.01, 0.01, 0.01] })));

    expect(result.size?.map((v) => Math.round(v * 10) / 10)).toEqual([8.2, 2.9, 6.4]);
  });

  it('메시가 없으면 크기가 null 이다', () => {
    const result = inspectGlb(buildGlb({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] }));

    expect(result.size).toBeNull();
  });

  it('매직이 다르면 던진다', () => {
    expect(() => inspectGlb(buildGlb(sceneJson(), 0x12345678))).toThrow('GLB 파일이 아닙니다.');
  });

  it('버전이 2 가 아니면 던진다', () => {
    expect(() => inspectGlb(buildGlb(sceneJson(), { version: 99 }))).toThrow('GLB 파일이 아닙니다.');
  });

  it('헤더 길이가 실제 길이와 다르면 던진다', () => {
    const glb = buildGlb(sceneJson());

    expect(() => inspectGlb(buildGlb(sceneJson(), { totalLength: glb.byteLength + 100 }))).toThrow(
      'GLB 파일이 아닙니다.',
    );
  });

  it('JSON 청크가 파일 끝을 넘으면 던진다', () => {
    expect(() => inspectGlb(buildGlb(sceneJson(), { chunkLength: 1_000_000 }))).toThrow('GLB 파일이 아닙니다.');
  });
});

describe('glbChecks', () => {
  it('센티미터 단위로 보이면 경고한다', () => {
    const checks = glbChecks(inspectGlb(buildGlb(sceneJson())));

    expect(checks[1]).toEqual({
      ok: false,
      text: '크기 820 × 290 × 640m, 센티미터 단위로 만든 것 같습니다',
    });
  });

  it('미터 단위면 크기를 보여 준다', () => {
    const checks = glbChecks(
      inspectGlb(
        buildGlb(sceneJson({ extensionsUsed: ['KHR_draco_mesh_compression'] }, { scale: [0.01, 0.01, 0.01] })),
      ),
    );

    expect(checks).toEqual([
      { ok: true, text: '압축됨' },
      { ok: true, text: '크기 8.2 × 2.9 × 6.4m' },
    ]);
  });

  it('압축되지 않으면 경고한다', () => {
    const checks = glbChecks(inspectGlb(buildGlb(sceneJson())));

    expect(checks[0]).toEqual({ ok: false, text: '압축되지 않았습니다. 모바일 데이터가 많이 듭니다' });
  });
});

describe('interiorGlbProblem', () => {
  it('대문자 확장자와 MIME 이 빈 파일은 통과한다', () => {
    expect(interiorGlbProblem(new File(['x'], 'SHOP.GLB', { type: '' }))).toBeNull();
  });

  it('gltf 는 거부한다', () => {
    expect(interiorGlbProblem(new File(['x'], 'shop.gltf'))).toBe('GLB 파일만 올릴 수 있습니다.');
  });

  it('100MB 를 넘으면 거부한다', () => {
    const file = new File([new Uint8Array(INTERIOR_GLB_MAX_BYTES + 1)], 'shop.glb');

    expect(interiorGlbProblem(file)).toBe(
      '100MB 를 넘어 올릴 수 없습니다. meshopt 나 Draco 로 압축한 파일을 받아 주세요.',
    );
  });

  it('한도는 104857600 이다', () => {
    expect(INTERIOR_GLB_MAX_BYTES).toBe(104857600);
  });
});
