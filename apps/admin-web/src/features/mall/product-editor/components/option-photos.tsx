'use client';

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type Ref,
} from 'react';
import { toast } from 'sonner';
import { BlockedNote } from '@/components/auth/blocked-note';
import { usePermissionReadOnly } from '@/components/auth/permission-read-only-context';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { OptionPhotoCropDialog } from '../../products-detail/components/options/option-photo-crop-dialog';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import {
  useReportWork,
  type ReportWork,
  type WorkState,
} from '../../use-report-work';
import {
  PHOTO_TYPES,
  UNREADABLE,
  readCenterSquare,
  refuseFile,
} from '../lib/option-photo-file';
import {
  changePhotosWithUndo,
  describeProgress,
  replacesPhoto,
  usePhotoBatch,
  type ChangeOptions,
} from '../lib/use-photo-batch';
import {
  findValue,
  listPhotoGroups,
  pickPhotoGroup,
  setPhoto,
} from '../model/option-photos';
import { OptionPhotosDialog } from './option-photos-dialog';

export const OPTION_PHOTOS_ID = 'editor-option-photos';

export type OptionPhotosHandle = {
  open: () => void;
  edit: (valueId: string) => void;
  remove: (valueId: string) => void;
};

type Props = {
  ref?: Ref<OptionPhotosHandle>;
  productName: string;
  groups: ProductOptionGroupFormRow[];
  chosenGroupId: string | null;
  onChange: ChangeOptions;
  onGroupChosen: (groupId: string) => void;
  onWorkChange: ReportWork;
};

type Crop = { valueId: string; file: File | null; fileId: string | null };

