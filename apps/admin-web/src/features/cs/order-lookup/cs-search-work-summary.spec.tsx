/**
 * @jest-environment jsdom
 */
import { render, screen, within } from '@testing-library/react';
import { CsSearchWorkSummary } from './cs-search-work-summary';

describe('CS 검색 결과의 출고·송장 요약', () => {
  it('상자마다 단계·번호·발송일을 따로 보여 주고 업로드 송장은 구분한다', () => {
    render(
      <CsSearchWorkSummary
        work={{
          boxes: [
            {
              shipmentId: 'box-1',
              status: 'shipped',
              shippedAt: '2026-12-28T03:00:00.000Z',
              waybill: { trackingNo: 'CORE-1', status: 'used' },
            },
            {
              shipmentId: 'box-2',
              status: 'planned',
              shippedAt: null,
              waybill: { trackingNo: 'CORE-2', status: 'registered' },
            },
          ],
          uploadedWaybills: [{ id: 'upload-1', trackingNo: 'UPLOAD-1' }],
        }}
        workState="ready"
        csCount={2}
        csCountState="ready"
      />
    );

    const boxes = screen.getByRole('list', { name: '상자별 출고·송장' });
    const rows = within(boxes).getAllByRole('listitem');

    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('상자 1');
    expect(rows[0].textContent).toContain('CORE-1');
    expect(rows[0].textContent).toContain('발송일');
    expect(rows[1].textContent).toContain('상자 2');
    expect(rows[1].textContent).toContain('CORE-2');
    expect(rows[1].textContent).not.toContain('UPLOAD-1');
    expect(screen.getByText(/셀메이트 송장.*UPLOAD-1/)).toBeTruthy();
    expect(screen.getByText(/발송일은 셀메이트에서 확인/)).toBeTruthy();
    expect(screen.getByText('CS 2건')).toBeTruthy();
  });

  it('조회 실패와 권한 부족을 없음이나 0건으로 보이지 않는다', () => {
    render(
      <CsSearchWorkSummary
        work={undefined}
        workState="failed"
        csCount={undefined}
        csCountState="forbidden"
      />
    );

    expect(screen.getByText(/출고 정보를 읽지 못했어요/)).toBeTruthy();
    expect(screen.getByText(/필요한 권한: CS 문의 조회/)).toBeTruthy();
    expect(screen.queryByText('CS 0건')).toBeNull();
    expect(screen.queryByText('현재 송장 없음')).toBeNull();
  });

  it('셀메이트 송장만 있으면 상자 없음으로 표현하지 않는다', () => {
    render(
      <CsSearchWorkSummary
        work={{ boxes: [], uploadedWaybills: [{ trackingNo: 'UPLOAD-1' }] }}
        workState="ready"
        csCount={0}
        csCountState="ready"
      />
    );

    expect(screen.getByText(/셀메이트 송장.*UPLOAD-1/)).toBeTruthy();
    expect(screen.queryByText('현재 상자 없음')).toBeNull();
  });

  it('등록된 송장번호를 못 읽었으면 발급 중이라고 추정하지 않는다', () => {
    render(
      <CsSearchWorkSummary
        work={{
          boxes: [
            {
              shipmentId: 'box-1',
              status: 'planned',
              waybill: { trackingNo: null, status: 'registered' },
            },
          ],
        }}
        workState="ready"
        csCount={0}
        csCountState="ready"
      />
    );

    expect(screen.getByText(/송장번호 확인 필요/)).toBeTruthy();
    expect(screen.queryByText(/송장번호 발급 중/)).toBeNull();
  });

  it('복구 중 상자는 발송 여부를 단정하지 않는다', () => {
    render(
      <CsSearchWorkSummary
        work={{
          boxes: [
            {
              shipmentId: 'box-1',
              status: 'recovery_required',
              shippedAt: null,
              waybill: null,
            },
          ],
        }}
        workState="ready"
        csCount={0}
        csCountState="ready"
      />
    );

    expect(screen.getByText(/발송일 없음 · 출고 처리 확인 필요/)).toBeTruthy();
    expect(screen.queryByText(/발송일 확인 필요/)).toBeNull();
  });
});
