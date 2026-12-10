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
