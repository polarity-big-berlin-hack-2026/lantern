import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  LayoutChangeEvent,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import type {
  BerlinMapBounds,
  BerlinMapCategory,
  BerlinPointWithDistance,
  GeoCoordinate,
} from "../../types/berlinMap";
import { haversineMeters, projectToMap } from "../../map/berlinMapEngine";
import type { LanternTheme } from "../theme";

// Bundled offline dual-theme Berlin basemaps (zero runtime network calls)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const BERLIN_DARK_MAP = require("../../../assets/maps/berlin-dark.png");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const BERLIN_LIGHT_MAP = require("../../../assets/maps/berlin-light.png");

export interface CategoryVisual {
  color: string;
  soft: string;
  icon: keyof typeof Ionicons.glyphMap;
  shortLabel: string;
}

export function getCategoryVisual(
  category: BerlinMapCategory,
  theme: LanternTheme
): CategoryVisual {
  const isDark = theme.mode === "dark";
  switch (category) {
    case "water":
      return {
        color: theme.blue,
        soft: isDark ? "rgba(10, 132, 255, 0.16)" : "rgba(0, 122, 255, 0.12)",
        icon: "water",
        shortLabel: "Water",
      };
    case "hub":
      return {
        color: theme.amber,
        soft: theme.amberSoft,
        icon: "radio",
        shortLabel: "Info Hub",
      };
    case "shelter":
      return {
        color: theme.green,
        soft: theme.greenSoft,
        icon: "home",
        shortLabel: "Shelter",
      };
    case "medical":
      return {
        color: theme.red,
        soft: theme.redSoft,
        icon: "medkit",
        shortLabel: "Medical",
      };
    case "power":
      return {
        color: isDark ? "#BF5AF2" : "#AF52DE",
        soft: isDark ? "rgba(191, 90, 242, 0.16)" : "rgba(175, 82, 222, 0.12)",
        icon: "flash",
        shortLabel: "Power",
      };
  }
}

export interface BerlinMapCanvasProps {
  theme: LanternTheme;
  bounds: BerlinMapBounds;
  points: BerlinPointWithDistance[];
  origin: GeoCoordinate;
  selectedPoint: BerlinPointWithDistance | null;
  focusNonce?: number;
  onSelectPoint: (item: BerlinPointWithDistance | null) => void;
}

