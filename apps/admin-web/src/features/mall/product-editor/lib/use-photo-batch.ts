'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { UploadRejectedError } from '@/lib/api/domains/files/upload.client';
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
import {
  REJECTED,
  UNREADABLE,
  refuseFile,
  uploadOptionPhoto,
} from './option-photo-file';

const UPLOADS_AT_ONCE = 4;

type Confirmed = { valueId: string; photoId: string | null };

export type ChosenPhoto = PhotoItem & {
  url: string;
  failed: boolean;
  confirmed: Confirmed | null;
};

export type RefusedPhoto = { id: string; name: string; reason: string };

export type PhotoBatch = {
  groupId: string;
  items: ChosenPhoto[];
  refused: RefusedPhoto[];
  progress: { done: number; failed: number; total: number } | null;
};

export function describeProgress({
  done,
  failed,
  total,
}: NonNullable<PhotoBatch['progress']>): string {
  const text = `사진 ${total}장 중 ${done}장을 올렸어요`;

  return failed > 0 ? `${text}. ${failed}장은 못 올렸어요.` : `${text}.`;
}

export function countChanged(
  items: ChosenPhoto[],
  groups: ProductOptionGroupFormRow[]
): number {
  return items.filter(
    ({ valueId, confirmed }) =>
      valueId !== null &&
      confirmed?.valueId === valueId &&
      (findValue(groups, valueId)?.imageFileId ?? null) !== confirmed.photoId
  ).length;
}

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

function withRefused(
  batch: PhotoBatch,
  photoId: string,
  reason: string
): PhotoBatch {
  const item = batch.items.find(({ id }) => id === photoId);

  if (!item) {
    return batch;
  }

  const name = item.file.name.normalize('NFC');

  return {
    ...batch,
    items: batch.items.filter(({ id }) => id !== photoId),
    refused: [...batch.refused, { id: photoId, name, reason }],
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
  const refusedLate = useRef(0);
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

  function place(items: ChosenPhoto[], group: ProductOptionGroupFormRow) {
    return placePhotos(
      items,
      group.values.map((value) => ({
        id: value.clientId,
        name: value.displayName,
      })),
      productName
    );
  }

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
          confirmed: null,
          url: URL.createObjectURL(file),
        });
      }
    }

    applied.current = [];
    refusedLate.current = 0;
    write({
      groupId,
      refused,
      progress: null,
      items: place(items, group),
    });
  }

  function changeGroup(groupId: string) {
    const group = groups.find((item) => item.clientId === groupId);

    if (group) {
      change((current) => ({
        ...current,
        groupId,
        items: place(
          current.items.map((item) => ({
            ...item,
            failed: false,
            confirmed: null,
          })),
          group
        ),
      }));
    }
  }

  function move(photoId: string, valueId: string | null) {
    change((current) => ({
      ...current,
      items: movePhoto(withLivePlaces(current, groups).items, photoId, valueId),
    }));
  }

  function fill(emptyValueIds: string[]) {
    change((current) => ({
      ...current,
      items: fillInOrder(withLivePlaces(current, groups).items, emptyValueIds),
    }));
  }

  const refuse = useCallback(
    (photoId: string) =>
      change((current) => withRefused(current, photoId, UNREADABLE)),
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
    refused: number;
  }) {
    const failed =
      latest.current?.items.filter((item) => item.failed).length ?? 0;
    const notes = [
      round.skipped > 0 &&
        `${round.skipped}장은 그 사이 옵션이 지워지거나 사진이 바뀌어서 넣지 않았어요.`,
      round.refused > 0 && `${round.refused}장은 넣지 못했어요.`,
    ].filter(Boolean);

    if (failed > 0) {
      change((current) => ({ ...current, progress: null }));
      toast.error(`사진 ${failed}장을 올리지 못했어요. 다시 넣어 주세요.`);
    } else if (refusedLate.current > 0) {
      change((current) => ({ ...current, items: [], progress: null }));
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

    const round = { applied: 0, skipped: 0, refused: 0 };

    write({
      ...live,
      items: live.items.map((item) => {
        const sent = waiting.find((other) => other.item.id === item.id);

        return {
          ...item,
          failed: false,
          confirmed: sent
            ? { valueId: sent.valueId, photoId: sent.before }
            : null,
        };
      }),
      progress: { done: 0, failed: 0, total: waiting.length },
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
      const { fileId, reason } = await uploadOptionPhoto(item.file).then(
        (id) => ({ fileId: id, reason: id ? null : UNREADABLE }),
        (error: unknown) => ({
          fileId: null,
          reason: error instanceof UploadRejectedError ? REJECTED : null,
        })
      );

      if (!mounted.current) {
        return;
      }

      if (fileId) {
        latestInput.current.onUploaded(fileId, item.file);
        apply({ valueId, before, after: fileId });
        change((current) => ({
          ...current,
          items: current.items.filter((other) => other.id !== item.id),
          progress: current.progress && {
            ...current.progress,
            done: current.progress.done + 1,
          },
        }));

        return;
      }

      if (reason) {
        round.refused += 1;
        refusedLate.current += 1;
      }

      change((current) => {
        const next = reason
          ? withRefused(current, item.id, reason)
          : {
              ...current,
              items: current.items.map((other) =>
                other.id === item.id ? { ...other, failed: true } : other
              ),
            };

        return {
          ...next,
          progress: next.progress && {
            ...next.progress,
            failed: next.progress.failed + 1,
          },
        };
      });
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
    changeGroup,
    move,
    fill,
    refuse,
    discard,
    upload,
  };
}
