import type { InspectionRow } from '../domains/outbound/inspection';

const TH =
  'px-3 py-1.5 text-left text-[12px] font-medium whitespace-nowrap text-[#86868b] border-b border-black/10';
const TD = 'px-3 py-2.5 text-[14px] align-middle';

export function ShipTables({
  rows,
  totals,
  current,
}: {
  rows: InspectionRow[];
  totals: { scanned: number; ordered: number };
  current: string | null;
}) {
  const shipped = rows.filter((row) => row.scanned > 0);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.15fr)_20px_minmax(0,1fr)] gap-2.5">
      <section
        aria-label="대기목록"
        className="ship-card flex min-h-0 flex-col overflow-hidden"
      >
        <header className="flex items-baseline justify-between gap-3 px-4 pt-3.5 pb-2.5">
          <h3 className="m-0 text-[15px] font-semibold">
            대기목록{' '}
            <span className="font-normal text-[#86868b]">
              송장의 옵션 매칭 내역
            </span>
          </h3>
          <span className="text-[13px] text-[#86868b]">
            총 주문수 · 총 스캔수
            <span
              role="status"
              aria-label="진행"
              className="ml-2 text-[26px] leading-none font-semibold tracking-[-0.02em] text-[#1d1d1f] tabular-nums"
            >
              {totals.scanned}
              <small className="text-[15px] font-medium text-[#86868b]">
                {' '}
                / {totals.ordered}
              </small>
            </span>
          </span>
        </header>
        {rows.length > 0 ? (
          <div className="min-h-0 overflow-auto">
            <table className="w-full border-collapse tabular-nums">
              <thead>
                <tr>
                  <th className={TH}>상품명</th>
                  <th className={TH}>상품위치</th>
                  <th className={TH}>바코드</th>
                  <th className={`${TH} text-right`}>주문</th>
                  <th className={`${TH} text-right`}>스캔</th>
                </tr>
              </thead>
              <tbody className="[&>tr:nth-child(even)>td]:bg-[#f9f9fb]">
                {rows.map((row) => (
                  <tr
                    key={row.shipmentLineId}
                    aria-current={row.shipmentLineId === current || undefined}
                    className={
                      row.shipmentLineId === current
                        ? '[&>td]:!bg-[#007aff]/8'
                        : undefined
                    }
                  >
                    <td className={`${TD} font-medium`}>{row.name}</td>
                    <td className={`${TD} font-semibold whitespace-nowrap`}>
                      {row.locations.map((l) => l.code).join(', ') || '-'}
                    </td>
                    <td className={`${TD} text-[13px] text-[#86868b]`}>
                      {row.barcode ?? '-'}
                    </td>
                    <td className={`${TD} text-right`}>{row.ordered}</td>
                    <td
                      className={`${TD} text-right text-[15px] font-semibold`}
                    >
                      {row.done ? (
                        <span
                          aria-hidden="true"
                          className="mr-1 font-bold text-[#34c759]"
                        >
                          ✓
                        </span>
                      ) : null}
                      {row.scanned}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="m-0 flex flex-1 items-center justify-center text-[14px] text-[#b0b0b5]">
            송장을 찍으면 여기에 상품이 나와요
          </p>
        )}
      </section>
      <div
        aria-hidden="true"
        className="flex items-center justify-center text-[#c7c7cc]"
      >
        ›
      </div>
      <section
        aria-label="출고목록"
        className="ship-card flex min-h-0 flex-col overflow-hidden"
      >
        <header className="px-4 pt-3.5 pb-2.5">
          <h3 className="m-0 text-[15px] font-semibold">출고목록</h3>
        </header>
        {shipped.length > 0 ? (
          <div className="min-h-0 overflow-auto">
            <table className="w-full border-collapse tabular-nums">
              <thead>
                <tr>
                  <th className={TH}>상품명</th>
                  <th className={TH}>바코드</th>
                  <th className={`${TH} text-right`}>주문</th>
                  <th className={`${TH} text-right`}>스캔</th>
                </tr>
              </thead>
              <tbody className="[&>tr:nth-child(even)>td]:bg-[#f9f9fb]">
                {shipped.map((row) => (
                  <tr key={row.shipmentLineId}>
                    <td className={`${TD} font-medium`}>{row.name}</td>
                    <td className={`${TD} text-[13px] text-[#86868b]`}>
                      {row.barcode ?? '-'}
                    </td>
                    <td className={`${TD} text-right`}>{row.ordered}</td>
                    <td
                      className={`${TD} text-right text-[15px] font-semibold`}
                    >
                      {row.scanned}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="m-0 flex flex-1 items-center justify-center text-[14px] text-[#b0b0b5]">
            찍은 상품이 여기로 넘어와요
          </p>
        )}
      </section>
    </div>
  );
}
