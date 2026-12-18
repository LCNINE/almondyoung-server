import { Select } from '../core/design/Select';
import { StockLayout } from './StockLayout';
import { UNSUPPORTED } from './StockMenus';

const COLS = [
  '일자',
  '구분',
  '상품명',
  '옵션명',
  '창고명',
  '입력구분',
  '작업구분',
  '수량',
  '작업자',
  '메모',
];

export function StockLogPage() {
  return (
    <StockLayout page="log">
      <div className="shead">
        <h2>
          <i aria-hidden="true" />
          검색
        </h2>
      </div>
      <section className="card sbox">
        <div className="frow">
          <div className="fl">기간</div>
          <div className="fc">
            <input
              type="date"
              className="field"
              aria-label="기간 시작"
              disabled
              title={UNSUPPORTED}
            />
            <span className="lbl">~</span>
            <input
              type="date"
              className="field"
              aria-label="기간 끝"
              disabled
              title={UNSUPPORTED}
            />
          </div>
        </div>
        <div className="frow">
          <div className="fl">구분</div>
          <div className="fc">
            <Select
              label="구분"
              value="전체"
              options={['전체']}
              onChange={() => {}}
              disabled
              title={UNSUPPORTED}
            />
            <input
              className="field"
              style={{ width: 380 }}
              aria-label="상품명"
              disabled
              title={UNSUPPORTED}
            />
            <button
              type="button"
              className="btn dark"
              disabled
              title={UNSUPPORTED}
            >
              검색
            </button>
          </div>
        </div>
      </section>
      <div className="lhead">
        <b>입출고 목록</b>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn" disabled title={UNSUPPORTED}>
          선택 취소
        </button>
      </div>
      <section className="card slist">
        <table aria-label="입출고 목록">
          <thead>
            <tr>
              {COLS.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody />
        </table>
        <div className="empty">
          창고 전체 입출고 목록은 아직 볼 수 없어요. 재고 현황 목록의 내역에서
          옵션별로 볼 수 있어요
        </div>
      </section>
    </StockLayout>
  );
}
