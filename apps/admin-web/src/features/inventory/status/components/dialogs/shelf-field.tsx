'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { LIST_INPUT } from '@/components/common/list-styles';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/popover';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCreateShelf,
  useLocations,
  useSkuWarehouseStock,
} from '@/lib/services/inventory';
import type { ShelfDto, UsualShelfDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import {
  isUsualUnread,
  useExactShelf,
  useFindShelf,
  useShelfPlace,
  useShelfSearch,
  usualShelf,
} from '../../hooks/use-shelves';
import {
  parseShelfCode,
  shelfSearchTerm,
  shelfText,
  withParticle,
} from '../../utils/shelf-code';
import { numberText } from '../../utils/stock-row';
import {
  INVALID_CELL,
  refusalText,
  stockErrorText,
} from '../../utils/stock-write';

const MAX_FOUND = 7;
const NO_PROBLEM = { owner: '', said: '' };

type ShelfSku = UsualShelfDto & { skuId: string };

type Option =
  | { kind: 'shelf'; key: string; shelf: ShelfDto; note: string }
  | { kind: 'make'; key: string; code: string };

function hintOf(
  sku: ShelfSku,
  value: ShelfDto | null,
  text: string,
  created: boolean
) {
  if (isUsualUnread(sku)) return '정해진 선반을 읽지 못했어요';

  const usual = usualShelf(sku);

  if (usual && value?.id === usual.id) return '정해진 선반';
  if (value && created) return '새로 만든 선반';

  if (usual) {
    return text.trim() ? `원래 선반 ${usual.code}` : '선반을 적어 주세요';
  }

  if (value) return sku.canRememberUsual ? '이 상품의 선반으로 기억해요' : '';

  return text.trim() ? '' : '정해진 선반이 없어요. 비워 두면 적치에 남아요';
}

/** 글자를 고치면 `onText`, 등록된 선반이 정해지면 `onPick`. 부모는 `onText` 에서 고른 선반을 비운다. */
export function ShelfField({
  sku,
  warehouseId,
  label,
  value,
  text,
  invalid = false,
  disabled = false,
  onText,
  onPick,
  onDone,
}: {
  sku: ShelfSku;
  warehouseId: string;
  label: string;
  value: ShelfDto | null;
  text: string;
  invalid?: boolean;
  disabled?: boolean;
  onText: (text: string) => void;
  /** `chosen` 은 Enter 나 목록으로 골랐다는 뜻이다. 칸을 떠나며 찾아진 것은 false */
  onPick: (shelf: ShelfDto, chosen: boolean) => void;
  onDone: () => void;
}) {
  const { canRun } = usePermissionCheck();
  const canCreate = canRun(useCreateShelf);
  const create = useCreateShelf();
  const findShelf = useFindShelf();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const owner = JSON.stringify([warehouseId, sku.skuId, text]);
  const latestOwner = useRef(owner);
  const making = useRef(false);
  const turn = useRef(0);
  const [opened, setOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [problem, setProblem] = useState(NO_PROBLEM);

  latestOwner.current = owner;

  useEffect(
    () => () => {
      turn.current += 1;
    },
    []
  );

  const open = opened && !disabled;
  const error = problem.owner === owner ? problem.said : '';
  const typing = !value && text.trim() !== '';
  const at = open ? warehouseId : '';
  const stock = useSkuWarehouseStock(sku.skuId, at);
  const system = useLocations(at, { isSystem: true, limit: 100 });
  const search = useShelfSearch(at, typing ? shelfSearchTerm(text) : '');

  const usual = usualShelf(sku);
  const inStock = new Map<string, ShelfDto & { quantity: number }>();

  if (stock.data && system.data) {
    const systemIds = new Set(system.data.items.map((row) => row.id));

    for (const row of stock.data.details) {
      if (
        !row.locationCode ||
        row.stockState !== 'ON_HAND' ||
        systemIds.has(row.locationId)
      ) {
        continue;
      }

      inStock.set(row.locationId, {
        id: row.locationId,
        code: row.locationCode,
        quantity: (inStock.get(row.locationId)?.quantity ?? 0) + row.quantity,
      });
    }
  }

  const optionOf = ({ id: shelfId, code }: ShelfDto): Option => {
    const quantity = inStock.get(shelfId)?.quantity ?? 0;
    const stockNote = quantity > 0 ? `지금 ${numberText(quantity)}개 있음` : '';

    return {
      kind: 'shelf',
      key: shelfId,
      shelf: { id: shelfId, code },
      note: shelfId === usual?.id ? '정해진 선반' : stockNote,
    };
  };

  const parsed = parseShelfCode(text);
  const settled = typing && search.isSuccess;
  const found: ShelfDto[] = settled ? search.data.items : [];
  const complete = settled && search.data.total <= found.length;
  const listed =
    found.find((row) => row.code === shelfText(text)) ??
    found.find((row) => row.code === parsed);
  // 검색 결과가 한 쪽을 넘으면 정확히 맞는 선반이 뒤 쪽에 있을 수 있다.
  const needsBeyond = settled && parsed !== null && !listed && !complete;
  const beyond = useExactShelf(warehouseId, text, open && needsBeyond);
  const foundBeyond = needsBeyond && beyond.isSuccess && !beyond.isFetching;
  const exact = listed ?? (foundBeyond ? beyond.data : null);
  const missing =
    settled && !exact && (complete || foundBeyond) ? parsed : null;
  const spot = useShelfPlace(at, canCreate ? missing : null);

  const options: Option[] = typing
    ? [
        ...(exact ? [exact] : []),
        ...found.filter((row) => row.id !== exact?.id),
      ]
        .slice(0, MAX_FOUND)
        .map(optionOf)
    : [
        ...(usual ? [usual] : []),
        ...[...inStock.values()].filter(
          (row) => row.quantity > 0 && row.id !== usual?.id
        ),
      ].map(optionOf);

  if (canCreate && missing && spot.hasColumn && spot.hasRack !== undefined) {
    options.push({ kind: 'make', key: `make:${missing}`, code: missing });
  }

  const guide = () => {
    if (!typing) {
      return options.length > 0
        ? '다른 선반은 번호를 적거나 찍어 주세요'
        : '선반 번호를 적거나 찍어 주세요';
    }

    if (search.isError) return stockErrorText(search.error);
    if (needsBeyond && beyond.error) return stockErrorText(beyond.error);
    if (!settled) return '';

    if (!canCreate) {
      return missing || found.length === 0
        ? '없는 선반이에요. 관리자에게 요청해 주세요'
        : '';
    }

    if (!missing) {
      return found.length > 0
        ? ''
        : '없는 선반이에요. A-01-02처럼 끝까지 적으면 새로 만들 수 있어요';
    }

    if (spot.error) return stockErrorText(spot.error);

    if (spot.hasColumn === false) {
      return `${missing.split('-')[0]}열이 없어요. 번호를 다시 확인해 주세요`;
    }

    if (spot.hasRack === false) {
      const rack = missing.split('-').slice(0, 2).join('-');

      return `${withParticle(rack, '은', '는')} 처음 쓰는 랙이에요. 번호가 맞는지 확인해 주세요`;
    }

    return '';
  };

  const guideText = open ? guide() : '';
  const active = options.findIndex((option) => option.key === activeKey);
  const listing = open && options.length > 0;

  const close = () => {
    setOpen(false);
    setActiveKey(null);
  };

  useEffect(() => {
    if (active < 0) return;

    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const pick = (shelf: ShelfDto, created: boolean, chosen: boolean) => {
    turn.current += 1;
    setProblem(NO_PROBLEM);
    setCreatedId(created ? shelf.id : null);
    close();
    onPick({ id: shelf.id, code: shelf.code }, chosen);

    if (document.activeElement === input.current) onDone();
  };

  const pickWhenFound = async (
    asking: Promise<ShelfDto | null>,
    isNew: (shelf: ShelfDto) => boolean,
    errorText: (err: unknown) => string,
    chosen: boolean
  ) => {
    const mine = { turn: turn.current, owner };
    const stale = () =>
      mine.turn !== turn.current || mine.owner !== latestOwner.current;

    try {
      const shelf = await asking;

      if (shelf && !stale()) pick(shelf, isNew(shelf), chosen);
    } catch (err) {
      if (!stale()) setProblem({ owner: mine.owner, said: errorText(err) });
    }
  };

  const resolve = (chosen: boolean) => {
    // 칸을 떠나며 찾던 것이 뒤에 누른 Enter 를 대신하지 않게 한다.
    if (chosen) turn.current += 1;

    void pickWhenFound(
      findShelf(warehouseId, text),
      () => false,
      stockErrorText,
      chosen
    );
  };

  const choose = (option: Option) => {
    if (option.kind === 'shelf') {
      pick(option.shelf, false, true);

      return;
    }

    if (making.current || !canCreate) return;

    setProblem(NO_PROBLEM);
    making.current = true;
    // 같은 칸이 다른 자릿수로 이미 있으면 서버가 그 선반을 돌려준다.
    void pickWhenFound(
      create.mutateAsync({ warehouseId, code: option.code }),
      (shelf) => shelf.code === option.code,
      refusalText,
      true
    ).finally(() => {
      making.current = false;
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();

      if (!open) {
        setOpen(true);

        return;
      }

      const step = event.key === 'ArrowDown' ? 1 : -1;
      const from = active < 0 && step < 0 ? 0 : active;

      setActiveKey(options.at((from + step) % options.length)?.key ?? null);
    } else if (event.key === 'Enter') {
      event.preventDefault();

      if (listing && options[active]) {
        choose(options[active]);
      } else if (settled && exact) {
        pick(exact, false, true);
      } else if (typing) {
        resolve(true);
      } else {
        close();
        onDone();
      }
    }
  };

  return (
    <Popover open={open} onOpenChange={(next) => !next && close()}>
      <div className="flex flex-col items-start gap-0.5 text-left">
        <PopoverAnchor asChild>
          <input
            ref={input}
            data-shelf-input
            className={cn(
              LIST_INPUT,
              INVALID_CELL,
              'w-[130px] max-w-full font-bold placeholder:font-normal placeholder:text-[#777]'
            )}
            role="combobox"
            aria-label={label}
            aria-autocomplete="list"
            aria-expanded={listing}
            aria-controls={listing ? `${id}-list` : undefined}
            aria-activedescendant={
              listing && active >= 0
                ? `${id}-${options[active].key}`
                : undefined
            }
            aria-describedby={
              guideText ? `${id}-hint ${id}-guide` : `${id}-hint`
            }
            aria-invalid={invalid || undefined}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            placeholder="나중에 정하기"
            value={text}
            onChange={(event) => {
              turn.current += 1;
              setProblem(NO_PROBLEM);
              setActiveKey(null);
              setOpen(true);
              onText(event.target.value);
            }}
            onFocus={(event) => {
              event.target.select();
              setOpen(true);
            }}
            onClick={() => setOpen(true)}
            onBlur={() => {
              close();

              if (typing && !making.current) resolve(false);
            }}
            onKeyDown={onKeyDown}
          />
        </PopoverAnchor>
        <span
          id={`${id}-hint`}
          role={error ? 'alert' : undefined}
          className={cn(
            'min-h-4 text-[11px] leading-4 break-keep',
            error ? 'font-bold text-[#d70015]' : 'text-[#666]'
          )}
        >
          {error || hintOf(sku, value, text, value?.id === createdId)}
        </span>
      </div>
      <PopoverContent
        role="presentation"
        align="start"
        hideWhenDetached
        className={cn(
          'max-h-(--radix-popover-content-available-height) w-[290px] overflow-auto rounded-[10px] bg-white p-1.5 text-[#333]',
          !listing && !guideText && 'invisible'
        )}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        // 창 안에서 연 목록도 휠로 넘어가게 한다.
        onWheel={(event) => event.stopPropagation()}
      >
        {listing && (
          <ul
            ref={list}
            role="listbox"
            id={`${id}-list`}
            aria-label={`${label} 목록`}
          >
            {options.map((option) => (
              <li
                key={option.key}
                id={`${id}-${option.key}`}
                role="option"
                aria-selected={option.key === activeKey}
                className="flex min-h-[38px] cursor-pointer items-center justify-between gap-2.5 rounded-[7px] px-2.5 text-[13px] hover:bg-[#f3f3f3] aria-selected:bg-[#e5e5e5]"
                onClick={() => choose(option)}
              >
                {option.kind === 'make' ? (
                  <span>
                    <b>{option.code}</b> 새로 만들기
                  </span>
                ) : (
                  <>
                    <b>{option.shelf.code}</b>
                    <span className="text-[12px] text-[#666]">
                      {option.note}
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <p
          id={`${id}-guide`}
          role="status"
          className="px-2.5 py-2 text-[12px] leading-[1.45] break-keep text-[#666] empty:hidden"
        >
          {guideText}
        </p>
      </PopoverContent>
    </Popover>
  );
}
