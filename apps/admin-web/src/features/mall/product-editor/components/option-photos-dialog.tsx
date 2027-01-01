'use client';

import { useId, useRef, useState, type DragEvent } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { BlockedNote } from '@/components/auth/blocked-note';
import { usePermissionReadOnly } from '@/components/auth/permission-read-only-context';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils/ui';
import type {
  ProductOptionGroupFormRow,
  ProductOptionValueFormRow,
} from '../../products-detail/components/options/product-options-model';
import { PHOTO_TYPES } from '../lib/option-photo-file';
import { describeProgress, type PhotoBatch } from '../lib/use-photo-batch';
import { sortedValues } from '../model/option-edits';
import { PhotoArranger } from './photo-arranger';

type Props = {
  open: boolean;
  groups: ProductOptionGroupFormRow[];
  group: ProductOptionGroupFormRow;
  batch: PhotoBatch | null;
  isGroupGone: boolean;
  onGroupChange: (groupId: string) => void;
  onChoose: (files: File[]) => void;
  onNewGroup: (groupId: string) => void;
  onMove: (photoId: string, valueId: string | null) => void;
  onFill: (emptyValueIds: string[]) => void;
  onBroken: (photoId: string) => void;
  onUpload: () => void;
  onDiscard: () => void;
  onClose: () => void;
};

function KindSelect({
  groups,
  value,
  emptyLabel,
  onChange,
}: {
  groups: ProductOptionGroupFormRow[];
  value: string;
  emptyLabel?: string;
  onChange: (groupId: string) => void;
}) {
  const id = useId();

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>어느 옵션에 넣을까요?</Label>
      <select
        id={id}
        value={value}
        className="h-10 w-full cursor-pointer rounded-md border border-input bg-white px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onChange={(event) => onChange(event.target.value)}
      >
        {emptyLabel && (
          <option value="" disabled>
            {emptyLabel}
          </option>
        )}
        {groups.map((item) => (
          <option key={item.clientId} value={item.clientId}>
            {item.displayName.trim() || '이름 없음'}
          </option>
        ))}
      </select>
    </div>
  );
}

function ChooseStep({
  groups,
  group,
  onGroupChange,
  onChoose,
  onClose,
}: Pick<Props, 'groups' | 'group' | 'onGroupChange' | 'onChoose' | 'onClose'>) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isOver, setIsOver] = useState(false);
  const [first] = sortedValues(group);
  const number = /^\d+/.exec(first?.displayName.trim() ?? '')?.[0];

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setIsOver(false);
    onChoose([...event.dataTransfer.files]);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>사진 여러 장 올리기</DialogTitle>
        <DialogDescription>
          파일 이름에 {number && '번호나 '}옵션 이름이 있으면 맞는 곳에 알아서
          들어가요. 못 찾은 사진은 다음 화면에서 직접 고를 수 있어요.
        </DialogDescription>
      </DialogHeader>

      <div
        data-dialog-body
        className="-mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1 py-0.5"
      >
        {groups.length > 1 && (
          <KindSelect
            groups={groups}
            value={group.clientId}
            onChange={onGroupChange}
          />
        )}

        <div
          data-photo-drop
          className={cn(
            'flex shrink-0 flex-col gap-2 rounded-lg border border-dashed border-gray-400 p-3.5 text-sm',
            isOver && 'border-[#1c84c6] bg-[#f1f7fb]'
          )}
          onDragOver={(event) => {
            event.preventDefault();
            setIsOver(true);
          }}
          onDragLeave={() => setIsOver(false)}
          onDrop={handleDrop}
        >
          <p className="text-gray-500">사진을 여기에 끌어다 놓아도 돼요.</p>
          {first && (
            <p className="rounded-md bg-gray-100 px-3.5 py-3 font-semibold break-words">
              {number ?? first.displayName}.jpg → {first.displayName}
            </p>
          )}
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        aria-label="옵션 사진 파일"
        accept={PHOTO_TYPES.join(',')}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          onChoose(files);
        }}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          취소
        </Button>
        <Button type="button" onClick={() => inputRef.current?.click()}>
          사진 고르기
        </Button>
      </DialogFooter>
    </>
  );
}

function listNames(values: ProductOptionValueFormRow[]): string {
  return values
    .map((value) => value.displayName.trim() || '이름 없는 값')
    .join(', ');
}

function NewGroupStep({
  groups,
  onNewGroup,
  onDiscard,
}: Pick<Props, 'groups' | 'onNewGroup' | 'onDiscard'>) {
  const [chosenId, setChosenId] = useState('');
  const isChosen = groups.some(({ clientId }) => clientId === chosenId);

  return (
    <>
      <DialogHeader>
        <DialogTitle>사진을 넣을 옵션이 없어졌어요</DialogTitle>
        <DialogDescription>
          다른 옵션을 고르면 파일 이름으로 자리를 다시 찾아요.
        </DialogDescription>
      </DialogHeader>
      <KindSelect
        groups={groups}
        value={isChosen ? chosenId : ''}
        emptyLabel="골라 주세요"
        onChange={setChosenId}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDiscard}>
          그만두기
        </Button>
        <Button
          type="button"
          disabled={!isChosen}
          onClick={() => onNewGroup(chosenId)}
        >
          이 옵션에 넣기
        </Button>
      </DialogFooter>
    </>
  );
}

