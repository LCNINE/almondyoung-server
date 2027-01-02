import { CLOSED_ORDER_STATUSES } from './order-edit-status';

export type OrderAction = 'cancel' | 'recipient' | 'line_composition' | 'send_extra';

export type ActionReadiness = {
  state: 'can_start' | 'blocked' | 'hidden';
  reasonCode: string | null;
  reasonMessage?: string;
  requiredPermissions: string[];
};

export type HoldReadiness = { kind: 'none' | 'hold' | 'release' } | { kind: 'blocked'; reasonCode: string };

export type OrderActionFacts = {
  orderStatus: string;
  hasLines: boolean;
  cancelable: boolean;
  recipientReasonCode?: string;
  lineCompositionReasonCode?: string;
  lineCompositionReasonMessage?: string;
  sendExtraReasonCode?: string;
  permissions: ReadonlySet<string>;
};

const REQUIRED: Record<OrderAction | 'ship_hold', readonly string[]> = {
  cancel: ['order.order.edit', 'order.order.cancel'],
  recipient: ['order.order.edit', 'fulfillment.shipment.override_recipient'],
  line_composition: ['order.order.edit', 'order.matching.write'],
  send_extra: ['order.order.edit', 'order.claim.write'],
  ship_hold: ['fulfillment.order.hold'],
};

function verdict(
  action: OrderAction | 'ship_hold',
  facts: Pick<OrderActionFacts, 'permissions'>,
  state: ActionReadiness['state'],
  reasonCode: string | null = null,
  reasonMessage?: string,
): ActionReadiness {
  if (state === 'hidden') {
    return { state, reasonCode, requiredPermissions: [] };
  }

  const requiredPermissions = REQUIRED[action].filter((permission) => !facts.permissions.has(permission));

  if (requiredPermissions.length > 0) {
    return {
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_NOT_PERMITTED',
      requiredPermissions,
    };
  }

  if (state === 'blocked') {
    return { state, reasonCode, requiredPermissions: [], ...(reasonMessage ? { reasonMessage } : {}) };
  }

  return { state, reasonCode: null, requiredPermissions: [] };
}

export function orderActionReadinessOf(facts: OrderActionFacts): Record<OrderAction, ActionReadiness> {
  const closed = CLOSED_ORDER_STATUSES.includes(facts.orderStatus);
  const editState = closed ? 'hidden' : 'can_start';

  return {
    cancel: closed
      ? verdict('cancel', facts, 'hidden')
      : !facts.hasLines || !facts.cancelable
        ? verdict('cancel', facts, 'blocked', 'CANCEL_NO_QUANTITY')
        : verdict('cancel', facts, 'can_start'),
    recipient:
      !closed && facts.recipientReasonCode
        ? verdict('recipient', facts, 'blocked', facts.recipientReasonCode)
        : verdict('recipient', facts, editState),
    line_composition:
      !closed && !facts.hasLines
        ? verdict('line_composition', facts, 'blocked', 'ORDER_EDIT_NOTHING_TO_CHANGE')
        : !closed && facts.lineCompositionReasonCode
          ? verdict(
              'line_composition',
              facts,
              'blocked',
              facts.lineCompositionReasonCode,
              facts.lineCompositionReasonMessage,
            )
          : verdict('line_composition', facts, editState),
    send_extra:
      !closed && facts.sendExtraReasonCode
        ? verdict('send_extra', facts, 'blocked', facts.sendExtraReasonCode)
        : verdict('send_extra', facts, editState),
  };
}

export function holdActionReadinessOf(hold: HoldReadiness, permissions: ReadonlySet<string>): ActionReadiness {
  const facts = { permissions };
  if (hold.kind === 'none') return verdict('ship_hold', facts, 'hidden');
  if (hold.kind === 'blocked') return verdict('ship_hold', facts, 'blocked', hold.reasonCode);

  return verdict('ship_hold', facts, 'can_start');
}
