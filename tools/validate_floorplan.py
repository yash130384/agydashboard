#!/usr/bin/env python3
"""Validator für data/floorplan.json (Schema 2) — nur Python-Standardbibliothek."""

import json
import math
import os
import sys

FLOORPLAN_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "data",
    "floorplan.json",
)

REQUIRED_ROOM_IDS = {
    "eg": {"eg_wohnen", "eg_ab", "eg_diele", "eg_wc", "eg_technik", "eg_kuche"},
    "og": {"og_eltern", "og_flur", "og_bad", "og_hwr", "og_kind"},
    "dg": {"dg_terrasse", "dg_studio", "dg_keller", "dg_technik"},
}

FORBIDDEN_ROOM_IDS = {"eg_treppe", "og_treppe", "dg_treppe"}


def poly_area(pts):
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


def poly_bbox(pts):
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)
    return [x0, y0, x1 - x0, y1 - y0]


def dist_pt_seg(px, py, ax, ay, bx, by):
    dx = bx - ax
    dy = by - ay
    l2 = dx * dx + dy * dy
    if l2 <= 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def dist_pt_poly_edges(px, py, poly):
    best = float("inf")
    n = len(poly)
    for i in range(n):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % n]
        d = dist_pt_seg(px, py, ax, ay, bx, by)
        if d < best:
            best = d
    return best


def point_in_poly(px, py, poly, eps=1e-6):
    """Ray-casting inkl. Randtoleranz eps."""
    if dist_pt_poly_edges(px, py, poly) <= eps:
        return True
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > py) != (y2 > py):
            x_int = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
            if px < x_int:
                inside = not inside
    return inside


