import {
  KeyboardCode,
  type ClientRect,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core';
import { containsPoint, detectNearest } from './drag-motion';

export const TRAY_ID = 'photo-tray';

function centerOf(box: ClientRect) {
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

export const detectSpot: CollisionDetection = (args) => {
  const tray = args.droppableRects.get(TRAY_ID);
  const point = args.pointerCoordinates ?? centerOf(args.collisionRect);

  if (
    containsPoint(tray, point) &&
    args.droppableContainers.some(({ id }) => id === TRAY_ID)
  ) {
    return [{ id: TRAY_ID }];
  }

  return detectNearest({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      ({ id }) => id !== TRAY_ID
    ),
  });
};

type Spot = { id: string; box: ClientRect; node: HTMLElement | null };

function findInRow(spots: Spot[], top: number, x: number): Spot | undefined {
  return spots
    .filter(({ box }) => Math.round(box.top) === top)
    .sort(
      (a, b) =>
        Math.abs(centerOf(a.box).x - x) - Math.abs(centerOf(b.box).x - x)
    )
    .at(0);
}

function findNext(
  code: string,
  spots: Spot[],
  overId: string,
  x: number
): Spot | undefined {
  const slots = spots
    .filter(({ id }) => id !== TRAY_ID)
    .sort(
      (a, b) =>
        Math.round(a.box.top) - Math.round(b.box.top) || a.box.left - b.box.left
    );
  const index = slots.findIndex(({ id }) => id === overId);

  if (index < 0) {
    return code === KeyboardCode.Down || code === KeyboardCode.Right
      ? slots.at(0)
      : undefined;
  }

  const tops = slots.map(({ box }) => Math.round(box.top));
  const top = tops[index];

  switch (code) {
    case KeyboardCode.Left:
      return index > 0 ? slots[index - 1] : undefined;
    case KeyboardCode.Right:
      return slots.at(index + 1);
    case KeyboardCode.Down: {
      const below = tops.find((other) => other > top);

      return below === undefined ? undefined : findInRow(slots, below, x);
    }
    case KeyboardCode.Up: {
      const above = tops.findLast((other) => other < top);

      return above === undefined
        ? spots.find(({ id }) => id === TRAY_ID)
        : findInRow(slots, above, x);
    }
    default:
      return undefined;
  }
}

const ARROWS: string[] = [
  KeyboardCode.Left,
  KeyboardCode.Right,
  KeyboardCode.Up,
  KeyboardCode.Down,
];

export const stepThroughSpots: KeyboardCoordinateGetter = (
  event,
  { context: { collisionRect, droppableContainers, droppableRects, over } }
) => {
  if (!ARROWS.includes(event.code) || !collisionRect) {
    return;
  }

  event.preventDefault();

  const spots = droppableContainers.getEnabled().flatMap(({ id, node }) => {
    const box = droppableRects.get(id);

    return box ? [{ id: `${id}`, box, node: node.current }] : [];
  });
  const next = findNext(
    event.code,
    spots,
    `${over?.id}`,
    centerOf(collisionRect).x
  );

  if (!next) {
    return;
  }

  next.node?.scrollIntoView({ block: 'nearest' });
  const center = centerOf(next.box);

  return {
    x: center.x - collisionRect.width / 2,
    y: center.y - collisionRect.height / 2,
  };
};