interface TransformState {
  scale: number;
  tx: number;
  ty: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

const MIN_SCALE = 1.0;
const MAX_SCALE = 4.5;
const DEFAULT_SCALE = 2.0;
const FOCUS_MIN_SCALE = 2.6;
const SCALE_CANDIDATES_M = [100, 200, 250, 500, 1000, 2000, 5000, 10000];
const PIN_CULL_MARGIN = 36;

const WEB_CANVAS_STYLE: ViewStyle | undefined =
  Platform.OS === "web"
    ? ({
        cursor: "grab",
        userSelect: "none",
        touchAction: "none",
      } as unknown as ViewStyle)
    : undefined;

const WEB_CANVAS_DRAGGING_STYLE: ViewStyle | undefined =
  Platform.OS === "web"
    ? ({
        cursor: "grabbing",
      } as unknown as ViewStyle)
    : undefined;

function clamp(value: number, min: number, max: number): number {
  if (min > max) return min;
  return Math.max(min, Math.min(max, value));
}

function computeBaseDimensions(
  vpW: number,
  vpH: number,
  bounds: BerlinMapBounds
): { baseW: number; baseH: number } {
  if (vpW <= 0 || vpH <= 0) return { baseW: 0, baseH: 0 };
  const imageAspect =
    bounds.imageWidth > 0 && bounds.imageHeight > 0
      ? bounds.imageWidth / bounds.imageHeight
      : 4 / 3;
  // Cover fit ensures the map fills the entire viewport at scale 1.0 with zero empty edges
  const baseH = Math.max(vpH, vpW / imageAspect);
  const baseW = baseH * imageAspect;
  return { baseW, baseH };
}

function clampTransform(
  next: TransformState,
  vpW: number,
  vpH: number,
  bounds: BerlinMapBounds
): TransformState {
  const scale = clamp(next.scale, MIN_SCALE, MAX_SCALE);
  if (vpW <= 0 || vpH <= 0) {
    return { scale, tx: 0, ty: 0 };
  }
  const { baseW, baseH } = computeBaseDimensions(vpW, vpH, bounds);
  const scaledW = baseW * scale;
  const scaledH = baseH * scale;
  const minTx = Math.min(0, vpW - scaledW);
  const minTy = Math.min(0, vpH - scaledH);
  return {
    scale,
    tx: clamp(next.tx, minTx, 0),
    ty: clamp(next.ty, minTy, 0),
  };
}

function centerTransformOnCoord(
  coord: GeoCoordinate,
  targetScale: number,
  vpW: number,
  vpH: number,
  bounds: BerlinMapBounds
): TransformState {
  const scale = clamp(targetScale, MIN_SCALE, MAX_SCALE);
  if (vpW <= 0 || vpH <= 0) {
    return { scale, tx: 0, ty: 0 };
  }
  const { baseW, baseH } = computeBaseDimensions(vpW, vpH, bounds);
  const proj = projectToMap(coord.lat, coord.lng, bounds);
  const tx = vpW / 2 - proj.u * baseW * scale;
  const ty = vpH / 2 - proj.v * baseH * scale;
  return clampTransform({ scale, tx, ty }, vpW, vpH, bounds);
}

function zoomTransformAroundPoint(
  current: TransformState,
  nextScaleRaw: number,
  focalX: number,
  focalY: number,
  vpW: number,
  vpH: number,
  bounds: BerlinMapBounds
): TransformState {
  if (vpW <= 0 || vpH <= 0) return current;
  const nextScale = clamp(nextScaleRaw, MIN_SCALE, MAX_SCALE);
  const { baseW, baseH } = computeBaseDimensions(vpW, vpH, bounds);
  if (baseW <= 0 || baseH <= 0) return current;
  const u = (focalX - current.tx) / (baseW * current.scale);
  const v = (focalY - current.ty) / (baseH * current.scale);
  const nextTx = focalX - u * baseW * nextScale;
  const nextTy = focalY - v * baseH * nextScale;
  return clampTransform(
    { scale: nextScale, tx: nextTx, ty: nextTy },
    vpW,
    vpH,
    bounds
  );
}

export function BerlinMapCanvas({
  theme,
  bounds,
  points,
  origin,
  selectedPoint,
  focusNonce = 0,
  onSelectPoint,
}: BerlinMapCanvasProps) {
  const [viewport, setViewport] = useState<ViewportSize>({
    width: 0,
    height: 0,
  });
  const [transform, setTransform] = useState<TransformState>({
    scale: DEFAULT_SCALE,
    tx: 0,
    ty: 0,
  });
  const [isDragging, setIsDragging] = useState(false);

  const containerRef = useRef<View>(null);
  const viewportRef = useRef<ViewportSize>({ width: 0, height: 0 });
  const transformRef = useRef<TransformState>(transform);
  const boundsRef = useRef<BerlinMapBounds>(bounds);
  const initializedRef = useRef(false);
  const animFrameRef = useRef<number | null>(null);

  // Gesture scratch refs for PanResponder (single-finger drag + two-finger pinch)
  const gestureRef = useRef<{
    mode: "none" | "pan" | "pinch";
    startTransform: TransformState;
    startDx: number;
    startDy: number;
    pinchStartDist: number;
    pinchStartMidX: number;
    pinchStartMidY: number;
    pinchFocalX: number;
    pinchFocalY: number;
  }>({
    mode: "none",
    startTransform: transform,
    startDx: 0,
    startDy: 0,
    pinchStartDist: 1,
    pinchStartMidX: 0,
    pinchStartMidY: 0,
    pinchFocalX: 0,
    pinchFocalY: 0,
  });

  boundsRef.current = bounds;
  transformRef.current = transform;

  const cancelAnimation = useCallback(() => {
    if (
      animFrameRef.current !== null &&
      typeof cancelAnimationFrame === "function"
    ) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
  }, []);

  const commitTransform = useCallback((next: TransformState) => {
    transformRef.current = next;
    setTransform(next);
  }, []);

  const animateToTransform = useCallback(
    (target: TransformState, durationMs = 190) => {
      cancelAnimation();
      const start = transformRef.current;
      if (
        Math.abs(start.scale - target.scale) < 0.005 &&
        Math.abs(start.tx - target.tx) < 0.5 &&
        Math.abs(start.ty - target.ty) < 0.5
      ) {
        commitTransform(target);
        return;
      }
      if (typeof requestAnimationFrame !== "function") {
        commitTransform(target);
        return;
      }
      const startTime = Date.now();
      const step = () => {
        const elapsed = Date.now() - startTime;
        const t = Math.min(1, elapsed / durationMs);
        // Cubic ease-out for calm Apple Maps deceleration
        const eased = 1 - Math.pow(1 - t, 3);
        const vp = viewportRef.current;
        const interpolated = clampTransform(
          {
            scale: start.scale + (target.scale - start.scale) * eased,
            tx: start.tx + (target.tx - start.tx) * eased,
            ty: start.ty + (target.ty - start.ty) * eased,
          },
          vp.width,
          vp.height,
          boundsRef.current
        );
        commitTransform(interpolated);
        if (t < 1) {
          animFrameRef.current = requestAnimationFrame(step);
        } else {
          animFrameRef.current = null;
        }
      };
      animFrameRef.current = requestAnimationFrame(step);
    },
    [cancelAnimation, commitTransform]
  );

  useEffect(() => {
    return () => cancelAnimation();
  }, [cancelAnimation]);

  // Keep map centered smoothly on layout initialization & viewport resize
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      if (width <= 0 || height <= 0) return;

      const prev = viewportRef.current;
      if (
        Math.abs(prev.width - width) < 0.5 &&
        Math.abs(prev.height - height) < 0.5
      ) {
        return;
      }

      viewportRef.current = { width, height };
      setViewport({ width, height });

      if (!initializedRef.current) {
        initializedRef.current = true;
        const focusCoord = selectedPoint
          ? { lat: selectedPoint.point.lat, lng: selectedPoint.point.lng }
          : origin;
        const initialScale = selectedPoint
          ? Math.max(DEFAULT_SCALE, FOCUS_MIN_SCALE)
          : DEFAULT_SCALE;
        commitTransform(
          centerTransformOnCoord(
            focusCoord,
            initialScale,
            width,
            height,
            boundsRef.current
          )
        );
        return;
      }

      // Preserve the geographic center of the viewport across resizes (e.g. bottom card expand)
      if (prev.width > 0 && prev.height > 0) {
        const cur = transformRef.current;
        const oldBase = computeBaseDimensions(
          prev.width,
          prev.height,
          boundsRef.current
        );
        const newBase = computeBaseDimensions(width, height, boundsRef.current);
        if (oldBase.baseW > 0 && oldBase.baseH > 0) {
          const centerU = (prev.width / 2 - cur.tx) / (oldBase.baseW * cur.scale);
          const centerV =
            (prev.height / 2 - cur.ty) / (oldBase.baseH * cur.scale);
          const nextTx = width / 2 - centerU * newBase.baseW * cur.scale;
          const nextTy = height / 2 - centerV * newBase.baseH * cur.scale;
          commitTransform(
            clampTransform(
              { scale: cur.scale, tx: nextTx, ty: nextTy },
              width,
              height,
              boundsRef.current
            )
          );
        }
      }
    },
    [commitTransform, origin, selectedPoint]
  );

  // Focus selected point when selection changes
  const selectedId = selectedPoint?.point.id ?? null;
  const selectedLat = selectedPoint?.point.lat ?? null;
  const selectedLng = selectedPoint?.point.lng ?? null;

  useEffect(() => {
    if (!initializedRef.current) return;
    if (selectedId === null || selectedLat === null || selectedLng === null) {
      return;
    }
    const vp = viewportRef.current;
    if (vp.width <= 0 || vp.height <= 0) return;
    const targetScale = Math.max(transformRef.current.scale, FOCUS_MIN_SCALE);
    const next = centerTransformOnCoord(
      { lat: selectedLat, lng: selectedLng },
      targetScale,
      vp.width,
      vp.height,
      boundsRef.current
    );
    animateToTransform(next, 210);
  }, [selectedId, selectedLat, selectedLng, animateToTransform]);

  // Explicit external focus trigger (e.g. area changed or nearest card tapped)
  const prevFocusNonceRef = useRef(focusNonce);
  useEffect(() => {
    if (focusNonce === prevFocusNonceRef.current) return;
    prevFocusNonceRef.current = focusNonce;
    if (!initializedRef.current) return;
    const vp = viewportRef.current;
    if (vp.width <= 0 || vp.height <= 0) return;
    const targetCoord =
      selectedLat !== null && selectedLng !== null
        ? { lat: selectedLat, lng: selectedLng }
        : origin;
    const targetScale =
      selectedLat !== null
        ? Math.max(transformRef.current.scale, FOCUS_MIN_SCALE)
        : Math.max(transformRef.current.scale, 2.2);
    const next = centerTransformOnCoord(
      targetCoord,
      targetScale,
      vp.width,
      vp.height,
      boundsRef.current
    );
    animateToTransform(next, 210);
  }, [focusNonce, selectedLat, selectedLng, origin, animateToTransform]);

  // Web cursor-centered scroll-wheel zoom (prevents outer page scroll)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = containerRef.current as unknown as HTMLElement | null;
    if (!el || typeof el.addEventListener !== "function") return;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      cancelAnimation();
      const vp = viewportRef.current;
      if (vp.width <= 0 || vp.height <= 0) return;
      const rect = el.getBoundingClientRect();
      const focalX = event.clientX - rect.left;
      const focalY = event.clientY - rect.top;
      const factor = clamp(Math.exp(-event.deltaY * 0.0022), 0.72, 1.38);
      const cur = transformRef.current;
      const next = zoomTransformAroundPoint(
        cur,
        cur.scale * factor,
        focalX,
        focalY,
        vp.width,
        vp.height,
        boundsRef.current
      );
      commitTransform(next);
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [cancelAnimation, commitTransform]);

  // Touch drag + two-finger pinch + web mouse drag
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (evt, gestureState) => {
          const touchCount = evt.nativeEvent.touches?.length ?? 0;
          if (touchCount >= 2) return true;
          return Math.abs(gestureState.dx) > 4 || Math.abs(gestureState.dy) > 4;
        },
        onPanResponderGrant: (evt, gestureState) => {
          cancelAnimation();
          setIsDragging(true);
          const touches = evt.nativeEvent.touches;
          if (touches && touches.length >= 2) {
            const t0 = touches[0];
            const t1 = touches[1];
            const dist = Math.max(
              10,
              Math.hypot(t1.pageX - t0.pageX, t1.pageY - t0.pageY)
            );
            const vp = viewportRef.current;
            const focalX =
              typeof t0.locationX === "number" &&
              typeof t1.locationX === "number"
                ? (t0.locationX + t1.locationX) / 2
                : vp.width / 2;
            const focalY =
              typeof t0.locationY === "number" &&
              typeof t1.locationY === "number"
                ? (t0.locationY + t1.locationY) / 2
                : vp.height / 2;
            gestureRef.current = {
              mode: "pinch",
              startTransform: transformRef.current,
              startDx: gestureState.dx,
              startDy: gestureState.dy,
              pinchStartDist: dist,
              pinchStartMidX: (t0.pageX + t1.pageX) / 2,
              pinchStartMidY: (t0.pageY + t1.pageY) / 2,
              pinchFocalX: focalX,
              pinchFocalY: focalY,
            };
          } else {
            gestureRef.current = {
              mode: "pan",
              startTransform: transformRef.current,
              startDx: gestureState.dx,
              startDy: gestureState.dy,
              pinchStartDist: 1,
              pinchStartMidX: 0,
              pinchStartMidY: 0,
              pinchFocalX: 0,
              pinchFocalY: 0,
            };
          }
        },
        onPanResponderMove: (evt, gestureState) => {
          const vp = viewportRef.current;
          if (vp.width <= 0 || vp.height <= 0) return;
          const touches = evt.nativeEvent.touches;

          if (touches && touches.length >= 2) {
            const t0 = touches[0];
            const t1 = touches[1];
            const dist = Math.max(
              10,
              Math.hypot(t1.pageX - t0.pageX, t1.pageY - t0.pageY)
            );
            const midX = (t0.pageX + t1.pageX) / 2;
            const midY = (t0.pageY + t1.pageY) / 2;

            if (gestureRef.current.mode !== "pinch") {
              const focalX =
                typeof t0.locationX === "number" &&
                typeof t1.locationX === "number"
                  ? (t0.locationX + t1.locationX) / 2
                  : vp.width / 2;
              const focalY =
                typeof t0.locationY === "number" &&
                typeof t1.locationY === "number"
                  ? (t0.locationY + t1.locationY) / 2
                  : vp.height / 2;
              gestureRef.current = {
                mode: "pinch",
                startTransform: transformRef.current,
                startDx: gestureState.dx,
                startDy: gestureState.dy,
                pinchStartDist: dist,
                pinchStartMidX: midX,
                pinchStartMidY: midY,
                pinchFocalX: focalX,
                pinchFocalY: focalY,
              };
              return;
            }

            const ratio = dist / gestureRef.current.pinchStartDist;
            const zoomed = zoomTransformAroundPoint(
              gestureRef.current.startTransform,
              gestureRef.current.startTransform.scale * ratio,
              gestureRef.current.pinchFocalX,
              gestureRef.current.pinchFocalY,
              vp.width,
              vp.height,
              boundsRef.current
            );
            const panDx = midX - gestureRef.current.pinchStartMidX;
            const panDy = midY - gestureRef.current.pinchStartMidY;
            const next = clampTransform(
              {
                scale: zoomed.scale,
                tx: zoomed.tx + panDx,
                ty: zoomed.ty + panDy,
              },
              vp.width,
              vp.height,
              boundsRef.current
            );
            commitTransform(next);
            return;
          }

          // Transition cleanly from 2-finger pinch to 1-finger pan without jumping
          if (gestureRef.current.mode !== "pan") {
            gestureRef.current = {
              mode: "pan",
              startTransform: transformRef.current,
              startDx: gestureState.dx,
              startDy: gestureState.dy,
              pinchStartDist: 1,
              pinchStartMidX: 0,
              pinchStartMidY: 0,
              pinchFocalX: 0,
              pinchFocalY: 0,
            };
            return;
          }

          const deltaX = gestureState.dx - gestureRef.current.startDx;
          const deltaY = gestureState.dy - gestureRef.current.startDy;
          const next = clampTransform(
            {
              scale: gestureRef.current.startTransform.scale,
              tx: gestureRef.current.startTransform.tx + deltaX,
              ty: gestureRef.current.startTransform.ty + deltaY,
            },
            vp.width,
            vp.height,
            boundsRef.current
          );
          commitTransform(next);
        },
        onPanResponderRelease: () => {
          gestureRef.current.mode = "none";
          setIsDragging(false);
        },
        onPanResponderTerminate: () => {
          gestureRef.current.mode = "none";
          setIsDragging(false);
        },
      }),
    [cancelAnimation, commitTransform]
  );

  // Floating map controls
  const handleZoomBy = useCallback(
    (multiplier: number) => {
      Haptics.selectionAsync().catch(() => {});
      const vp = viewportRef.current;
      if (vp.width <= 0 || vp.height <= 0) return;
      const cur = transformRef.current;
      const next = zoomTransformAroundPoint(
        cur,
        cur.scale * multiplier,
        vp.width / 2,
        vp.height / 2,
        vp.width,
        vp.height,
        boundsRef.current
      );
      animateToTransform(next, 160);
    },
    [animateToTransform]
  );

  const handleRecenterOrigin = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    const vp = viewportRef.current;
    if (vp.width <= 0 || vp.height <= 0) return;
    const next = centerTransformOnCoord(
      origin,
      Math.max(transformRef.current.scale, 2.3),
      vp.width,
      vp.height,
      boundsRef.current
    );
    animateToTransform(next, 210);
  }, [origin, animateToTransform]);

  const isOverviewZoom = transform.scale <= 1.15;

  const handleToggleFullBerlin = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    const vp = viewportRef.current;
    if (vp.width <= 0 || vp.height <= 0) return;
    if (transformRef.current.scale > 1.15) {
      // Reset to full Berlin overview centered on geographic middle
      const midCoord = {
        lat: (boundsRef.current.minLat + boundsRef.current.maxLat) / 2,
        lng: (boundsRef.current.minLng + boundsRef.current.maxLng) / 2,
      };
      const next = centerTransformOnCoord(
        midCoord,
        MIN_SCALE,
        vp.width,
        vp.height,
        boundsRef.current
      );
      animateToTransform(next, 210);
    } else {
      // Expand back into user's reference area
      const target =
        selectedPoint !== null
          ? { lat: selectedPoint.point.lat, lng: selectedPoint.point.lng }
          : origin;
      const next = centerTransformOnCoord(
        target,
        DEFAULT_SCALE,
        vp.width,
        vp.height,
        boundsRef.current
      );
      animateToTransform(next, 210);
    }
  }, [origin, selectedPoint, animateToTransform]);

  // Derived screen geometry
  const { baseW, baseH } = useMemo(
    () => computeBaseDimensions(viewport.width, viewport.height, bounds),
    [viewport.width, viewport.height, bounds]
  );
  const scaledW = baseW * transform.scale;
  const scaledH = baseH * transform.scale;

  // Accurate live cartographic scale bar from Berlin center latitude
  const totalMapWidthMeters = useMemo(() => {
    const midLat = (bounds.minLat + bounds.maxLat) / 2;
    return haversineMeters(
      { lat: midLat, lng: bounds.minLng },
      { lat: midLat, lng: bounds.maxLng }
    );
  }, [bounds]);

  const scaleBar = useMemo(() => {
    if (scaledW <= 0 || totalMapWidthMeters <= 0) {
      return { widthPx: 54, label: "1 km" };
    }
    const metersPerPx = totalMapWidthMeters / scaledW;
    let bestDist = 1000;
    let bestScore = Infinity;
    for (const candidate of SCALE_CANDIDATES_M) {
      const px = candidate / metersPerPx;
      const inRangePenalty = px < 34 || px > 98 ? 1000 : 0;
      const score = inRangePenalty + Math.abs(px - 60);
      if (score < bestScore) {
        bestScore = score;
        bestDist = candidate;
      }
    }
    const widthPx = clamp(Math.round(bestDist / metersPerPx), 30, 96);
    const label = bestDist >= 1000 ? `${bestDist / 1000} km` : `${bestDist} m`;
    return { widthPx, label };
  }, [scaledW, totalMapWidthMeters]);

  // Origin screen coordinates
  const originScreen = useMemo(() => {
    if (scaledW <= 0 || scaledH <= 0) return null;
    const proj = projectToMap(origin.lat, origin.lng, bounds);
    return {
      x: transform.tx + proj.u * scaledW,
      y: transform.ty + proj.v * scaledH,
    };
  }, [origin.lat, origin.lng, bounds, transform.tx, transform.ty, scaledW, scaledH]);

  // Selected walking vector geometry (rotated crisp dashed connector)
  const walkingVector = useMemo(() => {
    if (!selectedPoint || !originScreen || scaledW <= 0 || scaledH <= 0) {
      return null;
    }
    const targetProj = projectToMap(
      selectedPoint.point.lat,
      selectedPoint.point.lng,
      bounds
    );
    const targetX = transform.tx + targetProj.u * scaledW;
    const targetY = transform.ty + targetProj.v * scaledH;
    const dx = targetX - originScreen.x;
    const dy = targetY - originScreen.y;
    const length = Math.hypot(dx, dy);
    if (length < 10) return null;

    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    const midX = (originScreen.x + targetX) / 2;
    const midY = (originScreen.y + targetY) / 2;
    const dashCount = Math.min(28, Math.max(3, Math.floor(length / 11)));
    const visual = getCategoryVisual(selectedPoint.point.category, theme);

    return {
      left: midX - length / 2,
      top: midY - 1.5,
      length,
      angleDeg,
      dashCount,
      color: visual.color,
    };
  }, [
    selectedPoint,
    originScreen,
    bounds,
    transform.tx,
    transform.ty,
    scaledW,
    scaledH,
    theme,
  ]);

  // Visible POI pins culled to viewport + margin, selected rendered last (top z-order)
  const visiblePins = useMemo(() => {
    if (
      viewport.width <= 0 ||
      viewport.height <= 0 ||
      scaledW <= 0 ||
      scaledH <= 0
    ) {
      return [];
    }
    const items: Array<{
      item: BerlinPointWithDistance;
      x: number;
      y: number;
      isSelected: boolean;
    }> = [];
    let selectedEntry: (typeof items)[number] | null = null;

    for (const item of points) {
      const proj = projectToMap(item.point.lat, item.point.lng, bounds);
      const x = transform.tx + proj.u * scaledW;
      const y = transform.ty + proj.v * scaledH;
      const isSelected = selectedPoint?.point.id === item.point.id;

      if (
        !isSelected &&
        (x < -PIN_CULL_MARGIN ||
          x > viewport.width + PIN_CULL_MARGIN ||
          y < -PIN_CULL_MARGIN ||
          y > viewport.height + PIN_CULL_MARGIN)
      ) {
        continue;
      }
      const entry = { item, x, y, isSelected };
      if (isSelected) {
        selectedEntry = entry;
      } else {
        items.push(entry);
      }
    }

    if (selectedEntry) {
      items.push(selectedEntry);
    }
    return items;
  }, [
    points,
    bounds,
    viewport.width,
    viewport.height,
    transform.tx,
    transform.ty,
    scaledW,
    scaledH,
    selectedPoint,
  ]);

  const pinIdleBorder = theme.mode === "dark" ? theme.bg : "#FFFFFF";
  const canZoomIn = transform.scale < MAX_SCALE - 0.05;
  const canZoomOut = transform.scale > MIN_SCALE + 0.05;

  return (
    <View
      ref={containerRef}
      onLayout={handleLayout}
      style={[
        styles.viewport,
        { backgroundColor: theme.bg, borderColor: theme.border },
        WEB_CANVAS_STYLE,
        isDragging ? WEB_CANVAS_DRAGGING_STYLE : undefined,
      ]}
      {...panResponder.panHandlers}
    >
      {/* Dual-Theme Offline Berlin Cartography Basemap */}
      {scaledW > 0 && scaledH > 0 && (
        <View
          pointerEvents="none"
          style={[
            styles.mapImageWrap,
            {
              width: scaledW,
              height: scaledH,
              transform: [
                { translateX: transform.tx },
                { translateY: transform.ty },
              ],
            },
          ]}
        >
          <Image
            source={theme.mode === "dark" ? BERLIN_DARK_MAP : BERLIN_LIGHT_MAP}
            resizeMode="stretch"
            style={styles.mapImage}
          />
        </View>
      )}

      {/* Background tap target to dismiss active pin selection cleanly */}
      {selectedPoint !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear selected map location"
          onPress={() => onSelectPoint(null)}
          style={StyleSheet.absoluteFill}
        />
      )}

      {/* Crisp Dashed Walking Vector Line (Origin -> Selected POI) */}
      {walkingVector && (
        <View
          pointerEvents="none"
          style={[
            styles.vectorContainer,
            {
              left: walkingVector.left,
              top: walkingVector.top,
              width: walkingVector.length,
              transform: [{ rotate: `${walkingVector.angleDeg}deg` }],
            },
          ]}
        >
          {Array.from({ length: walkingVector.dashCount }).map((_, idx) => (
            <View
              key={idx}
              style={[
                styles.vectorDash,
                { backgroundColor: walkingVector.color },
              ]}
            />
          ))}
        </View>
      )}

      {/* User Reference Location Marker (Crisp Apple Blue Dot + Soft Halo) */}
      {originScreen &&
        originScreen.x >= -24 &&
        originScreen.x <= viewport.width + 24 &&
        originScreen.y >= -24 &&
        originScreen.y <= viewport.height + 24 && (
          <View
            pointerEvents="none"
            style={[
              styles.originMarkerWrap,
              {
                left: originScreen.x - 16,
                top: originScreen.y - 16,
              },
            ]}
          >
            <View
              style={[
                styles.originHalo,
                {
                  backgroundColor:
                    theme.mode === "dark"
                      ? "rgba(10, 132, 255, 0.28)"
                      : "rgba(0, 122, 255, 0.22)",
                },
              ]}
            />
            <View
              style={[styles.originDot, { backgroundColor: theme.blue }]}
            />
          </View>
        )}

      {/* Crisp Native Screen-Space POI Pins (Never Pixelate When Zoomed) */}
      {visiblePins.map(({ item, x, y, isSelected }) => {
        const visual = getCategoryVisual(item.point.category, theme);
        const size = isSelected ? 34 : 24;
        const radius = size / 2;
        const showLabelAbove = y > 72;

        return (
          <React.Fragment key={item.point.id}>
            {isSelected && (
              <View
                pointerEvents="none"
                style={[
                  styles.selectedHalo,
                  {
                    left: x - 23,
                    top: y - 23,
                    backgroundColor: visual.soft,
                    borderColor: visual.color,
                  },
                ]}
              />
            )}
            <Pressable
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                onSelectPoint(item);
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`${item.point.name}, ${item.formattedDistance}, ${item.walkingMinutes} minutes walk`}
              accessibilityState={{ selected: isSelected }}
              style={({ pressed }) => [
                styles.pinBase,
                {
                  left: x - radius,
                  top: y - radius,
                  width: size,
                  height: size,
                  borderRadius: radius,
                  backgroundColor: visual.color,
                  borderColor: isSelected ? "#FFFFFF" : pinIdleBorder,
                  borderWidth: isSelected ? 2.5 : 1.5,
                  zIndex: isSelected ? 30 : 10,
                  transform: [{ scale: pressed ? 0.92 : 1 }],
                },
                isSelected && styles.pinSelectedShadow,
              ]}
            >
              <Ionicons
                name={visual.icon}
                size={isSelected ? 16 : 12}
                color="#FFFFFF"
              />
            </Pressable>

            {isSelected &&
              x > -60 &&
              x < viewport.width + 60 &&
              y > -20 &&
              y < viewport.height + 20 && (
                <View
                  pointerEvents="none"
                  style={[
                    styles.pinCallout,
                    {
                      left: clamp(x - 86, 10, Math.max(10, viewport.width - 182)),
                      top: showLabelAbove ? y - 47 : y + 24,
                      backgroundColor: theme.surface,
                      borderColor: theme.border,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={[styles.pinCalloutText, { color: theme.text }]}
                  >
                    {item.point.name}
                  </Text>
                </View>
              )}
          </React.Fragment>
        );
      })}

      {/* Floating Top-Left Offline Badge & Live Cartographic Scale Bar */}
      <View pointerEvents="none" style={styles.topLeftStack}>
        <View
          style={[
            styles.offlinePill,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <View style={[styles.greenDot, { backgroundColor: theme.green }]} />
          <Text style={[styles.offlineText, { color: theme.text }]}>
            Offline · Berlin
          </Text>
        </View>

        <View
          style={[
            styles.scalePill,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <View
            style={[
              styles.scaleBracket,
              { width: scaleBar.widthPx, borderColor: theme.text2 },
            ]}
          />
          <Text style={[styles.scaleLabel, { color: theme.text2 }]}>
            {scaleBar.label}
          </Text>
        </View>
      </View>

      {/* Floating Right-Edge Apple Maps Controls (+ / - / Locate / Overview) */}
      <View style={styles.rightControlsStack}>
        <View
          style={[
            styles.controlGroup,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <Pressable
            onPress={() => handleZoomBy(1.4)}
            disabled={!canZoomIn}
            accessibilityRole="button"
            accessibilityLabel="Zoom in"
            hitSlop={4}
            style={({ pressed }) => [
              styles.controlBtn,
              {
                backgroundColor: pressed ? theme.surface2 : "transparent",
                opacity: canZoomIn ? 1 : 0.35,
              },
            ]}
          >
            <Ionicons name="add" size={18} color={theme.text} />
          </Pressable>
          <View
            style={[styles.controlDivider, { backgroundColor: theme.border }]}
          />
          <Pressable
            onPress={() => handleZoomBy(1 / 1.4)}
            disabled={!canZoomOut}
            accessibilityRole="button"
            accessibilityLabel="Zoom out"
            hitSlop={4}
            style={({ pressed }) => [
              styles.controlBtn,
              {
                backgroundColor: pressed ? theme.surface2 : "transparent",
                opacity: canZoomOut ? 1 : 0.35,
              },
            ]}
          >
            <Ionicons name="remove" size={18} color={theme.text} />
          </Pressable>
        </View>

        <View
          style={[
            styles.controlGroup,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <Pressable
            onPress={handleRecenterOrigin}
            accessibilityRole="button"
            accessibilityLabel="Center on my Berlin area"
            hitSlop={4}
            style={({ pressed }) => [
              styles.controlBtn,
              { backgroundColor: pressed ? theme.surface2 : "transparent" },
            ]}
          >
            <Ionicons name="locate" size={17} color={theme.blue} />
          </Pressable>
          <View
            style={[styles.controlDivider, { backgroundColor: theme.border }]}
          />
          <Pressable
            onPress={handleToggleFullBerlin}
            accessibilityRole="button"
            accessibilityLabel={
              isOverviewZoom ? "Zoom in to area" : "Reset to full Berlin map"
            }
            hitSlop={4}
            style={({ pressed }) => [
              styles.controlBtn,
              { backgroundColor: pressed ? theme.surface2 : "transparent" },
            ]}
          >
            <Ionicons
              name={isOverviewZoom ? "expand-outline" : "contract-outline"}
              size={16}
              color={theme.text}
            />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  viewport: {
    flex: 1,
    minHeight: 280,
    position: "relative",
    overflow: "hidden",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  mapImageWrap: {
    position: "absolute",
    left: 0,
    top: 0,
  },
  mapImage: {
    width: "100%",
    height: "100%",
  },
  vectorContainer: {
    position: "absolute",
    height: 3,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    zIndex: 8,
    overflow: "hidden",
  },
  vectorDash: {
    width: 5,
    height: 2.5,
    borderRadius: 1.5,
    opacity: 0.82,
  },
  originMarkerWrap: {
    position: "absolute",
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 20,
  },
  originHalo: {
    position: "absolute",
    width: 32,
    height: 32,
    borderRadius: 16,
  },
  originDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2.5,
    borderColor: "#FFFFFF",
    shadowColor: "#000000",
    shadowOpacity: 0.35,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 4,
  },
  selectedHalo: {
    position: "absolute",
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: 1.5,
    zIndex: 25,
    opacity: 0.9,
  },
  pinBase: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000000",
    shadowOpacity: 0.28,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  pinSelectedShadow: {
    shadowOpacity: 0.42,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 7,
  },
  pinCallout: {
    position: "absolute",
    width: 172,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    zIndex: 35,
    shadowColor: "#000000",
    shadowOpacity: 0.22,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 5,
  },
  pinCalloutText: {
    fontSize: 11.5,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  topLeftStack: {
    position: "absolute",
    top: 10,
    left: 12,
    alignItems: "flex-start",
    gap: 6,
    zIndex: 40,
  },
  offlinePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  greenDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  offlineText: {
    fontSize: 11.5,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  scalePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  scaleBracket: {
    height: 5,
    borderBottomWidth: 1.5,
    borderLeftWidth: 1.5,
    borderRightWidth: 1.5,
    marginTop: 1,
  },
  scaleLabel: {
    fontSize: 10.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  rightControlsStack: {
    position: "absolute",
    top: 10,
    right: 12,
    gap: 8,
    zIndex: 40,
  },
  controlGroup: {
    width: 36,
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  controlBtn: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  controlDivider: {
    height: StyleSheet.hairlineWidth,
  },
});
