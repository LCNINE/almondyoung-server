import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  useSkuWarehouseStock,
  useSystemLocations,
} from '../domains/inventory/useSkuDetail';
import {
  hasAllMatches,
  useLocationSearch,
} from '../domains/warehouse/useLocationSearch';
import { refusalText, stockErrorText } from './api';
import { EscapeLayer, useFloating } from './popover';
import {
  parseShelfCode,
  shelfSearchTerm,
  shelfText,
  withParticle,
} from './shelfCode';
import {
  isUsualUnread,
  useCreateShelf,
  useExactShelf,
  useFindShelf,
  useShelfPlace,
  usualShelf,
  type Shelf,
  type ShelfSku,
} from './shelves';

export type { Shelf, ShelfSku } from './shelves';

const MAX_FOUND = 7;
const NO_PROBLEM = { owner: '', said: '' };
const LIST_SIZE = { width: 290, height: 360 };

type Option =
  | { kind: 'shelf'; key: string; shelf: Shelf; note: string }
  | { kind: 'make'; key: string; code: string };

function hintOf(
  sku: ShelfSku,
  value: Shelf | null,
  text: string,
  created: boolean
) {
  if (isUsualUnread(sku)) return '정해진 선반을 읽지 못했어요';

  const usual = usualShelf(sku);

  if (usual && value?.id === usual.id) return '정해진 선반';
  if (value && created) return '새로 만든 선반';

  if (usual)
    return text.trim() ? `원래 선반 ${usual.code}` : '선반을 적어 주세요';

  if (value) return sku.canRememberUsual ? '이 상품의 선반으로 기억해요' : '';

  return text.trim() ? '' : '정해진 선반이 없어요. 비워 두면 적치에 남아요';
}

