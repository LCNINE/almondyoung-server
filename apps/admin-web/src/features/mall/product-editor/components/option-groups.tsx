'use client';

import {
  memo,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { DndContext, DragOverlay, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { ChevronUp } from 'lucide-react';
import { toast } from 'sonner';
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
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useInViewport } from '@/lib/hooks/use-in-viewport';
import { shouldShowFloatingCollapse } from '../../products-detail/components/description/product-description-floating-collapse';
import type {
  ProductOptionGroupFormRow,
  ProductOptionValueFormRow,
} from '../../products-detail/components/options/product-options-model';
import {
  DRAG_INSTRUCTIONS,
  DRAG_MEASURING,
  DROP_ANIMATION,
  describeDrag,
  detectNearest,
  keepInPlace,
  prefersReducedMotion,
  readDropIndex,
  readDropTarget,
  useDragSensors,
  type DropTarget,
} from '../lib/drag-motion';
import {
  describeCombination,
  findExample,
  namesOfGroups,
  withObject,
} from '../model/option-copy';
import {
  GROUP_LIMIT,
  addGroup,
  addValues,
  findNewNames,
  isSortedByName,
  placeValue,
  removeGroup,
  removeValue,
  renameGroup,
  renameValue,
  reorderValues,
  restoreGroup,
  restoreValue,
  sortValues,
  sortedValues,
  type Options,
} from '../model/option-edits';
import { bySortOrder, splitOptionInput } from '../model/option-values';
import { LiftedValue, OptionValueChip, nameOfValue } from './option-value-chip';

const COLLAPSE_ABOVE = 15;
const COLLAPSED_COUNT = 8;
const SORTABLE_FROM = 3;
const TOLD_FROM = 3;

type ChangeOptions = (change: (options: Options) => Options) => void;

type Props = {
  groups: ProductOptionGroupFormRow[];
  readOnly: boolean;
  onChange: ChangeOptions;
};

function tell(message: string, undo: () => void) {
  toast(message, { action: { label: '되돌리기', onClick: undo } });
}

function removeWithUndo(
  onChange: ChangeOptions,
  message: string,
  remove: (options: Options) => Options,
  restore: (current: Options, before: Options) => Options | null
) {
  let before: Options | null = null;

  onChange((options) => {
    before = options;

    return remove(options);
  });

  tell(message, () =>
    onChange((current) => {
      const restored = before && restore(current, before);

      if (!restored) {
        toast.error('그 사이 옵션이 바뀌어서 되돌리지 못했어요.');
      }

      return restored ?? current;
    })
  );
}

function AddValues({
  group,
  labelId,
  placeholder,
  onAdd,
}: {
  group: ProductOptionGroupFormRow;
  labelId: string;
  placeholder: string;
  onAdd: (names: string[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const enterWhileComposing = useRef(false);
  const [text, setText] = useState('');

  function add(value: string) {
    const names = splitOptionInput(value);
    setText('');
    inputRef.current?.focus();

    if (names.length === 0) {
      return;
    }

    if (findNewNames(group, names).length === 0) {
      toast('이미 있는 옵션 값이에요.');

      return;
    }

    onAdd(names);
  }

  function write(value: string, isComposing: boolean) {
    const comma = value.lastIndexOf(',');

    if (comma < 0 || isComposing) {
      setText(value);

      return;
    }

    add(value.slice(0, comma));
    setText(value.slice(comma + 1).trimStart());
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') {
      return;
    }

    if (event.nativeEvent.isComposing) {
      enterWhileComposing.current = true;

      return;
    }

    event.preventDefault();
    add(event.currentTarget.value);
  }

  function handleCompositionEnd() {
    const shouldAdd = enterWhileComposing.current;
    enterWhileComposing.current = false;

    setTimeout(() => {
      const value = inputRef.current?.value ?? '';

      if (shouldAdd && value.trim()) {
        add(value);
      } else if (value.includes(',')) {
        write(value, false);
      }
    });
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData('text');

    if (/[,\r\n\t]/.test(pasted.trim())) {
      event.preventDefault();
      add(pasted.replace(/\r/g, '\n'));
      setText(text);
    }
  }

  return (
    <div className="col-span-full flex max-w-[340px] gap-1.5">
      <Input
        ref={inputRef}
        value={text}
        placeholder={placeholder}
        aria-labelledby={labelId}
        autoComplete="off"
        className="h-10 bg-white"
        onChange={(event) =>
          write(
            event.target.value,
            event.nativeEvent instanceof InputEvent &&
              event.nativeEvent.isComposing
          )
        }
        onKeyDown={handleKeyDown}
        onCompositionEnd={handleCompositionEnd}
        onPaste={handlePaste}
      />
      <Button
        type="button"
        className="h-10"
        variant={text.trim() ? 'default' : 'outline'}
        onClick={() => add(text)}
      >
        추가
      </Button>
    </div>
  );
}

type GroupProps = {
  group: ProductOptionGroupFormRow;
  title: string;
  namePlaceholder: string;
  valuePlaceholder: string;
  expanded: boolean;
  readOnly: boolean;
  onExpand: (groupId: string | null) => void;
  onChange: ChangeOptions;
};

const OptionGroup = memo(function OptionGroup({
  group,
  title,
  namePlaceholder,
  valuePlaceholder,
  expanded,
  readOnly,
  onExpand,
  onChange,
}: GroupProps) {
  const { clientId: groupId } = group;
  const nameId = useId();
  const countId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sensors = useDragSensors();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [isMotionReduced, setIsMotionReduced] = useState(false);
  const [asking, setAsking] = useState(false);
  const name = group.displayName.trim();
  const values = useMemo(() => sortedValues(group), [group]);
  const foldable = values.length > COLLAPSE_ABOVE;
  const open = foldable && expanded;
  const visible = foldable && !open ? values.slice(0, COLLAPSED_COUNT) : values;
  const idList = visible.map((value) => value.clientId).join('|');
  const ids = useMemo(() => idList.split('|').filter(Boolean), [idList]);
  const active = values.find((value) => value.clientId === activeId);
  const cardVisible = useInViewport(cardRef, { enabled: open });
  const toggleVisible = useInViewport(toggleRef, {
    threshold: 1,
    enabled: open,
  });
  const showFloatingCollapse = shouldShowFloatingCollapse({
    open,
    contentVisible: cardVisible,
    triggerFullyVisible: toggleVisible,
  });

  const rename = useCallback(
    (valueId: string, displayName: string) =>
      onChange((options) =>
        renameValue(options, groupId, valueId, displayName)
      ),
    [groupId, onChange]
  );

  const remove = useCallback(
    (value: ProductOptionValueFormRow) =>
      removeWithUndo(
        onChange,
        `${nameOfValue(value)} 옵션을 지웠어요.`,
        (options) => removeValue(options, groupId, value.clientId),
        (current, before) =>
          restoreValue(current, before, groupId, value.clientId)
      ),
    [groupId, onChange]
  );

  function nameOf(id: string | number) {
    const value = values.find((item) => item.clientId === id);

    return value ? nameOfValue(value) : '';
  }

  function add(names: string[]) {
    const added = findNewNames(group, names).length;

    onChange((options) => addValues(options, groupId, names));

    if (
      added >= TOLD_FROM ||
      (values.length + added > COLLAPSE_ABOVE && !open)
    ) {
      toast(`옵션 값 ${added}개를 넣었어요.`);
    }
  }

  function sortByName() {
    const before = values.map((value) => value.clientId);

    if (isSortedByName(values)) {
      toast('이미 이름순이에요.');

      return;
    }

    onChange((options) => sortValues(options, groupId));
    tell('이름순으로 정렬했어요.', () =>
      onChange((options) => reorderValues(options, groupId, before))
    );
  }

  function removeWholeGroup() {
    setAsking(false);
    removeWithUndo(
      onChange,
      '옵션 종류를 지웠어요.',
      (options) => removeGroup(options, groupId),
      (current, before) => restoreGroup(current, before, groupId)
    );
  }

  function stopDragging() {
    setActiveId(null);
    setTarget(null);
  }

  function handleDragEnd({ active: dragged, collisions }: DragEndEvent) {
    const from = ids.indexOf(`${dragged.id}`);
    const to = readDropIndex(ids, dragged.id, readDropTarget(collisions));
    stopDragging();

    if (to === null) {
      return;
    }

    const valueId = ids[from];
    const others = ids.filter((id) => id !== valueId);
    const place = to === 0 ? '맨 앞으로' : `${nameOf(others[to - 1])} 뒤로`;

    onChange((options) => placeValue(options, groupId, valueId, to));
    tell(`${withObject(nameOf(valueId))} ${place} 옮겼어요.`, () =>
      onChange((options) => placeValue(options, groupId, valueId, from))
    );
  }

  function collapse() {
    onExpand(null);
    cardRef.current?.scrollIntoView({ block: 'start' });
  }

  return (
    <div
      ref={cardRef}
      className="grid scroll-mt-24 items-start gap-4 rounded-lg border border-gray-300 p-3.5 sm:grid-cols-[150px_minmax(0,1fr)_auto]"
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor={nameId}>{title}</Label>
        <Input
          id={nameId}
          value={group.displayName}
          readOnly={readOnly}
          placeholder={namePlaceholder}
          className="h-10"
          onChange={(event) => {
            const { value } = event.target;
            onChange((options) => renameGroup(options, groupId, value));
          }}
        />
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span id={countId} className="leading-none font-medium">
            {name || '옵션'} 값{values.length > 0 && ` ${values.length}개`}
          </span>
          {!readOnly && values.length >= SORTABLE_FROM && (
            <button
              type="button"
              className="cursor-pointer leading-none font-medium text-[#14699f] hover:underline"
              onClick={sortByName}
            >
              이름순으로 정렬
            </button>
          )}
        </div>

        <DndContext
          sensors={sensors}
          collisionDetection={detectNearest}
          measuring={DRAG_MEASURING}
          accessibility={{
            announcements: describeDrag(nameOf),
            screenReaderInstructions: DRAG_INSTRUCTIONS,
          }}
          onDragStart={({ active: dragged, activatorEvent }) => {
            if (
              !(activatorEvent instanceof window.KeyboardEvent) &&
              document.activeElement instanceof HTMLElement
            ) {
              document.activeElement.blur();
            }

            setIsMotionReduced(prefersReducedMotion());
            setActiveId(`${dragged.id}`);
          }}
          onDragMove={({ active: dragged, collisions }) => {
            const next = readDropTarget(collisions);
            const moves = readDropIndex(ids, dragged.id, next) !== null;

            setTarget((current) => {
              if (!moves || !next) {
                return null;
              }

              return current?.id === next.id && current.side === next.side
                ? current
                : next;
            });
          }}
          onDragCancel={stopDragging}
          onDragEnd={handleDragEnd}
        >
          <SortableContext items={ids} strategy={keepInPlace}>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(166px,1fr))] gap-2 empty:hidden">
              {visible.map((value) => (
                <OptionValueChip
                  key={value.clientId}
                  value={value}
                  dropSide={target?.id === value.clientId ? target.side : null}
                  readOnly={readOnly}
                  onRename={rename}
                  onRemove={remove}
                />
              ))}
            </ul>
          </SortableContext>
          <DragOverlay dropAnimation={isMotionReduced ? null : DROP_ANIMATION}>
            {active && <LiftedValue value={active} />}
          </DragOverlay>
        </DndContext>

        {foldable && (
          <Button
            ref={toggleRef}
            type="button"
            variant="outline"
            className="h-10 self-start"
            onClick={() => (open ? collapse() : onExpand(groupId))}
          >
            {open
              ? '옵션 값 접기'
              : `${values.length - COLLAPSED_COUNT}개 더 보기`}
          </Button>
        )}

        {!readOnly && (
          <AddValues
            group={group}
            labelId={countId}
            placeholder={valuePlaceholder}
            onAdd={add}
          />
        )}
      </div>

      {!readOnly && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() =>
            values.length > 0 ? setAsking(true) : removeWholeGroup()
          }
        >
          종류 지우기
        </Button>
      )}

      {showFloatingCollapse && (
        <Button
          type="button"
          variant="outline"
          className="fixed bottom-20 left-1/2 z-40 -translate-x-1/2 shadow-lg"
          onClick={collapse}
        >
          <ChevronUp className="size-4" />
          옵션 값 접기
        </Button>
      )}

      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 옵션 값을 모두 지울까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {name ? `${name}에 넣은 ` : ''}옵션 값 {values.length}개가 모두
              사라져요. 이 옵션에 넣은 가격, 재고 연결, 사진도 같이 사라질 수
              있어요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={removeWholeGroup}
            >
              모두 지우기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});

