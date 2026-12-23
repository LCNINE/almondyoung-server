'use client';

import {
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type Ref,
} from 'react';
import { toast } from 'sonner';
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
  const inputRef = useRef<HTMLInputElement>(null);
  const pickingFor = useRef<string | null>(null);
  const originals = useRef(new Map<string, File>());
  const [open, setOpen] = useState(false);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const closeCrop = useCallback(() => setCrop(null), []);
  const { batch, choose, move, fill, refuse, discard, upload } = usePhotoBatch({
    groups,
    productName,
    onChange,
    onUploaded: (fileId, file) => originals.current.set(fileId, file),
  });
  const group = pickPhotoGroup(
    groups,
    batch?.groupId ?? groupId ?? chosenGroupId
  );
  const failed = batch?.items.filter((item) => item.failed).length ?? 0;
  const progress = batch?.progress ?? null;

  function readWork(): WorkState {
    if (progress) {
      return 'saving';
    }

    if (failed > 0) {
      return 'failed';
    }

    return batch || crop ? 'unsaved' : 'settled';
  }

  useReportWork(onWorkChange, readWork());

  function describeLeft(): string {
    if (progress) {
      return `옵션 사진 ${progress.total}장 중 ${progress.done}장을 올렸어요.`;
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

    const reason =
      refuseFile(file) ?? ((await readCenterSquare(file)) ? null : UNREADABLE);

    if (reason) {
      toast.error(reason);
    } else {
      setCrop({ valueId, file, fileId: null });
    }
  }

  function finishCrop(photoId: string) {
    if (!crop) {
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
      {!open && batch && (
        <div
          id={OPTION_PHOTOS_ID}
          tabIndex={-1}
          role={progress ? 'status' : 'alert'}
          className="flex flex-wrap items-center gap-3 rounded-md border px-3.5 py-2.5 text-sm outline-none"
        >
          {progress && <Spinner size="sm" />}
          <p className="font-semibold">{describeLeft()}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setOpen(true)}
          >
            보기
          </Button>
          {!progress && (
            <>
              {failed > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void uploadAll()}
                >
                  다시 넣기
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" onClick={discard}>
                그만두기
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
          groups={listPhotoGroups(groups)}
          group={group}
          batch={batch}
          onGroupChange={setGroupId}
          onChoose={(files) => choose(files, group.clientId)}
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
