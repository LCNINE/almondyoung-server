'use client';

import { useEffect } from 'react';

/** 저장하는 동안 화면을 떠나려 하면 묻는다 */
export function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) {
      return;
    }

    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();

    const onClick = (event: MouseEvent) => {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>('a[href]')
          : null;

      if (
        link &&
        link.target !== '_blank' &&
        !window.confirm(
          '주문을 저장하고 있습니다. 나가면 남은 주문은 저장하지 않습니다. 나갈까요?'
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);

    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [active]);
}
