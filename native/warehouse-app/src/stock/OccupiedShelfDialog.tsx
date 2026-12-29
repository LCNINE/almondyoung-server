import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useApiClient } from '../core/data/ApiClientProvider';
import { useScanner } from '../core/hardware/scan/useScanner';
import { stockErrorText } from './api';
import {
  canMoveTo,
  rackOf,
  readOccupiedShelf,
  shelfNote,
  useOccupiedShelves,
  type Occupant,
  type OccupiedShelf,
} from './occupants';
import { nameOf } from './putaway';
import { shelfSearchTerm, shelfText } from './shelfCode';
import { useFindShelf, type Shelf } from './shelves';
import { useEscape, useFocusTrap, useTabTrap } from './StockWindow';

const count = (n: number) => n.toLocaleString('ko-KR');

/** 자리를 비켜 줄 상품과 옮겨 갈 선반 */
export interface Displaced {
  item: Occupant;
  to: Shelf;
}

/** 넣으려는 선반에 다른 상품이 있을 때, 그 상품을 먼저 옮길지 묻는다. */
export function OccupiedShelfDialog({
  warehouseId,
  shelf,
  others,
  error,
  busy,
  onClose,
  onTogether,
  onMove,
}: {
  warehouseId: string;
  shelf: Shelf;
  others: Occupant[];
  /** 옮기지 못한 까닭. 있으면 옮길 선반부터 다시 묻는다 */
  error: string;
  busy: boolean;
  onClose(): void;
  onTogether(): void;
  onMove(moves: Displaced[]): void;
}) {
  const [isMoving, setIsMoving] = useState(error !== '');
  const [moves, setMoves] = useState<Displaced[]>([]);

  if (!isMoving)
    return (
      <AskStep
        shelf={shelf}
        others={others}
        busy={busy}
        onMove={() => setIsMoving(true)}
        onClose={onClose}
        onTogether={onTogether}
      />
    );

  return (
    <MoveStep
      key={moves.length}
      warehouseId={warehouseId}
      shelf={shelf}
      others={others}
      moves={moves}
      error={moves.length ? '' : error}
      busy={busy}
      onBack={() => {
        setMoves([]);
        setIsMoving(false);
      }}
      onPick={(to) => {
        const next = [...moves, { item: others[moves.length], to }];

        if (next.length < others.length) setMoves(next);
        else onMove(next);
      }}
    />
  );
}

function AskStep({
  shelf,
  others,
  busy,
  onMove,
  onClose,
  onTogether,
}: {
  shelf: Shelf;
  others: Occupant[];
  busy: boolean;
  onMove(): void;
  onClose(): void;
  onTogether(): void;
}) {
  const box = useRef<HTMLElement>(null);
  const title = others.every((o) => o.quantity === 0)
    ? `${shelf.code}에 자리를 정해 둔 상품이 있어요`
    : `${shelf.code}에 다른 상품이 있어요`;

  useEscape(() => !busy && onClose());
  useFocusTrap(box, true);

  return (
    <div className="dim">
      <section
        ref={box}
        tabIndex={-1}
        className="card swapbox"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <h2>{title}</h2>
        <ul className="swapitems">
          {others.map((o) => (
            <li key={o.skuId}>
              <span>{nameOf(o)}</span>
              <b>{o.quantity ? `${count(o.quantity)}개` : '재고 없음'}</b>
            </li>
          ))}
        </ul>
        <div className="swapstack">
          <button
            type="button"
            className="btn main"
            disabled={busy}
            onClick={onMove}
          >
            원래 상품을 옮기고 넣기
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onClose}
          >
            다른 선반에 넣기
          </button>
          <button
            type="button"
            className="swaptogether"
            disabled={busy}
            onClick={onTogether}
          >
            같이 넣기
          </button>
        </div>
      </section>
    </div>
  );
}

