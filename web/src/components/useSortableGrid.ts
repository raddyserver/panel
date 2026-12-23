import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';

const DRAG_THRESHOLD_PX = 6;
const AUTOSCROLL_EDGE_PX = 56;
const AUTOSCROLL_MAX_SPEED = 12;
const GRID_HYSTERESIS_SQ = 0.08;

function moveItem<T>(arr: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= arr.length || to >= arr.length) {
    return [...arr];
  }
  const next = [...arr];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

interface SlotRect {
  left: number;
  top: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export function useSortableGrid<T extends { id: string }>({
  items,
  enabled,
  mode,
  onCommit,
}: {
  items: readonly T[];
  enabled: boolean;
  mode: 'grid' | 'vertical';
  onCommit: (orderedIds: string[]) => void;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const itemElsRef = useRef(new Map<string, HTMLElement>());
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const suppressClickRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const registerItem = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) {
        itemElsRef.current.set(id, el);
      } else {
        itemElsRef.current.delete(id);
      }
    },
    [],
  );

  const displayItems = useMemo(() => {
    if (!previewIds) return items;
    const byId = new Map(items.map((item) => [item.id, item]));
    const ordered: T[] = [];
    for (const id of previewIds) {
      const item = byId.get(id);
      if (item) {
        ordered.push(item);
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) {
      ordered.push(rest);
    }
    return ordered;
  }, [items, previewIds]);

  const startPointerTracking = useCallback(
    (id: string, e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || e.button !== 0) return;
      const currentItems = itemsRef.current;
      if (currentItems.length < 2) return;

      const itemEl = itemElsRef.current.get(id);
      if (!itemEl) return;

      const initialIds = currentItems.map((item) => item.id);
      const startIndex = initialIds.indexOf(id);
      if (startIndex < 0) return;

      const scrollX0 = window.scrollX;
      const scrollY0 = window.scrollY;
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const itemRect0 = itemEl.getBoundingClientRect();
      const draggedWidth = itemRect0.width || 240;
      const draggedHeight = itemRect0.height || 48;
      const grabOffsetX = startClientX - itemRect0.left;
      const grabOffsetY = startClientY - itemRect0.top;

      // Snapshot static slot geometry in page (document) coordinates before any transforms.
      const slotRects: SlotRect[] = initialIds.map((itemId, i) => {
        const el = itemElsRef.current.get(itemId);
        if (!el) {
          const top = scrollY0 + i * (draggedHeight + 10);
          return {
            left: scrollX0,
            top,
            width: draggedWidth,
            height: draggedHeight,
            cx: scrollX0 + draggedWidth / 2,
            cy: top + draggedHeight / 2,
          };
        }
        const r = el.getBoundingClientRect();
        const left = r.left + scrollX0;
        const top = r.top + scrollY0;
        const width = r.width || draggedWidth;
        const height = r.height || draggedHeight;
        return {
          left,
          top,
          width,
          height,
          cx: left + width / 2,
          cy: top + height / 2,
        };
      });

      let active = false;
      let latestClientX = startClientX;
      let latestClientY = startClientY;
      let liveIds = initialIds;
      let currentIndex = startIndex;
      let rafId: number | null = null;
      let prevUserSelect = '';
      let prevCursor = '';

      const updatePosition = (clientX: number, clientY: number) => {
        const pageX = clientX + window.scrollX;
        const pageY = clientY + window.scrollY;
        const draggedLeft = pageX - grabOffsetX;
        const draggedTop = pageY - grabOffsetY;
        const draggedCx = draggedLeft + draggedWidth / 2;
        const draggedCy = draggedTop + draggedHeight / 2;

        let nextIndex = currentIndex;
        if (mode === 'vertical') {
          while (nextIndex > 0 && draggedCy < slotRects[nextIndex - 1].cy) {
            nextIndex -= 1;
          }
          while (nextIndex < liveIds.length - 1 && draggedCy > slotRects[nextIndex + 1].cy) {
            nextIndex += 1;
          }
        } else {
          const distNormSq = (idx: number) => {
            const s = slotRects[idx];
            const dx = (draggedCx - s.cx) / Math.max(1, s.width);
            const dy = (draggedCy - s.cy) / Math.max(1, s.height);
            return dx * dx + dy * dy;
          };
          let bestIdx = currentIndex;
          let bestDist = distNormSq(currentIndex);
          for (let i = 0; i < slotRects.length; i++) {
            if (i === currentIndex) continue;
            const d = distNormSq(i);
            if (d + GRID_HYSTERESIS_SQ < bestDist) {
              bestDist = d;
              bestIdx = i;
            }
          }
          nextIndex = bestIdx;
        }

        if (nextIndex !== currentIndex) {
          liveIds = moveItem(liveIds, currentIndex, nextIndex);
          currentIndex = nextIndex;
          setPreviewIds(liveIds);
        }

        const targetSlot = slotRects[currentIndex] ?? slotRects[0];
        if (mode === 'vertical') {
          const minTop = (slotRects[0]?.top ?? 0) - 8;
          const maxTop = (slotRects[slotRects.length - 1]?.top ?? 0) + 8;
          const clampedTop = Math.max(minTop, Math.min(maxTop, draggedTop));
          setDragOffset({ x: 0, y: clampedTop - targetSlot.top });
        } else {
          setDragOffset({
            x: draggedLeft - targetSlot.left,
            y: draggedTop - targetSlot.top,
          });
        }
      };

      const tickAutoScroll = () => {
        if (!active) {
          rafId = null;
          return;
        }
        const vh = window.innerHeight;
        let delta = 0;
        if (latestClientY < AUTOSCROLL_EDGE_PX) {
          const ratio = Math.min(1, (AUTOSCROLL_EDGE_PX - latestClientY) / AUTOSCROLL_EDGE_PX);
          delta = -Math.ceil(ratio * AUTOSCROLL_MAX_SPEED);
        } else if (latestClientY > vh - AUTOSCROLL_EDGE_PX) {
          const ratio = Math.min(
            1,
            (latestClientY - (vh - AUTOSCROLL_EDGE_PX)) / AUTOSCROLL_EDGE_PX,
          );
          delta = Math.ceil(ratio * AUTOSCROLL_MAX_SPEED);
        }
        if (delta !== 0) {
          const before = window.scrollY;
          window.scrollBy(0, delta);
          if (window.scrollY !== before) {
            updatePosition(latestClientX, latestClientY);
          }
        }
        rafId = window.requestAnimationFrame(tickAutoScroll);
      };

      const finish = (commit: boolean) => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown);
        cleanupRef.current = null;

        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }

        if (active) {
          document.body.style.userSelect = prevUserSelect;
          document.body.style.cursor = prevCursor;
          const changed =
            commit &&
            liveIds.length === initialIds.length &&
            liveIds.some((val, idx) => val !== initialIds[idx]);
          setDraggingId(null);
          setPreviewIds(null);
          setDragOffset({ x: 0, y: 0 });
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
          if (changed) {
            onCommitRef.current(liveIds);
          }
        }
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        latestClientX = moveEvent.clientX;
        latestClientY = moveEvent.clientY;
        if (!active) {
          if (
            Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY) <
            DRAG_THRESHOLD_PX
          ) {
            return;
          }
          active = true;
          suppressClickRef.current = true;
          prevUserSelect = document.body.style.userSelect;
          prevCursor = document.body.style.cursor;
          document.body.style.userSelect = 'none';
          document.body.style.cursor = 'grabbing';
          setDraggingId(id);
          setPreviewIds(liveIds);
          rafId = window.requestAnimationFrame(tickAutoScroll);
        }
        updatePosition(moveEvent.clientX, moveEvent.clientY);
      };

      const onPointerUp = () => finish(true);
      const onPointerCancel = () => finish(false);
      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          finish(false);
        }
      };

      cleanupRef.current?.();
      cleanupRef.current = () => finish(false);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown);
    },
    [enabled, mode],
  );

  const getItemHandlers = useCallback(
    (id: string, index: number, onActivate: () => void) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        // Allow desktop mouse drag on the item while preserving native mobile/tablet touch scroll;
        // touch / stylus devices initiate drag exclusively via the GripVertical handle.
        if (e.pointerType !== 'mouse') return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea, select, [role="menu"], [data-no-drag]')) {
          return;
        }
        startPointerTracking(id, e);
      },
      onClick: () => {
        if (suppressClickRef.current) return;
        onActivate();
      },
      onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
        if (!e.altKey && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onActivate();
          return;
        }
        if (!enabled || !e.altKey) return;
        if (
          e.key !== 'ArrowUp' &&
          e.key !== 'ArrowDown' &&
          e.key !== 'ArrowLeft' &&
          e.key !== 'ArrowRight'
        ) {
          return;
        }
        const delta = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
        const nextIndex = index + delta;
        const currentIds = itemsRef.current.map((item) => item.id);
        if (nextIndex < 0 || nextIndex >= currentIds.length) return;
        e.preventDefault();
        onCommitRef.current(moveItem(currentIds, index, nextIndex));
      },
    }),
    [enabled, startPointerTracking],
  );

  const getHandleProps = useCallback(
    (id: string) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        e.stopPropagation();
        startPointerTracking(id, e);
      },
      onClick: (e: ReactMouseEvent<HTMLElement>) => {
        e.stopPropagation();
      },
    }),
    [startPointerTracking],
  );

  return {
    displayItems,
    draggingId,
    dragOffset,
    registerItem,
    getItemHandlers,
    getHandleProps,
  };
}
