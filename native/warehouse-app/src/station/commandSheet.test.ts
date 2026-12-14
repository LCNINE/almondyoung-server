import { describe, expect, it } from 'vitest';
import { assertUniqueKeys } from './actions';
import { parseCommand } from './commandCode';
import {
  COMMAND_SHEET_SECTIONS,
  SHEET_DIGITS,
  digitEntry,
  keyEntry,
} from './commandSheet';
import { RETURNS_ACTIONS } from './returns/returnsActions';

describe('명령 바코드 시트', () => {
  it('첫 절은 탭 F1~F7 — IME 켠 PC 에서 명령이 읽히는지 바로 확인한다', () => {
    expect(COMMAND_SHEET_SECTIONS[0].title).toBe('탭');
    expect(COMMAND_SHEET_SECTIONS[0].actions.map((a) => a.key)).toEqual([
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'F6',
      'F7',
    ]);
  });

  it('둘째 절은 출고 검수 — 화면이 선언하는 액션과 같은 값(F8~F12, Esc). 탭 키와 겹치지 않는다', () => {
    expect(COMMAND_SHEET_SECTIONS[1].title).toBe('출고 검수');
    expect(COMMAND_SHEET_SECTIONS[1].actions.map((a) => a.key)).toEqual([
      'F8',
      'F9',
      'F10',
      'F11',
      'F12',
      'Escape',
    ]);
    expect(COMMAND_SHEET_SECTIONS[1].actions).toContainEqual(
      expect.objectContaining({ key: 'F10', label: '강제출고' })
    );
    // 송장 대기의 F8(확인할 일)은 박스를 든 동안의 F8 과 같은 바코드 — 한 칸에 두 이름
    expect(COMMAND_SHEET_SECTIONS[1].actions).toContainEqual({
      key: 'F8',
      label: '이 상품 전량 · 확인할 일',
    });
  });

  it('셋째 절은 반품 — 화면 선언 상수에서 검색·확정·목록, 같은 키의 두 확정은 한 바코드에 두 이름으로', () => {
    expect(COMMAND_SHEET_SECTIONS[2].title).toBe('반품');
    expect(COMMAND_SHEET_SECTIONS[2].actions).toEqual([
      { key: 'F9', label: RETURNS_ACTIONS.search.label },
      {
        key: 'F10',
        label: `${RETURNS_ACTIONS.confirmArrival.label} · ${RETURNS_ACTIONS.confirmInspection.label}`,
      },
      { key: 'Escape', label: RETURNS_ACTIONS.back.label },
    ]);
  });

  it('절마다 키가 겹치지 않고, 모든 바코드가 그 키로 되읽힌다', () => {
    for (const section of COMMAND_SHEET_SECTIONS) {
      expect(() =>
        assertUniqueKeys(section.actions.map((a) => ({ ...a, id: a.key })))
      ).not.toThrow();
      for (const action of section.actions) {
        const entry = keyEntry(action);
        expect(parseCommand(entry.code)).toEqual({
          kind: 'key',
          key: action.key,
        });
        expect(entry.bits).toMatch(/^[01]+$/);
      }
    }
  });

  it('숫자 1~9, 0 순서로 싣고 각각 숫자 명령으로 되읽힌다', () => {
    expect(SHEET_DIGITS).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 0]);
    for (const digit of SHEET_DIGITS)
      expect(parseCommand(digitEntry(digit).code)).toEqual({
        kind: 'digit',
        digit,
      });
  });

  it('Esc 는 시트에 Esc 로 적는다', () => {
    expect(keyEntry({ key: 'Escape', label: '내려놓기' }).caption).toBe('Esc');
  });
});
