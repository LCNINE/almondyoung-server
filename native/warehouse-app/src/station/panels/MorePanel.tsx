import type { LinkProps } from '@tanstack/react-router';
import { PanelLink, PanelRow } from './rows';

const MORE: readonly { title: string; sub: string; to: LinkProps['to'] }[] = [
  { title: '실사', sub: '선반의 실제 수량을 세요', to: '/stocktaking' },
  {
    title: '선반 복귀',
    sub: '내 바구니의 상품을 원래 선반에 돌려놓아요',
    to: '/returns/putaway',
  },
  {
    title: '제조 완료 등록',
    sub: '만든 상품을 재고에 넣어요',
    to: '/inventory/manufacture',
  },
  { title: '라벨 출력', sub: '선반 라벨', to: '/putaway/location-labels' },
  { title: '배치 현황', sub: '오늘 배치와 상자 진행', to: '/outbound/batches' },
  { title: '입고 내역', sub: '받은 것과 취소', to: '/inbound/history' },
  { title: '로케이션', sub: '선반 목록', to: '/locations' },
  { title: '재고 이동', sub: '선반 사이로 옮겨요', to: '/movement' },
];

export function MorePanel({ onGo }: { onGo(): void }) {
  return (
    <ul>
      {MORE.map((item) => (
        <PanelRow
          key={item.to}
          title={item.title}
          sub={item.sub}
          action={
            <PanelLink to={item.to} onGo={onGo}>
              열기
            </PanelLink>
          }
        />
      ))}
    </ul>
  );
}
