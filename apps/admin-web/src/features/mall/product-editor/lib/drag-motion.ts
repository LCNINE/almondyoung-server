import {
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  defaultDropAnimationSideEffects,
  getClientRect,
  getFirstCollision,
  useSensor,
  useSensors,
  type Announcements,
  type Collision,
  type CollisionDetection,
  type DropAnimation,
  type KeyboardCoordinateGetter,
  type KeyboardSensorOptions,
  type MeasuringConfiguration,
  type ScreenReaderInstructions,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  hasSortableData,
  type AnimateLayoutChanges,
  type NewIndexGetter,
  type SortingStrategy,
} from '@dnd-kit/sortable';

export const DRAG_DISTANCE = 10;
export const MOVE_MS = 200;
export const MOVE_EASING = 'cubic-bezier(.2,.8,.2,1)';
export const MOVE_TRANSITION = { duration: MOVE_MS, easing: MOVE_EASING };

export const LIFTED_CLASS =
  'scale-[1.07] rotate-2 shadow-lg transition-[scale,rotate] duration-200 ease-[cubic-bezier(.2,.8,.2,1)] starting:scale-100 starting:rotate-0 motion-reduce:scale-100 motion-reduce:rotate-0 motion-reduce:transition-none';

const NEAR_PX = 25;

type Point = { x: number; y: number };

type Box = { left: number; right: number; top: number; bottom: number };

export type DropTarget = { id: string; side: 'before' | 'after' };

export function containsPoint(box: Box | undefined, point: Point): boolean {
  return (
    box !== undefined &&
    point.x >= box.left &&
    point.x <= box.right &&
    point.y >= box.top &&
    point.y <= box.bottom
  );
}

export function prefersReducedMotion(): boolean {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

export function scrollBehavior(): 'auto' | 'smooth' {
  return typeof window === 'undefined' || prefersReducedMotion()
    ? 'auto'
    : 'smooth';
}

function isInParent(point: Point, node: HTMLElement | null): boolean {
  return containsPoint(node?.parentElement?.getBoundingClientRect(), point);
}

function isVisibleAt(point: Point, node: HTMLElement | null): boolean {
  const viewport = {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
  };

  if (!containsPoint(viewport, point)) {
    return false;
  }

  let parent = node?.parentElement ?? null;

  while (parent && parent !== document.body) {
    const { overflowX, overflowY } = window.getComputedStyle(parent);
    const clips = [overflowX, overflowY].some(
      (overflow) => overflow !== '' && overflow !== 'visible'
    );

    if (clips && !containsPoint(parent.getBoundingClientRect(), point)) {
      return false;
    }

    parent = parent.parentElement;
  }

  return true;
}

function distanceTo(box: Box, { x, y }: Point): number {
  return Math.hypot(
    Math.max(box.left - x, 0, x - box.right),
    Math.max(box.top - y, 0, y - box.bottom)
  );
}

function detectByKeyboard(
  args: Parameters<CollisionDetection>[0]
): Collision[] {
  const [nearest] = closestCenter(args);
  const over = args.droppableContainers.find(({ id }) => id === nearest?.id);
  const isAfter =
    hasSortableData(args.active) &&
    hasSortableData(over) &&
    over.data.current.sortable.index > args.active.data.current.sortable.index;

  return nearest
    ? [{ id: nearest.id, data: { side: isAfter ? 'after' : 'before' } }]
    : [];
}

export const detectNearest: CollisionDetection = (args) => {
  const point = args.pointerCoordinates;

  if (!point) {
    return detectByKeyboard(args);
  }

  const [nearest] = args.droppableContainers
    .flatMap(({ id, node }) => {
      const box = args.droppableRects.get(id);

      return box ? [{ id, node, box, distance: distanceTo(box, point) }] : [];
    })
    .filter(({ distance }) => distance < NEAR_PX)
    .sort((a, b) => a.distance - b.distance);

  if (
    !nearest ||
    !isInParent(point, nearest.node.current) ||
    !isVisibleAt(point, nearest.node.current)
  ) {
    return [];
  }

  const isAfter = point.x > (nearest.box.left + nearest.box.right) / 2;

  return [{ id: nearest.id, data: { side: isAfter ? 'after' : 'before' } }];
};

export function readDropTarget(
  collisions: Collision[] | null
): DropTarget | null {
  const collision = getFirstCollision(collisions);

  if (!collision) {
    return null;
  }

  return {
    id: `${collision.id}`,
    side: collision.data?.side === 'after' ? 'after' : 'before',
  };
}

export function readDropIndex(
  ids: string[],
  activeId: UniqueIdentifier,
  target: DropTarget | null
): number | null {
  const from = ids.indexOf(`${activeId}`);
  const over = target ? ids.indexOf(target.id) : -1;

  if (!target || from < 0 || over < 0) {
    return null;
  }

  const gap = target.side === 'after' ? over + 1 : over;
  const to = gap > from ? gap - 1 : gap;

  return to === from ? null : to;
}

const STEPS: Partial<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

const stepThroughItems: KeyboardCoordinateGetter = (event, { context }) => {
  const { active, over, droppableRects } = context;
  const step = STEPS[event.code];

  if (!step || !hasSortableData(active)) {
    return;
  }

  event.preventDefault();

  const { items } = active.data.current.sortable;
  const box = droppableRects.get(
    items[items.indexOf(over?.id ?? active.id) + step]
  );

  return box && { x: box.left, y: box.top };
};

type KeyboardOptions = Pick<
  KeyboardSensorOptions,
  'coordinateGetter' | 'keyboardCodes'
>;

const STEP_KEYS: KeyboardOptions = { coordinateGetter: stepThroughItems };

export function useDragSensors(keyboard = STEP_KEYS) {
  return useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: DRAG_DISTANCE },
    }),
    useSensor(KeyboardSensor, {
      ...keyboard,
      scrollBehavior: scrollBehavior(),
    })
  );
}

