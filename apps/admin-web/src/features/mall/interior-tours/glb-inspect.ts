export const INTERIOR_GLB_MAX_BYTES = 104857600;

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const JSON_CHUNK = 0x4e4f534a;
const HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const CENTIMETER_SUSPECT_METERS = 100;

const COMPRESSION_EXTENSIONS = [
  'EXT_meshopt_compression',
  'KHR_meshopt_compression',
  'KHR_draco_mesh_compression',
];

type Matrix = number[];
type Vec3 = [number, number, number];

interface GltfNode {
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface GltfJson {
  extensionsUsed?: string[];
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GltfNode[];
  meshes?: { primitives?: { attributes?: { POSITION?: number } }[] }[];
  accessors?: { min?: number[]; max?: number[] }[];
}

export interface GlbInspection {
  compressed: boolean;
  size: Vec3 | null;
}

export function interiorGlbProblem(file: File): string | null {
  if (!file.name.toLowerCase().endsWith('.glb')) {
    return 'GLB 파일만 올릴 수 있습니다.';
  }

  if (file.size > INTERIOR_GLB_MAX_BYTES) {
    return '100MB 를 넘어 올릴 수 없습니다. meshopt 나 Draco 로 압축한 파일을 받아 주세요.';
  }

  return null;
}

function notGlb(): Error {
  return new Error('GLB 파일이 아닙니다.');
}

function readJson(buffer: ArrayBuffer): GltfJson {
  if (buffer.byteLength < HEADER_BYTES + CHUNK_HEADER_BYTES) {
    throw notGlb();
  }

  const view = new DataView(buffer);

  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw notGlb();
  }

  if (view.getUint32(4, true) !== GLB_VERSION) {
    throw notGlb();
  }

  if (view.getUint32(8, true) !== buffer.byteLength) {
    throw notGlb();
  }

  const chunkLength = view.getUint32(HEADER_BYTES, true);
  const start = HEADER_BYTES + CHUNK_HEADER_BYTES;

  if (view.getUint32(HEADER_BYTES + 4, true) !== JSON_CHUNK || start + chunkLength > buffer.byteLength) {
    throw notGlb();
  }

  const text = new TextDecoder().decode(new Uint8Array(buffer, start, chunkLength));
  const json: GltfJson = JSON.parse(text);

  return json;
}

function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Array<number>(16).fill(0);

  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 4; k++) {
        out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
      }
    }
  }

  return out;
}

function localMatrix(node: GltfNode): Matrix {
  if (node.matrix?.length === 16) {
    return node.matrix;
  }

  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];

  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx,
    2 * (qx * qy + qz * qw) * sx,
    2 * (qx * qz - qy * qw) * sx,
    0,
    2 * (qx * qy - qz * qw) * sy,
    (1 - 2 * (qx * qx + qz * qz)) * sy,
    2 * (qy * qz + qx * qw) * sy,
    0,
    2 * (qx * qz + qy * qw) * sz,
    2 * (qy * qz - qx * qw) * sz,
    (1 - 2 * (qx * qx + qy * qy)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

function transformPoint(m: Matrix, [x, y, z]: Vec3): Vec3 {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function inspectGlb(buffer: ArrayBuffer): GlbInspection {
  const json = readJson(buffer);
  const compressed = (json.extensionsUsed ?? []).some((name) => COMPRESSION_EXTENSIONS.includes(name));
  const nodes = json.nodes ?? [];
  const accessors = json.accessors ?? [];
  const sceneNodes = json.scenes?.[json.scene ?? 0]?.nodes ?? [];

  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let found = false;

  const visit = (index: number, parent: Matrix, trail: Set<number>) => {
    const node = nodes[index];

    if (!node || trail.has(index)) {
      return;
    }

    const world = multiply(parent, localMatrix(node));
    const primitives = node.mesh === undefined ? [] : (json.meshes?.[node.mesh]?.primitives ?? []);

    for (const primitive of primitives) {
      const accessor = accessors[primitive.attributes?.POSITION ?? -1];

      if (accessor?.min?.length !== 3 || accessor.max?.length !== 3) {
        continue;
      }

      for (let mask = 0; mask < 8; mask++) {
        const corner: Vec3 = [
          mask & 1 ? accessor.max[0] : accessor.min[0],
          mask & 2 ? accessor.max[1] : accessor.min[1],
          mask & 4 ? accessor.max[2] : accessor.min[2],
        ];
        const point = transformPoint(world, corner);

        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis], point[axis]);
          max[axis] = Math.max(max[axis], point[axis]);
        }

        found = true;
      }
    }

    const nextTrail = new Set(trail).add(index);

    for (const child of node.children ?? []) {
      visit(child, world, nextTrail);
    }
  };

  for (const root of sceneNodes) {
    visit(root, IDENTITY, new Set());
  }

  return {
    compressed,
    size: found ? [max[0] - min[0], max[1] - min[1], max[2] - min[2]] : null,
  };
}

export function glbChecks(result: GlbInspection): { ok: boolean; text: string }[] {
  const checks = [
    result.compressed
      ? { ok: true, text: '압축됨' }
      : { ok: false, text: '압축되지 않았습니다. 모바일 데이터가 많이 듭니다' },
  ];

  if (result.size) {
    const longest = Math.max(...result.size);

    if (longest > CENTIMETER_SUSPECT_METERS) {
      const [x, y, z] = result.size.map((v) => v.toFixed(0));
      checks.push({ ok: false, text: `크기 ${x} × ${y} × ${z}m, 센티미터 단위로 만든 것 같습니다` });
    } else {
      const [x, y, z] = result.size.map((v) => v.toFixed(1));
      checks.push({ ok: true, text: `크기 ${x} × ${y} × ${z}m` });
    }
  }

  return checks;
}
