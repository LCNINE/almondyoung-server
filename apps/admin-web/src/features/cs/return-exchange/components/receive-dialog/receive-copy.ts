import type { CustomerReturnView } from '@/lib/types/dto/customer-returns';
import { kindLabel } from '../../customer-return-labels';
import {
  receiveOutcome,
  shortQty,
  type ReceiveForm,
  type ReceiveOutcome,
} from '../../receive-form';
import type { ReceiveTarget } from './use-receive-returns';

const RESULT: Record<ReceiveOutcome, string> = {
  none: '받은 수량을 적어 주세요',
  short:
    '받은 것만 기록하고 나머지를 기다려요. 불량과 보류는 다 온 뒤에 적어요',
  held: '보류가 있어 환불을 멈추고 CS가 정해요',
  exchange: '누르면 교환품 출고까지 진행돼요',
  exchange_released: '교환품은 이미 나갔어요. 누르면 입고처리만 해요',
  refund: '누르면 환불까지 진행돼요',
};

const BUTTON: Record<ReceiveOutcome, string> = {
  none: '입고처리',
  short: '받은 만큼만 기록',
  held: '입고처리하고 CS로 넘기기',
  exchange: '입고처리하고 교환품 보내기',
  exchange_released: '입고처리',
  refund: '입고처리하고 환불하기',
};

const DONE: Record<ReceiveOutcome, string> = {
  none: '',
  short: '받은 것만 기록했어요. 나머지를 기다려요',
  held: '입고처리했어요. 환불은 CS가 정해요. 확인 필요에서 볼 수 있어요',
  exchange: '입고처리했어요. 교환품 출고를 지시했어요',
  exchange_released: '입고처리했어요',
  refund: '입고처리했어요. 환불을 요청했어요',
};

const HELD_EXCHANGE = {
  result: '보류가 있어 교환품 출고를 멈추고 CS가 정해요',
  released: '교환품은 이미 나갔어요. 보류한 상품은 CS가 정해요',
  done: '입고처리했어요. 교환은 CS가 정해요. 확인 필요에서 볼 수 있어요',
};

export function resultText(
  view: CustomerReturnView,
  form: ReceiveForm
): string {
  const outcome = receiveOutcome(view, form);

  if (outcome === 'held' && view.kind === 'exchange') {
    return view.exchangeReleasedAt
      ? HELD_EXCHANGE.released
      : HELD_EXCHANGE.result;
  }

  return outcome === 'short'
    ? `${shortQty(view, form)}개가 덜 왔어요. ${RESULT.short}`
    : RESULT[outcome];
}

export function submitText(outcomes: readonly ReceiveOutcome[]): string {
  return outcomes.length === 1
    ? BUTTON[outcomes[0]]
    : outcomes.length > 1
      ? `${outcomes.length}건 입고처리`
      : BUTTON.none;
}

export function doneText(
  targets: readonly ReceiveTarget[],
  outcome: ReceiveOutcome
): string {
  if (targets.length > 1) return `${targets.length}건을 처리했어요`;

  const [{ customerName, kind }] = targets;
  const owner = customerName ? `${customerName} 님 ` : '';

  const done =
    outcome === 'held' && kind === 'exchange'
      ? HELD_EXCHANGE.done
      : DONE[outcome];

  return `${owner}${kindLabel(kind)}을 ${done}`;
}
