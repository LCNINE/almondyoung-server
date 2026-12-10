import {
  BoardStageKey,
  initialBoardStage,
} from '@/lib/api/domains/orders/order-progress.shape';

export const BOARD_CHANNELS = ['medusa', 'naver', 'coupang', '3pl'] as const;

export type BoardFilters = {
  state: string;
  stuck: boolean;
  followUp: boolean;
  channel: string;
  sort: 'dwell' | 'ordered';
};

export type BoardState = BoardFilters & { stage: BoardStageKey };

export const DEFAULT_BOARD_FILTERS: BoardFilters = {
  state: '',
  stuck: false,
  followUp: false,
  channel: '',
  sort: 'dwell',
};

export const DEFAULT_BOARD_STAGE: BoardStageKey = initialBoardStage(null);

export function boardParams(board: BoardState): URLSearchParams {
  const params = new URLSearchParams();

  if (board.stage !== DEFAULT_BOARD_STAGE) {
    params.set('stage', board.stage);
  }
  if (board.state) {
    params.set('state', board.state);
  }
  if (board.stuck) {
    params.set('stuck', '1');
  }
  if (board.followUp) {
    params.set('followUp', '1');
  }
  if (board.channel) {
    params.set('channel', board.channel);
  }
  if (board.sort === 'ordered') {
    params.set('sort', 'ordered');
  }

  return params;
}

export function boardStateFromParams(params: {
  get: (name: string) => string | null;
}): BoardState {
  return {
    stage: initialBoardStage(params.get('stage')),
    state: params.get('state') ?? '',
    stuck: params.get('stuck') === '1',
    followUp: params.get('followUp') === '1',
    channel: BOARD_CHANNELS.find((c) => c === params.get('channel')) ?? '',
    sort: params.get('sort') === 'ordered' ? 'ordered' : 'dwell',
  };
}
