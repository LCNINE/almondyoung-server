import { maskPiiValue } from '@app/shared';
import { recognizedAddressHead } from '../waybill/carrier/hanjin/label/hanjin-label-masking';

/**
 * 출고 박스의 받는 분 스냅샷(jsonb)에서 현장 화면에 띄울 값만 뽑는다 — 송장 스캔·보충 대기·배치 박스 목록이 같이 쓴다.
 * 의존이 없는 순수 함수라 리더끼리 서로 import 하지 않고 여기서 가져간다(`ShipmentWaybillReader` 는 `WaybillLabelStateReader` 를 주입받는다).
 */

function isRecipientRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 이름은 뒤 절반을 가린다 — 현장 화면에 개인정보를 통째로 띄우지 않는다. */
export function maskName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= 1) return trimmed;
  const keep = Math.ceil(trimmed.length / 2);
  return `${trimmed.slice(0, keep)}${'*'.repeat(trimmed.length - keep)}`;
}

/** jsonb 스냅샷에서 이름만 안전하게 뽑는다 — `as` 캐스팅 없이 좁힌다. */
export function readRecipientName(snapshot: unknown): string {
  return readRecipientText(snapshot, 'recipientName');
}

function readRecipientText(snapshot: unknown, key: string): string {
  if (!isRecipientRecord(snapshot)) return '';
  const value = snapshot[key];

  return typeof value === 'string' ? value : '';
}

/**
 * 주소는 도로명(지번이면 읍면동)까지만 남긴다 — 건물번호·상세주소는 보내지 않는다.
 * 경계를 못 찾거나 남길 앞부분에 도로명이 아닌 숫자 마디(번지·아파트 동)가 섞이면 숫자가 나오기 전 앞 두 마디까지만
 * 남기고, 그것도 없으면 null 이다.
 */
export function maskRecipientAddress(snapshot: unknown): string | null {
  const road = readRecipientText(snapshot, 'roadAddress').trim();
  if (road === '') return null;

  const recognized = recognizedAddressHead(road)?.replace(/\s*\d+(?:-\d+)?$/, '');
  const head = recognized && !hasNumberedPlaceToken(recognized) ? recognized : digitFreeHead(road);

  return head === '' ? null : `${head} ***`;
}

function hasNumberedPlaceToken(address: string): boolean {
  return address.split(/\s+/).some((token) => /\d/.test(token) && !/^[가-힣]+\d+(?:번길|로|길|가)$/.test(token));
}

function digitFreeHead(address: string): string {
  const kept: string[] = [];
  for (const token of address.split(/\s+/)) {
    const word = token.replace(/[,(]+$/, '');
    if (kept.length === 2 || word === '' || /\d/.test(word)) break;

    kept.push(word);
  }

  return kept.join(' ');
}

/** 연락처는 표기를 010-1234-5678 꼴로 맞춘 뒤 가운데를 가린다(010-****-5678). 없으면 null */
export function maskRecipientPhone(snapshot: unknown): string | null {
  const phone = readRecipientText(snapshot, 'phone');
  const digits = localPhoneDigits(phone);
  if (digits === '') return null;

  return maskPiiValue('phone', hyphenatePhone(digits));
}

function localPhoneDigits(value: string): string {
  const digits = value.replace(/\D/g, '');

  return digits.startsWith('82') ? `0${digits.slice(2)}` : digits;
}

function hyphenatePhone(digits: string): string {
  const seoul = digits.startsWith('02');
  const head = seoul ? 2 : 3;
  const tail = 4;
  if (digits.length < head + tail + 3 || digits.length > head + tail + 4) return digits;

  return `${digits.slice(0, head)}-${digits.slice(head, -tail)}-${digits.slice(-tail)}`;
}