export const keepInPlace: SortingStrategy = () => null;

export const slideOnceOnDrop: AnimateLayoutChanges = ({
  isSorting,
  wasDragging,
}) => wasDragging && !isSorting;

export const keepIndex: NewIndexGetter = ({ id, items }) => items.indexOf(id);

export const DRAG_MEASURING: MeasuringConfiguration = {
  dragOverlay: {
    measure: (element) => getClientRect(element.parentElement ?? element),
  },
};

const hideOriginal = defaultDropAnimationSideEffects({
  styles: { active: { opacity: '0' } },
});

export const DROP_ANIMATION: DropAnimation = {
  ...MOVE_TRANSITION,
  sideEffects: (args) => {
    args.dragOverlay.node.firstElementChild?.animate(
      [{ scale: '1', rotate: '0deg' }],
      { duration: MOVE_MS, easing: MOVE_EASING, fill: 'forwards' }
    );

    return hideOriginal(args);
  },
};

export const DRAG_INSTRUCTIONS: ScreenReaderInstructions = {
  draggable:
    '스페이스 키를 누르면 잡아요. 방향키로 옮기고 스페이스 키를 다시 누르면 놓아요. Esc 키를 누르면 원래대로 돌아가요.',
};

export function describeDrag(
  nameOf: (id: UniqueIdentifier) => string
): Announcements {
  return {
    onDragStart: ({ active }) => `${nameOf(active.id)} 잡았어요.`,
    onDragOver: ({ over }) =>
      over ? `${nameOf(over.id)} 자리예요.` : '놓을 수 없는 자리예요.',
    onDragEnd: ({ over }) =>
      over ? `${nameOf(over.id)} 자리에 놓았어요.` : '원래 자리에 두었어요.',
    onDragCancel: () => '원래 자리에 두었어요.',
  };
}
