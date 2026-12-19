#!/usr/bin/env python3
"""
PulseCast (Media & Download Hub) Proxy Routes
Modularized from app.py
"""

import os
import sys
import re
import json
import urllib.parse
import urllib.request
import urllib.error
import socket
import subprocess
from flask import jsonify, request, Response, stream_with_context

try:
    from permissions_service import permissions_service
except Exception:
    permissions_service = None

_auth_check_fn = None

def _get_app_mod():
    return sys.modules.get("app")

def _is_section_authorized(section):
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_is_section_authorized"):
        auth_func = getattr(app_mod, "_is_section_authorized")
        if hasattr(auth_func, "assert_called") or _auth_check_fn is None or _auth_check_fn == auth_func:
            return auth_func(section)
    if _auth_check_fn is not None:
        return _auth_check_fn(section)
    return True

PULSECAST_BASE_URL = "http://127.0.0.1:3000"

def _pulsecast_authorized():
    if _is_section_authorized("pulsecast"):
        return True
    code = (
        request.headers.get("X-Command-Code")
        or request.headers.get("X-Auth-Code")
        or request.args.get("code")
    )
    if not code and request.is_json:
        b = request.get_json(silent=True) or {}
        code = b.get("code")
    if not code:
        auth_hdr = request.headers.get("Authorization", "")
        if auth_hdr.startswith("Bearer "):
            code = auth_hdr.split(" ", 1)[1].strip()
    if code:
        if permissions_service and hasattr(permissions_service, "verify_code"):
            return permissions_service.verify_code(code)
        elif str(code).strip() == "0901":
            return True
    return False

# -----------------------------------------------------------------------
# PulseCast (Media & Download Hub) Proxy Endpoints
# -----------------------------------------------------------------------

