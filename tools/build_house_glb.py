#!/usr/bin/env python3
"""
Generiert static/models/house.glb aus data/floorplan.json (Schema 2) mittels Blender.

Aufruf über Wrapper:
  bash tools/build_house_glb.sh
"""

import json
import math
import os
import struct
import sys

import bmesh
import bpy
from mathutils import Vector


def parse_args():
    argv = sys.argv
    if "--" in argv:
        extra = argv[argv.index("--") + 1 :]
    else:
        extra = []
    in_json = extra[0] if len(extra) >= 1 else "data/floorplan.json"
    out_glb = extra[1] if len(extra) >= 2 else "static/models/house.glb"
    return in_json, out_glb


def srgb_to_linear(c):
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear_rgba(hex_str, alpha=1.0):
    s = str(hex_str or "#808080").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    if len(s) != 6:
        s = "808080"
    r = srgb_to_linear(int(s[0:2], 16) / 255.0)
    g = srgb_to_linear(int(s[2:4], 16) / 255.0)
    b = srgb_to_linear(int(s[4:6], 16) / 255.0)
    return (r, g, b, float(alpha))


def plan_to_xy(pt):
    return Vector((float(pt[0]), -float(pt[1])))


def dist_point_to_segment_2d(p, a, b):
    ab = b - a
    l2 = ab.length_squared
    if l2 <= 1e-12:
        return (p - a).length
    t = max(0.0, min(1.0, (p - a).dot(ab) / l2))
    proj = a + ab * t
    return (p - proj).length


def poly_centroid_xy(polygon):
    pts = [plan_to_xy(p) for p in polygon]
    n = len(pts)
    if n == 0:
        return Vector((0.0, 0.0))
    if n < 3:
        return sum(pts, Vector((0.0, 0.0))) / n
    a2 = 0.0
    cx = 0.0
    cy = 0.0
    for i in range(n):
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        cr = p1.x * p2.y - p2.x * p1.y
        a2 += cr
        cx += (p1.x + p2.x) * cr
        cy += (p1.y + p2.y) * cr
    if abs(a2) > 1e-9:
        return Vector((cx / (3.0 * a2), cy / (3.0 * a2)))
    return sum(pts, Vector((0.0, 0.0))) / n


def poly_signed_area_xy(pts):
    a2 = 0.0
    n = len(pts)
    for i in range(n):
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        a2 += p1.x * p2.y - p2.x * p1.y
    return 0.5 * a2


def make_material(name, hex_color, roughness=0.85, metallic=0.0, alpha=1.0, blend=False):
    mat = bpy.data.materials.get(name)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(name=name)
    if getattr(mat, "node_tree", None) is None and hasattr(mat, "use_nodes"):
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = None
    for node in nt.nodes:
        if node.type == "BSDF_PRINCIPLED":
            bsdf = node
            break
    if bsdf is None:
        nt.nodes.clear()
        bsdf = nt.nodes.new(type="ShaderNodeBsdfPrincipled")
        out = nt.nodes.new(type="ShaderNodeOutputMaterial")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(hex_color, 1.0)
    if "Roughness" in bsdf.inputs:
        bsdf.inputs["Roughness"].default_value = float(roughness)
    if "Metallic" in bsdf.inputs:
        bsdf.inputs["Metallic"].default_value = float(metallic)
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = float(alpha)

    if blend or alpha < 1.0:
        if hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "BLENDED"

    return mat


def clean_polygon_xy(polygon):
    pts = []
    for raw in polygon:
        v = plan_to_xy(raw)
        if not pts or (v - pts[-1]).length > 1e-6:
            pts.append(v)
    if len(pts) >= 2 and (pts[0] - pts[-1]).length <= 1e-6:
        pts.pop()
    return pts


def add_prism_to_bmesh(bm, polygon_xy, z0, z1):
    """Fügt ein geschlossenes, nach außen orientiertes Prisma (auch für nicht-konvexe Polygone) in bm ein."""
    pts = list(polygon_xy)
    if len(pts) < 3 or z1 <= z0 + 1e-6:
        return
    # Sicherstellen, dass Polygon CCW in XY ist (Flächennormale +Z), damit konsistent trianguliert/extrudiert wird
    if poly_signed_area_xy(pts) < 0:
        pts.reverse()

    verts = [bm.verts.new((p.x, p.y, z0)) for p in pts]
    try:
        face = bm.faces.new(verts)
    except ValueError:
        return

    # Nicht-konvexe Polygone vor dem Extrudieren sauber triangulieren
    tri_res = bmesh.ops.triangulate(bm, faces=[face])
    cap_faces = tri_res.get("faces") or [face]

    ext = bmesh.ops.extrude_face_region(bm, geom=cap_faces)
    ext_geom = ext.get("geom", [])
    ext_verts = [g for g in ext_geom if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, vec=Vector((0.0, 0.0, z1 - z0)), verts=ext_verts)


