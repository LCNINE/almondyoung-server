export type OrderAction = 'cancel' | 'recipient' | 'line_composition' | 'send_extra' | 'ship_hold';

export type ActionReadiness = {
  state: 'can_start' | 'blocked' | 'hidden';
  reasonCode: string | null;
  requiredPermissions: string[];
};

export type HoldReadiness = { kind: 'none' | 'hold' | 'release' } | { kind: 'blocked'; reasonCode: string };

export type OrderActionFacts = {
  orderStatus: string;
  hasLines: boolean;
  cancelable: boolean;
  recipientReasonCode?: string;
  sendExtraReasonCode?: string;
  hold: HoldReadiness;
  permissions: ReadonlySet<string>;
};

const REQUIRED: Record<OrderAction, readonly string[]> = {
  cancel: ['order.order.edit', 'order.order.cancel'],
  recipient: ['order.order.edit', 'fulfillment.shipment.override_recipient'],
  line_composition: ['order.order.edit', 'order.matching.write'],
  send_extra: ['order.order.edit', 'order.claim.write'],
  ship_hold: ['fulfillment.order.hold'],
};

function verdict(
  action: OrderAction,
  facts: OrderActionFacts,
  state: ActionReadiness['state'],
  reasonCode: string | null = null,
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
    return { state, reasonCode, requiredPermissions: [] };
  }

  return { state, reasonCode: null, requiredPermissions: [] };
}

export function orderActionReadinessOf(facts: OrderActionFacts): Record<OrderAction, ActionReadiness> {
  const closed = ['cancelled', 'timeout'].includes(facts.orderStatus);
  const editState = closed ? 'hidden' : 'can_start';
  const holdState =
    facts.hold.kind === 'none'
      ? verdict('ship_hold', facts, 'hidden')
      : facts.hold.kind === 'blocked'
        ? verdict('ship_hold', facts, 'blocked', facts.hold.reasonCode)
        : verdict('ship_hold', facts, 'can_start');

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
        : verdict('line_composition', facts, editState),
    send_extra:
      !closed && facts.sendExtraReasonCode
        ? verdict('send_extra', facts, 'blocked', facts.sendExtraReasonCode)
        : verdict('send_extra', facts, editState),
    ship_hold: holdState,
  };
}
