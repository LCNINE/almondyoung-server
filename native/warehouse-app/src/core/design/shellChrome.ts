import { createContext, useContext, useEffect } from 'react';

/** 화면을 감싼 셸이 무엇을 대신 그리는지. 스테이션 셸은 탭 바가 홈을 대신하므로 «홈으로 뒤로» 를 감춘다. */
export const ShellChromeContext = createContext({
  hidesHomeBack: false,
  mobile: false,
});

/** 부르면 돌려준 함수를 부를 때까지 셸의 메뉴와 설정이 막힌다. 셸 밖에서는 막을 것이 없다 */
export const ShellHoldContext = createContext<(() => () => void) | null>(null);

/** 화면 전체를 덮는 창이 뜬 동안 셸의 메뉴와 설정을 막는다 */
export function useHoldShell(on: boolean) {
  const holdShell = useContext(ShellHoldContext);

  useEffect(() => (on ? holdShell?.() : undefined), [on, holdShell]);
}