/** 글자를 고치면 `onText`, 등록된 선반이 정해지면 `onPick` — 부모는 `onText` 에서 고른 선반을 비운다. */
export function ShelfField({
  sku,
  warehouseId,
  label,
  value,
  text,
  invalid = false,
  disabled = false,
  canCreate,
  placeholder = '나중에 정하기',
  hint: ownHint,
  emptyGuide,
  places,
  autoFocus = false,
  onText,
  onPick,
  onMissing,
  onDone,
}: {
  sku: ShelfSku;
  warehouseId: string | null;
  label: string;
  value: Shelf | null;
  text: string;
  invalid?: boolean;
  disabled?: boolean;
  canCreate: boolean;
  placeholder?: string;
  /** 주면 칸 밑 글씨를 이 글로 바꾼다 */
  hint?: string;
  /** 주면 빈칸일 때 목록 아래 글을 이 글로 바꾼다 */
  emptyGuide?: string;
  /** 주면 재고를 따로 읽지 않고 이 선반들을 재고가 있는 후보로 쓴다 */
  places?: Array<Shelf & { quantity: number }>;
  /** 목록은 펴지 않고 포커스만 둔다 */
  autoFocus?: boolean;
  onText(text: string): void;
  /** `enteredAt` 은 Enter 를 누르거나 목록에서 고른 때다. 칸을 떠나며 찾아진 것은 null */
  onPick(shelf: Shelf, created: boolean, enteredAt: number | null): void;
  /** Enter 를 눌렀는데 등록된 선반이 없다 */
  onMissing?(text: string): void;
  /** `picked` 는 방금 `onPick` 으로 선반이 정해졌다는 뜻이고, `wasOpen` 은 목록이 펴진 채 Enter 를 눌렀다는 뜻이다 */
  onDone(picked: boolean, enteredAt: number, wasOpen: boolean): void;
}) {
  const findShelf = useFindShelf();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const owner = JSON.stringify([warehouseId, sku.skuId, text]);
  const latestOwner = useRef(owner);
  latestOwner.current = owner;
  const making = useRef(false);
  const quiet = useRef(false);
  const turn = useRef(0);
  const [opened, setOpen] = useState(false);
  const open = opened && !disabled;
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [problem, setProblem] = useState(NO_PROBLEM);
  const error = problem.owner === owner ? problem.said : '';

  useEffect(
    () => () => {
      turn.current += 1;
    },
    []
  );

  useEffect(() => {
    if (!autoFocus) return;

    quiet.current = true;
    input.current?.focus();
    quiet.current = false;
  }, [autoFocus]);

  const typing = !value && text.trim() !== '';
  const at = open ? warehouseId : null;
  const stock = useSkuWarehouseStock(sku.skuId, places ? null : at);
  const system = useSystemLocations(places ? null : at);
  const search = useLocationSearch(
    at,
    typing ? shelfSearchTerm(text) : '',
    'putaway-destination'
  );
  const create = useCreateShelf(warehouseId);

  const usual = usualShelf(sku);
  const inStock = new Map(places?.map((p) => [p.id, p]));

  if (!places && stock.data && system.data) {
    const systemIds = new Set(system.data.items.map((l) => l.id));

    for (const row of stock.data.details) {
      if (row.stockState !== 'ON_HAND' || systemIds.has(row.locationId))
        continue;

      inStock.set(row.locationId, {
        id: row.locationId,
        code: row.locationCode,
        quantity: (inStock.get(row.locationId)?.quantity ?? 0) + row.quantity,
      });
    }
  }

  const optionOf = ({ id: shelfId, code }: Shelf): Option => {
    const quantity = inStock.get(shelfId)?.quantity ?? 0;

    return {
      kind: 'shelf',
      key: shelfId,
      shelf: { id: shelfId, code },
      note:
        shelfId === usual?.id
          ? '정해진 선반'
          : quantity > 0
            ? `지금 ${quantity.toLocaleString('ko-KR')}개 있음`
            : '',
    };
  };

  const parsed = parseShelfCode(text);
  const settled = typing && search.isSuccess && !search.isPlaceholderData;
  const found: Shelf[] = settled ? search.data.items : [];
  const listed =
    found.find((l) => l.code === shelfText(text)) ??
    found.find((l) => l.code === parsed);
  // 검색 결과가 한 쪽을 넘으면 정확히 맞는 선반이 뒤 쪽에 있을 수 있다.
  const needsBeyond =
    settled && parsed !== null && !listed && !hasAllMatches(search.data);
  const beyond = useExactShelf(at, text, needsBeyond);
  const foundBeyond = needsBeyond && beyond.isSuccess && !beyond.isFetching;
  const exact = listed ?? (foundBeyond ? beyond.data : null);
  const known = hasAllMatches(search.data) || foundBeyond;
  const missing = settled && !exact && known ? parsed : null;
  const spot = useShelfPlace(at, canCreate ? missing : null);
  const canMake =
    canCreate &&
    missing !== null &&
    spot.hasColumn &&
    spot.hasRack !== undefined;

  const options: Option[] = typing
    ? [...(exact ? [exact] : []), ...found.filter((l) => l.id !== exact?.id)]
        .slice(0, MAX_FOUND)
        .map(optionOf)
    : [
        ...(usual ? [usual] : []),
        ...[...inStock.values()].filter(
          (s) => s.quantity > 0 && s.id !== usual?.id
        ),
      ].map(optionOf);

  if (canMake)
    options.push({ kind: 'make', key: `make:${missing}`, code: missing });

  const guide = () => {
    if (!typing)
      return (
        emptyGuide ??
        (options.length
          ? '다른 선반은 번호를 적거나 찍어 주세요'
          : '선반 번호를 적거나 찍어 주세요')
      );

    if (search.isError) return stockErrorText(search.error);
    if (needsBeyond && beyond.error) return stockErrorText(beyond.error);
    if (!settled) return '';

    if (!canCreate)
      return missing || !found.length
        ? '없는 선반이에요. 관리자에게 요청해 주세요'
        : '';

    if (!missing)
      return found.length
        ? ''
        : '없는 선반이에요. A-01-02처럼 끝까지 적으면 새로 만들 수 있어요';

    if (spot.error) return stockErrorText(spot.error);

    if (spot.hasColumn === false)
      return `${missing.split('-')[0]}열이 없어요. 번호를 다시 확인해 주세요`;

    if (spot.hasRack === false)
      return `${withParticle(missing.split('-').slice(0, 2).join('-'), '은', '는')} 처음 쓰는 랙이에요. 번호가 맞는지 확인해 주세요`;

    return '';
  };
  const guideText = open ? guide() : '';
  const active = options.findIndex((o) => o.key === activeKey);
  const hint = ownHint ?? hintOf(sku, value, text, value?.id === createdId);

  const close = () => {
    setOpen(false);
    setActiveKey(null);
  };
  const place = useFloating(input, open, LIST_SIZE, close);

  useEffect(() => {
    if (active < 0) return;

    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const pick = (shelf: Shelf, created: boolean, enteredAt: number | null) => {
    turn.current += 1;
    setProblem(NO_PROBLEM);
    setCreatedId(created ? shelf.id : null);
    close();
    onPick({ id: shelf.id, code: shelf.code }, created, enteredAt);

    if (document.activeElement === input.current)
      onDone(true, enteredAt ?? Date.now(), open);
  };

  const pickWhenFound = async (
    asking: Promise<Shelf | null>,
    isNew: (shelf: Shelf) => boolean,
    errorText: (err: unknown) => string,
    enteredAt: number | null
  ) => {
    const at = turn.current;
    const mine = owner;
    const stale = () => at !== turn.current || latestOwner.current !== mine;

    try {
      const shelf = await asking;

      if (stale()) return;

      if (shelf) return pick(shelf, isNew(shelf), enteredAt);

      if (enteredAt !== null && onMissing) {
        onMissing(text);
        input.current?.select();
      }
    } catch (err) {
      if (!stale()) setProblem({ owner: mine, said: errorText(err) });
    }
  };

  const resolve = (enteredAt: number | null) => {
    if (!warehouseId) return;

    // 칸을 떠나며 찾던 것이 뒤에 누른 Enter 를 대신하지 않게 한다.
    if (enteredAt !== null) turn.current += 1;

    void pickWhenFound(
      findShelf(warehouseId, text),
      () => false,
      stockErrorText,
      enteredAt
    );
  };

  const choose = (option: Option, enteredAt: number) => {
    if (option.kind === 'shelf') return pick(option.shelf, false, enteredAt);
    if (making.current) return;

    setProblem(NO_PROBLEM);
    // 같은 칸이 다른 자릿수로 이미 있으면 서버가 그 선반을 돌려준다.
    making.current = true;
    void pickWhenFound(
      create.mutateAsync(option.code),
      (shelf) => shelf.code === option.code,
      refusalText,
      enteredAt
    ).finally(() => {
      making.current = false;
    });
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);

      const step = e.key === 'ArrowDown' ? 1 : -1;
      const from = active < 0 && step < 0 ? 0 : active;
      const next = options.at((from + step) % options.length);
      setActiveKey(next?.key ?? null);
    } else if (e.key === 'Enter') {
      e.preventDefault();

      const enteredAt = Date.now();

      if (open && options[active]) choose(options[active], enteredAt);
      else if (settled && exact) pick(exact, false, enteredAt);
      else if (typing) resolve(enteredAt);
      else {
        close();
        onDone(false, enteredAt, open);
      }
    }
  };

  return (
    <div className="shelfcell">
      <input
        ref={input}
        className="field shelfin"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open && options.length > 0}
        aria-controls={open && options.length > 0 ? `${id}-list` : undefined}
        aria-activedescendant={
          open && active >= 0 ? `${id}-${options[active].key}` : undefined
        }
        aria-describedby={`${id}-hint ${id}-guide`}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          turn.current += 1;
          setProblem(NO_PROBLEM);
          setActiveKey(null);
          setOpen(true);
          onText(e.target.value);
        }}
        onFocus={(e) => {
          e.target.select();
          if (!quiet.current) setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => {
          close();
          if (typing && !making.current) resolve(null);
        }}
        onKeyDown={onKeyDown}
      />
      {error ? (
        <span id={`${id}-hint`} className="shelfhint bad" role="alert">
          {error}
        </span>
      ) : (
        <span id={`${id}-hint`} className="shelfhint">
          {hint}
        </span>
      )}
      {open && <EscapeLayer onClose={close} />}
      {open && (options.length > 0 || guideText) && (
        <div
          className="shelflist"
          style={place}
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.length > 0 && (
            <ul
              ref={list}
              role="listbox"
              id={`${id}-list`}
              aria-label={`${label} 목록`}
            >
              {options.map((o) => (
                <li
                  key={o.key}
                  id={`${id}-${o.key}`}
                  role="option"
                  aria-selected={o.key === activeKey}
                  onClick={() => choose(o, Date.now())}
                >
                  {o.kind === 'make' ? (
                    <span>
                      <b>{o.code}</b> 새로 만들기
                    </span>
                  ) : (
                    <>
                      <b>{o.shelf.code}</b>
                      <span className="note">{o.note}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div id={`${id}-guide`} className="guide" role="status">
            {guideText}
          </div>
        </div>
      )}
    </div>
  );
}
