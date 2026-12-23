import { useState } from 'react';
import { ApiError } from '../core/data/httpClient';
import { UNKNOWN_WORKER, useStaffNames } from '../domains/inbound/staffNames';
import { SkeletonTableRows } from './Skeleton';
import { StockWindow, useFocusBack } from './StockWindow';
import {
  useShelfHistory,
  type ShelfHistoryItem,
  type ShelfHistoryKind,
} from './usualShelf';

const KINDS: Array<{ kind: ShelfHistoryKind; name: string; empty: string }> = [
  { kind: 'all', name: '전체', empty: '아직 선반이 바뀐 적이 없어요' },
  {
    kind: 'usual',
    name: '정해진 선반 변경',
    empty: '정해진 선반이 바뀐 적이 없어요',
  },
  { kind: 'move', name: '물건 옮김', empty: '선반을 옮긴 적이 없어요' },
];
const COLS = ['일시', '내용', '이전 선반', '바뀐 선반', '옮긴 수량', '작업자'];
const TIME = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'short',
  timeStyle: 'short',
});

const shelfOf = (code: string | null, { kind }: ShelfHistoryItem) =>
  code ?? (kind === 'usual' ? '없음' : '-');

export function ShelfHistoryDialog({
  skuId,
  groupName,
  skuName,
  warehouseId,
  onClose,
}: {
  skuId: string;
  groupName: string;
  skuName: string;
  warehouseId: string;
  onClose(): void;
}) {
  const [shown, setShown] = useState({ kind: KINDS[0].kind, turn: 0 });
  const history = useShelfHistory({ skuId, warehouseId, ...shown });
  const items = history.data?.pages.flatMap((p) => p.items);
  const nameOf = useStaffNames((items ?? []).map((i) => i.actorId));
  useFocusBack();

  const restart = (kind: ShelfHistoryKind) =>
    setShown(({ turn }) => ({ kind, turn: turn + 1 }));

  const readAgain = () => {
    if (!history.isFetchNextPageError) return void history.refetch();

    const { error } = history;

    // 이어 읽을 자리를 서버가 받지 않으면 다시 보내도 같다.
    if (error instanceof ApiError && error.status === 400)
      return restart(shown.kind);

    void history.fetchNextPage();
  };

  const workerOf = ({ actorId }: ShelfHistoryItem) => {
    const name = nameOf(actorId);

    return name === UNKNOWN_WORKER ? '-' : name;
  };

  return (
    <StockWindow
      title="선반 내역"
      size="wlog"
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          닫기
        </button>
      }
    >
      <div className="shelfloghead">
        <div>
          <b>{groupName}</b> <span>{skuName}</span>
        </div>
        <div className="row" role="group" aria-label="내역 종류">
          {KINDS.map(({ kind, name }) => (
            <button
              key={kind}
              type="button"
              className="btn"
              autoFocus={kind === KINDS[0].kind}
              aria-pressed={kind === shown.kind}
              onClick={() => restart(kind)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {history.isError && !history.isFetching && (
        <div className="errline putnote" role="alert">
          선반 내역을 불러오지 못했어요
          <button type="button" className="btn sm" onClick={readAgain}>
            다시 불러오기
          </button>
        </div>
      )}
      <div className="wbox shelflog">
        {items?.length === 0 && !history.isError ? (
          <div className="none">
            {KINDS.find((k) => k.kind === shown.kind)?.empty}
          </div>
        ) : (
          <table aria-label="선반 내역" aria-busy={history.isFetching}>
            <thead>
              <tr>
                {COLS.map((c) => (
                  <th
                    key={c}
                    scope="col"
                    className={c === '옮긴 수량' ? 'n' : undefined}
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!items?.length && history.isFetching && (
                <SkeletonTableRows cols={COLS.length} />
              )}
              {items?.map((item) => (
                <tr key={`${item.kind}-${item.id}`}>
                  <td>{TIME.format(new Date(item.occurredAt))}</td>
                  <td>
                    {item.kind === 'usual' ? '정해진 선반 변경' : '물건 옮김'}
                  </td>
                  <td>{shelfOf(item.fromCode, item)}</td>
                  <td>
                    <b>{shelfOf(item.toCode, item)}</b>
                  </td>
                  <td className="n">
                    {item.quantity === null
                      ? '-'
                      : `${item.quantity.toLocaleString('ko-KR')} 개`}
                  </td>
                  <td>{workerOf(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {history.hasNextPage && !history.isError && (
          <div className="more">
            <button
              type="button"
              className="btn"
              disabled={history.isFetching}
              onClick={() => void history.fetchNextPage()}
            >
              더 보기
            </button>
          </div>
        )}
      </div>
    </StockWindow>
  );
}
