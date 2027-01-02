import { REQUIRED_RECIPIENT_FIELDS } from '../waybill/waybill-request.assembler';

function normalizedText(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ko-KR') : '';
}

function normalizedPhone(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\D/g, '') : '';
}

export function canonicalConsolidationRecipient(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const input = value as Record<string, unknown>;
  const result: Record<string, unknown> = {
    recipientName: normalizedText(input.recipientName),
    phone: normalizedPhone(input.phone),
    postalCode: normalizedText(input.postalCode),
    roadAddress: normalizedText(input.roadAddress),
    detailAddress: normalizedText(input.detailAddress),
  };

  if (typeof input.deliveryNote === 'string' && input.deliveryNote.trim()) {
    result.deliveryNote = input.deliveryNote.trim().replace(/\s+/g, ' ');
  }

  if (REQUIRED_RECIPIENT_FIELDS.some((field) => !result[field])) return null;

  return result;
}

export interface ConsolidationCustomerLine {
  salesOrderId: string | null;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
}

/**
 * customerId 없는 주문의 고객 이름·전화(정규화). 주문자 이름·전화가 둘 다 비었으면(수기 주문에서 주문자 칸을 비운 경우)
 * 상자의 받는 분 이름·전화를 고객으로 본다
 */
export function consolidationOrderContact(
  line: Pick<ConsolidationCustomerLine, 'customerName' | 'customerPhone'>,
  recipientSnapshot?: unknown,
): { name: string; phone: string } {
  const name = normalizedText(line.customerName);
  const phone = normalizedPhone(line.customerPhone);

  if (name || phone) return { name, phone };

  const recipient = canonicalConsolidationRecipient(recipientSnapshot);

  return recipient
    ? { name: String(recipient.recipientName), phone: String(recipient.phone) }
    : { name, phone };
}

/** 판매주문 없는 라인이 있거나 주문들의 고객이 갈리면 null. customerId 가 있으면 그것만 본다. */
export function consolidationCustomerKey(
  lines: readonly ConsolidationCustomerLine[],
  recipientSnapshot?: unknown,
): string | null {
  const orders = new Map<string, Omit<ConsolidationCustomerLine, 'salesOrderId'>>();

  for (const line of lines) {
    if (!line.salesOrderId) return null;

    orders.set(line.salesOrderId, {
      customerId: line.customerId,
      customerName: line.customerName,
      customerPhone: line.customerPhone,
    });
  }

  const rows = [...orders.values()];
  const customerIds = [...new Set(rows.flatMap((row) => (row.customerId ? [row.customerId] : [])))].sort();

  if (customerIds.length > 0) {
    return customerIds.length === 1 && rows.every((row) => row.customerId === customerIds[0])
      ? `id:${customerIds[0]}`
      : null;
  }

  const identities = [
    ...new Set(
      rows.map((row) => {
        const contact = consolidationOrderContact(row, recipientSnapshot);

        return `${contact.name}:${contact.phone}`;
      }),
    ),
  ].sort();

  return identities.length === 1 && !identities[0].startsWith(':') && !identities[0].endsWith(':')
    ? `contact:${identities[0]}`
    : null;
}

/** 이름·전화로만 고객을 맺을 때 후보를 DB 에서 좁히는 데 쓰는 전화 숫자 */
export function customerPhoneDigits(value: string | null): string {
  return normalizedPhone(value);
}


export type ConsolidationOptionReason =
  | 'ok'
  | 'memo_differs'
  | 'address_differs'
  | 'incomplete_recipient'
  | 'unknown_customer';

export interface ConsolidationOptionInput {
  sourceRecipient: unknown;
  sourceCustomerKey: string | null;
  optionRecipient: unknown;
  optionCustomerKey: string | null;
}

export function recipientAddressKey(recipient: Record<string, unknown>): string {
  const rest = { ...recipient };

  delete rest.deliveryNote;

  return JSON.stringify(rest);
}

export function classifyConsolidationOption(input: ConsolidationOptionInput): {
  reason: ConsolidationOptionReason;
  selectable: boolean;
} {
  const verdict = (reason: ConsolidationOptionReason) => ({
    reason,
    selectable: reason === 'ok' || reason === 'memo_differs',
  });

  if (!input.sourceCustomerKey || !input.optionCustomerKey) return verdict('unknown_customer');

  const source = canonicalConsolidationRecipient(input.sourceRecipient);
  const option = canonicalConsolidationRecipient(input.optionRecipient);

  if (!source || !option) return verdict('incomplete_recipient');

  if (recipientAddressKey(source) !== recipientAddressKey(option)) return verdict('address_differs');

  if (source.deliveryNote !== option.deliveryNote) return verdict('memo_differs');

  return verdict('ok');
}
