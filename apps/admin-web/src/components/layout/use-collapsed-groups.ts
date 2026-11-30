'use client';

import { useEffect, useState } from 'react';
import { type MenuItem } from '@/lib/utils/menu';

export function findParentPath(
  items: MenuItem[],
  targetId: string,
  path: string[] = []
): string[] | null {
  for (const item of items) {
    if (item.id === targetId) {
      return path;
    }

    if (item.children) {
      const found = findParentPath(item.children, targetId, [...path, item.id]);

      if (found) {
        return found;
      }
    }
  }

  return null;
}

export function useCollapsedGroups(
  items: MenuItem[] | undefined,
  activeItem: string | undefined,
  pathname: string
) {
  const [collapsedItems, setCollapsedItems] = useState<string[]>([]);

  useEffect(() => {
    if (!activeItem || !items) {
      return;
    }

    const parentPath = findParentPath(items, activeItem);

    if (!parentPath || parentPath.length === 0) {
      return;
    }

    setCollapsedItems((prev) =>
      prev.some((id) => parentPath.includes(id))
        ? prev.filter((id) => !parentPath.includes(id))
        : prev
    );
  }, [pathname, activeItem, items]);

  const toggleCollapsed = (itemId: string) => {
    setCollapsedItems((prev) =>
      prev.includes(itemId)
        ? prev.filter((id) => id !== itemId)
        : [...prev, itemId]
    );
  };

  return { collapsedItems, toggleCollapsed };
}
