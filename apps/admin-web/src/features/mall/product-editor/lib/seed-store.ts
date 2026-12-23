import type { EditorSeed } from '../model/start-seed';

const seeds = new Map<string, EditorSeed>();

function holdUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
}

export function putSeed(versionId: string, seed: EditorSeed) {
  seeds.set(versionId, seed);
  window.addEventListener('beforeunload', holdUnload);
}

export function readSeed(versionId: string): EditorSeed | null {
  return seeds.get(versionId) ?? null;
}

export function takeSeed(versionId: string): EditorSeed | null {
  const seed = readSeed(versionId);
  seeds.delete(versionId);

  if (seeds.size === 0) {
    window.removeEventListener('beforeunload', holdUnload);
  }

  return seed;
}
