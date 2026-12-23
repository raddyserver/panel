import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';

const DRAG_THRESHOLD_PX = 5;
const AUTOSCROLL_EDGE_PX = 36;
const AUTOSCROLL_MAX_SPEED = 10;

function moveItem<T>(arr: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= arr.length || to >= arr.length) {
    return [...arr];
  }
  const next = [...arr];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function useSortableList<T extends { id: string }>({
  items,
  enabled,
  scrollRef,
  onCommit,
}: {
  items: readonly T[];
  enabled: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  onCommit: (orderedIds: string[]) => void;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const rowElsRef = useRef(new Map<string, HTMLElement>());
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

  const registerRow = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) {
        rowElsRef.current.set(id, el);
      } else {
        rowElsRef.current.delete(id);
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
      const scrollEl = scrollRef.current;
      const rowEl = rowElsRef.current.get(id);
      if (!scrollEl || !rowEl) return;

      const currentItems = itemsRef.current;
      if (currentItems.length < 2) return;

      const initialIds = currentItems.map((item) => item.id);
      const startIndex = initialIds.indexOf(id);
      if (startIndex < 0) return;

      const startClientY = e.clientY;
      const containerRect0 = scrollEl.getBoundingClientRect();
      const pointerContentY0 = e.clientY - containerRect0.top + scrollEl.scrollTop;
      const grabOffsetInRow = pointerContentY0 - rowEl.offsetTop;
      const draggedHeight = rowEl.offsetHeight || 40;

      // Snapshot static slot geometry in scroll-content coordinates before any transforms.
      const slotTops: number[] = [];
      const slotCenters: number[] = [];
      for (const itemId of initialIds) {
        const el = rowElsRef.current.get(itemId);
        const top = el ? el.offsetTop : slotTops.length * (draggedHeight + 4);
        const height = el ? el.offsetHeight : draggedHeight;
        slotTops.push(top);
        slotCenters.push(top + height / 2);
      }

      let active = false;
      let latestClientY = startClientY;
      let liveIds = initialIds;
      let currentIndex = startIndex;
      let rafId: number | null = null;
      let prevUserSelect = '';
      let prevCursor = '';

      const updatePosition = (clientY: number) => {
        const el = scrollRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const pointerContentY = clientY - rect.top + el.scrollTop;
        const draggedTop = pointerContentY - grabOffsetInRow;
        const draggedCenter = draggedTop + draggedHeight / 2;

        let nextIndex = currentIndex;
        while (nextIndex > 0 && draggedCenter < slotCenters[nextIndex - 1]) {
          nextIndex -= 1;
        }
        while (nextIndex < liveIds.length - 1 && draggedCenter > slotCenters[nextIndex + 1]) {
          nextIndex += 1;
        }

        if (nextIndex !== currentIndex) {
          liveIds = moveItem(liveIds, currentIndex, nextIndex);
          currentIndex = nextIndex;
          setPreviewIds(liveIds);
        }

        const targetSlotTop = slotTops[currentIndex] ?? 0;
        const minTop = (slotTops[0] ?? 0) - 6;
        const maxTop = (slotTops[slotTops.length - 1] ?? 0) + 6;
        const clampedTop = Math.max(minTop, Math.min(maxTop, draggedTop));
        setDragOffsetY(clampedTop - targetSlotTop);
      };

      const tickAutoScroll = () => {
        if (!active) {
          rafId = null;
          return;
        }
        const el = scrollRef.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          let delta = 0;
          if (latestClientY < rect.top + AUTOSCROLL_EDGE_PX) {
            const ratio = Math.min(1, (rect.top + AUTOSCROLL_EDGE_PX - latestClientY) / AUTOSCROLL_EDGE_PX);
            delta = -Math.ceil(ratio * AUTOSCROLL_MAX_SPEED);
          } else if (latestClientY > rect.bottom - AUTOSCROLL_EDGE_PX) {
            const ratio = Math.min(1, (latestClientY - (rect.bottom - AUTOSCROLL_EDGE_PX)) / AUTOSCROLL_EDGE_PX);
            delta = Math.ceil(ratio * AUTOSCROLL_MAX_SPEED);
          }
          if (delta !== 0) {
            const before = el.scrollTop;
            el.scrollTop += delta;
            if (el.scrollTop !== before) {
              updatePosition(latestClientY);
            }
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
          setDragOffsetY(0);
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
          if (changed) {
            onCommitRef.current(liveIds);
          }
        }
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        latestClientY = moveEvent.clientY;
        if (!active) {
          if (Math.abs(moveEvent.clientY - startClientY) < DRAG_THRESHOLD_PX) return;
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
        updatePosition(moveEvent.clientY);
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
    [enabled, scrollRef],
  );

  const getRowHandlers = useCallback(
    (id: string, index: number, onSelect: () => void) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        // Allow desktop mouse drag anywhere on the row while preserving native vertical touch scroll;
        // touch / stylus devices initiate drag exclusively via the GripVertical handle.
        if (e.pointerType !== 'mouse') return;
        startPointerTracking(id, e);
      },
      onClick: () => {
        if (suppressClickRef.current) return;
        onSelect();
      },
      onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
        if (!enabled || !e.altKey) return;
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        const delta = e.key === 'ArrowUp' ? -1 : 1;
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
    }),
    [startPointerTracking],
  );

  return {
    displayItems,
    draggingId,
    dragOffsetY,
    registerRow,
    getRowHandlers,
    getHandleProps,
  };
}