export function OptionPhotosDialog({
  open,
  groups,
  group,
  batch: latestBatch,
  isGroupGone,
  onGroupChange,
  onChoose,
  onNewGroup,
  onMove,
  onFill,
  onBroken,
  onUpload,
  onDiscard,
  onClose,
}: Props) {
  const blockedReason = usePermissionReadOnly();
  const [batch, setBatch] = useState(latestBatch);
  const isDragging = useRef(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  if (open && batch !== latestBatch) {
    setBatch(latestBatch);
  }

  const values = sortedValues(group);
  const placedIds = new Set(batch?.items.map((item) => item.valueId));
  const placed = batch?.items.filter((item) => item.valueId !== null) ?? [];
  const failed = placed.filter((item) => item.failed).length;
  const loose = (batch?.items.length ?? 0) - placed.length;
  const replaced = values.filter(
    (value) => value.imageFileId && placedIds.has(value.clientId)
  );
  const progress = batch?.progress ?? null;

  function requestClose() {
    if (batch && batch.items.length > 0 && !progress && failed === 0) {
      setAsking(true);
    } else if (batch && !progress && failed === 0) {
      onDiscard();
    } else {
      onClose();
    }
  }

  function readTitle(): string {
    if (progress) {
      return describeProgress(progress);
    }

    if (batch?.items.length === 0) {
      return `넣지 못한 사진이 ${batch.refused.length}장 있어요`;
    }

    if (failed > 0) {
      return `사진 ${failed}장을 올리지 못했어요`;
    }

    return `${batch?.items.length ?? 0}장 중 ${placed.length}장을 넣을 거예요`;
  }

  function readGuide(): string {
    if (progress) {
      return '창을 닫아도 계속 올려요. 이 상품 화면은 열어 두세요.';
    }

    if (batch?.items.length === 0) {
      return '이유를 확인하고 다른 사진으로 다시 골라 주세요.';
    }

    if (failed > 0) {
      return '올라간 사진은 넣었어요. 남은 사진만 다시 넣을 수 있어요.';
    }

    return '사진을 끌어서 다른 옵션에 놓으면 자리가 바뀌어요. 하나씩 눌러서 옮겨도 돼요.';
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
      <DialogContent
        className={cn(
          'top-[5svh] flex max-h-[90svh] translate-y-0 flex-col overflow-y-auto',
          batch && !isGroupGone && 'sm:max-w-[680px]'
        )}
        onEscapeKeyDown={(event) => {
          if (isDragging.current) {
            event.preventDefault();
          } else if (pickedId) {
            event.preventDefault();
            setPickedId(null);
          }
        }}
      >
        {batch && isGroupGone && !progress && batch.items.length > 0 ? (
          <NewGroupStep
            groups={groups}
            onNewGroup={onNewGroup}
            onDiscard={onDiscard}
          />
        ) : batch ? (
          <>
            <DialogHeader>
              <DialogTitle aria-live="polite">{readTitle()}</DialogTitle>
              <DialogDescription>{readGuide()}</DialogDescription>
            </DialogHeader>
            <PhotoArranger
              batch={batch}
              values={values}
              pickedId={pickedId}
              onPick={setPickedId}
              onMove={onMove}
              onFill={onFill}
              onBroken={onBroken}
              onDraggingChange={(next) => {
                isDragging.current = next;
              }}
            />
            {!progress && placed.length > 0 && loose > 0 && (
              <p className="text-sm">
                아직 안 넣은 사진 {loose}장은 빼고 넣어요.
              </p>
            )}
            {!progress && replaced.length > 0 && (
              <p className="max-h-16 shrink-0 overflow-y-auto text-sm break-words">
                이미 사진이 있던 옵션 {replaced.length}개는 새 사진으로
                바뀌어요. {listNames(replaced)}
              </p>
            )}
            <BlockedNote reason={blockedReason} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={requestClose}>
                {progress || failed > 0 || batch.items.length === 0
                  ? '닫기'
                  : '취소'}
              </Button>
              {batch.items.length > 0 && (
                <Button
                  type="button"
                  disabled={
                    progress !== null ||
                    placed.length === 0 ||
                    blockedReason !== null
                  }
                  onClick={() => {
                    setPickedId(null);
                    onUpload();
                  }}
                >
                  {progress && <Spinner size="sm" />}
                  {progress
                    ? '올리는 중'
                    : `사진 ${placed.length}장 ${failed > 0 ? '다시 ' : ''}넣기`}
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <ChooseStep
            groups={groups}
            group={group}
            onGroupChange={onGroupChange}
            onChoose={onChoose}
            onClose={onClose}
          />
        )}

        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                고른 사진을 넣지 않고 닫을까요?
              </AlertDialogTitle>
              <AlertDialogDescription>
                다시 넣으려면 사진을 처음부터 골라야 해요.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>계속 고르기</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setPickedId(null);
                  onDiscard();
                }}
              >
                넣지 않고 닫기
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