def seg_proper_intersect(a1, a2, b1, b2, eps=1e-9):
    def orient(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    o1 = orient(a1, a2, b1)
    o2 = orient(a1, a2, b2)
    o3 = orient(b1, b2, a1)
    o4 = orient(b1, b2, a2)
    return (o1 * o2 < -eps) and (o3 * o4 < -eps)


def poly_is_self_intersecting(poly):
    n = len(poly)
    for i in range(n):
        a1, a2 = poly[i], poly[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            b1, b2 = poly[j], poly[(j + 1) % n]
            if seg_proper_intersect(a1, a2, b1, b2):
                return True
    return False


def poly_inside_poly(inner, outer):
    """Prüft alle Ecken und Kantenmitten von inner gegen outer sowie fehlende echte Kantenschnitte."""
    n = len(inner)
    for i in range(n):
        p = inner[i]
        q = inner[(i + 1) % n]
        if not point_in_poly(p[0], p[1], outer):
            return False
        mx, my = (p[0] + q[0]) * 0.5, (p[1] + q[1]) * 0.5
        if not point_in_poly(mx, my, outer):
            return False
        for j in range(len(outer)):
            if seg_proper_intersect(p, q, outer[j], outer[(j + 1) % len(outer)]):
                return False
    return True


def estimate_overlap_area(poly_a, poly_b, step=0.04):
    """Berechnet Überlappungsfläche zweier Polygone über feines Raster innerhalb der Schnitt-BBox."""
    ba = poly_bbox(poly_a)
    bb = poly_bbox(poly_b)
    x0 = max(ba[0], bb[0])
    y0 = max(ba[1], bb[1])
    x1 = min(ba[0] + ba[2], bb[0] + bb[2])
    y1 = min(ba[1] + ba[3], bb[1] + bb[3])
    if x1 <= x0 + 1e-6 or y1 <= y0 + 1e-6:
        return 0.0
    nx = max(1, int(math.ceil((x1 - x0) / step)))
    ny = max(1, int(math.ceil((y1 - y0) / step)))
    dx = (x1 - x0) / nx
    dy = (y1 - y0) / ny
    cell_area = dx * dy
    hits = 0
    for ix in range(nx):
        px = x0 + (ix + 0.5) * dx
        for iy in range(ny):
            py = y0 + (iy + 0.5) * dy
            if point_in_poly(px, py, poly_a, eps=-1e-7) and point_in_poly(px, py, poly_b, eps=-1e-7):
                hits += 1
    return hits * cell_area


def validate(path=FLOORPLAN_PATH):
    errors = []
    with open(path, "r", encoding="utf-8") as f:
        plan = json.load(f)

    if plan.get("schema") != 2:
        errors.append(f"schema muss 2 sein, ist {plan.get('schema')!r}")

    fp = plan.get("footprint") or {}
    if abs(float(fp.get("width", 0)) - 4.67) > 1e-3:
        errors.append(f"footprint.width muss 4.67 sein, ist {fp.get('width')!r}")
    if float(fp.get("depth", 0)) <= 0:
        errors.append(f"footprint.depth ungültig: {fp.get('depth')!r}")

    walls = plan.get("walls") or {}
    if not (0.15 <= float(walls.get("outer", 0)) <= 0.35):
        errors.append(f"walls.outer unplausibel: {walls.get('outer')!r}")
    if not (0.05 <= float(walls.get("inner", 0)) <= 0.25):
        errors.append(f"walls.inner unplausibel: {walls.get('inner')!r}")

    levels = plan.get("levels") or []
    if len(levels) != 3:
        errors.append(f"Erwartet 3 Ebenen, gefunden {len(levels)}")

    total_rooms = 0
    total_doors = 0
    total_windows = 0
    total_stairs = 0

    min_doors = {"eg": 3, "og": 4, "dg": 2}
    min_windows = {"eg": 2, "og": 2, "dg": 2}

    for lvl in levels:
        lid = lvl.get("id", "?")
        outline = lvl.get("outline") or []
        if len(outline) < 4:
            errors.append(f"[{lid}] outline hat weniger als 4 Punkte")
            continue
        if poly_is_self_intersecting(outline):
            errors.append(f"[{lid}] outline ist selbstüberschneidend")

        ob = poly_bbox(outline)
        if abs(ob[2] - 4.67) > 0.01:
            errors.append(f"[{lid}] outline Breite {ob[2]:.3f} != 4.67")

        outline_area = poly_area(outline)
        rooms = lvl.get("rooms") or []
        doors = lvl.get("doors") or []
        windows = lvl.get("windows") or []
        stairs = lvl.get("stairs") or []

        total_rooms += len(rooms)
        total_doors += len(doors)
        total_windows += len(windows)
        total_stairs += len(stairs)

        rooms_by_id = {}
        room_area_sum = 0.0

        # Check 1 & 2: Räume
        for r in rooms:
            rid = r.get("id", "?")
            if rid in FORBIDDEN_ROOM_IDS:
                errors.append(f"[{lid}] Verbotener Pseudo-Treppenraum noch vorhanden: {rid}")
            poly = r.get("polygon") or []
            if len(poly) < 4:
                errors.append(f"[{lid}:{rid}] polygon hat < 4 Punkte")
                continue
            if poly_is_self_intersecting(poly):
                errors.append(f"[{lid}:{rid}] polygon ist selbstüberschneidend")
            if not poly_inside_poly(poly, outline):
                errors.append(f"[{lid}:{rid}] polygon liegt nicht vollständig innerhalb outline")

            calc_bb = poly_bbox(poly)
            bb = r.get("bbox")
            if not isinstance(bb, list) or len(bb) != 4:
                errors.append(f"[{lid}:{rid}] bbox fehlt oder ungültig")
            else:
                if any(abs(float(bb[k]) - calc_bb[k]) > 0.01 for k in range(4)):
                    errors.append(f"[{lid}:{rid}] bbox {bb} passt nicht zu Polygon-BBox {[round(v,3) for v in calc_bb]}")

            p_area = poly_area(poly)
            room_area_sum += p_area
            rooms_by_id[rid] = r

            if r.get("kind") != "tech" and r.get("area") is not None:
                ref_area = float(r["area"])
                rel_err = abs(p_area - ref_area) / ref_area
                if rel_err > 0.15:
                    errors.append(
                        f"[{lid}:{rid}] Flächenabweichung {rel_err:.1%} > 15% (Polygon={p_area:.2f} m², Tabelle={ref_area:.2f} m²)"
                    )

        req_ids = REQUIRED_ROOM_IDS.get(lid, set())
        missing = req_ids - set(rooms_by_id.keys())
        if missing:
            errors.append(f"[{lid}] Fehlende Pflicht-Raum-IDs: {sorted(missing)}")

        if room_area_sum > outline_area + 1e-6:
            errors.append(f"[{lid}] Summe der Raumflächen ({room_area_sum:.2f}) > Außenfläche ({outline_area:.2f})")

        # Überlappungsprüfung zwischen allen Raum-Paaren
        room_list = list(rooms_by_id.values())
        for i in range(len(room_list)):
            for j in range(i + 1, len(room_list)):
                ra, rb = room_list[i], room_list[j]
                ov = estimate_overlap_area(ra["polygon"], rb["polygon"])
                if ov > 0.01:
                    errors.append(f"[{lid}] Räume {ra['id']} und {rb['id']} überlappen um {ov:.3f} m² > 0.01 m²")

        # Check 3: Türen
        for d in doors:
            did = d.get("id", "?")
            a = d.get("a")
            b = d.get("b")
            w = float(d.get("width", -1))
            if not a or not b or len(a) != 2 or len(b) != 2:
                errors.append(f"[{lid}:{did}] a/b ungültig")
                continue
            dist_ab = math.hypot(b[0] - a[0], b[1] - a[1])
            if abs(dist_ab - w) > 0.01:
                errors.append(f"[{lid}:{did}] width={w} != dist(a,b)={dist_ab:.3f}")
            d_rooms = d.get("rooms") or []
            if len(d_rooms) != 2:
                errors.append(f"[{lid}:{did}] rooms muss 2 Einträge haben")
                continue
            mx, my = (a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5
            valid_rooms = True
            for rref in d_rooms:
                if rref != "outside" and rref not in rooms_by_id:
                    errors.append(f"[{lid}:{did}] Raum {rref!r} existiert nicht")
                    valid_rooms = False
            if valid_rooms:
                dists = [dist_pt_poly_edges(mx, my, outline)]
                for rref in d_rooms:
                    if rref != "outside":
                        dists.append(dist_pt_poly_edges(mx, my, rooms_by_id[rref]["polygon"]))
                if min(dists) > 0.25:
                    errors.append(f"[{lid}:{did}] Türmittelpunkt ({mx:.2f},{my:.2f}) zu weit von Wand/outline ({min(dists):.3f} m > 0.25 m)")

        # Check 4: Fenster
        outdoor_rooms = [r for r in rooms_by_id.values() if r.get("kind") == "outdoor"]
        for win in windows:
            wid = win.get("id", "?")
            a = win.get("a")
            b = win.get("b")
            wroom = win.get("room")
            if wroom not in rooms_by_id:
                errors.append(f"[{lid}:{wid}] Raum {wroom!r} existiert nicht")
                continue
            if not a or not b or len(a) != 2 or len(b) != 2:
                errors.append(f"[{lid}:{wid}] a/b ungültig")
                continue
            mx, my = (a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5
            d_out = dist_pt_poly_edges(mx, my, outline)
            on_facade = d_out <= 0.25
            if not on_facade and outdoor_rooms and rooms_by_id[wroom].get("kind") != "outdoor":
                # Außenfassade zwischen beheiztem Raum und Dachterrasse (outdoor)
                d_room = dist_pt_poly_edges(mx, my, rooms_by_id[wroom]["polygon"])
                d_terr = min(dist_pt_poly_edges(mx, my, oroom["polygon"]) for oroom in outdoor_rooms)
                if d_room <= 0.25 and d_terr <= 0.25:
                    on_facade = True
            if not on_facade:
                errors.append(f"[{lid}:{wid}] Fenstermittelpunkt ({mx:.2f},{my:.2f}) nicht auf outline/Außenfassade (dist={d_out:.3f} m)")

        # Check 5: Treppen
        for st in stairs:
            sid = st.get("id", "?")
            sroom = st.get("room")
            if sroom not in rooms_by_id:
                errors.append(f"[{lid}:{sid}] Treppenraum {sroom!r} existiert nicht")
                continue
            spoly = st.get("polygon") or []
            if len(spoly) < 4:
                errors.append(f"[{lid}:{sid}] Treppenpolygon hat < 4 Punkte")
                continue
            if not poly_inside_poly(spoly, rooms_by_id[sroom]["polygon"]):
                errors.append(f"[{lid}:{sid}] Treppenpolygon liegt nicht innerhalb von {sroom}")
            steps = int(st.get("steps", 0))
            treads = st.get("treads") or []
            if len(treads) not in (steps - 1, steps) or steps < 2:
                errors.append(f"[{lid}:{sid}] len(treads)={len(treads)} passt nicht zu steps={steps}")
            for ti, tr in enumerate(treads):
                if not isinstance(tr, list) or len(tr) != 2:
                    errors.append(f"[{lid}:{sid}] Tritt {ti} ungültig")
                    continue
                p1, p2 = tr[0], tr[1]
                if not (point_in_poly(p1[0], p1[1], spoly) and point_in_poly(p2[0], p2[1], spoly)):
                    errors.append(f"[{lid}:{sid}] Tritt {ti} liegt außerhalb des Treppenpolygons")

        # Check 6: Mindestanzahlen
        if len(doors) < min_doors.get(lid, 1):
            errors.append(f"[{lid}] Zu wenige Türen: {len(doors)} < {min_doors.get(lid, 1)}")
        if len(stairs) < 1:
            errors.append(f"[{lid}] Mindestens 1 Treppe erforderlich, gefunden {len(stairs)}")
        if len(windows) < min_windows.get(lid, 2):
            errors.append(f"[{lid}] Zu wenige Fenster: {len(windows)} < {min_windows.get(lid, 2)}")

    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1

    print(f"OK {len(levels)} Ebenen, {total_rooms} Räume, {total_doors} Türen, {total_windows} Fenster, {total_stairs} Treppen")
    return 0


if __name__ == "__main__":
    sys.exit(validate())
