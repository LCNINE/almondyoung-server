import { filePublicBaseUrl } from '../app/config';
import { publicFileUrl } from '../core/data/publicFileUrl';
import { Bar } from './Skeleton';
import type { StockGroup, StockSku } from './types';

export const groupKey = (g: StockGroup) =>
  g.groupId ? `group:${g.groupId}` : `sku:${g.skus[0]?.skuId}`;

const qty = (n: number) => `${n.toLocaleString('ko-KR')} 개`;

export interface RowActions {
  adjust(group: StockGroup): void;
  io(group: StockGroup, mode: 'in' | 'out'): void;
  history(group: StockGroup, sku: StockSku): void;
  edit(group: StockGroup, sku: StockSku): void;
}

function HeadLabels() {
  return (
    <>
      <div>상품정보</div>
      <div className="so">
        <div />
        <div>상품옵션</div>
        <div>위치</div>
        <div>등급</div>
        <div className="n">재고</div>
        <div className="n">안정재고</div>
        <div className="n">판매단가</div>
        <div className="n">원가</div>
        <div className="n">재고금액</div>
      </div>
      <div className="c">기능</div>
    </>
  );
}

const SKELETON = [
  { name: 104, options: [130, 114] },
  { name: 164, options: [160, 148] },
  { name: 132, options: [134, 140] },
  { name: 150, options: [146] },
  { name: 118, options: [122, 108] },
];

export function StockRowsSkeleton() {
  return (
    <section
      className="card slist"
      role="status"
      aria-label="재고 목록 불러오는 중"
    >
      <div className="sg sh">
        <div className="c">
          <input type="checkbox" aria-label="모두 선택" disabled />
        </div>
        <HeadLabels />
      </div>
      {SKELETON.map((row, i) => (
        <div key={i} className="sg sr" aria-hidden="true">
          <div className="c">
            <Bar w={15} h={15} r={4} />
          </div>
          <div className="sinfo">
            <Bar w={76} h={76} r={8} />
            <div className="skcol">
              <Bar w={row.name} h={15} />
              <Bar w={66} h={10} />
              <Bar w={54} h={10} />
              <Bar w={72} h={10} />
              <Bar w={96} h={10} />
            </div>
          </div>
          <div className="sopts">
            {row.options.map((w) => (
              <div key={w} className="so">
                <Bar w={15} h={15} r={4} />
                <div className="skcol">
                  <Bar w={w} h={14} />
                  <Bar w={64} h={10} />
                </div>
                <Bar w={48} />
                <Bar w={12} h={10} />
                {[36, 42, 40, 36, 48].map((n, k) => (
                  <div key={k} className="n">
                    <Bar w={n} />
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="sfn">
            <Bar w={43} h={28} r={7} />
            <Bar w={43} h={28} r={7} />
            <Bar w={43} h={28} r={7} />
          </div>
        </div>
      ))}
    </section>
  );
}

export function StockRows({
  groups,
  picked,
  onPick,
  actions,
}: {
  groups: StockGroup[];
  picked: Set<string>;
  onPick(skuIds: string[], on: boolean): void;
  actions: RowActions;
}) {
  const ids = groups.flatMap((g) => g.skus.map((s) => s.skuId));
  const all = ids.length > 0 && ids.every((id) => picked.has(id));

  return (
    <section className="card slist" aria-label="재고 목록">
      <div className="sg sh">
        <div className="c">
          <input
            type="checkbox"
            aria-label="모두 선택"
            checked={all}
            onChange={(e) => onPick(ids, e.target.checked)}
          />
        </div>
        <HeadLabels />
      </div>
      {groups.length === 0 && (
        <div className="empty" style={{ padding: '80px 0' }}>
          조건에 맞는 상품이 없어요
        </div>
      )}
      {groups.map((g) => {
        const mine = g.skus.map((s) => s.skuId);
        const image = g.imageFileId
          ? publicFileUrl(filePublicBaseUrl, g.imageFileId)
          : null;

        return (
          <div key={groupKey(g)} className="sg sr">
            <div className="c">
              <input
                type="checkbox"
                aria-label={`${g.groupName} 선택`}
                checked={mine.every((id) => picked.has(id))}
                onChange={(e) => onPick(mine, e.target.checked)}
              />
            </div>
            <div className="sinfo">
              {image ? (
                <img className="thumb" src={image} alt="" />
              ) : (
                <div className="thumb" aria-hidden="true">
                  사진
                </div>
              )}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  minWidth: 0,
                }}
              >
                <button
                  type="button"
                  className="plink"
                  onClick={() => actions.io(g, 'in')}
                >
                  {g.groupName}
                </button>
                <span className="meta">등록일자 -</span>
                <span className="meta">공급처 -</span>
                <span className="meta">대표판매가 -</span>
                <span className="meta">상품코드 {g.groupCode ?? '-'}</span>
              </div>
            </div>
            <div className="sopts">
              {g.skus.map((s) => (
                <div
                  key={`${s.skuId}-${s.warehouseId}`}
                  className={s.belowSafetyStock ? 'so low' : 'so'}
                >
                  <div>
                    <input
                      type="checkbox"
                      aria-label={`${s.skuName} 선택`}
                      checked={picked.has(s.skuId)}
                      onChange={(e) => onPick([s.skuId], e.target.checked)}
                    />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div>
                      <span className="pname">{s.skuName}</span>{' '}
                      <button
                        type="button"
                        className="tl"
                        onClick={() => actions.edit(g, s)}
                      >
                        수정
                      </button>{' '}
                      <button
                        type="button"
                        className="tl"
                        onClick={() => actions.history(g, s)}
                      >
                        내역
                      </button>
                    </div>
                    {s.unshippedQuantity > 0 && (
                      <div className="sub strong">
                        미발송 {s.unshippedQuantity.toLocaleString('ko-KR')}개
                      </div>
                    )}
                  </div>
                  <div className="loc">{s.shelfPosition ?? '-'}</div>
                  <div className="muted">-</div>
                  <div className="n" style={{ fontWeight: 600 }}>
                    {qty(s.onHandQuantity)}
                  </div>
                  <div className="n muted">
                    {s.safetyStock === null ? '-' : qty(s.safetyStock)}
                  </div>
                  <div className="n">-</div>
                  <div className="n">-</div>
                  <div className="n">-</div>
                </div>
              ))}
            </div>
            <div className="sfn">
              <button
                type="button"
                className="btn sm"
                onClick={() => actions.adjust(g)}
              >
                조정
              </button>
              <button
                type="button"
                className="btn sm dark"
                onClick={() => actions.io(g, 'in')}
              >
                입고
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => actions.io(g, 'out')}
              >
                출고
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
