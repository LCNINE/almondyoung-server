import { mainMenus } from '@/lib/utils/menu';
import { splitTopMenus } from './top-menu';

describe('헤더 큰 메뉴', () => {
  it('여섯 개는 정해진 순서로 바로 보이고 나머지는 하나도 빠지지 않고 더보기에 모인다', () => {
    const { primary, rest } = splitTopMenus(mainMenus);

    expect(primary.map((menu) => menu.title)).toEqual([
      '주문/출고관리',
      'CS',
      '상품관리',
      '재고관리',
      '채널/고객 관리',
      '판매/통계',
    ]);
    expect([...primary, ...rest].map((menu) => menu.id).sort()).toEqual(
      mainMenus.map((menu) => menu.id).sort()
    );
  });

  it('권한으로 빠진 메뉴는 자리도 남기지 않는다', () => {
    const { primary } = splitTopMenus(
      mainMenus.filter((menu) => menu.id !== 'customer-service')
    );

    expect(primary.map((menu) => menu.id)).not.toContain('customer-service');
    expect(primary).toHaveLength(5);
  });
});