def add_oriented_box_to_bmesh(bm, center_xy, u_dir, length, depth, z0, z1):
    """Fügt eine achsenorientierte 3D-Box (XY-Zentrum, Richtungsvektor u_dir, Länge, Tiefe, z0..z1) in bm ein."""
    u = Vector((u_dir.x, u_dir.y))
    if u.length <= 1e-9:
        u = Vector((1.0, 0.0))
    else:
        u.normalize()
    n = Vector((-u.y, u.x))
    hl = float(length) * 0.5
    hd = float(depth) * 0.5
    c = Vector((center_xy.x, center_xy.y))
    corners = [
        c - u * hl - n * hd,
        c + u * hl - n * hd,
        c + u * hl + n * hd,
        c - u * hl + n * hd,
    ]
    add_prism_to_bmesh(bm, corners, z0, z1)


def create_mesh_object(name, bm, collection, material=None):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    if material is not None:
        obj.data.materials.append(material)
    return obj


def apply_boolean_difference(target_obj, cutter_obj):
    """Wendet Boolean-DIFFERENCE (EXACT mit Fallback MANIFOLD) an und löscht cutter_obj."""
    bpy.context.view_layer.update()
    last_err = None
    for solver in ("EXACT", "MANIFOLD"):
        mod = target_obj.modifiers.new(name="BoolDiff", type="BOOLEAN")
        mod.operation = "DIFFERENCE"
        mod.object = cutter_obj
        mod.solver = solver
        if hasattr(mod, "use_self"):
            mod.use_self = True
        if hasattr(mod, "use_hole_tolerant"):
            mod.use_hole_tolerant = True

        bpy.ops.object.select_all(action="DESELECT")
        target_obj.select_set(True)
        bpy.context.view_layer.objects.active = target_obj
        try:
            bpy.ops.object.modifier_apply(modifier=mod.name)
            if len(target_obj.data.polygons) > 0:
                last_err = None
                break
        except Exception as exc:
            last_err = exc
            if mod.name in target_obj.modifiers:
                target_obj.modifiers.remove(mod)

    # Cutter restlos entfernen
    cutter_mesh = cutter_obj.data
    bpy.data.objects.remove(cutter_obj, do_unlink=True)
    if cutter_mesh and cutter_mesh.users == 0:
        bpy.data.meshes.remove(cutter_mesh)

    if last_err is not None:
        raise RuntimeError(f"Boolean-Difference auf {target_obj.name} fehlgeschlagen: {last_err}")

    # Normals nach Boolean bereinigen
    bm = bmesh.new()
    bm.from_mesh(target_obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(target_obj.data)
    bm.free()
    target_obj.data.update()


def find_outdoor_exterior_edges(outdoor_pts, outline_pts, max_dist=0.30):
    """Findet Kanten eines Outdoor-Polygons, deren Mittelpunkt <= max_dist von einer Outline-Kante liegt.
    Gibt Liste von Tupeln (edge_idx, p1, p2, outward_normal) zurück."""
    pts = list(outdoor_pts)
    if poly_signed_area_xy(pts) < 0:
        pts.reverse()

    n_out = len(outline_pts)
    outline_edges = [
        (outline_pts[i], outline_pts[(i + 1) % n_out]) for i in range(n_out)
    ]

    matched = []
    n = len(pts)
    for i in range(n):
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        mid = (p1 + p2) * 0.5
        best_d = min(dist_point_to_segment_2d(mid, oa, ob) for oa, ob in outline_edges)
        if best_d <= max_dist:
            edge_vec = p2 - p1
            if edge_vec.length <= 1e-6:
                continue
            u = edge_vec.normalized()
            # Da pts CCW in XY orientiert ist, zeigt (u.y, -u.x) nach außen
            out_n = Vector((u.y, -u.x))
            matched.append((i, p1, p2, u, out_n))
    return pts, matched


def build_level(level, z_off, outer_wall_t, parent_col, materials):
    lvl_id = str(level["id"]).strip()
    prefix = str(level.get("short") or lvl_id).strip().upper()
    wall_h = float(level.get("wall_height") or 2.6)

    lvl_col = bpy.data.collections.new(prefix)
    parent_col.children.link(lvl_col)

    outline_xy = clean_polygon_xy(level["outline"])
    rooms = level.get("rooms") or []
    doors = level.get("doors") or []
    windows = level.get("windows") or []
    stairs = level.get("stairs") or []

    room_centroids = {}
    for r in rooms:
        room_centroids[r["id"]] = poly_centroid_xy(r["polygon"])

    # 1. Wände = Extrude(outline) minus Raum-Prismen (inkl. Außenstreifen für Outdoor-Bereiche)
    bm_walls = bmesh.new()
    add_prism_to_bmesh(bm_walls, outline_xy, z_off, z_off + wall_h)
    walls_obj = create_mesh_object(f"{prefix}_walls", bm_walls, lvl_col, materials["wall"])

    bm_room_cutter = bmesh.new()
    parapet_boxes = []

    for r in rooms:
        r_pts = clean_polygon_xy(r["polygon"])
        add_prism_to_bmesh(bm_room_cutter, r_pts, z_off - 0.05, z_off + wall_h + 0.5)

        if r.get("kind") == "outdoor":
            ccw_pts, ext_edges = find_outdoor_exterior_edges(r_pts, outline_xy, max_dist=0.30)
            ext_indices = {e[0] for e in ext_edges}
            n_pts = len(ccw_pts)
            for idx, p1, p2, u, out_n in ext_edges:
                edge_len = (p2 - p1).length
                prev_ext = ((idx - 1) % n_pts) in ext_indices
                next_ext = ((idx + 1) % n_pts) in ext_indices

                # Volle Außenwand an der offenen Terrasse freischneiden, damit nur die 0.85m-Brüstung steht
                cut_start_ext = outer_wall_t + 0.06 if prev_ext else 0.0
                cut_end_ext = outer_wall_t + 0.06 if next_ext else 0.0
                c_p1 = p1 - u * cut_start_ext
                c_p2 = p2 + u * cut_end_ext
                cut_depth = outer_wall_t + 0.12
                c_mid = (c_p1 + c_p2) * 0.5 + out_n * (cut_depth * 0.5 - 0.02)
                add_oriented_box_to_bmesh(
                    bm_room_cutter,
                    c_mid,
                    u,
                    (c_p2 - c_p1).length,
                    cut_depth,
                    z_off - 0.05,
                    z_off + wall_h + 0.5,
                )

                # Brüstungsbalken (Parapet): an Ecken, wo 2 Außenkanten zusammentreffen, übernimmt die
                # Kante mit kleinerem Index die Ecke, damit keine überlappenden Boxen entstehen
                p_start_ext = outer_wall_t if (prev_ext and idx < ((idx - 1) % n_pts)) else 0.0
                p_end_ext = outer_wall_t if (next_ext and idx < ((idx + 1) % n_pts)) else 0.0
                # Falls idx == 0 und prev == n-1: idx < prev -> übernimmt Ecke; bei zwei benachbarten
                # Kanten immer eindeutig eine Verlängerung
                if prev_ext and not p_start_ext:
                    # Prüfen ob prev die Ecke schon abdeckt (prev < idx)
                    pass
                b_p1 = p1 - u * p_start_ext
                b_p2 = p2 + u * p_end_ext
                b_mid = (b_p1 + b_p2) * 0.5 + out_n * (outer_wall_t * 0.5)
                parapet_boxes.append((b_mid, u, (b_p2 - b_p1).length, outer_wall_t))

    room_cutter_obj = create_mesh_object(f"_tmp_{prefix}_room_cutter", bm_room_cutter, lvl_col)
    apply_boolean_difference(walls_obj, room_cutter_obj)

    # 2. Öffnungs-Cutter (Türen + Fenster)
    bm_open_cutter = bmesh.new()
    has_openings = False

    for d in doors:
        pa = plan_to_xy(d["a"])
        pb = plan_to_xy(d["b"])
        vec = pb - pa
        u = vec.normalized() if vec.length > 1e-6 else Vector((1.0, 0.0))
        width = float(d.get("width") or vec.length)
        mid = (pa + pb) * 0.5
        cut_top = z_off + (2.20 if d.get("kind") == "terrace" else 2.05)
        add_oriented_box_to_bmesh(
            bm_open_cutter,
            mid,
            u,
            width + 0.08,  # +0.04 Überlappung an beiden Enden
            0.60,
            z_off - 0.05,
            cut_top,
        )
        has_openings = True

    for w in windows:
        pa = plan_to_xy(w["a"])
        pb = plan_to_xy(w["b"])
        vec = pb - pa
        if vec.length <= 1e-6:
            continue
        u = vec.normalized()
        mid = (pa + pb) * 0.5
        sill = float(w.get("sill", 0.9))
        h = float(w.get("height", 1.3))
        z0 = z_off + sill + (0.005 if sill <= 0.001 else 0.0)
        z1 = z_off + sill + h
        add_oriented_box_to_bmesh(
            bm_open_cutter,
            mid,
            u,
            vec.length,
            0.60,
            z0,
            z1,
        )
        has_openings = True

    if has_openings:
        open_cutter_obj = create_mesh_object(f"_tmp_{prefix}_open_cutter", bm_open_cutter, lvl_col)
        apply_boolean_difference(walls_obj, open_cutter_obj)
    else:
        bm_open_cutter.free()

    # 3. Parapet (Brüstung) für Outdoor-Bereiche
    if parapet_boxes:
        bm_parapet = bmesh.new()
        for b_mid, u, length, depth in parapet_boxes:
            add_oriented_box_to_bmesh(bm_parapet, b_mid, u, length, depth, z_off, z_off + 0.85)
        create_mesh_object(f"{prefix}_parapet", bm_parapet, lvl_col, materials["wall"])

    # 4. Türblätter (80° in den Zielraum geöffnet)
    for d in doors:
        pa = plan_to_xy(d["a"])
        pb = plan_to_xy(d["b"])
        hinge_key = str(d.get("hinge") or "a").strip().lower()
        hinge = pa if hinge_key == "a" else pb
        other = pb if hinge_key == "a" else pa
        closed_vec = other - hinge
        width = float(d.get("width") or closed_vec.length)
        v_closed = closed_vec.normalized() if closed_vec.length > 1e-6 else Vector((1.0, 0.0))

        d_rooms = d.get("rooms") or []
        swing = str(d.get("swing") or "in").strip().lower()
        target_rid = d_rooms[0] if (swing == "in" and len(d_rooms) >= 1) else (d_rooms[1] if len(d_rooms) >= 2 else "")
        n_room = Vector((-v_closed.y, v_closed.x))
        if target_rid in room_centroids:
            to_room = room_centroids[target_rid] - hinge
            perp = to_room - v_closed * to_room.dot(v_closed)
            if perp.length > 1e-6:
                n_room = perp.normalized()
        elif len(d_rooms) >= 1 and d_rooms[0] in room_centroids:
            # z. B. swing == "out" Richtung "outside" -> Gegenrichtung zu rooms[0]
            to_room = room_centroids[d_rooms[0]] - hinge
            perp = to_room - v_closed * to_room.dot(v_closed)
            if perp.length > 1e-6:
                n_room = -perp.normalized()

        angle = math.radians(80.0)
        v_leaf = (v_closed * math.cos(angle) + n_room * math.sin(angle)).normalized()
        leaf_center = hinge + v_leaf * (width * 0.5)

        bm_door = bmesh.new()
        add_oriented_box_to_bmesh(
            bm_door,
            leaf_center,
            v_leaf,
            width,
            0.045,
            z_off + 0.005,
            z_off + 2.005,
        )
        create_mesh_object(f"{prefix}_door_{d['id']}", bm_door, lvl_col, materials["door"])

    # 5. Fensterglasflächen
    for w in windows:
        pa = plan_to_xy(w["a"])
        pb = plan_to_xy(w["b"])
        vec = pb - pa
        if vec.length <= 1e-6:
            continue
        u = vec.normalized()
        mid = (pa + pb) * 0.5
        sill = float(w.get("sill", 0.9))
        h = float(w.get("height", 1.3))
        bm_glass = bmesh.new()
        add_oriented_box_to_bmesh(
            bm_glass,
            mid,
            u,
            vec.length,
            0.02,
            z_off + sill,
            z_off + sill + h,
        )
        create_mesh_object(f"{prefix}_glass_{w['id']}", bm_glass, lvl_col, materials["glass"])

    # 6. Böden je Raum
    for r in rooms:
        rid = r["id"]
        r_pts = clean_polygon_xy(r["polygon"])
        if r.get("kind") == "outdoor":
            fmat = materials["floor_outdoor"]
        else:
            fmat = make_material(f"floor_{rid}", r.get("color") or "#6B7A90", roughness=0.85, metallic=0.0)
        bm_floor = bmesh.new()
        add_prism_to_bmesh(bm_floor, r_pts, z_off - 0.06, z_off)
        create_mesh_object(f"{prefix}_floor_{rid}", bm_floor, lvl_col, fmat)

    # 7. Treppen
    for st in stairs:
        treads = st.get("treads") or []
        steps = int(st.get("steps") or max(1, len(treads) + 1))
        direction = str(st.get("direction") or "up").strip().lower()
        st_poly = clean_polygon_xy(st.get("polygon") or [])
        if not treads:
            continue

        mids = []
        widths = []
        for tr in treads:
            ta = plan_to_xy(tr[0])
            tb = plan_to_xy(tr[1])
            mids.append((ta + tb) * 0.5)
            widths.append((tb - ta).length)

        if len(mids) >= 2:
            run_vec = mids[-1] - mids[0]
            u = run_vec.normalized() if run_vec.length > 1e-6 else Vector((0.0, 1.0))
        else:
            u = Vector((0.0, 1.0))

        origin = mids[0]
        s_vals = [(m - origin).dot(u) for m in mids]
        if st_poly:
            poly_s = [(p - origin).dot(u) for p in st_poly]
            s_max = max(poly_s)
        else:
            s_max = s_vals[-1] + (s_vals[-1] - s_vals[-2] if len(s_vals) >= 2 else 0.2)

        rise = wall_h / float(steps + 1)
        bm_stair = bmesh.new()
        n_treads = len(mids)

        for i in range(n_treads):
            s_a = s_vals[i]
            if i < n_treads - 1:
                s_b = s_vals[i + 1]
            else:
                step_d = (s_vals[i] - s_vals[i - 1]) if i > 0 else 0.18
                s_b = min(s_max, s_a + step_d)

            depth = max(0.05, s_b - s_a)
            center_xy = mids[i] + u * (depth * 0.5)
            tread_w = max(0.2, widths[i])

            step_idx = i if direction != "down" else (n_treads - 1 - i)
            z_top = z_off + (step_idx + 1) * rise
            z_bot = max(z_off, z_off + step_idx * rise - 0.02)
            # Für die erste Stufe (step_idx == 0) exakt bis z_off, sonst rise + 0.02 Höhe
            if z_top - z_bot < rise:
                z_bot = z_top - rise

            add_oriented_box_to_bmesh(
                bm_stair,
                center_xy,
                u,
                depth,
                tread_w,
                z_bot,
                z_top,
            )

        create_mesh_object(f"{prefix}_stairs_{st['id']}", bm_stair, lvl_col, materials["stair"])


def verify_glb(glb_path, plan):
    if not os.path.isfile(glb_path):
        raise RuntimeError(f"GLB-Datei fehlt: {glb_path}")
    size_bytes = os.path.getsize(glb_path)
    if not (20 * 1024 <= size_bytes <= 5 * 1024 * 1024):
        raise RuntimeError(f"GLB-Größe außerhalb [20 KB, 5 MB]: {size_bytes} Bytes")

    with open(glb_path, "rb") as f:
        header = f.read(12)
        if len(header) < 12:
            raise RuntimeError("GLB-Header zu kurz")
        magic, version, total_len = struct.unpack("<4sII", header)
        if magic != b"glTF":
            raise RuntimeError(f"Ungültiges GLB-Magic: {magic!r}")
        chunk_hdr = f.read(8)
        chunk_len, chunk_type = struct.unpack("<I4s", chunk_hdr)
        if chunk_type != b"JSON":
            raise RuntimeError(f"Erster GLB-Chunk ist kein JSON: {chunk_type!r}")
        gltf = json.loads(f.read(chunk_len).decode("utf-8"))

    nodes = gltf.get("nodes") or []
    names = [str(n.get("name") or "") for n in nodes]
    name_set = set(names)

    levels = plan.get("levels") or []
    prefixes = [str(l.get("short") or l["id"]).strip().upper() for l in levels]
    if len(set(prefixes)) != 3:
        raise RuntimeError(f"Erwarte genau 3 Ebenen-Präfixe, gefunden: {prefixes}")

    exp_rooms = sum(len(l.get("rooms") or []) for l in levels)
    exp_doors = sum(len(l.get("doors") or []) for l in levels)
    exp_windows = sum(len(l.get("windows") or []) for l in levels)
    exp_stairs = sum(len(l.get("stairs") or []) for l in levels)

    for lvl in levels:
        pref = str(lvl.get("short") or lvl["id"]).strip().upper()
        if f"{pref}_walls" not in name_set:
            raise RuntimeError(f"Node fehlt: {pref}_walls")
        lvl_floors = [n for n in names if n.startswith(f"{pref}_floor_")]
        if len(lvl_floors) < len(lvl.get("rooms") or []):
            raise RuntimeError(
                f"Zu wenige Böden auf {pref}: {len(lvl_floors)} < {len(lvl.get('rooms') or [])}"
            )

    n_floors = sum(1 for n in names if "_floor_" in n)
    n_doors = sum(1 for n in names if "_door_" in n)
    n_glass = sum(1 for n in names if "_glass_" in n)
    n_stairs = sum(1 for n in names if "_stairs_" in n)

    if n_floors < exp_rooms:
        raise RuntimeError(f"Böden-Anzahl zu gering: {n_floors} < {exp_rooms}")
    if n_doors != exp_doors:
        raise RuntimeError(f"Türen-Anzahl ungleich: {n_doors} != {exp_doors}")
    if n_glass != exp_windows:
        raise RuntimeError(f"Fenster-Anzahl ungleich: {n_glass} != {exp_windows}")
    if n_stairs != exp_stairs:
        raise RuntimeError(f"Treppen-Anzahl ungleich: {n_stairs} != {exp_stairs}")

    return {
        "size_bytes": size_bytes,
        "version": version,
        "nodes": len(names),
        "prefixes": prefixes,
        "floors": n_floors,
        "doors": n_doors,
        "glass": n_glass,
        "stairs": n_stairs,
    }


def main():
    in_json, out_glb = parse_args()
    with open(in_json, "r", encoding="utf-8") as f:
        plan = json.load(f)

    levels = plan.get("levels") or []
    if not levels:
        raise RuntimeError("Keine Ebenen in floorplan.json gefunden")

    outer_wall_t = float((plan.get("walls") or {}).get("outer", 0.22))

    # Leere Szene initialisieren
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0

    house_col = bpy.data.collections.new("House")
    scene.collection.children.link(house_col)

    materials = {
        "wall": make_material("wall", "#c3cad6", roughness=0.88, metallic=0.0),
        "door": make_material("door", "#b98a56", roughness=0.55, metallic=0.0),
        "glass": make_material("glass", "#a9d6f5", roughness=0.05, metallic=0.0, alpha=0.30, blend=True),
        "stair": make_material("stair", "#7f8ea3", roughness=0.75, metallic=0.0),
        "floor_outdoor": make_material("floor_outdoor", "#8a6a4a", roughness=0.85, metallic=0.0),
    }

    z_off = 0.0
    for lvl in levels:
        wall_h = float(lvl.get("wall_height") or 2.6)
        build_level(lvl, z_off, outer_wall_t, house_col, materials)
        z_off += wall_h + 0.25

    # Prüfen, dass jede Ebene Walls und Böden mit echter Geometrie hat
    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    total_tris = 0
    for o in mesh_objs:
        o.data.calc_loop_triangles()
        total_tris += len(o.data.loop_triangles)

    for lvl in levels:
        pref = str(lvl.get("short") or lvl["id"]).strip().upper()
        w_obj = bpy.data.objects.get(f"{pref}_walls")
        if w_obj is None or len(w_obj.data.polygons) == 0:
            raise RuntimeError(f"Ebene {pref} hat keine gültigen Wände")
        f_objs = [o for o in mesh_objs if o.name.startswith(f"{pref}_floor_") and len(o.data.polygons) > 0]
        if not f_objs:
            raise RuntimeError(f"Ebene {pref} hat keine Böden")

    out_dir = os.path.dirname(os.path.abspath(out_glb))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(out_glb),
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_cameras=False,
        export_lights=False,
        export_animations=False,
    )

    stats = verify_glb(out_glb, plan)
    print(
        f"[build_house_glb] OK: {len(levels)} Ebenen ({','.join(stats['prefixes'])}), "
        f"{len(mesh_objs)} Objekte ({stats['nodes']} GLB-Nodes), "
        f"{total_tris} Dreiecke, "
        f"Böden={stats['floors']}, Türen={stats['doors']}, Glas={stats['glass']}, Treppen={stats['stairs']}, "
        f"Größe={stats['size_bytes']} Bytes ({stats['size_bytes'] / 1024:.1f} KB) -> {out_glb}"
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"[build_house_glb] ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