function MoveStep({
  warehouseId,
  shelf,
  others,
  moves,
  error,
  busy,
  onBack,
  onPick,
}: {
  warehouseId: string;
  shelf: Shelf;
  others: Occupant[];
  moves: Displaced[];
  error: string;
  busy: boolean;
  onBack(): void;
  onPick(to: Shelf): void;
}) {
  const item = others[moves.length];
  const isLast = moves.length + 1 >= others.length;
  const api = useApiClient();
  const findShelf = useFindShelf();
  const id = useId();
  const box = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const turn = useRef(0);
  const [text, setText] = useState('');
  const [to, setTo] = useState<Shelf | null>(null);
  const [said, setSaid] = useState(error);
  const [opened, setOpen] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  const open = opened && !busy;
  const typed = shelfText(text);
  const rack = rackOf(shelf);
  const isFiltering = typed !== '' && !said;
  const found = useOccupiedShelves(
    warehouseId,
    isFiltering ? shelfSearchTerm(typed) : rack
  );

  useEscape(() => !busy && onBack());
  useTabTrap(box, true);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });

    return () => {
      turn.current += 1;
    };
  }, []);

  // 다음에 찍는 번호가 앞 번호 뒤에 이어 붙지 않게 한다.
  useEffect(() => {
    if (said || to) input.current?.select();
  }, [said, to]);

  /** 옮길 수 없는 까닭 */
  const refusalOf = (at: OccupiedShelf | null): string => {
    if (!at) return '쓸 수 없는 선반이에요. 다른 선반을 찍어 주세요';

    if (at.locationId === shelf.id)
      return '지금 있는 선반이에요. 다른 선반을 찍어 주세요';

    if (
      moves.some((m) => m.to.id === at.locationId) ||
      !canMoveTo(at, item.skuId)
    )
      return `${at.locationCode}에도 다른 상품이 있어요. 빈 선반을 찍어 주세요`;

    return '';
  };

  const settle = (at: OccupiedShelf | null) => {
    turn.current += 1;
    const refusal = refusalOf(at);

    setActiveId(null);
    setSaid(refusal);
    setOpen(refusal !== '');

    if (!at) return;

    setText(at.locationCode);
    setTo(refusal ? null : { id: at.locationId, code: at.locationCode });
  };

  const choose = async (raw: string) => {
    if (busy) return;

    const code = shelfText(raw);
    turn.current += 1;
    const mine = turn.current;
    setText(code);
    setTo(null);
    setSaid('');

    try {
      const match = await findShelf(warehouseId, code);
      const at = match && (await readOccupiedShelf(api, warehouseId, match.id));

      if (mine !== turn.current) return;

      if (match) return settle(at);

      setSaid(`없는 선반이에요 ${code}`);
      setOpen(true);
    } catch (err) {
      if (mine !== turn.current) return;

      setSaid(stockErrorText(err));
      setOpen(true);
    }
  };

  const latestChoose = useRef(choose);
  latestChoose.current = choose;
  useScanner(
    useCallback(({ code }) => {
      input.current?.focus();
      void latestChoose.current(code);
    }, [])
  );

  const taken = new Map(moves.map((m) => [m.to.id, nameOf(m.item)]));
  const options = (found.data ?? [])
    .filter((o) => isFiltering || o.locationCode.startsWith(rack))
    .map((at) => ({
      at,
      isOff: refusalOf(at) !== '',
      note:
        at.locationId === shelf.id
          ? '지금 선반'
          : (taken.get(at.locationId) ?? shelfNote(at)),
    }));
  const pickable = options.filter((o) => !o.isOff);
  const active = pickable.findIndex((o) => o.at.locationId === activeId);

  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  const go = () => {
    if (to && !busy) onPick(to);
  };

  const title = nameOf(item);

  return (
    <div className="dim">
      <section
        ref={box}
        className="card swapbox"
        role="dialog"
        aria-modal="true"
        aria-label={`${title} 어디로 옮길까요?`}
      >
        <div>
          {others.length > 1 && (
            <div className="swapcount">
              {`${others.length}개 중 ${moves.length + 1}번째`}
            </div>
          )}
          <h2>
            {title}
            <br />
            어디로 옮길까요?
          </h2>
          <p>
            {item.quantity
              ? `지금 ${shelf.code}에 ${count(item.quantity)}개 있어요`
              : `${shelf.code}에 자리만 정해져 있어요`}
          </p>
        </div>
        <div>
          <div className="swapfield">
            <div className={open ? 'swapcombo open' : 'swapcombo'}>
              <input
                ref={input}
                role="combobox"
                aria-label="옮길 선반"
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls={open ? `${id}-list` : undefined}
                aria-activedescendant={
                  open && active >= 0 ? `${id}-${activeId}` : undefined
                }
                aria-invalid={said !== '' || undefined}
                autoComplete="off"
                spellCheck={false}
                placeholder="빈 선반을 찍어 주세요"
                readOnly={busy}
                value={text}
                onChange={(e) => {
                  turn.current += 1;
                  setText(e.target.value);
                  setTo(null);
                  setSaid('');
                  setActiveId(null);
                  setOpen(true);
                }}
                onFocus={(e) => {
                  e.target.select();
                  if (!to) setOpen(true);
                }}
                onClick={() => setOpen(true)}
                onBlur={() => setOpen(false)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;

                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    setOpen(true);

                    const step = e.key === 'ArrowDown' ? 1 : -1;
                    const from = active < 0 && step < 0 ? 0 : active;
                    const next = pickable.at((from + step) % pickable.length);
                    setActiveId(next?.at.locationId ?? null);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();

                    if (e.repeat) return;

                    if (open && pickable[active]) settle(pickable[active].at);
                    else if (to) go();
                    else if (typed) void choose(text);
                  }
                }}
              />
              {open && (
                <div
                  className="swapdrop"
                  onMouseDown={(e) => e.preventDefault()}
                >
                  {said && <div role="alert">{said}</div>}
                  {found.isError && !said && (
                    <div role="alert">{stockErrorText(found.error)}</div>
                  )}
                  <ul
                    ref={list}
                    role="listbox"
                    id={`${id}-list`}
                    aria-label="옮길 선반 목록"
                  >
                    {options.map(({ at, isOff, note }) => (
                      <li
                        key={at.locationId}
                        id={`${id}-${at.locationId}`}
                        role="option"
                        aria-disabled={isOff || undefined}
                        aria-selected={at.locationId === activeId}
                        onClick={() => !isOff && settle(at)}
                      >
                        <b>{at.locationCode}</b>
                        <span>{note}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
          <div className={said ? 'swaphint bad' : 'swaphint'} role="status">
            {open
              ? ''
              : said ||
                (to && item.isUsual ? '정해진 선반도 같이 바뀌어요' : '')}
          </div>
        </div>
        <div className="swaprow">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onBack}
          >
            뒤로
          </button>
          <button
            type="button"
            className="btn main"
            disabled={!to || busy}
            onClick={go}
          >
            {isLast ? '옮기고 넣기' : '다음 상품'}
          </button>
        </div>
      </section>
    </div>
  );
}
