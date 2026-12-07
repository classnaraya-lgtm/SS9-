import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

interface UsePinchZoomOptions {
  minZoom?: number;
  maxZoom?: number;
  resetKey?: string | null;
}

interface PendingScrollAnchor {
  contentX: number;
  contentY: number;
  viewportOffsetX: number;
  viewportOffsetY: number;
}

export function usePinchZoom({
  minZoom = 0.75,
  maxZoom = 10,
  resetKey = null,
}: UsePinchZoomOptions = {}) {
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const setScrollContainerRef = useCallback((node: HTMLDivElement | null) => {
    scrollContainerRef.current = node;
    setContainerEl(node);
  }, []);

  const [zoom, setZoomState] = useState<number>(1);
  const [isPinching, setIsPinching] = useState<boolean>(false);

  const zoomRef = useRef<number>(1);
  const pinchStateRef = useRef<{
    active: boolean;
    startDist: number;
    startZoom: number;
    contentX: number;
    contentY: number;
  } | null>(null);
  const pendingAnchorRef = useRef<PendingScrollAnchor | null>(null);
  const recentPinchUntilRef = useRef<number>(0);

  const clampZoom = useCallback(
    (value: number) => Math.min(maxZoom, Math.max(minZoom, Number(value.toFixed(3)))),
    [minZoom, maxZoom]
  );

  const setZoom = useCallback(
    (updater: number | ((prev: number) => number)) => {
      setZoomState((prev) => {
        const nextRaw = typeof updater === 'function' ? updater(prev) : updater;
        const next = clampZoom(nextRaw);
        zoomRef.current = next;
        return next;
      });
    },
    [clampZoom]
  );

  // Reset zoom & scroll position when switching diagrams
  useEffect(() => {
    zoomRef.current = 1;
    setZoomState(1);
    setIsPinching(false);
    pinchStateRef.current = null;
    pendingAnchorRef.current = null;
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollLeft = 0;
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [resetKey]);

  // Apply scroll anchor immediately after React commits the zoomed layout dimensions
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container) return;
    pendingAnchorRef.current = null;

    const targetLeft = anchor.contentX * zoom - anchor.viewportOffsetX;
    const targetTop = anchor.contentY * zoom - anchor.viewportOffsetY;
    container.scrollLeft = Math.max(0, targetLeft);
    container.scrollTop = Math.max(0, targetTop);
  }, [zoom]);

  useEffect(() => {
    const container = containerEl;
    if (!container) return;

    const getTouchDistance = (t0: Touch, t1: Touch) =>
      Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.max(10, getTouchDistance(t0, t1));
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const rect = container.getBoundingClientRect();
        const currentZoom = zoomRef.current;

        const viewportOffsetX = midX - rect.left;
        const viewportOffsetY = midY - rect.top;

        pinchStateRef.current = {
          active: true,
          startDist: dist,
          startZoom: currentZoom,
          contentX: (container.scrollLeft + viewportOffsetX) / currentZoom,
          contentY: (container.scrollTop + viewportOffsetY) / currentZoom,
        };
        recentPinchUntilRef.current = Date.now() + 500;
        setIsPinching(true);
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      const state = pinchStateRef.current;
      if (!state?.active || e.touches.length !== 2) return;

      e.preventDefault();
      e.stopPropagation();

      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.max(10, getTouchDistance(t0, t1));
      const midX = (t0.clientX + t1.clientX) / 2;
      const midY = (t0.clientY + t1.clientY) / 2;
      const rect = container.getBoundingClientRect();

      const nextZoom = clampZoom(state.startZoom * (dist / state.startDist));
      pendingAnchorRef.current = {
        contentX: state.contentX,
        contentY: state.contentY,
        viewportOffsetX: midX - rect.left,
        viewportOffsetY: midY - rect.top,
      };
      recentPinchUntilRef.current = Date.now() + 400;
      zoomRef.current = nextZoom;
      setZoomState(nextZoom);
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2 && pinchStateRef.current?.active) {
        pinchStateRef.current = null;
        recentPinchUntilRef.current = Date.now() + 260;
        setIsPinching(false);
      }
    };

    // Prevent WebKit iPadOS Safari/Chrome page-level gesture zoom inside the diagram box
    const handleGesture = (e: Event) => {
      e.preventDefault();
    };

    // Also support two-finger trackpad pinch (ctrlKey + wheel) on desktop/laptop Chrome
    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();

      const rect = container.getBoundingClientRect();
      const viewportOffsetX = e.clientX - rect.left;
      const viewportOffsetY = e.clientY - rect.top;
      const currentZoom = zoomRef.current;
      const contentX = (container.scrollLeft + viewportOffsetX) / currentZoom;
      const contentY = (container.scrollTop + viewportOffsetY) / currentZoom;

      const factor = Math.exp(-e.deltaY * 0.008);
      const nextZoom = clampZoom(currentZoom * factor);
      pendingAnchorRef.current = {
        contentX,
        contentY,
        viewportOffsetX,
        viewportOffsetY,
      };
      zoomRef.current = nextZoom;
      setZoomState(nextZoom);
    };

    container.addEventListener('touchstart', handleTouchStart, { passive: false });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    container.addEventListener('gesturestart', handleGesture, { passive: false });
    container.addEventListener('gesturechange', handleGesture, { passive: false });
    container.addEventListener('gestureend', handleGesture, { passive: false });
    container.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchEnd);
      container.removeEventListener('gesturestart', handleGesture);
      container.removeEventListener('gesturechange', handleGesture);
      container.removeEventListener('gestureend', handleGesture);
      container.removeEventListener('wheel', handleWheel);
    };
  }, [containerEl, clampZoom]);

  const wasRecentlyPinching = useCallback(() => {
    return Date.now() < recentPinchUntilRef.current;
  }, []);

  const zoomIn = useCallback(
    () =>
      setZoom((z) => {
        const step = z >= 5 ? 1 : z >= 2.5 ? 0.5 : 0.25;
        return Math.round((z + step) * 100) / 100;
      }),
    [setZoom]
  );
  const zoomOut = useCallback(
    () =>
      setZoom((z) => {
        const step = z > 5 ? 1 : z > 2.5 ? 0.5 : 0.25;
        return Math.round((z - step) * 100) / 100;
      }),
    [setZoom]
  );
  const resetZoom = useCallback(() => {
    pendingAnchorRef.current = null;
    setZoom(1);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollLeft = 0;
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [setZoom]);

  return {
    scrollContainerRef: setScrollContainerRef,
    scrollElement: containerEl,
    zoom,
    isPinching,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    wasRecentlyPinching,
  };
}
