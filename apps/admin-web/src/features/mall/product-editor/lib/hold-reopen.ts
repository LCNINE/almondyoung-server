'use client';

import { createContext, useContext, useEffect, useState } from 'react';

type Hold = () => () => void;

export const HoldReopenContext = createContext<Hold>(() => () => undefined);

export function useHoldReopen(isOpen = true) {
  const hold = useContext(HoldReopenContext);

  useEffect(() => (isOpen ? hold() : undefined), [isOpen, hold]);
}

export function useReopenHolds() {
  const [count, setCount] = useState(0);
  const [hold] = useState<Hold>(() => () => {
    setCount((current) => current + 1);

    return () => setCount((current) => current - 1);
  });

  return { isHeld: count > 0, hold };
}
