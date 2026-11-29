/**
 * Safe, zero-dependency device/browser GPS helper for Lantern's offline Berlin map.
 *
 * - Never makes network requests.
 * - Never throws or crashes when geolocation is unavailable (Node, Simulator, restricted WebView).
 * - Checks returned coordinates against Berlin's bundled map bounds so users outside
 *   Berlin get a calm, helpful prompt to choose a Berlin neighborhood instead.
 */

import type { BerlinMapBounds, GeoCoordinate } from "../types/berlinMap";
import { isWithinBounds } from "./berlinMapEngine";

export type LocationLookupFailureReason =
  | "unavailable"
  | "permission_denied"
  | "timeout"
  | "position_unavailable"
  | "outside_berlin";

export type LocationLookupResult =
  | {
      ok: true;
      coord: GeoCoordinate;
      insideBerlin: true;
      accuracyMeters?: number;
      message: string;
    }
  | {
      ok: false;
      reason: "outside_berlin";
      coord: GeoCoordinate;
      insideBerlin: false;
      accuracyMeters?: number;
      message: string;
    }
  | {
      ok: false;
      reason: Exclude<LocationLookupFailureReason, "outside_berlin">;
      insideBerlin: false;
      message: string;
    };

export interface LocationRequestOptions {
  timeoutMs?: number;
  maximumAgeMs?: number;
  enableHighAccuracy?: boolean;
}

interface GeolocationPositionLike {
  coords?: {
    latitude?: number;
    longitude?: number;
    accuracy?: number;
  };
}

interface GeolocationErrorLike {
  code?: number;
  message?: string;
}

interface GeolocationLike {
  getCurrentPosition: (
    success: (pos: GeolocationPositionLike) => void,
    error?: (err: GeolocationErrorLike) => void,
    options?: {
      enableHighAccuracy?: boolean;
      timeout?: number;
      maximumAge?: number;
    }
  ) => void;
}

interface GlobalWithNavigator {
  navigator?: {
    geolocation?: GeolocationLike;
  };
}

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_AGE_MS = 60_000;

export async function requestBrowserOrDeviceLocation(
  bounds: BerlinMapBounds,
  options?: LocationRequestOptions
): Promise<LocationLookupResult> {
  const nav = (globalThis as GlobalWithNavigator).navigator;
  const geolocation = nav?.geolocation;

  if (!geolocation || typeof geolocation.getCurrentPosition !== "function") {
    return {
      ok: false,
      reason: "unavailable",
      insideBerlin: false,
      message:
        "GPS is unavailable in this environment — pick a Berlin area to preview walking times.",
    };
  }

  const timeoutMs = Math.max(1000, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maximumAgeMs = Math.max(0, options?.maximumAgeMs ?? DEFAULT_MAX_AGE_MS);
  const enableHighAccuracy = options?.enableHighAccuracy ?? false;

  return new Promise<LocationLookupResult>((resolve) => {
    let settled = false;
    const finish = (result: LocationLookupResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(guardTimer);
      resolve(result);
    };

    const guardTimer = setTimeout(() => {
      finish({
        ok: false,
        reason: "timeout",
        insideBerlin: false,
        message:
          "GPS fix timed out — pick a Berlin area for instant offline walking times.",
      });
    }, timeoutMs + 500);

    try {
      geolocation.getCurrentPosition(
        (position) => {
          const lat = position?.coords?.latitude;
          const lng = position?.coords?.longitude;
          if (
            typeof lat !== "number" ||
            typeof lng !== "number" ||
            !Number.isFinite(lat) ||
            !Number.isFinite(lng)
          ) {
            finish({
              ok: false,
              reason: "position_unavailable",
              insideBerlin: false,
              message:
                "Location fix was incomplete — pick a Berlin area to preview walking times.",
            });
            return;
          }

          const coord: GeoCoordinate = { lat, lng };
          const accuracyMeters =
            typeof position?.coords?.accuracy === "number" &&
            Number.isFinite(position.coords.accuracy)
              ? Math.round(position.coords.accuracy)
              : undefined;

          if (isWithinBounds(coord, bounds)) {
            finish({
              ok: true,
              coord,
              insideBerlin: true,
              accuracyMeters,
              message: "Using your current Berlin GPS location.",
            });
            return;
          }

          finish({
            ok: false,
            reason: "outside_berlin",
            coord,
            insideBerlin: false,
            accuracyMeters,
            message:
              "You appear to be outside Berlin — pick a Berlin area to preview walking times.",
          });
        },
        (error) => {
          const code = error?.code;
          if (code === 1) {
            finish({
              ok: false,
              reason: "permission_denied",
              insideBerlin: false,
              message:
                "Location access was declined — pick a Berlin area to preview walking times.",
            });
            return;
          }
          if (code === 3) {
            finish({
              ok: false,
              reason: "timeout",
              insideBerlin: false,
              message:
                "GPS fix timed out — pick a Berlin area for instant offline walking times.",
            });
            return;
          }
          finish({
            ok: false,
            reason: "position_unavailable",
            insideBerlin: false,
            message:
              "GPS signal unavailable right now — pick a Berlin area to preview walking times.",
          });
        },
        {
          enableHighAccuracy,
          timeout: timeoutMs,
          maximumAge: maximumAgeMs,
        }
      );
    } catch {
      finish({
        ok: false,
        reason: "unavailable",
        insideBerlin: false,
        message:
          "GPS is unavailable in this environment — pick a Berlin area to preview walking times.",
      });
    }
  });
}
