'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import {
  fillInOrder,
  movePhoto,
  placePhotos,
  type PhotoItem,
} from '../model/match-photo';
import type { Options } from '../model/option-edits';
import {
  countKept,
  findValue,
  setPhoto,
  undoPhotos,
  type PhotoChange,
} from '../model/option-photos';
import { UNREADABLE, refuseFile, uploadOptionPhoto } from './option-photo-file';

const UPLOADS_AT_ONCE = 4;

export type ChosenPhoto = PhotoItem & { url: string; failed: boolean };

export type RefusedPhoto = { id: string; name: string; reason: string };

export type PhotoBatch = {
  groupId: string;
  items: ChosenPhoto[];
  refused: RefusedPhoto[];
  progress: { done: number; total: number } | null;
};

export type ChangeOptions = (change: (options: Options) => Options) => void;

export function changePhotosWithUndo(
  onChange: ChangeOptions,
  message: string,
  changes: PhotoChange[]
) {
  toast(message, {
    action: {
      label: '되돌리기',
      onClick: () => {
        let kept = 0;

        onChange((options) => {
          kept = countKept(options, changes);

          return undoPhotos(options, changes);
        });

        if (kept > 0) {
          toast(
            `옵션 ${kept}개는 그 사이 사진이 바뀌거나 지워져서 그대로 두었어요.`
          );
        }
      },
    },
  });
}

function withLivePlaces(
  batch: PhotoBatch,
  groups: ProductOptionGroupFormRow[]
): PhotoBatch {
  const group = groups.find((item) => item.clientId === batch.groupId);
  const liveIds = new Set(group?.values.map((value) => value.clientId));

  return {
    ...batch,
    items: batch.items.map((item) =>
      item.valueId === null || liveIds.has(item.valueId)
        ? item
        : { ...item, valueId: null, failed: false }
    ),
  };
}

function addChange(changes: PhotoChange[], photo: PhotoChange): PhotoChange[] {
  const earlier = changes.find(
    ({ valueId, after }) => valueId === photo.valueId && after === photo.before
  );

  return [
    ...changes.filter(({ valueId }) => valueId !== photo.valueId),
    { ...photo, before: earlier ? earlier.before : photo.before },
  ];
}

type Input = {
  groups: ProductOptionGroupFormRow[];
  productName: string;
  onChange: ChangeOptions;
  onUploaded: (fileId: string, file: File) => void;
};