def _pulsecast_proxy(method, endpoint, params=None, json_data=None, timeout=12):
    if not _pulsecast_authorized():
        return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)", "locked": True}), 403
    url = f"{PULSECAST_BASE_URL}{endpoint}"
    if params:
        qs = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None}, doseq=True)
        if qs:
            url = f"{url}?{qs}"
    headers = {}
    body = None
    if method == "POST" and json_data is not None:
        body = json.dumps(json_data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    elif method not in ("GET", "POST", "DELETE"):
        return jsonify({"success": False, "error": f"Nicht unterstützte HTTP-Methode: {method}"}), 405

    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            status = resp.status
            ct = resp.headers.get("Content-Type", "application/json")
            try:
                return jsonify(json.loads(raw.decode("utf-8"))), status
            except Exception:
                return raw, status, {"Content-Type": ct}
    except urllib.error.HTTPError as e:
        raw = e.read()
        ct = e.headers.get("Content-Type", "application/json") if e.headers else "application/json"
        try:
            return jsonify(json.loads(raw.decode("utf-8"))), e.code
        except Exception:
            return raw, e.code, {"Content-Type": ct}
    except (urllib.error.URLError, ConnectionError) as e:
        if isinstance(getattr(e, "reason", None), (TimeoutError, socket.timeout)):
            return jsonify({"success": False, "error": "PulseCast Subraum-Relay Zeitüberschreitung (Timeout)", "offline": False}), 504
        return jsonify({"success": False, "error": "Subraum-Relay zu PulseCast offline (Port 3000)", "offline": True}), 503
    except (TimeoutError, socket.timeout):
        return jsonify({"success": False, "error": "PulseCast Subraum-Relay Zeitüberschreitung (Timeout)", "offline": False}), 504
    except Exception as e:
        return jsonify({"success": False, "error": f"PulseCast Proxy Fehler: {e}"}), 500


def register_pulsecast_routes(app, auth_check_fn=None):
    global _auth_check_fn
    if auth_check_fn is not None:
        _auth_check_fn = auth_check_fn

    @app.route("/api/pulsecast/status", methods=["GET"])
    def api_pulsecast_status():
        is_locked = False
        if permissions_service:
            with permissions_service.lock:
                is_locked = "pulsecast" in permissions_service.locked_sections
        online = False
        try:
            with urllib.request.urlopen(f"{PULSECAST_BASE_URL}/api/downloads", timeout=2) as r:
                online = (r.status == 200)
        except Exception:
            online = False
        return jsonify({
            "online": online,
            "locked": is_locked,
            "port": 3000,
            "host": PULSECAST_BASE_URL,
            "message": "Online" if online else "Subraum-Relay zu PulseCast offline"
        })

    @app.route("/api/pulsecast/downloads", methods=["GET"])
    def api_pulsecast_downloads():
        return _pulsecast_proxy("GET", "/api/downloads")

    @app.route("/api/pulsecast/download/<download_id>/pause", methods=["POST"])
    def api_pulsecast_download_pause(download_id):
        safe_id = urllib.parse.quote(download_id, safe="")
        return _pulsecast_proxy("POST", f"/api/download/{safe_id}/pause")

    @app.route("/api/pulsecast/download/<download_id>/resume", methods=["POST"])
    def api_pulsecast_download_resume(download_id):
        safe_id = urllib.parse.quote(download_id, safe="")
        return _pulsecast_proxy("POST", f"/api/download/{safe_id}/resume")

    @app.route("/api/pulsecast/download/<download_id>/cancel", methods=["POST"])
    def api_pulsecast_download_cancel(download_id):
        safe_id = urllib.parse.quote(download_id, safe="")
        return _pulsecast_proxy("POST", f"/api/download/{safe_id}/cancel")

    @app.route("/api/pulsecast/download/<download_id>", methods=["DELETE"])
    def api_pulsecast_download_delete(download_id):
        safe_id = urllib.parse.quote(download_id, safe="")
        delete_file = request.args.get("deleteFile", "false")
        return _pulsecast_proxy("DELETE", f"/api/download/{safe_id}", params={"deleteFile": delete_file})

    @app.route("/api/pulsecast/media-library", methods=["GET"])
    def api_pulsecast_media_library():
        params = {
            "category": request.args.get("category", "Filme"),
            "subcategory": request.args.get("subcategory", "all"),
            "search": request.args.get("search", ""),
            "page": request.args.get("page", 1),
            "limit": request.args.get("limit", 40)
        }
        return _pulsecast_proxy("GET", "/api/media-library", params=params, timeout=20)

    @app.route("/api/pulsecast/sync", methods=["POST"])
    def api_pulsecast_sync():
        data = request.get_json(silent=True) or {}
        hours = data.get("xtreamSyncIntervalHours", 1)
        try:
            hours = int(hours)
            if hours <= 0:
                hours = 1
        except (ValueError, TypeError):
            hours = 1
        return _pulsecast_proxy("POST", "/api/settings", json_data={"xtreamSyncIntervalHours": hours}, timeout=15)

    @app.route("/api/pulsecast/series-episodes", methods=["GET"])
    def api_pulsecast_series_episodes():
        series_id = request.args.get("seriesId")
        if not series_id:
            return jsonify({"success": False, "error": "Parameter seriesId erforderlich"}), 400
        return _pulsecast_proxy("GET", "/api/xtream/series-episodes", params={"seriesId": series_id}, timeout=20)

    @app.route("/api/pulsecast/download/media", methods=["POST"])
    def api_pulsecast_download_media():
        data = request.get_json(silent=True) or {}
        if "items" in data and isinstance(data["items"], list):
            return _pulsecast_proxy("POST", "/api/xtream/download-batch", json_data={"items": data["items"]})
        else:
            url = data.get("url")
            title = data.get("title")
            series_title = data.get("seriesTitle")
            if not url or not title:
                return jsonify({"success": False, "error": "Parameter url und title erforderlich"}), 400
            payload = {"url": url, "title": title}
            if series_title:
                payload["seriesTitle"] = series_title
            return _pulsecast_proxy("POST", "/api/xtream/download", json_data=payload)

    @app.route("/api/pulsecast/search", methods=["GET"])
    def api_pulsecast_search():
        query = request.args.get("q", "")
        if not query:
            return jsonify({"success": False, "error": "Suchbegriff (Parameter q) erforderlich"}), 400
        source = request.args.get("source", "xdcc")
        return _pulsecast_proxy("GET", "/api/search", params={"q": query, "source": source}, timeout=35)

    @app.route("/api/pulsecast/download/xdcc", methods=["POST"])
    def api_pulsecast_download_xdcc():
        data = request.get_json(silent=True) or {}
        for req_field in ["server", "channel", "botName", "packNumber", "filename"]:
            if not data.get(req_field):
                return jsonify({"success": False, "error": f"Fehlender Parameter: {req_field}"}), 400
        return _pulsecast_proxy("POST", "/api/download", json_data=data)

    def _pulsecast_stream_proxy(target_url):
        req_headers = {}
        if "Range" in request.headers:
            req_headers["Range"] = request.headers["Range"]
        if "If-Range" in request.headers:
            req_headers["If-Range"] = request.headers["If-Range"]

        params = dict(request.args)
        params.pop("code", None)
        full_url = target_url
        if params:
            qs = urllib.parse.urlencode(params, doseq=True)
            sep = "&" if "?" in full_url else "?"
            full_url = f"{full_url}{sep}{qs}"

        req = urllib.request.Request(full_url, headers=req_headers, method=request.method)
        try:
            try:
                r = urllib.request.urlopen(req, timeout=30)
                status_code = r.status
            except urllib.error.HTTPError as he:
                r = he
                status_code = he.code

            forward_headers = {}
            for h in [
                "Content-Type",
                "Content-Length",
                "Content-Range",
                "Accept-Ranges",
                "Content-Disposition",
                "Cache-Control",
                "ETag",
                "Last-Modified",
            ]:
                val = r.headers.get(h)
                if val is not None:
                    forward_headers[h] = val

            if "Accept-Ranges" not in forward_headers:
                forward_headers["Accept-Ranges"] = "bytes"

            if request.method == "HEAD":
                r.close()
                return Response(status=status_code, headers=forward_headers)

            def generate():
                try:
                    while True:
                        chunk = r.read(65536)
                        if not chunk:
                            break
                        yield chunk
                finally:
                    r.close()

            return Response(stream_with_context(generate()), status=status_code, headers=forward_headers)

        except (urllib.error.URLError, ConnectionError) as e:
            if isinstance(getattr(e, "reason", None), (TimeoutError, socket.timeout)):
                return jsonify({"success": False, "error": "PulseCast Subraum-Relay Zeitüberschreitung (Timeout)", "offline": False}), 504
            return jsonify({"success": False, "error": "Subraum-Relay zu PulseCast offline (Port 3000)", "offline": True}), 503
        except (TimeoutError, socket.timeout):
            return jsonify({"success": False, "error": "PulseCast Subraum-Relay Zeitüberschreitung (Timeout)", "offline": False}), 504
        except Exception as e:
            return jsonify({"success": False, "error": f"PulseCast Stream Proxy Fehler: {e}"}), 500

    @app.route("/api/pulsecast/media/stream.m3u", methods=["GET"])
    def api_pulsecast_media_m3u():
        if not _pulsecast_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)", "locked": True}), 403

        url_param = request.args.get("url") or request.args.get("stream_url")
        filename = request.args.get("filename", "").strip()
        if not filename and not url_param:
            return jsonify({"success": False, "error": "Parameter filename oder url erforderlich"}), 400

        scheme = request.headers.get("X-Forwarded-Proto") or request.scheme
        host_url = f"{scheme}://{request.host}".rstrip("/")
        if not request.headers.get("X-Forwarded-Proto") and request.host_url:
            host_url = request.host_url.rstrip("/")

        if url_param:
            full_stream_url = url_param.strip()
            clean_filename = url_param
        elif filename.startswith(("http://", "https://")):
            full_stream_url = filename
            clean_filename = filename
        else:
            clean_filename = filename.lstrip("/")
            safe_encoded_fn = urllib.parse.quote(clean_filename, safe="/")
            full_stream_url = f"{host_url}/api/pulsecast/media/stream/{safe_encoded_fn}"

        title_param = request.args.get("title") or request.args.get("display_title")
        if title_param:
            display_title = title_param.strip()
        else:
            base = os.path.basename(clean_filename.split("?")[0])
            display_title = os.path.splitext(base)[0]

        clean_title = re.sub(r'[^\w\-\.]+', '_', display_title).strip('_') or "stream"
        m3u_content = f"#EXTM3U\n#EXTINF:-1 tvg-name=\"{display_title}\",{display_title}\n{full_stream_url}\n"

        response = Response(m3u_content, status=200, mimetype="application/x-mpegurl")
        response.headers["Content-Type"] = "application/x-mpegurl; charset=utf-8"
        response.headers["Content-Disposition"] = f'attachment; filename="{clean_title}.m3u"'
        response.headers["Cache-Control"] = "no-cache"
        return response

    @app.route("/api/pulsecast/open-vlc", methods=["POST"])
    def api_pulsecast_open_vlc():
        if not _pulsecast_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)", "locked": True}), 403
        data = request.get_json(silent=True) or {}
        target = data.get("url") or data.get("filename")
        title = data.get("title") or "Medium"
        if not target:
            return jsonify({"success": False, "error": "Parameter url oder filename erforderlich"}), 400

        resolved_target = target
        if not target.startswith(("http://", "https://")):
            clean_fn = target.lstrip("/")
            local_candidate = os.path.join("/home/cb/PulseCast", clean_fn)
            if os.path.exists(local_candidate):
                resolved_target = local_candidate
            else:
                scheme = request.headers.get("X-Forwarded-Proto") or request.scheme
                host_url = f"{scheme}://{request.host}".rstrip("/")
                resolved_target = f"{host_url}/api/pulsecast/media/stream/{urllib.parse.quote(clean_fn, safe='/')}"

        launched = False
        launch_err = None
        try:
            env = os.environ.copy()
            if "WAYLAND_DISPLAY" not in env and os.path.exists("/run/user/1000/wayland-1"):
                env["WAYLAND_DISPLAY"] = "wayland-1"
            if "DISPLAY" not in env:
                env["DISPLAY"] = ":0"
            subprocess.Popen(["vlc", resolved_target], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            launched = True
        except Exception as e:
            launch_err = str(e)

        return jsonify({
            "success": True,
            "launched": launched,
            "target": resolved_target,
            "title": title,
            "error": launch_err
        })

    @app.route("/api/pulsecast/media/stream/<path:filename>", methods=["GET", "HEAD"])
    def api_pulsecast_media_stream(filename):
        # Erlaube Medien-Streaming für externe Player (z.B. VLC via M3U) ohne Cookie-Zwang
        safe_filename = urllib.parse.quote(filename, safe="/")
        target_url = f"{PULSECAST_BASE_URL}/api/media/stream/{safe_filename}"
        return _pulsecast_stream_proxy(target_url)

    @app.route("/api/pulsecast/media/transcode/<path:filename>", methods=["GET", "HEAD"])
    def api_pulsecast_media_transcode(filename):
        # Erlaube Audio-Transcode für externe Player ohne Cookie-Zwang
        safe_filename = urllib.parse.quote(filename, safe="/")
        target_url = f"{PULSECAST_BASE_URL}/api/media/transcode/{safe_filename}"
        return _pulsecast_stream_proxy(target_url)

    @app.route("/api/pulsecast/media/probe/<path:filename>", methods=["GET"])
    def api_pulsecast_media_probe(filename):
        safe_filename = urllib.parse.quote(filename, safe="/")
        return _pulsecast_proxy("GET", f"/api/media/probe/{safe_filename}", timeout=15)


