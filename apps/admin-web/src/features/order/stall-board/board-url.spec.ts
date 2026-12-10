import { STALL_BOARD_AWAITING_MATCHING_HREF } from '@/lib/api/domains/orders/order-progress.shape';
import {
  boardParams,
  boardStateFromParams,
  DEFAULT_BOARD_FILTERS,
  type BoardState,
} from './board-url';

describe('정체 보드 주소', () => {
  it('기본값은 주소에 쓰지 않는다', () => {
    const board: BoardState = { ...DEFAULT_BOARD_FILTERS, stage: 'fo' };

    expect(boardParams(board).toString()).toBe('');
  });

  it('값이 있으면 쓰고 다시 읽으면 같은 상태다', () => {
    const board: BoardState = {
      stage: 'reserve',
      state: 'created',
      stuck: true,
      followUp: true,
      channel: 'naver',
      sort: 'ordered',
    };
    const params = boardParams(board);

    expect(params.get('stuck')).toBe('1');
    expect(params.get('followUp')).toBe('1');
    expect(params.get('sort')).toBe('ordered');
    expect(boardStateFromParams(params)).toEqual(board);
  });

  it('모르는 값은 기본값으로 읽는다', () => {
    const params = new URLSearchParams(
      'stage=nope&stuck=yes&sort=zzz&channel=nope'
    );

    expect(boardStateFromParams(params)).toEqual({
      ...DEFAULT_BOARD_FILTERS,
      stage: 'fo',
    });
  });
});

describe('정체 보드 입구 링크', () => {
  it('매칭대기 링크는 보드가 읽는 주소와 같다', () => {
    const query = STALL_BOARD_AWAITING_MATCHING_HREF.split('?')[1];
    const board = boardStateFromParams(new URLSearchParams(query));

    expect(board.stage).toBe('fo');
    expect(board.state).toBe('awaiting_matching');
  });
});
