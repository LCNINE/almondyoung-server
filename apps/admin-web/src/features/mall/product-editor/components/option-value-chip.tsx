'use client';

import { memo, type PointerEvent } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, X } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils/ui';
import type { ProductOptionValueFormRow } from '../../products-detail/components/options/product-options-model';
import {
  LIFTED_CLASS,
  MOVE_TRANSITION,
  keepIndex,
  slideOnceOnDrop,
  type DropTarget,
} from '../lib/drag-motion';
import { CheckedInput } from './checked-input';

const CHIP_CLASS =
  'relative flex h-[42px] items-center rounded-md border border-transparent bg-gray-100 text-sm';

const LINE_CLASS =
  "before:absolute before:-inset-y-1 before:z-10 before:w-1 before:rounded-sm before:bg-[#1c84c6] before:content-['']";

type Props = {
  value: ProductOptionValueFormRow;
  dropSide: DropTarget['side'] | null;
  readOnly: boolean;
  onRename: (valueId: string, displayName: string) => string | null;
  onRemove: (value: ProductOptionValueFormRow) => void;
};

export function nameOfValue(value: ProductOptionValueFormRow): string {
  return value.displayName.trim() || '이름 없는 값';
}

export function LiftedValue({ value }: { value: ProductOptionValueFormRow }) {
  return (
    <div className={cn(CHIP_CLASS, LIFTED_CLASS, 'cursor-grabbing bg-white')}>
      <GripVertical className="mx-1.5 size-4 shrink-0 text-gray-500" />
      <span className="truncate">{value.displayName}</span>
    </div>
  );
}

export const OptionValueChip = memo(function OptionValueChip({
  value,
  dropSide,
  readOnly,
  onRename,
  onRemove,
}: Props) {
  const name = nameOfValue(value);
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: value.clientId,
    disabled: readOnly,
    transition: MOVE_TRANSITION,
    animateLayoutChanges: slideOnceOnDrop,
    getNewIndex: keepIndex,
    attributes: { roleDescription: '순서를 바꿀 수 있는 옵션 값' },
  });

  function handlePointerDown(event: PointerEvent<HTMLLIElement>) {
    const { target } = event;

    if (!(target instanceof Element)) {
      return;
    }

    const onHandle = target.closest('[data-drag-handle]') !== null;
    const isEditing =
      target instanceof HTMLInputElement && target === document.activeElement;
    const isBlocked =
      target.closest('[data-no-drag]') !== null ||
      isEditing ||
      (event.pointerType === 'touch' && !onHandle);

    if (!isBlocked) {
      listeners?.onPointerDown(event);
    }
  }

  return (
    <li
      ref={setNodeRef}
      data-option-value={value.clientId}
      data-drop={dropSide ?? undefined}
      style={{
        transform: isDragging ? undefined : CSS.Translate.toString(transform),
        transition,
      }}
      className={cn(
        CHIP_CLASS,
        'focus-within:border-[#1c84c6] focus-within:bg-white motion-reduce:transition-none!',
        !readOnly && 'cursor-grab hover:border-gray-400',
        isDragging && 'opacity-35',
        dropSide && LINE_CLASS,
        dropSide === 'before' && 'before:-left-[7px]',
        dropSide === 'after' && 'before:-right-[7px]'
      )}
      onPointerDown={readOnly ? undefined : handlePointerDown}
    >
      {!readOnly && (
        <button
          ref={setActivatorNodeRef}
          type="button"
          data-drag-handle
          className="grid h-full shrink-0 cursor-grab touch-none place-items-center px-1.5 text-gray-500 hover:text-gray-900"
          {...attributes}
          aria-label={`${name} 순서 바꾸기`}
          onKeyDown={(event) => listeners?.onKeyDown(event)}
        >
          <GripVertical className="size-4" />
        </button>
      )}

      <CheckedInput
        value={value.displayName}
        readOnly={readOnly}
        aria-label={`옵션 이름 ${name}`}
        aria-invalid={!value.displayName.trim()}
        className={cn(
          'h-8 flex-1 truncate border-0 bg-transparent px-1 shadow-none focus-visible:ring-0',
          readOnly ? 'px-3' : 'cursor-grab focus:cursor-text'
        )}
        onWrite={(text) => onRename(value.clientId, text)}
        onRefused={(reason) => toast.error(reason)}
      />

      {!readOnly && (
        <button
          type="button"
          data-no-drag
          aria-label={`${name} 지우기`}
          className="grid h-full w-8 shrink-0 cursor-pointer place-items-center text-gray-500 hover:text-gray-900"
          onClick={() => onRemove(value)}
        >
          <X className="size-3.5" />
        </button>
      )}
    </li>
  );
});