export function OptionPhotos({
  ref,
  productName,
  groups,
  chosenGroupId,
  onChange,
  onGroupChosen,
  onWorkChange,
}: Props) {
  const blockedReason = usePermissionReadOnly();
  const inputRef = useRef<HTMLInputElement>(null);
  const pickingFor = useRef<string | null>(null);
  const originals = useRef(new Map<string, File>());
  const [open, setOpen] = useState(false);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [isReading, setIsReading] = useState(false);
  const mounted = useRef(false);
  const lastReading = useRef(0);
  const closeCrop = useCallback(() => setCrop(null), []);
  const { batch, choose, changeGroup, move, fill, refuse, discard, upload } =
    usePhotoBatch({
      groups,
      productName,
      onChange,
      onUploaded: (fileId, file) => originals.current.set(fileId, file),
    });
  const usableGroups = listPhotoGroups(groups);
  const group = pickPhotoGroup(
    groups,
    batch?.groupId ?? groupId ?? chosenGroupId
  );
  const isGroupGone =
    batch !== null &&
    !usableGroups.some(({ clientId }) => clientId === batch.groupId);
  const isDialogOpen = open && group !== undefined;
  const failed = batch?.items.filter((item) => item.failed).length ?? 0;
  const progress = batch?.progress ?? null;

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  function readWork(): WorkState {
    if (progress) {
      return 'saving';
    }

    if (failed > 0) {
      return 'failed';
    }

    const hasPhotos = batch !== null && batch.items.length > 0;

    return hasPhotos || crop || isReading ? 'unsaved' : 'settled';
  }

  useReportWork(onWorkChange, readWork());

  function describeLeft(): string {
    if (progress) {
      return `옵션 ${describeProgress(progress)}`;
    }

    if (batch?.items.length === 0) {
      return `넣지 못한 옵션 사진이 ${batch.refused.length}장 있어요.`;
    }

    if (isGroupGone) {
      return '사진을 넣을 옵션이 없어졌어요.';
    }

    return failed > 0
      ? `옵션 사진 ${failed}장을 올리지 못했어요.`
      : '아직 넣지 않은 옵션 사진이 있어요.';
  }

  async function uploadAll() {
    if (await upload()) {
      setOpen(false);
    }
  }

  function retry() {
    if (batch && replacesPhoto(batch.items, groups)) {
      setOpen(true);
    } else {
      void uploadAll();
    }
  }

  function nameOf(valueId: string): string {
    return findValue(groups, valueId)?.displayName.trim() || '이름 없는 값';
  }

  function pickFile(valueId: string) {
    pickingFor.current = valueId;
    inputRef.current?.click();
  }

  function put(valueId: string, photoId: string | null, message: string) {
    let before: string | null = null;
    let isChanged = false;

    onChange((options) => {
      before = findValue(options.groups, valueId)?.imageFileId ?? null;
      const next = setPhoto(options, { valueId, before, after: photoId });
      isChanged = next !== options;

      return next;
    });

    if (isChanged) {
      changePhotosWithUndo(onChange, message, [
        { valueId, before, after: photoId },
      ]);
    }
  }

  useImperativeHandle(ref, () => ({
    open: () => {
      setGroupId(null);
      setOpen(true);
    },
    edit: (valueId) => {
      const photoId = findValue(groups, valueId)?.imageFileId ?? null;
      const file = photoId ? (originals.current.get(photoId) ?? null) : null;

      if (!photoId || (!file && /^(https?:)?\/\//.test(photoId))) {
        pickFile(valueId);
      } else {
        setCrop({ valueId, file, fileId: file ? null : photoId });
      }
    },
    remove: (valueId) =>
      put(valueId, null, `${nameOf(valueId)} 사진을 지웠어요.`),
  }));

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const valueId = pickingFor.current;
    event.target.value = '';

    if (!file || !valueId) {
      return;
    }

    const reading = (lastReading.current += 1);
    setIsReading(true);
    const reason =
      refuseFile(file) ?? ((await readCenterSquare(file)) ? null : UNREADABLE);

    if (!mounted.current || reading !== lastReading.current) {
      return;
    }

    setIsReading(false);

    if (reason) {
      toast.error(reason);
    } else {
      setCrop({ valueId, file, fileId: null });
    }
  }

  function finishCrop(photoId: string) {
    if (!crop || !mounted.current) {
      return;
    }

    const { valueId, file } = crop;
    const before = findValue(groups, valueId)?.imageFileId ?? null;
    const isSame =
      file === null || originals.current.get(before ?? '') === file;

    if (file) {
      originals.current.set(photoId, file);
    }

    put(
      valueId,
      photoId,
      isSame ? '사진을 다시 잘랐어요.' : '사진을 넣었어요.'
    );
  }

  return (
    <>
      {!isDialogOpen && batch && (
        <div
          id={OPTION_PHOTOS_ID}
          tabIndex={-1}
          role={progress ? 'status' : 'alert'}
          className="flex flex-wrap items-center gap-3 rounded-md border px-3.5 py-2.5 text-sm outline-none"
        >
          {progress && <Spinner size="sm" />}
          <p className="font-semibold">{describeLeft()}</p>
          <BlockedNote reason={blockedReason} />
          {group && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setOpen(true)}
            >
              보기
            </Button>
          )}
          {!progress && (
            <>
              {failed > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={blockedReason !== null}
                  onClick={retry}
                >
                  다시 넣기
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" onClick={discard}>
                {batch.items.length === 0 ? '닫기' : '그만두기'}
              </Button>
            </>
          )}
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        hidden
        aria-label="옵션 사진 한 장"
        accept={PHOTO_TYPES.join(',')}
        onChange={(event) => void handleFile(event)}
      />

      {group && (
        <OptionPhotosDialog
          open={open}
          groups={usableGroups}
          group={group}
          batch={batch}
          isGroupGone={isGroupGone}
          onGroupChange={setGroupId}
          onChoose={(files) => choose(files, group.clientId)}
          onNewGroup={changeGroup}
          onMove={move}
          onFill={fill}
          onBroken={refuse}
          onUpload={() => {
            onGroupChosen(group.clientId);
            void uploadAll();
          }}
          onDiscard={() => {
            discard();
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}

      <OptionPhotoCropDialog
        name={crop ? nameOf(crop.valueId) : undefined}
        file={crop?.file}
        fileId={crop?.fileId}
        onClose={closeCrop}
        onCropped={finishCrop}
        onPickOther={crop ? () => pickFile(crop.valueId) : undefined}
      />
    </>
  );
}
