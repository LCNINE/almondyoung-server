import type { EditorSeed } from '../model/start-seed';

const seeds = new Map<string, EditorSeed>();

export function putSeed(versionId: string, seed: EditorSeed) {
  seeds.set(versionId, seed);
}

export function hasSeed(versionId: string): boolean {
  return seeds.has(versionId);
}

export function takeSeed(versionId: string): EditorSeed | null {
  const seed = seeds.get(versionId) ?? null;
  seeds.delete(versionId);

  return seed;
}