export const OptionGroups = memo(function OptionGroups({
  groups: unsortedGroups,
  readOnly,
  onChange,
}: Props) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const groups = [...unsortedGroups].sort(bySortOrder);
  const combination = describeCombination(groups);
  const names = namesOfGroups(groups);
  const nextExample = findExample([...names, ''], groups.length);
  const canAddGroup =
    !readOnly &&
    groups.length < GROUP_LIMIT &&
    groups.every((group) => group.values.length > 0);

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group, index) => {
        const example = findExample(names, index);

        return (
          <OptionGroup
            key={group.clientId}
            group={group}
            title={groups.length > 1 ? `옵션 종류 ${index + 1}` : '옵션 종류'}
            namePlaceholder={`예: ${example?.name ?? '색상'}`}
            valuePlaceholder={`${group.displayName.trim() || '옵션'} 값 쓰기${example ? ` (예: ${example.values})` : ''}`}
            expanded={expandedId === group.clientId}
            readOnly={readOnly}
            onExpand={setExpandedId}
            onChange={onChange}
          />
        );
      })}

      {combination && <p className="text-sm font-medium">{combination}</p>}

      {!readOnly && groups.length > 0 && (
        <p className="text-sm text-gray-500">
          엑셀에서 여러 줄을 복사해 붙여넣거나 쉼표로 나누면 한 번에 들어가요.
          옵션 값을 끌면 순서가, 누르면 이름이 바뀌어요. 쇼핑몰에도 이 순서로
          보여요.
        </p>
      )}

      {canAddGroup && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onChange(addGroup)}
        >
          {groups.length === 0
            ? '옵션 만들기'
            : `다른 옵션 종류 더하기${nextExample ? ` (예: ${nextExample.name})` : ''}`}
        </Button>
      )}
    </div>
  );
});
