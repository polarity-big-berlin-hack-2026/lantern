#!/usr/bin/env python3
"""
Deterministic Apple Maps-inspired dual-theme offline Berlin basemap renderer.

Reads WGS84 geometry from `data/berlin-map/geometry.json` and renders:
  - `mobile/assets/maps/berlin-dark.png`  (OLED Dark theme, 2400x1800)
  - `mobile/assets/maps/berlin-light.png` (Daylight Light theme, 2400x1800)

Exact Web Mercator projection contract (matches TypeScript `berlinMapEngine.ts`):
  u = (lng - minLng) / (maxLng - minLng)
  v = (mercator_y(maxLat) - mercator_y(lat)) / (mercator_y(maxLat) - mercator_y(minLat))
  px = u * 2400.0
  py = v * 1800.0
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Sequence

import matplotlib

matplotlib.use("Agg")

import matplotlib.patheffects as pe
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.collections import LineCollection
from matplotlib.patches import Circle, Polygon as MplPolygon, Rectangle
from matplotlib.path import Path as MplPath
from PIL import Image
from scipy.interpolate import make_interp_spline

REPO_ROOT = Path(__file__).resolve().parents[2]
GEOMETRY_PATH = REPO_ROOT / "data" / "berlin-map" / "geometry.json"
OUTPUT_DIR = REPO_ROOT / "mobile" / "assets" / "maps"

DPI = 200
IMAGE_WIDTH = 2400
IMAGE_HEIGHT = 1800

THEMES = {
    "dark": {
        "canvas": "#090A0D",
        "land": "#111318",
        "land_border": "#212633",
        "district_border": "#1E232E",
        "forest": "#0F1E16",
        "forest_edge": "#172D22",
        "park": "#12231A",
        "park_edge": "#1C3528",
        "airfield": "#14261C",
        "airfield_edge": "#1F392B",
        "runway": "#22342C",
        "runway_edge": "#182820",
        "water": "#0E2338",
        "water_edge": "#153250",
        "capillary_inner": "#161A22",
        "capillary_outer": "#14171E",
        "secondary_casing": "#0D0F14",
        "secondary": "#1D212B",
        "arterial_casing": "#151922",
        "arterial_t2": "#272D39",
        "arterial_t1": "#2E3544",
        "autobahn_casing": "#1E2431",
        "autobahn": "#384052",
        "autobahn_center": "#465066",
        "shield_bg": "#1B273D",
        "shield_border": "#3E547A",
        "shield_text": "#9BB2D9",
        "rail_branch_base": "#222938",
        "rail_branch_dash": "#384359",
        "ring_base": "#2D374C",
        "ring_dash": "#526282",
        "ring_hub_fill": "#637599",
        "ring_hub_edge": "#111318",
        "label_district_primary": "#7C8496",
        "label_district_secondary": "#6E7686",
        "label_district_halo": "#0D0F14",
        "label_water": "#568AB8",
        "label_water_halo": "#0E2338",
        "label_park": "#528868",
        "label_park_halo": "#12231A",
        "label_transit": "#6B7C9C",
        "label_transit_halo": "#111318",
    },
    "light": {
        "canvas": "#ECEBE6",
        "land": "#F5F4F0",
        "land_border": "#D4D2C9",
        "district_border": "#DCDAD2",
        "forest": "#CBE5BD",
        "forest_edge": "#B8D7A7",
        "park": "#D4ECC8",
        "park_edge": "#BFDFB0",
        "airfield": "#D8EECC",
        "airfield_edge": "#C2E0B3",
        "runway": "#E4E5DD",
        "runway_edge": "#CBD3C5",
        "water": "#B6DAFA",
        "water_edge": "#97C4ED",
        "capillary_inner": "#E8E7E1",
        "capillary_outer": "#ECEBE5",
        "secondary_casing": "#DEDDD7",
        "secondary": "#E3E2DD",
        "arterial_casing": "#D2D1CC",
        "arterial_t2": "#FFFFFF",
        "arterial_t1": "#FFFFFF",
        "autobahn_casing": "#DFC078",
        "autobahn": "#FCE4A6",
        "autobahn_center": "#ECCD83",
        "shield_bg": "#4F7BB8",
        "shield_border": "#FFFFFF",
        "shield_text": "#FFFFFF",
        "rail_branch_base": "#B3BBC8",
        "rail_branch_dash": "#EEF1F5",
        "ring_base": "#8D99AB",
        "ring_dash": "#F5F4F0",
        "ring_hub_fill": "#69768B",
        "ring_hub_edge": "#FFFFFF",
        "label_district_primary": "#5C6069",
        "label_district_secondary": "#6A6F7A",
        "label_district_halo": "#F5F4F0",
        "label_water": "#4278A6",
        "label_water_halo": "#B6DAFA",
        "label_park": "#4A7D50",
        "label_park_halo": "#D4ECC8",
        "label_transit": "#687489",
        "label_transit_halo": "#F5F4F0",
    },
}


def mercator_y(lat: float) -> float:
    return math.log(math.tan(math.pi / 4.0 + math.radians(lat) / 2.0))


class Projector:
    def __init__(self, bounds: dict) -> None:
        self.min_lat = float(bounds["minLat"])
        self.max_lat = float(bounds["maxLat"])
        self.min_lng = float(bounds["minLng"])
        self.max_lng = float(bounds["maxLng"])
        self.width = float(bounds["imageWidth"])
        self.height = float(bounds["imageHeight"])
        self.merc_max = mercator_y(self.max_lat)
        self.merc_min = mercator_y(self.min_lat)
        self.merc_span = self.merc_max - self.merc_min
        self.lng_span = self.max_lng - self.min_lng

    def point(self, lat: float, lng: float) -> tuple[float, float]:
        u = (lng - self.min_lng) / self.lng_span
        v = (self.merc_max - mercator_y(lat)) / self.merc_span
        return u * self.width, v * self.height

    def array(self, coords: Sequence[Sequence[float]]) -> np.ndarray:
        return np.array([self.point(lat, lng) for lat, lng in coords], dtype=np.float64)


def chaikin_closed(pts: np.ndarray, iterations: int = 2) -> np.ndarray:
    """Corner-cutting smoothing for closed polygons (lakes, forests, city outline)."""
    if iterations <= 0 or len(pts) < 4:
        return pts
    arr = pts[:-1] if np.allclose(pts[0], pts[-1]) else pts
    for _ in range(iterations):
        nxt = np.roll(arr, -1, axis=0)
        q = 0.75 * arr + 0.25 * nxt
        r = 0.25 * arr + 0.75 * nxt
        out = np.empty((len(arr) * 2, 2), dtype=np.float64)
        out[0::2] = q
        out[1::2] = r
        arr = out
    return np.vstack([arr, arr[0]])


def chaikin_open(pts: np.ndarray, iterations: int = 2) -> np.ndarray:
    """Overshoot-free corner-rounding for roads and rail lines."""
    if iterations <= 0 or len(pts) < 3:
        return pts
    arr = pts.copy()
    for _ in range(iterations):
        out = [arr[0]]
        for i in range(len(arr) - 1):
            p0 = arr[i]
            p1 = arr[i + 1]
            if i > 0:
                out.append(0.75 * p0 + 0.25 * p1)
            if i < len(arr) - 2:
                out.append(0.25 * p0 + 0.75 * p1)
        out.append(arr[-1])
        arr = np.array(out, dtype=np.float64)
    return arr


def smooth_river(pts: np.ndarray, samples_per_seg: int = 8) -> np.ndarray:
    """Arc-length parameterized cubic spline smoothing for fluid river curves."""
    if len(pts) < 3:
        return pts
    diffs = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    keep = np.concatenate([[True], diffs > 1e-6])
    pts = pts[keep]
    if len(pts) < 3:
        return pts

    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    t = np.concatenate([[0.0], np.cumsum(seg)])
    total = t[-1]
    if total <= 1e-6:
        return pts
    k = min(3, len(pts) - 1)
    spline = make_interp_spline(t, pts, k=k)
    n_out = max(len(pts) * samples_per_seg, 24)
    t_new = np.linspace(0.0, total, n_out)
    return spline(t_new)


def generate_clipped_urban_grid(
    grids: Sequence[dict],
    proj: Projector,
    land_path: MplPath,
    exclude_paths: Sequence[MplPath],
) -> tuple[list[np.ndarray], list[np.ndarray]]:
    """Generate fine rotated neighborhood street capillaries clipped out of parks & water."""
    inner_segments: list[np.ndarray] = []
    outer_segments: list[np.ndarray] = []

    for grid in grids:
        target = inner_segments if grid.get("tier", "inner") == "inner" else outer_segments
        poly_px = chaikin_closed(proj.array(grid["polygon"]), iterations=1)
        poly_path = MplPath(poly_px)

        min_x, min_y = poly_px.min(axis=0)
        max_x, max_y = poly_px.max(axis=0)
        cx = 0.5 * (min_x + max_x)
        cy = 0.5 * (min_y + max_y)
        radius = math.hypot(max_x - min_x, max_y - min_y) * 0.65

        lats = [p[0] for p in grid["polygon"]]
        lngs = [p[1] for p in grid["polygon"]]
        mid_lat = sum(lats) / len(lats)
        mid_lng = sum(lngs) / len(lngs)
        p0 = proj.point(mid_lat, mid_lng)
        p_lat = proj.point(mid_lat + grid["spacing_lat"], mid_lng)
        p_lng = proj.point(mid_lat, mid_lng + grid["spacing_lng"])
        dy = abs(p_lat[1] - p0[1])
        dx = abs(p_lng[0] - p0[0])

        theta = math.radians(grid.get("angle_deg", 0.0))
        cos_t, sin_t = math.cos(theta), math.sin(theta)
        u_vec = np.array([cos_t, sin_t])
        v_vec = np.array([-sin_t, cos_t])

        step_px = 6.0

        def sample_family(axis_dir: np.ndarray, perp_dir: np.ndarray, spacing: float) -> None:
            n_lines = int(math.ceil((2.0 * radius) / max(spacing, 4.0)))
            offsets = np.linspace(-n_lines * spacing * 0.5, n_lines * spacing * 0.5, n_lines + 1)
            n_pts = max(int((2.0 * radius) / step_px), 8)
            s_vals = np.linspace(-radius, radius, n_pts)

            for off in offsets:
                base = np.array([cx, cy]) + off * perp_dir
                pts = base + np.outer(s_vals, axis_dir)

                valid = poly_path.contains_points(pts) & land_path.contains_points(pts)
                if not np.any(valid):
                    continue
                for ex in exclude_paths:
                    if np.any(valid):
                        valid &= ~ex.contains_points(pts)

                idx = 0
                total_len = len(valid)
                while idx < total_len:
                    if not valid[idx]:
                        idx += 1
                        continue
                    end = idx + 1
                    while end < total_len and valid[end]:
                        end += 1
                    if end - idx >= 2:
                        target.append(pts[idx:end])
                    idx = end

        sample_family(u_vec, v_vec, dy)
        sample_family(v_vec, u_vec, dx)

    return inner_segments, outer_segments


def tracked_uppercase(text: str) -> str:
    """Subtle Apple Maps letter-spacing for uppercase district names."""
    return "\u2009".join(list(text))


def render_theme(data: dict, theme_name: str, out_path: Path) -> tuple[tuple[int, int], int]:
    palette = THEMES[theme_name]
    bounds = data["bounds"]
    proj = Projector(bounds)

    fig_w = IMAGE_WIDTH / DPI
    fig_h = IMAGE_HEIGHT / DPI
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=DPI, frameon=True, facecolor=palette["canvas"])
    ax = fig.add_axes([0.0, 0.0, 1.0, 1.0])
    ax.set_xlim(0.0, float(IMAGE_WIDTH))
    ax.set_ylim(float(IMAGE_HEIGHT), 0.0)
    ax.set_axis_off()

    # 0. Explicit full-bleed Brandenburg canvas background (guarantees zero white corners)
    ax.add_patch(
        Rectangle(
            (0.0, 0.0),
            float(IMAGE_WIDTH),
            float(IMAGE_HEIGHT),
            facecolor=palette["canvas"],
            edgecolor="none",
            zorder=0,
        )
    )

    # 1. Berlin city landmass
    city_px = chaikin_closed(proj.array(data["city_outline"]), iterations=2)
    land_path = MplPath(city_px)
    ax.add_patch(
        MplPolygon(
            city_px,
            closed=True,
            facecolor=palette["land"],
            edgecolor=palette["land_border"],
            linewidth=1.15,
            zorder=1,
        )
    )

    # 2. Subtle district divider hairlines
    border_lines = [proj.array(b["coords"]) for b in data["district_borders"]]
    ax.add_collection(
        LineCollection(
            border_lines,
            colors=palette["district_border"],
            linewidths=0.62,
            linestyles=(0, (4, 5)),
            zorder=2,
        )
    )

    # 3. Parks, Forests & Tempelhofer Feld (also collect exclusion masks for urban grid)
    exclude_paths: list[MplPath] = []
    for park in data["parks"]:
        raw = proj.array(park["coords"])
        smooth_iters = int(park.get("smooth", 1))
        poly = chaikin_closed(raw, iterations=smooth_iters) if smooth_iters > 0 else raw
        exclude_paths.append(MplPath(poly))

        kind = park.get("kind", "park")
        if kind == "forest":
            fc, ec = palette["forest"], palette["forest_edge"]
        elif kind == "airfield":
            fc, ec = palette["airfield"], palette["airfield_edge"]
        else:
            fc, ec = palette["park"], palette["park_edge"]

        ax.add_patch(
            MplPolygon(
                poly,
                closed=True,
                facecolor=fc,
                edgecolor=ec,
                linewidth=0.65,
                zorder=3,
            )
        )

    # Iconic Tempelhofer Feld twin runways & curved apron
    runways = data.get("tempelhof_runways", [])
    if runways:
        rw_lines = [chaikin_open(proj.array(rw["coords"]), iterations=1) for rw in runways]
        rw_widths = [float(rw.get("width_pt", 1.2)) for rw in runways]
        ax.add_collection(
            LineCollection(
                rw_lines,
                colors=palette["runway_edge"],
                linewidths=[w + 0.7 for w in rw_widths],
                capstyle="butt",
                joinstyle="round",
                zorder=3.15,
            )
        )
        ax.add_collection(
            LineCollection(
                rw_lines,
                colors=palette["runway"],
                linewidths=rw_widths,
                capstyle="butt",
                joinstyle="round",
                zorder=3.25,
            )
        )

    # Pre-compute smoothed lakes so urban capillaries avoid water bodies too
    smoothed_lakes: list[np.ndarray] = []
    for lake in data["lakes"]:
        poly = chaikin_closed(proj.array(lake["coords"]), iterations=2)
        smoothed_lakes.append(poly)
        exclude_paths.append(MplPath(poly))

    # 4. Fine clipped inner-city & outer capillary street grid
    inner_segs, outer_segs = generate_clipped_urban_grid(
        data["roads"].get("urban_grids", []), proj, land_path, exclude_paths
    )
    if outer_segs:
        ax.add_collection(
            LineCollection(
                outer_segs,
                colors=palette["capillary_outer"],
                linewidths=0.42,
                capstyle="round",
                joinstyle="round",
                zorder=3.9,
            )
        )
    if inner_segs:
        ax.add_collection(
            LineCollection(
                inner_segs,
                colors=palette["capillary_inner"],
                linewidths=0.48,
                capstyle="round",
                joinstyle="round",
                zorder=4.0,
            )
        )

    # 5. Water bodies (shoreline casing pass + unified water fill pass)
    for poly in smoothed_lakes:
        ax.add_patch(
            MplPolygon(
                poly,
                closed=True,
                facecolor=palette["water_edge"],
                edgecolor=palette["water_edge"],
                linewidth=1.35,
                zorder=5.0,
            )
        )

    river_curves: list[tuple[np.ndarray, float]] = []
    for river in data["rivers"]:
        pts = proj.array(river["coords"])
        curve = smooth_river(pts, samples_per_seg=8) if river.get("smooth", True) else pts
        lw_pt = float(river["width_px"]) * (72.0 / DPI)
        river_curves.append((curve, lw_pt))
        ax.plot(
            curve[:, 0],
            curve[:, 1],
            color=palette["water_edge"],
            linewidth=lw_pt + 1.15,
            solid_capstyle="round",
            solid_joinstyle="round",
            zorder=5.1,
        )

    for poly in smoothed_lakes:
        ax.add_patch(
            MplPolygon(
                poly,
                closed=True,
                facecolor=palette["water"],
                edgecolor="none",
                zorder=5.3,
            )
        )
    for curve, lw_pt in river_curves:
        ax.plot(
            curve[:, 0],
            curve[:, 1],
            color=palette["water"],
            linewidth=lw_pt,
            solid_capstyle="round",
            solid_joinstyle="round",
            zorder=5.4,
        )

    # Lake islands (e.g., Insel Scharfenberg & Reiswerder in Tegeler See)
    for island in data.get("lake_islands", []):
        ipoly = chaikin_closed(proj.array(island["coords"]), iterations=1)
        ax.add_patch(
            MplPolygon(
                ipoly,
                closed=True,
                facecolor=palette["park"],
                edgecolor=palette["water_edge"],
                linewidth=0.55,
                zorder=5.5,
            )
        )

    # 6. Secondary named streets (subtle casing + fill)
    sec_lines = [chaikin_open(proj.array(r["coords"]), iterations=1) for r in data["roads"]["secondary"]]
    if sec_lines:
        ax.add_collection(
            LineCollection(
                sec_lines,
                colors=palette["secondary_casing"],
                linewidths=1.22 if theme_name == "light" else 1.15,
                capstyle="round",
                joinstyle="round",
                zorder=6.0,
            )
        )
        ax.add_collection(
            LineCollection(
                sec_lines,
                colors=palette["secondary"],
                linewidths=0.84,
                capstyle="round",
                joinstyle="round",
                zorder=6.1,
            )
        )

    # 7. Rail & S-Bahn Transit Network (overshoot-free Chaikin smoothing)
    rail = data["rail"]
    rail_lines = [
        chaikin_open(proj.array(rail["stadtbahn"]), iterations=2),
        chaikin_open(proj.array(rail["nord_sued"]), iterations=2),
    ] + [chaikin_open(proj.array(br["coords"]), iterations=2) for br in rail.get("branches", [])]

    ax.add_collection(
        LineCollection(
            rail_lines,
            colors=palette["rail_branch_base"],
            linewidths=1.05,
            capstyle="round",
            joinstyle="round",
            zorder=6.6,
        )
    )
    ax.add_collection(
        LineCollection(
            rail_lines,
            colors=palette["rail_branch_dash"],
            linewidths=0.65,
            linestyles=(0, (3.2, 3.8)),
            capstyle="butt",
            zorder=6.7,
        )
    )

    # 8. Major Avenues / Arterials (2-pass casing + fill for crisp intersections)
    t2_lines = [
        chaikin_open(proj.array(r["coords"]), iterations=2)
        for r in data["roads"]["arterials"]
        if r.get("tier", 2) == 2
    ]
    t1_lines = [
        chaikin_open(proj.array(r["coords"]), iterations=2)
        for r in data["roads"]["arterials"]
        if r.get("tier", 2) == 1
    ]

    if t2_lines:
        ax.add_collection(
            LineCollection(
                t2_lines,
                colors=palette["arterial_casing"],
                linewidths=2.15,
                capstyle="round",
                joinstyle="round",
                zorder=7.0,
            )
        )
    if t1_lines:
        ax.add_collection(
            LineCollection(
                t1_lines,
                colors=palette["arterial_casing"],
                linewidths=2.85,
                capstyle="round",
                joinstyle="round",
                zorder=7.1,
            )
        )

    if t2_lines:
        ax.add_collection(
            LineCollection(
                t2_lines,
                colors=palette["arterial_t2"],
                linewidths=1.38,
                capstyle="round",
                joinstyle="round",
                zorder=7.2,
            )
        )
    if t1_lines:
        ax.add_collection(
            LineCollection(
                t1_lines,
                colors=palette["arterial_t1"],
                linewidths=1.92,
                capstyle="round",
                joinstyle="round",
                zorder=7.3,
            )
        )

    # Iconic roundabouts (e.g., Grosser Stern / Siegessaeule in Tiergarten)
    for rb in data["roads"].get("roundabouts", []):
        rx, ry = proj.point(rb["lat"], rb["lng"])
        rad = float(rb["radius_px"])
        ax.add_patch(
            Circle(
                (rx, ry),
                radius=rad,
                facecolor=palette["park"],
                edgecolor=palette["arterial_casing"],
                linewidth=2.4,
                zorder=7.35,
            )
        )
        ax.add_patch(
            Circle(
                (rx, ry),
                radius=rad,
                facecolor="none",
                edgecolor=palette["arterial_t1"],
                linewidth=1.5,
                zorder=7.4,
            )
        )

    # 8.5. Iconic S-Bahn Ringbahn (S41/S42) "Hundekopf" loop
    ring_pts = chaikin_closed(proj.array(rail["ringbahn"]["coords"]), iterations=2)
    ax.plot(
        ring_pts[:, 0],
        ring_pts[:, 1],
        color=palette["ring_base"],
        linewidth=1.75,
        solid_capstyle="round",
        solid_joinstyle="round",
        zorder=7.7,
    )
    ax.plot(
        ring_pts[:, 0],
        ring_pts[:, 1],
        color=palette["ring_dash"],
        linewidth=1.05,
        linestyle=(0, (3.8, 3.8)),
        solid_capstyle="butt",
        zorder=7.8,
    )
    hub_coords = np.array([proj.point(h["lat"], h["lng"]) for h in rail["ringbahn"].get("hubs", [])])
    if len(hub_coords) > 0:
        ax.scatter(
            hub_coords[:, 0],
            hub_coords[:, 1],
            s=11.0,
            facecolor=palette["ring_hub_fill"],
            edgecolor=palette["ring_hub_edge"],
            linewidths=0.75,
            zorder=7.9,
        )

    # 9. Autobahnen (2-pass casing + fill + subtle median + refined shields)
    auto_lines = [chaikin_open(proj.array(r["coords"]), iterations=2) for r in data["roads"]["autobahn"]]
    ax.add_collection(
        LineCollection(
            auto_lines,
            colors=palette["autobahn_casing"],
            linewidths=4.35,
            capstyle="round",
            joinstyle="round",
            zorder=8.0,
        )
    )
    ax.add_collection(
        LineCollection(
            auto_lines,
            colors=palette["autobahn"],
            linewidths=2.85,
            capstyle="round",
            joinstyle="round",
            zorder=8.1,
        )
    )
    ax.add_collection(
        LineCollection(
            auto_lines,
            colors=palette["autobahn_center"],
            linewidths=0.45,
            capstyle="round",
            joinstyle="round",
            zorder=8.2,
        )
    )

    for road in data["roads"]["autobahn"]:
        for lat, lng in road.get("shields", []):
            sx, sy = proj.point(lat, lng)
            ax.text(
                sx,
                sy,
                road["name"],
                fontsize=5.2,
                fontfamily="Segoe UI",
                fontweight="bold",
                color=palette["shield_text"],
                ha="center",
                va="center",
                bbox=dict(
                    boxstyle="round,pad=0.22,rounding_size=0.35",
                    facecolor=palette["shield_bg"],
                    edgecolor=palette["shield_border"],
                    linewidth=0.6,
                ),
                zorder=8.6,
            )

    # 10. Crisp Apple Maps Typography Labels (zero collisions, soft halos)
    labels = data["labels"]

    for item in labels.get("water", []):
        lx, ly = proj.point(item["lat"], item["lng"])
        t = ax.text(
            lx,
            ly,
            item["text"],
            fontsize=6.8,
            fontfamily="Segoe UI",
            fontstyle="italic",
            fontweight="medium",
            color=palette["label_water"],
            ha="center",
            va="center",
            rotation=item.get("rotation", 0),
            zorder=9.1,
        )
        t.set_path_effects([pe.withStroke(linewidth=2.2, foreground=palette["label_water_halo"]), pe.Normal()])

    for item in labels.get("parks", []):
        lx, ly = proj.point(item["lat"], item["lng"])
        t = ax.text(
            lx,
            ly,
            item["text"],
            fontsize=7.0,
            fontfamily="Segoe UI",
            fontstyle="italic",
            fontweight="medium",
            color=palette["label_park"],
            ha="center",
            va="center",
            rotation=item.get("rotation", 0),
            zorder=9.2,
        )
        t.set_path_effects([pe.withStroke(linewidth=2.3, foreground=palette["label_park_halo"]), pe.Normal()])

    for item in labels.get("transit", []):
        lx, ly = proj.point(item["lat"], item["lng"])
        t = ax.text(
            lx,
            ly,
            item["text"],
            fontsize=6.4,
            fontfamily="Segoe UI",
            fontstyle="italic",
            fontweight="semibold",
            color=palette["label_transit"],
            ha="center",
            va="center",
            rotation=item.get("rotation", 0),
            zorder=9.3,
        )
        t.set_path_effects([pe.withStroke(linewidth=2.4, foreground=palette["label_transit_halo"]), pe.Normal()])

    for item in labels.get("districts", []):
        lx, ly = proj.point(item["lat"], item["lng"])
        is_primary = item.get("size", "primary") == "primary"
        t = ax.text(
            lx,
            ly,
            tracked_uppercase(item["text"]),
            fontsize=7.5 if is_primary else 6.6,
            fontfamily="Segoe UI",
            fontweight="semibold",
            color=palette["label_district_primary"] if is_primary else palette["label_district_secondary"],
            ha="center",
            va="center",
            zorder=9.6,
        )
        t.set_path_effects([pe.withStroke(linewidth=2.8, foreground=palette["label_district_halo"]), pe.Normal()])

    # Render directly from Agg canvas to Pillow Image for exact 2400x1800 dimensions
    fig.canvas.draw()
    w, h = fig.canvas.get_width_height()
    buf = np.asarray(fig.canvas.buffer_rgba())
    plt.close(fig)

    if (w, h) != (IMAGE_WIDTH, IMAGE_HEIGHT):
        raise RuntimeError(f"Expected canvas {IMAGE_WIDTH}x{IMAGE_HEIGHT}, got {w}x{h}")

    rgb = Image.fromarray(buf, mode="RGBA").convert("RGB")
    quantized = rgb.quantize(colors=128, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    quantized.save(out_path, format="PNG", optimize=True, compress_level=9)

    with Image.open(out_path) as check:
        dims = check.size
    if dims != (IMAGE_WIDTH, IMAGE_HEIGHT):
        raise RuntimeError(f"Saved PNG {out_path} has wrong dimensions: {dims}")

    size_bytes = out_path.stat().st_size
    return dims, size_bytes


def verify_projection_corners(bounds: dict) -> None:
    proj = Projector(bounds)
    tl = proj.point(bounds["maxLat"], bounds["minLng"])
    br = proj.point(bounds["minLat"], bounds["maxLng"])
    if not (abs(tl[0] - 0.0) < 1e-9 and abs(tl[1] - 0.0) < 1e-9):
        raise ValueError(f"Top-left mismatch: {tl}")
    if not (abs(br[0] - IMAGE_WIDTH) < 1e-9 and abs(br[1] - IMAGE_HEIGHT) < 1e-9):
        raise ValueError(f"Bottom-right mismatch: {br}")


def main() -> None:
    with GEOMETRY_PATH.open("r", encoding="utf-8") as f:
        data = json.load(f)

    verify_projection_corners(data["bounds"])

    for theme_name in ("dark", "light"):
        out_path = OUTPUT_DIR / f"berlin-{theme_name}.png"
        dims, size_bytes = render_theme(data, theme_name, out_path)
        size_kb = size_bytes / 1024.0
        print(f"Rendered {out_path.name}: {dims[0]}x{dims[1]} px, {size_kb:.1f} KB ({size_bytes} bytes)")


if __name__ == "__main__":
    main()
