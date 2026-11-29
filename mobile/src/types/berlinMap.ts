/**
 * Shared TypeScript contracts for Lantern's 100% offline Berlin blackout map.
 *
 * Matches:
 * - data/berlin-map/points.json & mobile/src/data/berlinMap.json (@map-data)
 * - mobile/assets/maps/berlin-{dark,light}.png projection (@cartographer)
 * - mobile/src/ui/screens/BerlinMapScreen.tsx & BerlinMapCanvas.tsx (@map-ui)
 */

export type BerlinMapCategory =
  | "water"
  | "hub"
  | "shelter"
  | "medical"
  | "power";

export interface BerlinMapBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  imageWidth: number;
  imageHeight: number;
}

export interface BerlinRadioStation {
  station: string;
  frequency_fm: string;
  notes: string;
}

export interface BerlinReferenceArea {
  id: string;
  name: string;
  district: string;
  lat: number;
  lng: number;
}

export interface BerlinMapPoint {
  id: string;
  name: string;
  german_type: string;
  category: BerlinMapCategory;
  district: string;
  address: string;
  lat: number;
  lng: number;
  services: string[];
  blackout_notes: string;
  hours: string;
  related_card_id?: string;
  verified_source: string;
}

export interface BerlinMapDataset {
  version: number;
  city: string;
  updated_at: string;
  bounds: BerlinMapBounds;
  emergency_radio: BerlinRadioStation[];
  reference_areas: BerlinReferenceArea[];
  points: BerlinMapPoint[];
}

export type CompassDirection = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

export interface GeoCoordinate {
  lat: number;
  lng: number;
}

export interface ProjectedMapPoint {
  /** Normalized horizontal coordinate in [0, 1], left -> right. */
  u: number;
  /** Normalized vertical coordinate in [0, 1], top -> bottom (Web Mercator). */
  v: number;
  /** Pixel X on the bundled basemap image. */
  x: number;
  /** Pixel Y on the bundled basemap image. */
  y: number;
}

export interface BerlinPointWithDistance {
  point: BerlinMapPoint;
  distanceMeters: number;
  walkingMinutes: number;
  bearingDegrees: number;
  compass: CompassDirection;
  formattedDistance: string;
}

export interface BerlinCategoryMeta {
  id: BerlinMapCategory;
  label: string;
  shortLabel: string;
  germanLabel: string;
  description: string;
  /** Ionicons icon name: "water" | "radio" | "home" | "medkit" | "flash". */
  icon: string;
  count: number;
}

export interface BerlinMapQueryOptions {
  category?: BerlinMapCategory | "all";
  query?: string;
  district?: string;
  origin?: GeoCoordinate;
  limit?: number;
}
