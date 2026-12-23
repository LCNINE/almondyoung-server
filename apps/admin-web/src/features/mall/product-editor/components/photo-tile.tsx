'use client';

import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { cn } from '@/lib/utils/ui';
import type { ChosenPhoto } from '../lib/use-photo-batch';

type TileProps = {
  name: string;
  spotId: string;
  item?: ChosenPhoto;
  savedUrl?: string | null;
  picked: boolean;
  over: boolean;
  away: boolean;
  disabled: boolean;
  onPress: () => void;
  onBroken: (photoId: string) => void;
  children?: ReactNode;
};

const IMAGE_CLASS = 'block size-full object-cover';

export function PhotoImage({
  src,
  onError,
}: {
  src: string;
  onError?: () => void;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      draggable={false}
      decoding="async"
      className={IMAGE_CLASS}
      onError={onError}
    />
  );
}

export function PhotoTile({
  name,
  spotId,
  item,
  savedUrl,
  picked,
  over,
  away,
  disabled,
  onPress,
  onBroken,
  children,
}: TileProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } =
    useDraggable({
      id: item?.id ?? `empty-${spotId}`,
      disabled: disabled || !item,
      attributes: { roleDescription: '옮길 수 있는 사진' },
    });
  const canDrag = !disabled && item !== undefined;
  const url = item?.url ?? savedUrl;

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== 'touch') {
      listeners?.onPointerDown(event);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (canDrag && event.code === 'Space') {
      event.currentTarget.scrollIntoView({ block: 'nearest' });
    }

    listeners?.onKeyDown(event);
  }

  function handleKeyUp(event: KeyboardEvent<HTMLButtonElement>) {
    if (canDrag && event.code === 'Space') {
      event.preventDefault();
    }
  }

  function readLabel(): string {
    if (!item) {
      return `${name}, ${savedUrl ? '지금 사진' : '사진 없음'}`;
    }

    const label = `${name}, ${item.file.name.normalize('NFC')}`;

    return savedUrl ? `${label}, 지금 사진이 바뀌어요` : label;
  }

  return (
    <button
      ref={setActivatorNodeRef}
      type="button"
      {...(canDrag && attributes)}
      data-photo-tile={item?.id}
      aria-label={readLabel()}
      aria-pressed={picked}
      aria-disabled={disabled}
      className={cn(
        'block w-full rounded-lg p-1 text-center outline-2 outline-transparent select-none focus-visible:outline-[#1c84c6]',
        !disabled && 'cursor-pointer hover:bg-gray-100',
        !disabled && item && 'cursor-grab',
        (picked || over) && 'bg-[#f1f7fb] outline-[#1c84c6]'
      )}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onClick={() => !disabled && onPress()}
    >
      <span
        ref={setNodeRef}
        data-photo-spot={spotId}
        className={cn(
          'grid aspect-square place-items-center overflow-hidden rounded-md border bg-white text-sm text-gray-500',
          !url && 'border-dashed border-gray-400',
          isDragging && 'opacity-35',
          away && '[&_img]:invisible'
        )}
      >
        {url ? (
          <PhotoImage
            src={url}
            onError={item ? () => onBroken(item.id) : undefined}
          />
        ) : (
          '사진 없음'
        )}
      </span>
      <span className="mt-1 block text-[13px] leading-snug font-semibold break-words">
        {name}
      </span>
      {children}
    </button>
  );
}

export function PhotoSlot(props: TileProps) {
  const { setNodeRef } = useDroppable({
    id: props.spotId,
    disabled: props.disabled,
  });

  return (
    <li ref={setNodeRef} data-photo-slot={props.spotId}>
      <PhotoTile {...props} />
    </li>
  );
}