export function usePhotoBatch({
  groups,
  productName,
  onChange,
  onUploaded,
}: Input) {
  const [batch, setBatch] = useState<PhotoBatch | null>(null);
  const latest = useRef(batch);
  const latestInput = useRef({ groups, onChange, onUploaded });
  const applied = useRef<PhotoChange[]>([]);
  const mounted = useRef(false);
  const nextId = useRef(1);

  useLayoutEffect(() => {
    latestInput.current = { groups, onChange, onUploaded };
  });

  const write = useCallback((next: PhotoBatch | null) => {
    const keptUrls = new Set(next?.items.map((item) => item.url));

    for (const { url } of latest.current?.items ?? []) {
      if (!keptUrls.has(url)) {
        URL.revokeObjectURL(url);
      }
    }

    latest.current = next;
    setBatch(next);
  }, []);

  const change = useCallback(
    (update: (batch: PhotoBatch) => PhotoBatch) => {
      if (latest.current) {
        write(update(latest.current));
      }
    },
    [write]
  );

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      latest.current?.items.forEach(({ url }) => URL.revokeObjectURL(url));
    };
  }, []);

  function choose(files: File[], groupId: string) {
    const group = groups.find((item) => item.clientId === groupId);

    if (!group || files.length === 0 || latest.current?.progress) {
      return;
    }

    const items: ChosenPhoto[] = [];
    const refused: RefusedPhoto[] = [];

    for (const file of files) {
      const id = `photo-${nextId.current++}`;
      const reason = refuseFile(file);

      if (reason) {
        refused.push({ id, name: file.name.normalize('NFC'), reason });
      } else {
        items.push({
          id,
          file,
          valueId: null,
          failed: false,
          url: URL.createObjectURL(file),
        });
      }
    }

    applied.current = [];
    write({
      groupId,
      refused,
      progress: null,
      items: placePhotos(
        items,
        group.values.map((value) => ({
          id: value.clientId,
          name: value.displayName,
        })),
        productName
      ),
    });
  }

  function move(photoId: string, valueId: string | null) {
    change((current) => ({
      ...current,
      items: movePhoto(current.items, photoId, valueId),
    }));
  }

  function fill(emptyValueIds: string[]) {
    change((current) => ({
      ...current,
      items: fillInOrder(current.items, emptyValueIds),
    }));
  }

  const refuse = useCallback(
    (photoId: string) =>
      change((current) => {
        const item = current.items.find(({ id }) => id === photoId);

        return item
          ? {
              ...current,
              items: current.items.filter(({ id }) => id !== photoId),
              refused: [
                ...current.refused,
                {
                  id: photoId,
                  name: item.file.name.normalize('NFC'),
                  reason: UNREADABLE,
                },
              ],
            }
          : current;
      }),
    [change]
  );

  function discard() {
    if (!latest.current?.progress) {
      write(null);
    }
  }

  function finish(round: {
    applied: number;
    skipped: number;
    unreadable: number;
  }) {
    const failed =
      latest.current?.items.filter((item) => item.failed).length ?? 0;
    const notes = [
      round.skipped > 0 &&
        `${round.skipped}장은 그 사이 옵션이 지워지거나 사진이 바뀌어서 넣지 않았어요.`,
      round.unreadable > 0 &&
        `${round.unreadable}장은 열 수 없어서 넣지 않았어요.`,
    ].filter(Boolean);

    if (failed > 0) {
      change((current) => ({ ...current, progress: null }));
      toast.error(`사진 ${failed}장을 올리지 못했어요. 다시 넣어 주세요.`);
    } else {
      write(null);
    }

    if (round.applied > 0) {
      changePhotosWithUndo(
        latestInput.current.onChange,
        [`옵션 ${round.applied}개에 사진을 넣었어요.`, ...notes].join(' '),
        applied.current
      );
    } else if (notes.length > 0) {
      toast.error(notes.join(' '));
    }
  }

  async function upload(): Promise<boolean> {
    if (!latest.current || latest.current.progress) {
      return false;
    }

    const live = withLivePlaces(latest.current, latestInput.current.groups);
    const waiting = live.items.flatMap((item) =>
      item.valueId === null
        ? []
        : [
            {
              item,
              valueId: item.valueId,
              before:
                findValue(latestInput.current.groups, item.valueId)
                  ?.imageFileId ?? null,
            },
          ]
    );

    if (waiting.length === 0) {
      write(live);

      return false;
    }

    const round = { applied: 0, skipped: 0, unreadable: 0 };

    write({
      ...live,
      items: live.items.map((item) => ({ ...item, failed: false })),
      progress: { done: 0, total: waiting.length },
    });

    function apply(photo: PhotoChange) {
      let isApplied = false;

      latestInput.current.onChange((options) => {
        const next = setPhoto(options, photo);
        isApplied = next !== options;

        return next;
      });

      if (isApplied) {
        applied.current = addChange(applied.current, photo);
        round.applied += 1;
      } else {
        round.skipped += 1;
      }
    }

    async function send({ item, valueId, before }: (typeof waiting)[number]) {
      const result = await uploadOptionPhoto(item.file).then(
        (fileId) => ({ failed: false, fileId }),
        () => ({ failed: true, fileId: null })
      );

      if (!mounted.current) {
        return;
      }

      if (result.fileId) {
        latestInput.current.onUploaded(result.fileId, item.file);
        apply({ valueId, before, after: result.fileId });
      } else if (!result.failed) {
        round.unreadable += 1;
      }

      change((current) => ({
        ...current,
        items: result.failed
          ? current.items.map((other) =>
              other.id === item.id ? { ...other, failed: true } : other
            )
          : current.items.filter((other) => other.id !== item.id),
        progress: current.progress && {
          ...current.progress,
          done: current.progress.done + 1,
        },
      }));
    }

    async function work() {
      for (
        let next = waiting.shift();
        next && mounted.current;
        next = waiting.shift()
      ) {
        await send(next);
      }
    }

    await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, work));

    if (mounted.current) {
      finish(round);
    }

    return latest.current === null;
  }

  return {
    batch: batch && withLivePlaces(batch, groups),
    choose,
    move,
    fill,
    refuse,
    discard,
    upload,
  };
}
