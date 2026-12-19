#!/usr/bin/env python3
"""
LCARS System Dashboard & Webserver Discovery Engine (Star Trek LCARS Interface)
Lauscht auf Port 5000 (bind 0.0.0.0) und bietet:
- Star Trek LCARS Fullscreen Benutzeroberfläche (Vorlage: https://www.thelcars.com/)
- 5 Hauptkategorien ohne Nummern: SYSTEM, SERVICES, KI-AGENTEN, KI-INFO, CONFIG
- System & 24h Sensor-Verlauf in einer gemeinsamen Kategorie (SYSTEM)
- Web-Services & 5-Minuten Webserver-Scanner in einer gemeinsamen Kategorie (SERVICES)
- 6 umschaltbare LCARS Farbmodi (Classic, Nemesis Blue, Lower Decks, Lower Decks PADD, Picard, Voyager)
- Automatischer Red Alert Alarm bei Schwellwert-Überschreitung (CPU, RAM, Disk, Temp > 1 Min) oder Ausfall des 9Router Gateways
- Keine horizontalen Scrollbalken (alle Inhalte responsive und bildschirmgerecht aufbereitet)
- Zuverlässig initialisierte Chart.js Diagramme für Systemverlauf und KI-Modell-Verbrauch
- 5-Minuten Hintergrund-Scanner für alle laufenden Prozesse mit LAN-, Tailscale- und Cloudflared-Adressen
- Echtes Stardate und Live-Vitals im oberen LCARS-Terminal-Rahmen
"""

import atexit
import datetime
import glob
import gzip
import hashlib
import json
import mimetypes
import os
import platform
import re
import shutil
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

# Verhindert Doppel-Import (__main__ vs. app), falls ein Submodul oder Test 'import app' ausführt
if __name__ == "__main__":
    sys.modules.setdefault("app", sys.modules[__name__])
import urllib.parse
import urllib.request
from collections import deque

_AT_HOME_CACHE = {"time": 0, "at_home": None}


try:
    import yaml
except ImportError:
    yaml = None


# Automatische Installation von psutil falls nicht vorhanden
try:
    import psutil
except ImportError:
    print("[INFO] psutil nicht gefunden. Installiere psutil via pip...")
    try:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "psutil"])
        import psutil
        print("[OK] psutil erfolgreich installiert.")
    except Exception as e:
        print(f"[WARN] Installation von psutil fehlgeschlagen: {e}. Verwende Fallback-Metriken.")
        psutil = None

# Baseline CPU Initialisierung
if psutil:
    try:
        psutil.cpu_percent(interval=None)
    except Exception:
        pass

# Flask Import (zwingend erforderlich; Fallback-HTTP-Server wurde entfernt)
from flask import Flask, jsonify, render_template, render_template_string, request, send_from_directory, send_file, Response, stream_with_context, redirect, make_response
USE_FLASK = True
ASSET_VERSION = "16"  # bei jeder Änderung an static/css|lcars*.css bzw. static/js/lcars_dashboard.js erhöhen (Cache-Busting)

# Sekundär-Services (ESPN, Cycle, Knowledge, Research) werden erst on-demand beim ersten Request geladen
espn_client = None
cycle_service = None
knowledge_service = None
research_service = None


def _get_espn_client():
    global espn_client
    if espn_client is None:
        try:
            from espn_service import espn_client as _ec
            espn_client = _ec
        except Exception as _espn_err:
            print(f"[WARN] espn_service konnte nicht importiert werden: {_espn_err}", file=sys.stderr)
    return espn_client


# Home Assistant Service Import
try:
    from ha_service import ha_service
except Exception as _ha_err:
    ha_service = None
    print(f"[WARN] ha_service konnte nicht importiert werden: {_ha_err}", file=sys.stderr)

# Permissions Service Import
try:
    from permissions_service import permissions_service
except Exception as _perm_err:
    permissions_service = None
    print(f"[WARN] permissions_service konnte nicht importiert werden: {_perm_err}", file=sys.stderr)

# LCARS Central User & Session Service Import
try:
    from user_service import user_service
    if user_service:
        user_service.ensure_default_admins()
except Exception as _user_err:
    user_service = None
    print(f"[WARN] user_service konnte nicht importiert werden: {_user_err}", file=sys.stderr)

# LCARS Login Interface HTML Import
try:
    from login_page import LOGIN_HTML
except Exception as _login_err:
    LOGIN_HTML = None
    print(f"[WARN] login_page konnte nicht importiert werden: {_login_err}", file=sys.stderr)

# LCARS Auth Reverse Proxy Import
try:
    from auth_proxy import auth_proxy
except Exception as _proxy_err:
    auth_proxy = None
    print(f"[WARN] auth_proxy konnte nicht importiert werden: {_proxy_err}", file=sys.stderr)


# ---------------------------------------------------------------------------
# Basis Service-Registry für Web-Services
# ---------------------------------------------------------------------------
SERVICE_REGISTRY = {
    "dashboard": {
        "name": "agydashboard",
        "title": "System Dashboard",
        "icon": "📟",
        "port": 5000,
        "description": "Flask System Dashboard (Eigenes)",
        "allow_external": True,
        "cf_key": "dashboard",
        "cf_url": "https://dash.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:5000",
        "lan_url": "http://192.168.31.210:5000",
    },
    "telemetry": {
        "name": "TelemetryVault",
        "title": "TelemetryVault",
        "icon": "🏎️",
        "port": 8000,
        "description": "ACC Telemetry (uvicorn)",
        "allow_external": True,
        "cf_key": None,
        "cf_url": "https://tele.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:8000",
        "lan_url": "http://192.168.31.210:8000",
    },
    "xdcc": {
        "name": "xdcc-load-cast",
        "title": "xdcc-load-cast",
        "icon": "🚀",
        "port": 3000,
        "description": "node server.js",
        "allow_external": True,
        "cf_key": "xdcc",
        "cf_url": "https://cast.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:3000",
        "lan_url": "http://192.168.31.210:3000",
    },
    "9router": {
        "name": "9Router",
        "title": "9Router AI Router",
        "icon": "⚙️",
        "port": 20128,
        "description": "FREE AI Router & Token Saver",
        "allow_external": True,
        "cf_key": None,
        "cf_url": "https://ai.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:20128",
        "lan_url": "http://192.168.31.210:20128",
    },
    "headroom": {
        "name": "Headroom",
        "title": "Headroom AI Compression",
        "icon": "🧠",
        "port": 8787,
        "description": "Context Compression for AI Agents",
        "allow_external": True,
        "cf_key": None,
        "cf_url": "https://head.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:8787",
        "lan_url": "http://192.168.31.210:8787",
    },
    "homeassistant": {
        "name": "Home Assistant",
        "title": "Home Assistant",
        "icon": "🏠",
        "port": 8123,
        "description": "Open Source Home Automation",
        "allow_external": True,
        "cf_key": None,
        "cf_url": "https://ha.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:8123",
        "lan_url": "http://192.168.31.210:8123",
    },
    "matter": {
        "name": "Python Matter Server",
        "title": "Matter Server",
        "icon": "🔌",
        "port": 5580,
        "description": "Python Matter Server (WebSockets)",
        "allow_external": True,
        "cf_key": None,
        "cf_url": "https://mat.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:5580",
        "lan_url": "http://192.168.31.210:5580",
    },
    "cups": {
        "name": "CUPS",
        "title": "CUPS Druckerdienst",
        "icon": "🖨️",
        "port": 631,
        "description": "Netzwerkdrucker Verwaltung",
        "allow_external": True,
        "cf_key": None,
        "cf_url": "https://port.dragonhouse.space",
        "tailscale_url": "http://homeserver.tail3a782b.ts.net:631",
        "lan_url": "http://192.168.31.210:631",
    },
    "postgres": {
        "name": "PostgreSQL 17",
        "title": "PostgreSQL 17",
        "icon": "🗄️",
        "port": 5432,
        "description": "PostgreSQL Datenbank (nur localhost)",
        "allow_external": False,
        "cf_key": None,
        "cf_url": None,
        "tailscale_url": None,
        "lan_url": None,
    },
}


# ---------------------------------------------------------------------------
# Formatierungs- & System-Hilfsfunktionen
# ---------------------------------------------------------------------------
def format_tokens(n):
    if not isinstance(n, (int, float)):
        return "0"
    if n >= 1_000_000_000:
        return f"{n / 1_000_000_000:.2f}B"
    if n >= 1_000_000:
        return f"{n / 1_000_000:.2f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}k"
    return str(int(n))


def format_usd(n):
    if not isinstance(n, (int, float)):
        return "$0.00"
    if abs(n) < 0.005 and n != 0:
        return f"${n:.4f}"
    return f"${n:.2f}"


def format_uptime(seconds):
    try:
        s = int(seconds)
        days = s // 86400
        hours = (s % 86400) // 3600
        minutes = (s % 3600) // 60
        parts = []
        if days > 0:
            parts.append(f"{days}d")
        if hours > 0 or days > 0:
            parts.append(f"{hours}h")
        parts.append(f"{minutes}m")
        return " ".join(parts)
    except Exception:
        return "N/A"


def get_temperature():
    thermal_paths = [
        "/sys/class/thermal/thermal_zone0/temp",
        "/sys/devices/virtual/thermal/thermal_zone0/temp",
    ]
    for path in thermal_paths:
        try:
            if os.path.exists(path):
                with open(path, "r") as f:
                    content = f.read().strip()
                    temp_c = float(content) / 1000.0
                    return round(temp_c, 1), f"{temp_c:.1f} °C"
        except Exception:
            pass

    try:
        out = subprocess.check_output(["vcgencmd", "measure_temp"], stderr=subprocess.DEVNULL, timeout=1).decode("utf-8")
        m = re.search(r"temp=([\d\.]+)", out)
        if m:
            temp_c = float(m.group(1))
            return round(temp_c, 1), f"{temp_c:.1f} °C"
    except Exception:
        pass

    if psutil and hasattr(psutil, "sensors_temperatures"):
        try:
            temps = psutil.sensors_temperatures()
            for name, entries in temps.items():
                if entries:
                    temp_c = entries[0].current
                    return round(temp_c, 1), f"{temp_c:.1f} °C"
        except Exception:
            pass

    return None, "N/A"


def calculate_stardate(dt=None):
    """Berechnet das echte Star Trek Stardate gemäß offizieller LCARS-Formel (thelcars.com)."""
    if dt is None:
        dt = datetime.datetime.now()
    current_hour = dt.hour
    date_for_calc = dt
    if current_hour == 0:
        date_for_calc = dt + datetime.timedelta(days=1)
    first_number = date_for_calc.year - 1946
    start_of_year = datetime.datetime(date_for_calc.year, 1, 1)
    diff_days = (date_for_calc - start_of_year).days + 1
    calculated_second_number = int(diff_days * 2.732)
    second_number = f"{calculated_second_number:03d}"
    if current_hour == 0:
        final_number = "0"
    elif 1 <= current_hour <= 9:
        final_number = f"{current_hour:02d}"
    elif 10 <= current_hour <= 11:
        final_number = str(current_hour)
    elif 12 <= current_hour <= 21:
        h12 = current_hour % 12
        if h12 == 0:
            h12 = 12
        final_number = str(h12)
    else:  # 22 <= current_hour <= 23
        final_number = str(current_hour)
    return f"{first_number}{second_number}.{final_number}"


_throttled_cache = (False, "0x0")
_throttled_cache_ts = 0.0
_vcgencmd_unavailable = False
_throttled_lock = threading.Lock()


def get_throttled_status(cache_ttl=30.0):
    global _throttled_cache, _throttled_cache_ts, _vcgencmd_unavailable
    now = time.time()
    with _throttled_lock:
        if _vcgencmd_unavailable:
            return _throttled_cache
        if now - _throttled_cache_ts < cache_ttl:
            return _throttled_cache

    try:
        out = subprocess.check_output(["vcgencmd", "get_throttled"], stderr=subprocess.DEVNULL, timeout=1).decode("utf-8")
        m = re.search(r"throttled=(0x[0-9a-fA-F]+)", out)
        if m:
            val_hex = m.group(1)
            val = int(val_hex, 16)
            is_active = bool(val & 0x1)
            res = (is_active, val_hex)
            with _throttled_lock:
                _throttled_cache = res
                _throttled_cache_ts = now
            return res
    except FileNotFoundError:
        with _throttled_lock:
            _vcgencmd_unavailable = True
            _throttled_cache = (False, "0x0")
            _throttled_cache_ts = now
        return False, "0x0"
    except Exception:
        with _throttled_lock:
            _throttled_cache_ts = now
    return False, "0x0"


def get_ram_metrics():
    if psutil:
        try:
            vm = psutil.virtual_memory()
            return {
                "percent": round(vm.percent, 1),
                "used_gb": round((vm.total - vm.available) / (1024**3), 2),
                "total_gb": round(vm.total / (1024**3), 2),
                "available_gb": round(vm.available / (1024**3), 2),
            }
        except Exception:
            pass

    try:
        meminfo = {}
        with open("/proc/meminfo", "r") as f:
            for line in f:
                parts = line.split(":")
                if len(parts) == 2:
                    meminfo[parts[0].strip()] = parts[1].strip()
        total_kb = float(meminfo.get("MemTotal", "0 kB").split()[0])
        avail_kb = float(meminfo.get("MemAvailable", meminfo.get("MemFree", "0 kB")).split()[0])
        used_kb = max(0, total_kb - avail_kb)
        pct = round((used_kb / total_kb) * 100, 1) if total_kb else 0.0
        return {
            "percent": pct,
            "used_gb": round(used_kb / (1024**2), 2),
            "total_gb": round(total_kb / (1024**2), 2),
            "available_gb": round(avail_kb / (1024**2), 2),
        }
    except Exception:
        return {"percent": 0.0, "used_gb": 0.0, "total_gb": 0.0, "available_gb": 0.0}


def get_disk_metrics():
    if psutil:
        try:
            du = psutil.disk_usage("/")
            return {
                "percent": round(du.percent, 1),
                "used_gb": round(du.used / (1024**3), 2),
                "total_gb": round(du.total / (1024**3), 2),
                "free_gb": round(du.free / (1024**3), 2),
            }
        except Exception:
            pass

    try:
        st = os.statvfs("/")
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
        used = max(0, total - free)
        percent = round((used / total) * 100, 1) if total else 0.0
        return {
            "percent": percent,
            "used_gb": round(used / (1024**3), 2),
            "total_gb": round(total / (1024**3), 2),
            "free_gb": round(free / (1024**3), 2),
        }
    except Exception:
        return {"percent": 0.0, "used_gb": 0.0, "total_gb": 0.0, "free_gb": 0.0}


def get_disk_devices():
    """Alle echten gemounteten Datentraeger fuer die LCARS-Festplattenuebersicht."""
    fake_fs = {
        "proc", "sysfs", "devtmpfs", "tmpfs", "cgroup", "cgroup2", "securityfs",
        "pstore", "bpf", "debugfs", "tracefs", "fusectl", "configfs", "hugetlbfs",
        "ramfs", "autofs", "mqueue", "nsfs", "squashfs", "overlay", "overlayfs",
    }
    skip_mounts = ("/proc", "/sys", "/dev", "/run", "/snap", "/var/snap", "/var/lib/docker")

    def _usage(path):
        if psutil:
            try:
                du = psutil.disk_usage(path)
                return {
                    "total_gb": round(du.total / (1024 ** 3), 2),
                    "used_gb": round(du.used / (1024 ** 3), 2),
                    "free_gb": round(du.free / (1024 ** 3), 2),
                    "percent": round(du.percent, 1),
                }
            except Exception:
                pass
        st = os.statvfs(path)
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
        used = max(0, total - free)
        return {
            "total_gb": round(total / (1024 ** 3), 2),
            "used_gb": round(used / (1024 ** 3), 2),
            "free_gb": round(free / (1024 ** 3), 2),
            "percent": round((used / total) * 100, 1) if total else 0.0,
        }

    disks = []
    seen = set()
    if psutil:
        try:
            partitions = psutil.disk_partitions(all=False)
        except Exception:
            partitions = []
        for part in partitions:
            mount = part.mountpoint
            if (not mount or mount in seen or mount.startswith(skip_mounts)
                    or str(part.fstype).lower() in fake_fs):
                continue
            seen.add(mount)
            try:
                info = _usage(mount)
            except Exception:
                continue
            entry = {
                "device": part.device or mount,
                "mountpoint": mount,
                "fstype": part.fstype or "",
                **info,
            }
            disks.append(entry)

    if not disks:
        try:
            info = _usage("/")
            entry = {"device": "/", "mountpoint": "/", "fstype": "", **info}
            disks.append(entry)
        except Exception:
            pass

    disks.sort(key=lambda d: (d.get("mountpoint") != "/", d.get("mountpoint", "")))
    return disks


def get_hardware_model():
    """Ermittelt das genaue Hardware-Modell / Systembezeichnung (z.B. Raspberry Pi 4B, ThinkCentre M720q)."""
    # 1. Device Tree (ARM / Raspberry Pi)
    for dt_path in ("/proc/device-tree/model", "/sys/firmware/devicetree/base/model"):
        if os.path.exists(dt_path):
            try:
                with open(dt_path, "r", errors="ignore") as f:
                    val = f.read().strip("\x00 \n\r\t")
                    if val:
                        return val
            except Exception:
                pass

    # 2. DMI / Sysfs (x86_64 PCs, Desktops, Laptops, Server)
    sys_vendor = ""
    if os.path.exists("/sys/class/dmi/id/sys_vendor"):
        try:
            with open("/sys/class/dmi/id/sys_vendor", "r", errors="ignore") as f:
                sys_vendor = f.read().strip()
        except Exception:
            pass

    for p in ("/sys/class/dmi/id/product_version", "/sys/class/dmi/id/product_family", "/sys/class/dmi/id/product_name", "/sys/class/dmi/id/board_name"):
        if os.path.exists(p):
            try:
                with open(p, "r", errors="ignore") as f:
                    val = f.read().strip()
                    if val and val.lower() not in ("none", "system product name", "to be filled by o.e.m.", "default string", "type2 - board version"):
                        if sys_vendor and sys_vendor.lower() not in val.lower() and sys_vendor.lower() not in ("system manufacturer", "to be filled by o.e.m."):
                            return f"{sys_vendor} {val}"
                        return val
            except Exception:
                pass

    # 3. Fallback: OS-Name / Platform Machine
    return f"{platform.system()} {platform.machine()}"


def get_system_elbow_label(ram_total_gb=None):
    """Generiert die kurze, prägnante LCARS-Systembezeichnung für den linken Rahmen-Elbow (z.B. 'M720Q // 8G' oder 'PI-4B // 8G')."""
    model = get_hardware_model()
    if "raspberry pi" in model.lower():
        m = re.search(r"Raspberry Pi (\d+)(?:\s+Model\s+([A-Za-z0-9]+))?", model, re.I)
        if m:
            num = m.group(1)
            letter = m.group(2) or ""
            short = f"PI-{num}{letter}"
        else:
            short = "RASPBERRY-PI"
    elif "thinkcentre" in model.lower():
        m = re.search(r"M\d+[a-z]?", model, re.I)
        if m:
            short = m.group(0).upper()
        else:
            short = "THINKCENTRE"
    else:
        parts = model.split()
        if len(parts) >= 2 and len(parts[0]) + len(parts[1]) <= 12:
            short = f"{parts[0]} {parts[1]}".upper()
        else:
            short = (parts[-1] if parts else platform.machine()).upper()

    ram_str = f" // {round(ram_total_gb)}G" if (ram_total_gb and ram_total_gb > 0) else ""
    return f"{short}{ram_str}"


_lan_ip_cache = None
_lan_ip_cache_ts = 0
_lan_ip_lock = threading.Lock()


def get_lan_ip(cache_ttl=60.0):
    global _lan_ip_cache, _lan_ip_cache_ts
    now = time.time()
    with _lan_ip_lock:
        if _lan_ip_cache and (now - _lan_ip_cache_ts < cache_ttl):
            return _lan_ip_cache

    ip = None
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("1.1.1.1", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            with _lan_ip_lock:
                _lan_ip_cache = ip
                _lan_ip_cache_ts = now
            return ip
    except Exception:
        pass
    try:
        out = subprocess.check_output(["hostname", "-I"], text=True, timeout=1).strip()
        for ip_part in out.split():
            if ip_part.startswith("192.168.") or ip_part.startswith("10.") or ip_part.startswith("172."):
                with _lan_ip_lock:
                    _lan_ip_cache = ip_part
                    _lan_ip_cache_ts = now
                return ip_part
    except Exception:
        pass
    fallback_ip = "192.168.31.210"
    with _lan_ip_lock:
        _lan_ip_cache = fallback_ip
        _lan_ip_cache_ts = now
    return fallback_ip



def get_tailscale_info():
    try:
        res = subprocess.run(["tailscale", "status", "--json"], capture_output=True, text=True, timeout=2)
        if res.returncode == 0:
            data = json.loads(res.stdout)
            dns = data.get("Self", {}).get("DNSName", "").rstrip(".")
            ips = data.get("Self", {}).get("TailscaleIPs", [])
            ip = ips[0] if ips else None
            return {
                "domain": dns or (ip if ip else "localhost"),
                "ip": ip,
                "active": True,
            }
    except Exception:
        pass
    return {"domain": "homeserver.tail3a782b.ts.net", "ip": "100.88.215.98", "active": True}


_cloudflared_urls_cache = None
_cloudflared_urls_cache_ts = 0
_cloudflared_urls_lock = threading.Lock()


def get_cloudflared_urls(cache_ttl=5.0):
    global _cloudflared_urls_cache, _cloudflared_urls_cache_ts
    now = time.time()
    with _cloudflared_urls_lock:
        if _cloudflared_urls_cache is not None and (now - _cloudflared_urls_cache_ts < cache_ttl):
            return _cloudflared_urls_cache

    urls = {
        "dashboard": "https://dash.dragonhouse.space",
        "xdcc": "https://cast.dragonhouse.space",
        "telemetry": "https://tele.dragonhouse.space",
        "9router": "https://ai.dragonhouse.space",
        "headroom": "https://head.dragonhouse.space",
        "homeassistant": "https://ha.dragonhouse.space",
        "matter": "https://mat.dragonhouse.space",
    }
    if "cf_tunnel_manager" in globals() and cf_tunnel_manager:
        all_cf = cf_tunnel_manager.get_all_urls()
        for p, u in all_cf.items():
            urls[str(p)] = u

    with _cloudflared_urls_lock:
        _cloudflared_urls_cache = urls
        _cloudflared_urls_cache_ts = now
    return urls


_service_status_cache = {}
_service_status_lock = threading.Lock()


def check_service_status(port=8000, host="127.0.0.1", timeout=0.2, max_age=4.0):
    # Das Dashboard selbst läuft immer, wenn dieser Code ausgeführt wird
    if port == 5000:
        return True
    now = time.time()
    cache_key = (host, port)
    with _service_status_lock:
        cached = _service_status_cache.get(cache_key)
        if cached and (now - cached["timestamp"] < max_age):
            return cached["online"]

    online = False
    try:
        with socket.create_connection((host, port), timeout=timeout):
            online = True
    except Exception:
        online = False

    with _service_status_lock:
        if len(_service_status_cache) > 200:
            _service_status_cache.clear()
        _service_status_cache[cache_key] = {"online": online, "timestamp": now}
    return online


# ---------------------------------------------------------------------------
# Cloudflare Named-Tunnel-Manager (dragonhouse.space)
# ---------------------------------------------------------------------------
from tunnel_manager import (
    STATIC_PORT_SUBDOMAINS,
    DIRECT_AUTH_PORTS,
    CloudflaredNamedTunnelManager,
    CloudflaredTunnelManager,
    cf_tunnel_manager,
    sync_service_registry_to_user_service,
)

cf_tunnel_manager.set_service_registry(SERVICE_REGISTRY)
sync_service_registry_to_user_service(SERVICE_REGISTRY, user_service)

from scanner_service import WebserverDiscoveryScanner, webserver_scanner

webserver_scanner.configure(
    get_lan_ip_fn=get_lan_ip,
    get_tailscale_info_fn=get_tailscale_info,
    cf_tunnel_manager=cf_tunnel_manager,
    service_registry=SERVICE_REGISTRY,
    user_service=user_service,
    static_port_subdomains=STATIC_PORT_SUBDOMAINS,
)


# ---------------------------------------------------------------------------
# Hermes Agent SQLite Aggregation
# ---------------------------------------------------------------------------
class HermesManager:
    """Sammelt und aggregiert Modellnutzung, Token & Kosten aus Hermes SQLite-Datenbanken.
    Durchsucht ~/.hermes/state.db und ~/.hermes/profiles/*/state.db.
    """

    def __init__(self, cache_ttl=300):
        self.cache_ttl = cache_ttl
        self._cached_data = None
        self._last_fetch = 0
        self._lock = threading.Lock()

    def _read_db(self):
        db_paths = glob.glob("/home/cb/.hermes/state.db") + glob.glob("/home/cb/.hermes/profiles/*/state.db")
        aggregated = {}
        total_sessions = 0
        total_input = 0
        total_output = 0
        total_cost = 0.0
        found_dbs = []

        for p in db_paths:
            if not os.path.exists(p):
                continue
            db_name = os.path.basename(os.path.dirname(p)) if "profiles" in p else "default"
            if db_name not in found_dbs:
                found_dbs.append(db_name)
            try:
                conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=2)
                c = conn.cursor()
                c.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='sessions';")
                has_tbl = c.fetchone()[0]
                if not has_tbl:
                    conn.close()
                    continue
                c.execute(
                    "SELECT model, COUNT(*), SUM(input_tokens), SUM(output_tokens), SUM(COALESCE(estimated_cost_usd, 0)) "
                    "FROM sessions WHERE model IS NOT NULL GROUP BY model;"
                )
                for row in c.fetchall():
                    m, cnt, inp, outp, cost = row
                    cnt = int(cnt or 0)
                    inp = int(inp or 0)
                    outp = int(outp or 0)
                    cost = float(cost or 0.0)

                    if m not in aggregated:
                        aggregated[m] = {
                            "model": m,
                            "sessions": 0,
                            "input_tokens": 0,
                            "output_tokens": 0,
                            "total_tokens": 0,
                            "cost_usd": 0.0,
                        }
                    aggregated[m]["sessions"] += cnt
                    aggregated[m]["input_tokens"] += inp
                    aggregated[m]["output_tokens"] += outp
                    aggregated[m]["total_tokens"] += (inp + outp)
                    aggregated[m]["cost_usd"] += cost

                    total_sessions += cnt
                    total_input += inp
                    total_output += outp
                    total_cost += cost
                conn.close()
            except Exception as e:
                print(f"[WARN] Hermes DB Fehler ({p}): {e}", file=sys.stderr)

        models_list = sorted(aggregated.values(), key=lambda x: x["total_tokens"], reverse=True)
        all_tokens = total_input + total_output
        for item in models_list:
            item["input_formatted"] = format_tokens(item["input_tokens"])
            item["output_formatted"] = format_tokens(item["output_tokens"])
            item["total_formatted"] = format_tokens(item["total_tokens"])
            item["cost_formatted"] = format_usd(item["cost_usd"])
            item["percent_tokens"] = round((item["total_tokens"] / all_tokens) * 100, 1) if all_tokens > 0 else 0.0

        return {
            "models": models_list,
            "total_sessions": total_sessions,
            "total_tokens": all_tokens,
            "total_tokens_formatted": format_tokens(all_tokens),
            "total_input_tokens": total_input,
            "total_output_tokens": total_output,
            "total_cost_usd": round(total_cost, 4),
            "total_cost_formatted": format_usd(total_cost),
            "database_count": len(found_dbs),
            "profiles": found_dbs,
        }

    def get_stats(self):
        now = time.time()
        with self._lock:
            if self._cached_data and (now - self._last_fetch < self.cache_ttl):
                return self._cached_data
            data = self._read_db()
            self._cached_data = data
            self._last_fetch = now
            return data


hermes_manager = HermesManager(cache_ttl=300)


# ---------------------------------------------------------------------------
# OpenRouter Budget & Spendings API
# ---------------------------------------------------------------------------
class OpenRouterManager:
    def __init__(self, cache_ttl=60):
        self.cache_ttl = cache_ttl
        self._cached_data = None
        self._last_fetch_ts = 0
        self._lock = threading.Lock()
        self._fetching = False

    def get_api_key(self):
        env_path = "/home/cb/.hermes/.env"
        if os.path.exists(env_path):
            try:
                with open(env_path, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if line.startswith("OPENROUTER_API_KEY="):
                            val = line.split("=", 1)[1].strip()
                            return val.strip("\"'")
            except Exception:
                pass
        return os.environ.get("OPENROUTER_API_KEY")

    def _fetch_live(self):
        key = self.get_api_key()
        if not key:
            return {
                "available": False,
                "error": "Kein OPENROUTER_API_KEY in ~/.hermes/.env",
                "label": "Nicht konfiguriert",
                "limit": None,
                "limit_formatted": "N/A",
                "usage": 0.0,
                "usage_formatted": "$0.00",
                "remaining": 0.0,
                "remaining_formatted": "N/A",
                "percent_used": 0.0,
                "color": "success",
                "daily_usage": 0.0,
                "daily_formatted": "$0.00",
                "weekly_usage": 0.0,
                "weekly_formatted": "$0.00",
                "monthly_usage": 0.0,
                "monthly_formatted": "$0.00",
                "total_credits": 0.0,
                "total_credits_formatted": "$0.00",
                "total_usage": 0.0,
                "total_usage_formatted": "$0.00",
                "credits_remaining": 0.0,
                "credits_remaining_formatted": "$0.00",
            }

        headers = {
            "Authorization": f"Bearer {key}",
            "User-Agent": "AgyDashboard/1.0",
            "Accept": "application/json",
        }
        try:
            req_key = urllib.request.Request("https://openrouter.ai/api/v1/auth/key", headers=headers)
            with urllib.request.urlopen(req_key, timeout=4) as resp:
                key_json = json.loads(resp.read().decode("utf-8"))
            kdata = key_json.get("data", {})

            req_credits = urllib.request.Request("https://openrouter.ai/api/v1/credits", headers=headers)
            with urllib.request.urlopen(req_credits, timeout=4) as resp:
                credits_json = json.loads(resp.read().decode("utf-8"))
            cdata = credits_json.get("data", {})

            limit = kdata.get("limit")
            usage = float(kdata.get("usage", 0.0) or 0.0)
            rem = kdata.get("limit_remaining")
            if rem is None and limit is not None:
                rem = max(0.0, float(limit) - usage)
            elif rem is not None:
                rem = float(rem)

            tot_credits = float(cdata.get("total_credits", 0.0) or 0.0)
            tot_usage = float(cdata.get("total_usage", 0.0) or 0.0)
            cred_rem = max(0.0, tot_credits - tot_usage)

            pct = round(min(100.0, (usage / float(limit)) * 100), 1) if (limit and float(limit) > 0) else 0.0
            color = "danger" if pct >= 85 else ("warning" if pct >= 65 else "success")

            return {
                "available": True,
                "label": kdata.get("label", "OpenRouter Key"),
                "limit": limit,
                "limit_formatted": format_usd(limit) if limit is not None else "Unbegrenzt",
                "usage": usage,
                "usage_formatted": format_usd(usage),
                "remaining": rem,
                "remaining_formatted": format_usd(rem) if rem is not None else "N/A",
                "percent_used": pct,
                "color": color,
                "daily_usage": float(kdata.get("usage_daily", 0.0) or 0.0),
                "daily_formatted": format_usd(kdata.get("usage_daily", 0.0)),
                "weekly_usage": float(kdata.get("usage_weekly", 0.0) or 0.0),
                "weekly_formatted": format_usd(kdata.get("usage_weekly", 0.0)),
                "monthly_usage": float(kdata.get("usage_monthly", 0.0) or 0.0),
                "monthly_formatted": format_usd(kdata.get("usage_monthly", 0.0)),
                "total_credits": tot_credits,
                "total_credits_formatted": format_usd(tot_credits),
                "total_usage": tot_usage,
                "total_usage_formatted": format_usd(tot_usage),
                "credits_remaining": cred_rem,
                "credits_remaining_formatted": format_usd(cred_rem),
                "last_synced": datetime.datetime.now().strftime("%H:%M:%S"),
            }
        except Exception as e:
            if self._cached_data and self._cached_data.get("available"):
                return self._cached_data
            return {
                "available": False,
                "error": str(e),
                "label": "OpenRouter Key (Offline)",
                "limit": None,
                "limit_formatted": "N/A",
                "usage": 0.0,
                "usage_formatted": "$0.00",
                "remaining": 0.0,
                "remaining_formatted": "N/A",
                "percent_used": 0.0,
                "color": "warning",
                "daily_usage": 0.0,
                "daily_formatted": "$0.00",
                "weekly_usage": 0.0,
                "weekly_formatted": "$0.00",
                "monthly_usage": 0.0,
                "monthly_formatted": "$0.00",
                "total_credits": 0.0,
                "total_credits_formatted": "$0.00",
                "total_usage": 0.0,
                "total_usage_formatted": "$0.00",
                "credits_remaining": 0.0,
                "credits_remaining_formatted": "$0.00",
            }

    def _async_fetch(self):
        try:
            data = self._fetch_live()
            with self._lock:
                if data.get("available") or not self._cached_data:
                    self._cached_data = data
                self._last_fetch_ts = time.time()
        finally:
            self._fetching = False

    def get_budget(self):
        now = time.time()
        with self._lock:
            if self._cached_data is None:
                self._cached_data = self._fetch_live()
                self._last_fetch_ts = now
                return self._cached_data
            if (now - self._last_fetch_ts > self.cache_ttl) and not self._fetching:
                self._fetching = True
                threading.Thread(target=self._async_fetch, name="OpenRouterFetcher", daemon=True).start()
            return self._cached_data


openrouter_manager = OpenRouterManager(cache_ttl=60)


# ---------------------------------------------------------------------------
# Antigravity Status & Quota
# ---------------------------------------------------------------------------
_antigravity_cache = None
_antigravity_cache_ts = 0
_antigravity_lock = threading.Lock()


def get_antigravity_status(cache_ttl=20.0):
    global _antigravity_cache, _antigravity_cache_ts
    now = time.time()
    with _antigravity_lock:
        if _antigravity_cache is not None and (now - _antigravity_cache_ts < cache_ttl):
            return _antigravity_cache

    oauth_path = "/home/cb/.gemini/antigravity-cli/antigravity-oauth-token"
    token_present = False
    auth_method = "consumer"

    if os.path.exists(oauth_path):
        try:
            with open(oauth_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                token_present = bool(data.get("token"))
                auth_method = data.get("auth_method", "consumer")
        except Exception:
            pass

    session_ids = set()
    mtimes = []
    for p in glob.glob("/home/cb/.gemini/antigravity-cli/conversations/*.db"):
        fname = os.path.basename(p)
        if not fname.endswith("-shm") and not fname.endswith("-wal"):
            session_ids.add(fname[:-3])
            try:
                mtimes.append(os.path.getmtime(p))
            except Exception:
                pass

    for p in glob.glob("/home/cb/.gemini/antigravity-cli/brain/*"):
        if os.path.isdir(p) and not os.path.basename(p).startswith("."):
            session_ids.add(os.path.basename(p))
            try:
                mtimes.append(os.path.getmtime(p))
            except Exception:
                pass

    latest_str = "Keine Aktivität"
    if mtimes:
        latest_dt = datetime.datetime.fromtimestamp(max(mtimes))
        now_dt = datetime.datetime.now()
        diff = now_dt - latest_dt
        if diff.total_seconds() < 3600:
            mins = int(diff.total_seconds() // 60)
            latest_str = f"vor {max(1, mins)} Min."
        elif diff.total_seconds() < 86400 and latest_dt.date() == now_dt.date():
            t_str = latest_dt.strftime("%H:%M")
            latest_str = f"Heute, {t_str} Uhr"
        else:
            latest_str = latest_dt.strftime("%d.%m.%Y %H:%M")

    badge = "Aktiv (Google Consumer / Free Quota)" if token_present else "Inaktiv / Nicht angemeldet"
    res = {
        "status": "active" if token_present else "inactive",
        "badge": badge,
        "auth_method": auth_method,
        "account_label": "Google Consumer / Free Quota" if auth_method == "consumer" else auth_method.capitalize(),
        "sessions_count": len(session_ids),
        "latest_activity": latest_str,
        "quota": "Unbegrenzte Chat-/Agenten-Quota (Gemini Flash & Pro)",
        "token_valid": token_present,
    }
    with _antigravity_lock:
        _antigravity_cache = res
        _antigravity_cache_ts = now
    return res


# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# 9Router SQLite Telemetrie & Verbrauchs-Statistiken
# ---------------------------------------------------------------------------
from router9_service import get_9router_stats, get_9router_api_key, get_9router_token_origin
from hermes_aux_service import get_hermes_aux_and_jev_stats
from routellm_service import get_routellm_stats

# ---------------------------------------------------------------------------
# System-Stats Sammler: Aufgesplittet in leichte Vitals + On-Demand Telemetrie
# ---------------------------------------------------------------------------
def get_vitals_stats(include_history=False):
    """Schlanke Live-System-Vitals (< 2 KB JSON) ohne schwere KI-/Scanner-Queries."""
    ram_metrics = get_ram_metrics()
    total_ram_gb = ram_metrics.get("total_gb", 0)
    hw_model = get_hardware_model()
    elbow_label = get_system_elbow_label(total_ram_gb)

    stats: dict = {
        "hostname": socket.gethostname(),
        "platform": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "system_model": hw_model,
        "system_label": elbow_label,
        "timestamp": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }

    # CPU Metriken
    if psutil:
        try:
            stats["cpu"] = {
                "percent": round(psutil.cpu_percent(interval=None), 1),
                "cores": psutil.cpu_count(logical=True),
                "cores_physical": psutil.cpu_count(logical=False),
            }
        except Exception:
            stats["cpu"] = {"percent": 0.0, "cores": os.cpu_count() or 1}
    else:
        try:
            load = os.getloadavg()[0]
            cores = os.cpu_count() or 1
            stats["cpu"] = {
                "percent": round(min(100.0, (load / cores) * 100), 1),
                "cores": cores,
            }
        except Exception:
            stats["cpu"] = {"percent": 0.0, "cores": os.cpu_count() or 1}

    # RAM & Disk
    stats["ram"] = ram_metrics
    stats["disk"] = get_disk_metrics()

    # CPU Temperatur
    temp_val, temp_str = get_temperature()
    stats["temperature"] = {
        "value": temp_val,
        "display": temp_str,
    }

    # Uptime
    if psutil:
        try:
            boot = psutil.boot_time()
            uptime_sec = time.time() - boot
            boot_dt = datetime.datetime.fromtimestamp(boot).strftime("%Y-%m-%d %H:%M:%S")
            stats["uptime"] = {
                "seconds": int(uptime_sec),
                "display": format_uptime(uptime_sec),
                "boot_time": boot_dt,
            }
        except Exception:
            stats["uptime"] = {"seconds": 0, "display": "N/A", "boot_time": "N/A"}
    else:
        stats["uptime"] = {"seconds": 0, "display": "N/A", "boot_time": "N/A"}

    # Throttling
    is_throttled, throttled_raw = get_throttled_status()
    stats["throttled"] = {
        "active": is_throttled,
        "raw": throttled_raw,
    }

    stats["lan_ip"] = get_lan_ip()
    if include_history and "history_store" in globals():
        stats["history_samples"] = history_store.get_samples(range_seconds=3600)
    stats["stardate"] = calculate_stardate()
    stats["alerts"] = alert_monitor.get_status() if "alert_monitor" in globals() else {"active": False, "reasons": []}

    # Solar Balkonsolar Vitals (Akkustand & Hausbedarf für Top-Right Badges)
    if ha_service:
        stats["solar"] = ha_service.get_solar_summary()
    else:
        stats["solar"] = {"battery_soc_str": "--%", "house_power_str": "-- W", "available": False}

    return stats


def get_services_telemetry():
    """On-Demand Telemetrie für den Services- & Scanner-Tab."""
    services_status = {}
    for svc_key, svc_info in SERVICE_REGISTRY.items():
        is_online = check_service_status(port=svc_info["port"])
        services_status[svc_key] = {
            "name": svc_info["name"],
            "title": svc_info["title"],
            "icon": svc_info["icon"],
            "port": svc_info["port"],
            "description": svc_info["description"],
            "lan_url": svc_info.get("lan_url"),
            "tailscale_url": svc_info.get("tailscale_url"),
            "cf_url": svc_info.get("cf_url"),
            "online": is_online,
        }
    disc_data = webserver_scanner.get_results()
    return {
        "cloudflared": get_cloudflared_urls(),
        "services": services_status,
        "discovered_servers": disc_data["discovered"],
        "scanner_meta": {
            "last_scan_time": disc_data["last_scan_time"],
            "next_scan_seconds": disc_data["next_scan_seconds"],
            "scan_count": disc_data["scan_count"],
            "is_scanning": disc_data["is_scanning"],
            "interval_seconds": webserver_scanner.interval,
        },
        "lan_ip": get_lan_ip(),
    }


def get_ai_telemetry():
    """On-Demand KI-Telemetrie (9Router, Hermes, RouteLLM, OpenRouter) mit internen Caches."""
    return {
        "openrouter": openrouter_manager.get_budget(),
        "antigravity": get_antigravity_status(),
        "hermes": hermes_manager.get_stats(),
        "nine_router": get_9router_stats(),
        "nine_router_origin": get_9router_token_origin(),
        "hermes_aux_jev": get_hermes_aux_and_jev_stats(),
        "routellm": get_routellm_stats(),
    }


def get_system_stats(include_history=False):
    """Komplette Legacy-Zusammenfassung für /api/stats (Abwärtskompatibilität)."""
    stats = get_vitals_stats(include_history=include_history)
    if not include_history:
        stats["history_samples"] = []
    stats.update(get_services_telemetry())
    stats.update(get_ai_telemetry())
    return stats


# ---------------------------------------------------------------------------
# In-Memory 24h Metrics History Store
# ---------------------------------------------------------------------------
RANGE_MAP = {
    "10m": 600,
    "10min": 600,
    "30m": 1800,
    "30min": 1800,
    "1h": 3600,
    "12h": 43200,
    "24h": 86400,
}


def parse_range_param(val):
    if not val:
        return "1h", 3600
    val_clean = str(val).strip().lower()
    if val_clean in RANGE_MAP:
        return val_clean, RANGE_MAP[val_clean]
    m = re.match(r"^(\d+)\s*(m|min|h|d)?$", val_clean)
    if m:
        num = int(m.group(1))
        unit = m.group(2) or "m"
        if unit in ("m", "min"):
            sec = num * 60
        elif unit == "h":
            sec = num * 3600
        elif unit == "d":
            sec = num * 86400
        else:
            sec = num
        return val_clean, max(60, min(86400, sec))
    return "1h", 3600


class MetricsHistory:
    def __init__(self, retention_seconds=86400, sample_interval=10):
        self.retention_seconds = retention_seconds
        self.sample_interval = sample_interval
        max_samples = (retention_seconds // sample_interval) + 120
        self._samples = deque(maxlen=max_samples)
        self._lock = threading.Lock()
        self._running = False
        self._thread = None

    def record_current(self):
        now_ts = int(time.time())
        cpu_val = 0.0
        if psutil:
            try:
                cpu_val = round(psutil.cpu_percent(interval=None), 1)
            except Exception:
                pass
        else:
            try:
                load = os.getloadavg()[0]
                cores = os.cpu_count() or 1
                cpu_val = round(min(100.0, (load / cores) * 100), 1)
            except Exception:
                pass

        temp_c, _ = get_temperature()
        is_throttled, throttled_raw = get_throttled_status()
        ram_pct = get_ram_metrics().get("percent", 0.0)
        disk_pct = get_disk_metrics().get("percent", 0.0)

        sample = {
            "ts": now_ts,
            "time": datetime.datetime.fromtimestamp(now_ts).strftime("%H:%M:%S"),
            "temp": temp_c,
            "cpu": cpu_val,
            "throttled": bool(is_throttled),
            "ram": ram_pct,
            "disk": disk_pct,
        }

        if "alert_monitor" in globals():
            try:
                alert_monitor.evaluate(cpu_val, ram_pct, disk_pct, temp_c)
            except Exception:
                pass

        with self._lock:
            self._samples.append(sample)
            cutoff = now_ts - self.retention_seconds
            while self._samples and self._samples[0]["ts"] < cutoff:
                self._samples.popleft()

    def get_samples(self, range_seconds=3600):
        cutoff = int(time.time()) - range_seconds
        with self._lock:
            return [s for s in self._samples if s["ts"] >= cutoff]

    def _worker(self):
        while self._running:
            try:
                self.record_current()
            except Exception as e:
                print(f"[WARN] Fehler im History-Worker: {e}", file=sys.stderr)
            time.sleep(self.sample_interval)

    def start(self):
        if not self._running:
            self._running = True
            try:
                self.record_current()
            except Exception:
                pass
            self._thread = threading.Thread(target=self._worker, name="MetricsHistoryWorker", daemon=True)
            self._thread.start()

    def stop(self):
        self._running = False


history_store = MetricsHistory(retention_seconds=86400, sample_interval=10)


# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# Schwellwert- & Red-Alert-Überwachung (AlertMonitor)
# ---------------------------------------------------------------------------
DEFAULT_ALERT_CONFIG = {
    "cpu_threshold": 90.0,
    "ram_threshold": 90.0,
    "disk_threshold": 90.0,
    "temp_threshold": 80.0,
    "duration_seconds": 60,
    "gateway_check_interval_seconds": 600,
    "gateway_url": "http://127.0.0.1:20128",
    "antigravity_ide_url": "https://antigravity.google.com/r/f9e18040-ab9a-4f0c-9d4a-2b4f5281af22-v2?p=c%2F3a633d37-def3-419b-ab1e-8498973ae694%3Fsection%3Dc15db4e2-c36e-442e-850b-0d28e944e2c6",
}


class AlertMonitor:
    def __init__(self, config_path=None):
        self.config_path = config_path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
        self.config = self._load_config()
        self.lock = threading.Lock()

        # High state timestamps
        self.cpu_high_since = None
        self.ram_high_since = None
        self.disk_high_since = None
        self.temp_high_since = None

        # Current metrics snapshot
        self.last_cpu = 0.0
        self.last_ram = 0.0
        self.last_disk = 0.0
        self.last_temp = 0.0

        # Gateway state
        self.gateway_last_check = 0
        self.gateway_last_check_str = "Noch nicht geprüft"
        self.gateway_status = "ok"
        self.gateway_error = ""

        # Overall alert state
        self.is_red_alert = False
        self.active_reasons = []

        self._running = False
        self._thread = None

    def _load_config(self):
        cfg = dict(DEFAULT_ALERT_CONFIG)
        if os.path.exists(self.config_path):
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    if isinstance(data, dict):
                        cfg.update(data)
            except Exception as e:
                print(f"[WARN] AlertMonitor: Fehler beim Laden von config.json: {e}", file=sys.stderr)
        else:
            try:
                with open(self.config_path, "w", encoding="utf-8") as f:
                    json.dump(cfg, f, indent=2)
            except Exception:
                pass
        return cfg

    def save_config(self, updates):
        with self.lock:
            for k, v in updates.items():
                if k in self.config:
                    if k in ("cpu_threshold", "ram_threshold", "disk_threshold", "temp_threshold"):
                        try:
                            self.config[k] = float(v)
                        except (ValueError, TypeError):
                            pass
                    elif k in ("duration_seconds", "gateway_check_interval_seconds"):
                        try:
                            self.config[k] = int(v)
                        except (ValueError, TypeError):
                            pass
                    elif k in ("gateway_url", "antigravity_ide_url"):
                        self.config[k] = str(v).strip()
            try:
                disk_data = {}
                if os.path.exists(self.config_path):
                    with open(self.config_path, "r", encoding="utf-8") as f:
                        disk_data = json.load(f)
                        if not isinstance(disk_data, dict):
                            disk_data = {}
                disk_data.update(self.config)
                self.config = disk_data
                with open(self.config_path, "w", encoding="utf-8") as f:
                    json.dump(self.config, f, indent=2)
            except Exception as e:
                print(f"[WARN] AlertMonitor: Fehler beim Speichern von config.json: {e}", file=sys.stderr)
        return self.get_status()

    def check_gateway(self):
        url = self.config.get("gateway_url", "http://127.0.0.1:20128").rstrip("/")
        success = False
        err_msg = ""
        now_ts = int(time.time())

        # Test both /v1/models and base url
        check_endpoints = [f"{url}/v1/models", url]
        last_err = ""
        for ep in check_endpoints:
            try:
                headers = {}
                api_key = get_9router_api_key()
                if api_key:
                    headers["Authorization"] = f"Bearer {api_key}"
                req = urllib.request.Request(ep, headers=headers)
                opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
                with opener.open(req, timeout=5) as resp:
                    code = resp.getcode()
                    if code in (200, 301, 302, 307, 308):
                        success = True
                        break
            except urllib.error.HTTPError as he:
                if he.code in (200, 301, 302, 307, 308, 401, 403):
                    success = True
                    break
                last_err = f"HTTP {he.code}"
            except Exception as e:
                last_err = str(e)

        if not success:
            err_msg = last_err or "Keine Antwort vom 9Router Gateway"

        with self.lock:
            self.gateway_last_check = now_ts
            self.gateway_last_check_str = datetime.datetime.fromtimestamp(now_ts).strftime("%Y-%m-%d %H:%M:%S")
            if success:
                self.gateway_status = "ok"
                self.gateway_error = ""
            else:
                self.gateway_status = "error"
                self.gateway_error = err_msg

        return {"status": self.gateway_status, "error": self.gateway_error, "time": self.gateway_last_check_str}

    def evaluate(self, cpu_val, ram_pct, disk_pct, temp_c):
        now_ts = int(time.time())
        with self.lock:
            self.last_cpu = cpu_val
            self.last_ram = ram_pct
            self.last_disk = disk_pct
            self.last_temp = temp_c or 0.0

            cpu_th = float(self.config.get("cpu_threshold", 90.0))
            ram_th = float(self.config.get("ram_threshold", 90.0))
            disk_th = float(self.config.get("disk_threshold", 90.0))
            temp_th = float(self.config.get("temp_threshold", 80.0))
            dur_sec = int(self.config.get("duration_seconds", 60))
            gw_int = int(self.config.get("gateway_check_interval_seconds", 600))

            # Gateway check due?
            if (now_ts - self.gateway_last_check) >= gw_int or self.gateway_last_check == 0:
                threading.Thread(target=self.check_gateway, daemon=True).start()

            # Check CPU
            if cpu_val >= cpu_th:
                if self.cpu_high_since is None:
                    self.cpu_high_since = now_ts
            else:
                self.cpu_high_since = None

            # Check RAM
            if ram_pct >= ram_th:
                if self.ram_high_since is None:
                    self.ram_high_since = now_ts
            else:
                self.ram_high_since = None

            # Check Disk
            if disk_pct >= disk_th:
                if self.disk_high_since is None:
                    self.disk_high_since = now_ts
            else:
                self.disk_high_since = None

            # Check Temp
            if (temp_c or 0.0) >= temp_th:
                if self.temp_high_since is None:
                    self.temp_high_since = now_ts
            else:
                self.temp_high_since = None

            reasons = []
            if self.cpu_high_since and (now_ts - self.cpu_high_since) >= dur_sec:
                reasons.append(f"CPU Auslastung ({cpu_val:.1f}%) > {cpu_th:.0f}% seit {now_ts - self.cpu_high_since}s")
            if self.ram_high_since and (now_ts - self.ram_high_since) >= dur_sec:
                reasons.append(f"RAM Belegung ({ram_pct:.1f}%) > {ram_th:.0f}% seit {now_ts - self.ram_high_since}s")
            if self.disk_high_since and (now_ts - self.disk_high_since) >= dur_sec:
                reasons.append(f"Festplatte ({disk_pct:.1f}%) > {disk_th:.0f}% seit {now_ts - self.disk_high_since}s")
            if self.temp_high_since and (now_ts - self.temp_high_since) >= dur_sec:
                reasons.append(f"Temperatur ({temp_c:.1f}°C) > {temp_th:.0f}°C seit {now_ts - self.temp_high_since}s")

            if self.gateway_status == "error":
                reasons.append(f"9Router Gateway nicht funktionsfähig: {self.gateway_error or 'Offline'}")

            self.is_red_alert = len(reasons) > 0
            self.active_reasons = reasons

    def get_status(self):
        now_ts = int(time.time())
        with self.lock:
            return {
                "active": self.is_red_alert,
                "reasons": list(self.active_reasons),
                "thresholds": dict(self.config),
                "gateway": {
                    "status": self.gateway_status,
                    "error": self.gateway_error,
                    "last_check": self.gateway_last_check_str,
                    "url": self.config.get("gateway_url", "http://127.0.0.1:20128"),
                },
                "current_values": {
                    "cpu": self.last_cpu,
                    "ram": self.last_ram,
                    "disk": self.last_disk,
                    "temp": self.last_temp,
                },
                "high_durations": {
                    "cpu_seconds": int(now_ts - self.cpu_high_since) if self.cpu_high_since else 0,
                    "ram_seconds": int(now_ts - self.ram_high_since) if self.ram_high_since else 0,
                    "disk_seconds": int(now_ts - self.disk_high_since) if self.disk_high_since else 0,
                    "temp_seconds": int(now_ts - self.temp_high_since) if self.temp_high_since else 0,
                },
                "stardate": calculate_stardate(),
            }

    def _worker(self):
        while self._running:
            try:
                cpu_val = 0.0
                if psutil:
                    try:
                        cpu_val = round(psutil.cpu_percent(interval=None), 1)
                    except Exception:
                        pass
                temp_c, _ = get_temperature()
                ram_pct = get_ram_metrics().get("percent", 0.0)
                disk_pct = get_disk_metrics().get("percent", 0.0)
                self.evaluate(cpu_val, ram_pct, disk_pct, temp_c)
            except Exception as e:
                print(f"[WARN] AlertMonitor worker error: {e}", file=sys.stderr)
            time.sleep(10)

    def start(self):
        if not self._running:
            self._running = True
            threading.Thread(target=self.check_gateway, daemon=True).start()
            self._thread = threading.Thread(target=self._worker, name="AlertMonitorWorker", daemon=True)
            self._thread.start()

    def stop(self):
        self._running = False


alert_monitor = AlertMonitor()

_background_workers_lock = threading.Lock()
_background_workers_started = False


def start_background_workers():
    """Startet alle Hintergrund-Threads genau einmal (verhindert Doppel-Start bei Imports)."""
    global _background_workers_started
    with _background_workers_lock:
        if _background_workers_started:
            return
        _background_workers_started = True
        if auth_proxy:
            auth_proxy.start_background()
            atexit.register(auth_proxy.stop)
        history_store.start()
        alert_monitor.start()
        webserver_scanner.start()
        # ESPN Poller wird nur geladen, falls explizit in config.json aktiviert
        try:
            cfg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
            if os.path.exists(cfg_path):
                with open(cfg_path, "r", encoding="utf-8") as _cf:
                    _cfg = json.load(_cf)
                if isinstance(_cfg, dict) and (_cfg.get("espn") or {}).get("enabled", False):
                    ec = _get_espn_client()
                    if ec:
                        ec.start_poller()
        except Exception as _espn_poller_err:
            print(f"[WARN] EspnScorePoller Check fehlgeschlagen: {_espn_poller_err}", file=sys.stderr)


# ---------------------------------------------------------------------------
# Hermes Agent Helper Functions
# ---------------------------------------------------------------------------
def get_hermes_profiles():
    """Liest alle verfügbaren Hermes Profile auf dem System aus (~/.hermes)."""
    base = os.path.expanduser("~/.hermes")
    if not os.path.isdir(base):
        return []

    try:
        ps_out = subprocess.check_output(["ps", "aux"]).decode("utf-8", errors="ignore")
    except Exception:
        ps_out = ""

    profiles = []

    # 1. Default-Profil in ~/.hermes
    cfg_file = os.path.join(base, "config.yaml")
    model = "ag/gemini-3-flash"
    provider = "custom (9Router)"
    personality = "Standard System-Agent"
    if os.path.exists(cfg_file):
        try:
            if yaml:
                with open(cfg_file, "r", encoding="utf-8") as f:
                    c = yaml.safe_load(f) or {}
                    m = c.get("model", {})
                    if isinstance(m, dict):
                        model = m.get("default", model)
                        provider = m.get("provider", provider)
                    elif isinstance(m, str):
                        model = m
                    if c.get("personality"):
                        personality = c.get("personality")
        except Exception:
            pass

    def_gw = ("hermes_cli.main gateway run" in ps_out) or os.path.exists(os.path.join(base, "gateway.sock"))
    profiles.append({
        "name": "default",
        "display_name": "Default Agent",
        "is_default": True,
        "model": model,
        "provider": provider,
        "personality": personality,
        "gateway_running": def_gw,
        "path": base,
        "description": "Zentraler Hermes System-Agent // Star Trek ODN Core"
    })

    # 2. Named Profiles in ~/.hermes/profiles/*
    p_dir = os.path.join(base, "profiles")
    if os.path.isdir(p_dir):
        for name in sorted(os.listdir(p_dir)):
            p_path = os.path.join(p_dir, name)
            if not os.path.isdir(p_path) or name.startswith("."):
                continue
            cfg_p = os.path.join(p_path, "config.yaml")
            p_model = "ag/gemini-3-flash"
            p_provider = "custom"
            p_desc = ""
            p_personality = ""
            if os.path.exists(cfg_p):
                try:
                    if yaml:
                        with open(cfg_p, "r", encoding="utf-8") as f:
                            c = yaml.safe_load(f) or {}
                            m = c.get("model", {})
                            if isinstance(m, dict):
                                p_model = m.get("default", p_model)
                                p_provider = m.get("provider", p_provider)
                            elif isinstance(m, str):
                                p_model = m
                            p_personality = c.get("personality", "")
                            p_desc = c.get("description", "") or p_personality
                except Exception:
                    pass
            soul_p = os.path.join(p_path, "SOUL.md")
            if os.path.exists(soul_p) and not p_desc:
                try:
                    with open(soul_p, "r", encoding="utf-8") as f:
                        for line in f:
                            line_s = line.strip()
                            if line_s and not line_s.startswith("#"):
                                p_desc = line_s[:100]
                                break
                except Exception:
                    pass
            gw_running = (f"--profile {name}" in ps_out)
            profiles.append({
                "name": name,
                "display_name": name.capitalize(),
                "is_default": False,
                "model": p_model,
                "provider": p_provider,
                "personality": p_personality or name,
                "gateway_running": gw_running,
                "path": p_path,
                "description": p_desc or f"Profil {name}"
            })
    return profiles


def create_hermes_profile(name, description="", clone_from="default", model=""):
    """Erstellt einen neuen Hermes Agenten über hermes profile create."""
    clean_name = re.sub(r"[^a-z0-9_-]", "", name.lower().strip())
    if not clean_name:
        return {"success": False, "error": "Ungültiger Agenten-Name. Nur Kleinbuchstaben, Ziffern und Bindestriche erlaubt."}
    if clean_name == "default":
        return {"success": False, "error": "Der Name 'default' ist für das Hauptprofil reserviert."}

    hermes_bin = "/home/cb/.local/bin/hermes"
    if not os.path.exists(hermes_bin):
        hermes_bin = "hermes"

    cmd = [hermes_bin, "profile", "create", clean_name, "--clone"]
    if clone_from and clone_from != "default":
        cmd = [hermes_bin, "profile", "create", clean_name, "--clone-from", clone_from]
    if description:
        cmd.extend(["--description", description.strip()])

    try:
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=45)
        out_combined = f"{res.stdout} {res.stderr}".lower()
        if res.returncode != 0 and "already exists" not in out_combined:
            return {"success": False, "error": f"Fehler beim Erstellen: {res.stderr or res.stdout}"}
    except Exception as e:
        return {"success": False, "error": f"Ausführungsfehler: {str(e)}"}

    # Optionales Modell in der neu angelegten config.yaml hinterlegen
    profile_cfg = os.path.expanduser(f"~/.hermes/profiles/{clean_name}/config.yaml")
    if model and os.path.exists(profile_cfg) and yaml:
        try:
            with open(profile_cfg, "r", encoding="utf-8") as f:
                c = yaml.safe_load(f) or {}
            if "model" not in c or not isinstance(c["model"], dict):
                c["model"] = {}
            c["model"]["default"] = model.strip()
            with open(profile_cfg, "w", encoding="utf-8") as f:
                yaml.safe_dump(c, f)
        except Exception:
            pass

    return {
        "success": True,
        "name": clean_name,
        "message": f"Hermes Agent '{clean_name}' erfolgreich initialisiert.",
        "profiles": get_hermes_profiles()
    }


def hermes_chat_prompt(profile, message):
    """Sendet einen Prompt an einen ausgewählten Hermes Agenten via One-Shot CLI."""
    if not message or not message.strip():
        return {"success": False, "error": "Leere Nachricht übermittelt."}

    python_bin = "/home/cb/.hermes/hermes-agent/venv/bin/python"
    if not os.path.exists(python_bin):
        python_bin = sys.executable

    cmd = [python_bin, "-m", "hermes_cli.main"]
    if profile and profile != "default":
        cmd.extend(["--profile", profile])
    cmd.extend(["-z", message.strip()])

    try:
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=90)
        output = (res.stdout or "").strip()
        if not output and res.stderr:
            output = f"[Hermes Fehler]: {res.stderr.strip()}"
        return {
            "success": res.returncode == 0,
            "reply": output or "Keine Ausgabe vom Hermes-Agenten erhalten.",
            "profile": profile or "default"
        }
    except subprocess.TimeoutExpired:
        return {"success": False, "error": "Zeitüberschreitung (90s Timeout) beim Kommunizieren mit Hermes.", "reply": ""}
    except Exception as e:
        return {"success": False, "error": f"Verbindungsfehler: {str(e)}", "reply": ""}


def fetch_chat_models():
    """Fragt verfügbare Modelle vom lokalen Proxy (Port 20128) ab mit Fallback."""
    fallback_models = ['ag/gemini-3.8-flash-high', 'qwen2.5:7b']
    api_key = get_9router_api_key()
    headers = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        req = urllib.request.Request("http://127.0.0.1:20128/v1/models", headers=headers)
        with urllib.request.urlopen(req, timeout=4) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            models = [m["id"] for m in data.get("data", []) if "id" in m]
            if models:
                return {
                    "models": models,
                    "data": models,
                    "status": "online"
                }
    except Exception as e:
        print(f"[WARN] 9Router Models Abfrage fehlgeschlagen ({e}), verwende Fallback.", file=sys.stderr)
    return {
        "models": fallback_models,
        "data": fallback_models,
        "status": "offline"
    }


def parse_sse_completion(text):
    """Parst SSE-Stream Datenzeilen und setzt den finalen Assistant-Text zusammen."""
    content_parts = []
    model_name = ""
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("data: "):
            payload = line[6:].strip()
            if payload == "[DONE]":
                break
            try:
                chunk = json.loads(payload)
                if "model" in chunk and not model_name:
                    model_name = chunk["model"]
                choices = chunk.get("choices", [])
                if choices:
                    delta = choices[0].get("delta", {})
                    if "content" in delta and delta["content"]:
                        content_parts.append(delta["content"])
            except Exception:
                pass
    full_content = "".join(content_parts)
    return {
        "choices": [{"index": 0, "message": {"role": "assistant", "content": full_content}, "finish_reason": "stop"}],
        "model": model_name
    }


def forward_chat_completion(model, messages, auth_header=None):
    """Leitet Chat Completion Requests an den lokalen Proxy weiter."""
    if not auth_header:
        key = get_9router_api_key()
        if key:
            auth_header = f"Bearer {key}"

    headers = {
        "Content-Type": "application/json"
    }
    if auth_header:
        headers["Authorization"] = auth_header

    payload = {
        "model": model,
        "messages": messages,
        "stream": False
    }

    req = urllib.request.Request(
        "http://127.0.0.1:20128/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST"
    )

    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            resp_bytes = resp.read()
            resp_text = resp_bytes.decode("utf-8", errors="replace")
            try:
                res_json = json.loads(resp_text)
            except Exception:
                res_json = parse_sse_completion(resp_text)

            choices = res_json.get("choices", [])
            assistant_msg = choices[0].get("message") if choices else None
            if not assistant_msg:
                delta = choices[0].get("delta", {}) if choices else {}
                assistant_msg = {"role": "assistant", "content": delta.get("content", "")}

            return {
                "message": assistant_msg,
                "content": assistant_msg.get("content", ""),
                "role": assistant_msg.get("role", "assistant"),
                "model": res_json.get("model", model),
                "choices": choices,
                "usage": res_json.get("usage", {}),
                "raw": res_json
            }, 200

    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(err_body)
        except Exception:
            err_json = {"error": err_body}
        return {
            "error": f"Upstream proxy HTTP error: {e.code}",
            "message": {"role": "assistant", "content": f"[LCARS FEHLER] Der KI-Proxy meldet Fehler {e.code}."},
            "details": err_json
        }, e.code

    except Exception as e:
        return {
            "error": "Upstream proxy offline or unreachable",
            "message": {"role": "assistant", "content": f"[LCARS FEHLER] Verbindung zum KI-Proxy fehlgeschlagen: {str(e)}"},
            "details": str(e)
        }, 502


# ---------------------------------------------------------------------------
# Server Initialisierung & Routes
# ---------------------------------------------------------------------------
if USE_FLASK:
    app = Flask(__name__, static_folder="static", static_url_path="/static")

    @app.template_filter('number_format')
    def number_format_filter(val):
        try:
            return f"{int(val):,}"
        except Exception:
            return str(val)

    @app.after_request
    def compress_response(response):
        # Für lokalen Kiosk/Loopback (127.0.0.1 / ::1) keine CPU-Zeit für gzip verschwenden
        if request.remote_addr in ("127.0.0.1", "::1") and not request.headers.get("CF-Connecting-IP"):
            return response
        accept_encoding = request.headers.get("Accept-Encoding", "")
        if "gzip" not in accept_encoding.lower():
            return response
        if response.status_code < 200 or response.status_code >= 300:
            return response
        content_type = response.headers.get("Content-Type", "")
        if not any(t in content_type for t in ("text/", "application/json", "application/javascript")):
            return response
        if response.direct_passthrough:
            return response
        data = response.get_data()
        if len(data) < 2048:
            return response
        compressed = gzip.compress(data, compresslevel=1)
        if len(compressed) < len(data):
            response.set_data(compressed)
            response.headers["Content-Encoding"] = "gzip"
            response.headers["Content-Length"] = len(compressed)
        return response

    @app.route("/static/<path:filename>")
    def serve_static(filename):
        resp = send_from_directory("static", filename)
        resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp

    @app.route("/chart.umd.min.js")
    def serve_chart_root():
        resp = send_from_directory("static", "chart.umd.min.js")
        resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp

    def _is_at_home():
        """Nur am Heimatstandort darf das Dashboard ohne Anmeldung offen sein.

        Erkennung ueber Heim-WLAN-SSID oder Router-MAC. Fremde Netze oder
        fehlende Erkennung bedeuten: Anmeldung erforderlich.
        """
        now = time.time()
        if _AT_HOME_CACHE["at_home"] is not None and now - _AT_HOME_CACHE["time"] < 60:
            return _AT_HOME_CACHE["at_home"]

        home_ssid = "Drachenstein"
        home_gateway_mac = "44:f7:70:06:a9:7d"
        at_home = False

        try:
            out = subprocess.run(
                ["iw", "dev", "wlp2s0", "link"],
                capture_output=True, text=True, timeout=2,
            ).stdout
            if home_ssid in out:
                at_home = True
        except Exception:
            pass

        if not at_home:
            try:
                out = subprocess.run(
                    ["ip", "neigh", "show", "192.168.31.1"],
                    capture_output=True, text=True, timeout=2,
                ).stdout
                if home_gateway_mac.lower() in out.lower():
                    at_home = True
            except Exception:
                pass

        _AT_HOME_CACHE["time"] = now
        _AT_HOME_CACHE["at_home"] = at_home
        return at_home

    def _get_current_user():
        # Lokale Maschine AM HEIMATSTANDORT: keine Autorisierung erforderlich.
        # Nur echter Loopback-Zugriff ohne Proxy-Header (externe Clients behalten die Anmeldung).
        # Wird das Geraet woanders betrieben, greift die normale Passwort-Abfrage.
        proxy_hint = (request.headers.get("CF-Connecting-IP") or request.headers.get("X-Forwarded-For") or "").strip()
        if request.remote_addr in ("127.0.0.1", "::1", "::ffff:127.0.0.1") and not proxy_hint and _is_at_home():
            return {
                "id": 0,
                "username": "local",
                "display_name": "Lokales Terminal",
                "allowed_sections": ["*"],
                "allowed_services": ["*"],
                "is_super_admin": True,
            }

        # 1. Check Session Cookie
        session_id = request.cookies.get("lcars_session")
        if session_id:
            if permissions_service and hasattr(permissions_service, "validate_session"):
                s = permissions_service.validate_session(session_id)
                if s:
                    return s
            elif user_service and user_service.validate_session(session_id):
                s = user_service.validate_session(session_id)
                if s:
                    return s

        # 2. Authorization Header (Bearer token / API key)
        auth_hdr = request.headers.get("Authorization", "")
        if auth_hdr.startswith("Bearer "):
            token = auth_hdr.split(" ", 1)[1].strip()
            if permissions_service and hasattr(permissions_service, "validate_session"):
                s = permissions_service.validate_session(token)
                if s:
                    return s
            elif user_service and user_service.validate_session(token):
                s = user_service.validate_session(token)
                if s:
                    return s
            if permissions_service and hasattr(permissions_service, "verify_api_key"):
                u = permissions_service.verify_api_key(token)
                if u:
                    return u
            elif user_service and hasattr(user_service, "verify_api_key"):
                u = user_service.verify_api_key(token)
                if u:
                    return u

        # 3. Custom Headers: X-Session-ID, X-API-Key
        x_session = request.headers.get("X-Session-ID")
        if x_session:
            if permissions_service and hasattr(permissions_service, "validate_session"):
                s = permissions_service.validate_session(x_session)
                if s:
                    return s
            elif user_service:
                s = user_service.validate_session(x_session)
                if s:
                    return s

        x_key = request.headers.get("X-API-Key")
        if x_key:
            if permissions_service and hasattr(permissions_service, "verify_api_key"):
                u = permissions_service.verify_api_key(x_key)
                if u:
                    return u
            elif user_service and hasattr(user_service, "verify_api_key"):
                u = user_service.verify_api_key(x_key)
                if u:
                    return u

        # 4. Query Parameters
        q_token = request.args.get("token")
        if q_token:
            if permissions_service and hasattr(permissions_service, "validate_session"):
                s = permissions_service.validate_session(q_token)
                if s:
                    return s
            elif user_service:
                s = user_service.validate_session(q_token)
                if s:
                    return s

        q_key = request.args.get("key") or request.args.get("api_key")
        if q_key:
            if permissions_service and hasattr(permissions_service, "verify_api_key"):
                u = permissions_service.verify_api_key(q_key)
                if u:
                    return u
            elif user_service and hasattr(user_service, "verify_api_key"):
                u = user_service.verify_api_key(q_key)
                if u:
                    return u

        return None

    def _is_dashboard_authenticated():
        return _get_current_user() is not None

    def _is_section_authorized(section):
        user = _get_current_user()
        if user:
            if permissions_service:
                if permissions_service.is_super_admin(user):
                    return True
                return permissions_service.check_permission(user, section)
            elif user_service:
                if user_service.is_super_admin(user):
                    return True
                return user_service.check_service_permission(user, section)
            return False

        return False

    @app.route("/")
    def index():
        if not _is_dashboard_authenticated():
            if LOGIN_HTML:
                return Response(LOGIN_HTML, mimetype="text/html")
            return redirect("/login")
        user = _get_current_user()
        allowed_sections = permissions_service.get_allowed_sections(user) if permissions_service else ["*"]
        user_json = json.dumps({
            "id": user.get("id") if user else None,
            "username": user.get("username", "") if user else "",
            "display_name": user.get("display_name", "") if user else "",
            "allowed_services": user.get("allowed_services", []) if user else [],
            "allowed_sections": allowed_sections,
            "is_super_admin": permissions_service.is_super_admin(user) if permissions_service else True,
        })
        stats = get_vitals_stats(include_history=True)
        # Schlanke Platzhalter für Jinja2-Template ohne schwere SQLite-/Netzwerk-Queries beim Page-Load;
        # echte Daten werden per /api/telemetry/ai bzw. /api/services/discovered beim Tab-Wechsel geladen.
        stats.setdefault("discovered_servers", [])
        stats.setdefault("scanner_meta", {
            "last_scan_time": webserver_scanner.last_scan_time,
            "next_scan_seconds": webserver_scanner.interval,
            "scan_count": webserver_scanner.scan_count,
            "is_scanning": webserver_scanner.is_scanning,
            "interval_seconds": webserver_scanner.interval,
        })
        stats.setdefault("openrouter", {
            "credits_remaining_formatted": "--",
            "limit_formatted": "--",
            "usage": 0.0,
        })
        stats.setdefault("antigravity", {
            "account_label": "On-Demand",
            "latest_activity": "--",
            "sessions_count": 0,
        })
        stats.setdefault("hermes", {
            "database_count": 0,
            "models": [],
            "total_cost_formatted": "$0.00",
            "total_sessions": 0,
            "total_tokens_formatted": "0",
        })
        stats.setdefault("hermes_aux_jev", {
            "aux_summary": {
                "estimated_savings_usd": 0.0,
                "groq_free_tokens_formatted": "0",
                "total_calls": 0,
                "total_tokens_formatted": "0",
                "tasks": [],
            },
            "jev_summary": {
                "enabled": False,
                "model": "--",
                "tokens_bypassed_formatted": "0",
                "total_routed_simple": 0,
                "estimated_savings_usd": 0.0,
            },
        })
        stats.setdefault("nine_router", {
            "status": "lazy",
            "by_instance": [],
            "connections": [],
            "recent_history": [],
            "totals": {
                "cache_hit_rate": 0.0,
                "cache_hit_rate_formatted": "0%",
                "cached_formatted": "0",
                "completion_formatted": "0",
                "cost_formatted": "$0.00",
                "prompt_formatted": "0",
                "requests": 0,
                "saved_cost_formatted": "$0.00",
                "saved_cost_pct": 0.0,
                "saved_tokens_formatted": "0",
                "tokens_formatted": "0",
                "uncached_cost_formatted": "$0.00",
            },
        })
        stats.setdefault("nine_router_origin", {})
        stats.setdefault("routellm", {})
        stats_json = json.dumps(stats)
        return render_template('index.html', stats=stats, stats_json=stats_json, current_user_json=user_json, asset_version=ASSET_VERSION)

    @app.route("/api/vitals")
    def api_vitals():
        return jsonify(get_vitals_stats(include_history=False))

    @app.route("/api/telemetry/ai")
    def api_telemetry_ai():
        return jsonify(get_ai_telemetry())

    @app.route("/api/services/discovered")
    def api_services_discovered():
        return jsonify(get_services_telemetry())

    @app.route("/api/stats")
    def api_stats():
        return jsonify(get_system_stats(include_history=False))

    @app.route("/api/disks")
    def api_disks():
        return jsonify({"disks": get_disk_devices()})

    # ---- LCARS FILE EXPLORER -------------------------------------------------
    FILE_ROOTS = [
        {"path": "/run/media/cb/INTENSO", "label": "INTENSO (Media/Backup)"},
        {"path": "/run/media/cb/Ohne Titel", "label": "OHNE TITEL (Time Machine)"},
        {"path": "/mnt/sda1", "label": "SANDISK 240 GB"},
        {"path": "/mnt/mybook", "label": "MY BOOK 2 TB"},
        {"path": "/run/media/cb/Warehouse 4", "label": "WAREHOUSE 4"},
        {"path": "/home/cb", "label": "SYSTEM /home/cb"},
    ]

    def _file_root_path(raw):
        """Nur Pfade innerhalb der erlaubten Laufwerke zulassen (Symlink-sicher)."""
        if not raw or not isinstance(raw, str):
            return None
        rp = os.path.realpath(raw)
        for root in FILE_ROOTS:
            rr = os.path.realpath(root["path"])
            if rp == rr or rp.startswith(rr + os.sep):
                return rp
        return None

    _ROOT_WRITE_CACHE = {}

    def _root_for_path(raw):
        rp = _file_root_path(raw)
        if not rp:
            return None
        for root in FILE_ROOTS:
            rr = os.path.realpath(root["path"])
            if rp == rr or rp.startswith(rr + os.sep):
                return root
        return None

    def _root_writable(path, force=False):
        """Echten Schreibtest machen – os.access lügt bei ro-mounted Laufwerken."""
        now = time.time()
        cached = _ROOT_WRITE_CACHE.get(path)
        if not force and cached and now - cached[0] < 60:
            return cached[1]
        writable = False
        if os.path.isdir(path):
            try:
                fd, tmp = tempfile.mkstemp(prefix=".lcars_wtest_", dir=path)
                os.close(fd)
                os.unlink(tmp)
                writable = True
            except Exception:
                writable = False
        if len(_ROOT_WRITE_CACHE) > 64:
            _ROOT_WRITE_CACHE.clear()
        _ROOT_WRITE_CACHE[path] = (now, writable)
        return writable

    def _trash_command(path):
        if shutil.which("gio"):
            return ["gio", "trash", path]
        if shutil.which("trash-put"):
            return ["trash-put", path]
        return None

    @app.route("/files")
    def files_page():
        if not _is_dashboard_authenticated():
            if LOGIN_HTML:
                return Response(LOGIN_HTML, mimetype="text/html")
            return redirect("/login")
        user = _get_current_user()
        allowed = permissions_service.get_allowed_sections(user) if permissions_service else ["*"]
        if "*" not in allowed and "files" not in allowed:
            return Response("Zugriff verweigert", status=403, mimetype="text/plain")
        return render_template("file_explorer.html")

    @app.route("/api/files/roots")
    def api_file_roots():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        force = request.args.get("refresh") == "1"
        out = []
        for r in FILE_ROOTS:
            p = r["path"]
            avail = None
            try:
                st = os.statvfs(p)
                avail = st.f_bavail * st.f_frsize
            except OSError:
                pass
            exists = os.path.isdir(p)
            out.append({"path": p, "label": r["label"], "available": avail,
                        "exists": exists,
                        "writable": _root_writable(p, force) if exists else False})
        return jsonify({"roots": out})

    @app.route("/api/files/list")
    def api_files_list():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        raw = request.args.get("path") or FILE_ROOTS[0]["path"]
        rp = _file_root_path(raw)
        if not rp:
            return jsonify({"error": "Pfad außerhalb der erlaubten Laufwerke"}), 403
        if not os.path.isdir(rp):
            return jsonify({"error": "Kein Verzeichnis", "path": rp}), 400
        try:
            offset = max(0, int(request.args.get("offset", "0")))
            limit = min(2000, max(1, int(request.args.get("limit", "500"))))
        except ValueError:
            offset, limit = 0, 500
        entries = []
        try:
            with os.scandir(rp) as it:
                for e in it:
                    try:
                        st = e.stat(follow_symlinks=False)
                        entries.append({
                            "name": e.name,
                            "path": e.path,
                            "is_dir": e.is_dir(follow_symlinks=False),
                            "size": st.st_size,
                            "mtime": st.st_mtime,
                        })
                    except OSError:
                        continue
        except OSError as exc:
            return jsonify({"error": str(exc), "path": rp}), 400
        entries.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))
        total = len(entries)
        parent = os.path.dirname(rp)
        if not _file_root_path(parent):
            parent = None
        return jsonify({"path": rp, "parent": parent, "entries": entries[offset:offset + limit],
                        "total": total, "offset": offset, "limit": limit})

    @app.route("/api/files/trash", methods=["POST"])
    def api_files_trash():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        data = request.get_json(silent=True) or {}
        code = str(data.get("code") or request.headers.get("X-Command-Code") or "")
        if code != "0901":
            return jsonify({"error": "Freigabecode fehlt oder falsch"}), 403
        paths = data.get("paths") or []
        if not isinstance(paths, list) or not paths:
            return jsonify({"error": "Keine Pfade übergeben"}), 400
        cmd_prefix = _trash_command(None)
        if cmd_prefix is None:
            return jsonify({"error": "Kein Papierkorb-Werkzeug (gio/trash-put) gefunden"}), 500
        results = []
        for raw in paths:
            rp = _file_root_path(raw)
            if not rp:
                results.append({"path": str(raw), "ok": False, "error": "Pfad außerhalb der erlaubten Laufwerke"})
                continue
            if not os.path.lexists(rp):
                results.append({"path": rp, "ok": False, "error": "Pfad existiert nicht mehr"})
                continue
            root = _root_for_path(rp)
            if root and not _root_writable(root["path"], force=True):
                results.append({"path": rp, "ok": False,
                                "error": f"Laufwerk {root['label']} ist nur lesend eingehängt – Löschen nicht möglich"})
                continue
            cmd = _trash_command(rp)
            try:
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
                results.append({"path": rp, "ok": proc.returncode == 0,
                                "error": proc.stderr.strip()[:400]})
            except Exception as exc:
                results.append({"path": rp, "ok": False, "error": str(exc)[:400]})
        return jsonify({"results": results})

    # ---- PRIVATE MEDIA BROWSER (FLAGGEN, NICHT LÖSCHEN) ----------------------
    MEDIA_CACHE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data_cache", "media_thumbs")
    MEDIA_FLAGS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data_cache", "media_flags.json")
    MEDIA_INDEX_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data_cache", "media_index.json")
    os.makedirs(MEDIA_CACHE_DIR, exist_ok=True)

    MEDIA_PHOTO_RE = re.compile(
        r"Users/[^/]+/(Pictures|Photos)/|/DCIM/|/iPhoto-Mediathek|/Fotos-Mediathek|/Google Photos Backup",
        re.I,
    )
    MEDIA_VIDEO_EXTS = (".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".3gp")
    _FFMPEG_THUMB_SEMAPHORE = threading.Semaphore(2)
    _MEDIA_THUMB_MAX_FILES = 1500
    _MEDIA_THUMB_MAX_BYTES = 50 * 1024 * 1024  # 50 MB
    _media_thumb_last_prune = 0.0
    _media_thumb_prune_lock = threading.Lock()
    _media_index_lock = threading.Lock()
    _media_index_cache = None
    _media_index_mtime = -1.0

    def _media_prune_thumbs_if_needed():
        """Begrenzt data_cache/media_thumbs/ per LRU (mtime) auf max. 50 MB / 1.500 Dateien."""
        global _media_thumb_last_prune
        now = time.time()
        if now - _media_thumb_last_prune < 300:
            return
        if not _media_thumb_prune_lock.acquire(blocking=False):
            return
        try:
            if now - _media_thumb_last_prune < 300:
                return
            _media_thumb_last_prune = now
            entries = []
            total_size = 0
            with os.scandir(MEDIA_CACHE_DIR) as it:
                for entry in it:
                    if not entry.name.endswith(".jpg"):
                        continue
                    try:
                        st = entry.stat()
                        total_size += st.st_size
                        entries.append((st.st_mtime, st.st_size, entry.path))
                    except OSError:
                        pass
            if len(entries) <= _MEDIA_THUMB_MAX_FILES and total_size <= _MEDIA_THUMB_MAX_BYTES:
                return
            entries.sort(key=lambda x: x[0])  # älteste zuerst
            count = len(entries)
            for _mt, sz, fpath in entries:
                if count <= int(_MEDIA_THUMB_MAX_FILES * 0.85) and total_size <= int(_MEDIA_THUMB_MAX_BYTES * 0.85):
                    break
                try:
                    os.remove(fpath)
                    count -= 1
                    total_size -= sz
                except OSError:
                    pass
        except Exception:
            pass
        finally:
            _media_thumb_prune_lock.release()

    def _media_load_index():
        """mtime-gecachter Loader für media_index.json (vermeidet 7,8 MB JSON-Parse pro Request)."""
        global _media_index_cache, _media_index_mtime
        try:
            st = os.stat(MEDIA_INDEX_FILE)
            mtime = st.st_mtime
        except OSError:
            return {"generated": 0, "photos": [], "videos": []}
        with _media_index_lock:
            if _media_index_cache is not None and _media_index_mtime == mtime:
                return _media_index_cache
            try:
                with open(MEDIA_INDEX_FILE, "r", encoding="utf-8") as fh:
                    data = json.load(fh)
                _media_index_cache = data
                _media_index_mtime = mtime
                return data
            except Exception:
                return _media_index_cache or {"generated": 0, "photos": [], "videos": []}

    def _media_load_flags():
        try:
            with open(MEDIA_FLAGS_FILE, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _media_save_flags(flags):
        tmp = MEDIA_FLAGS_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(flags, fh, ensure_ascii=False, indent=2)
        os.replace(tmp, MEDIA_FLAGS_FILE)

    @app.route("/media-browser")
    def media_browser_page():
        if not _is_dashboard_authenticated():
            if LOGIN_HTML:
                return Response(LOGIN_HTML, mimetype="text/html")
            return redirect("/login")
        user = _get_current_user()
        allowed = permissions_service.get_allowed_sections(user) if permissions_service else ["*"]
        if "*" not in allowed and "media" not in allowed:
            return Response("Zugriff verweigert", status=403, mimetype="text/plain")
        return render_template("media_browser.html")

    @app.route("/api/media/list")
    def api_media_list():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        kind = request.args.get("kind", "photos")
        if kind not in ("photos", "videos"):
            kind = "photos"
        try:
            offset = max(0, int(request.args.get("offset", "0")))
            limit = min(240, max(1, int(request.args.get("limit", "60"))))
        except ValueError:
            offset, limit = 0, 60
        search = request.args.get("search", "").strip().lower()
        idx = _media_load_index()
        items = idx.get(kind) or []
        if search:
            items = [x for x in items if search in x.get("path", "").lower()]
        flags = _media_load_flags()
        page = []
        for x in items[offset:offset + limit]:
            y = dict(x)
            y["flagged"] = x.get("path") in flags
            page.append(y)
        return jsonify({
            "kind": kind, "items": page, "total": len(items),
            "offset": offset, "limit": limit,
            "generated": idx.get("generated", 0),
            "flagged_total": len(flags),
        })

    @app.route("/api/media/thumb")
    def api_media_thumb():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        rp = _file_root_path(request.args.get("path"))
        if not rp or not os.path.isfile(rp):
            return Response("Nicht gefunden", status=404, mimetype="text/plain")
        try:
            width = int(request.args.get("w", "320"))
        except ValueError:
            width = 320
        width = max(64, min(1600, width))
        try:
            st = os.stat(rp)
            key = hashlib.md5(f"{rp}|{st.st_size}|{int(st.st_mtime)}|{width}".encode()).hexdigest()
        except OSError:
            return Response("Nicht lesbar", status=404, mimetype="text/plain")
        out = os.path.join(MEDIA_CACHE_DIR, key + ".jpg")
        if not os.path.isfile(out):
            acquired = _FFMPEG_THUMB_SEMAPHORE.acquire(timeout=60)
            if not acquired:
                return Response("Thumbnail-Generator ausgelastet", status=503, mimetype="text/plain")
            try:
                if not os.path.isfile(out):
                    is_video = rp.lower().endswith(MEDIA_VIDEO_EXTS)
                    cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-threads", "1"]
                    if is_video:
                        cmd += ["-ss", "1"]
                    cmd += ["-i", rp, "-vf", f"scale={width}:-2", "-frames:v", "1",
                            "-q:v", "5", "-y", out]
                    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
                    if proc.returncode != 0 or not os.path.isfile(out):
                        return Response("Kein Vorschaubild möglich: " + proc.stderr.strip()[:200],
                                        status=404, mimetype="text/plain")
                    _media_prune_thumbs_if_needed()
            except Exception as exc:
                return Response(str(exc), status=404, mimetype="text/plain")
            finally:
                _FFMPEG_THUMB_SEMAPHORE.release()
        return send_from_directory(MEDIA_CACHE_DIR, os.path.basename(out))

    @app.route("/api/media/play")
    def api_media_play():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        rp = _file_root_path(request.args.get("path"))
        if not rp or not os.path.isfile(rp):
            return Response("Nicht gefunden", status=404, mimetype="text/plain")
        mime = mimetypes.guess_type(rp)[0] or "application/octet-stream"
        return send_file(rp, mimetype=mime, conditional=True)

    @app.route("/api/media/flags")
    def api_media_flags():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        flags = _media_load_flags()
        idx = _media_load_index()
        meta = {x.get("path"): x for x in (idx.get("photos", []) + idx.get("videos", []))}
        out = []
        for path, info in flags.items():
            m = meta.get(path, {})
            out.append({
                "path": path,
                "kind": "video" if path.lower().endswith(MEDIA_VIDEO_EXTS) else "photo",
                "size": m.get("size"),
                "flagged_at": info.get("flagged_at", ""),
                "note": info.get("note", ""),
                "exists": os.path.lexists(path),
            })
        out.sort(key=lambda x: x["flagged_at"], reverse=True)
        return jsonify({"flags": out, "count": len(out)})

    @app.route("/api/media/flag", methods=["POST"])
    def api_media_flag():
        if not _is_dashboard_authenticated():
            return jsonify({"error": "unauthorized"}), 401
        data = request.get_json(silent=True) or {}
        rp = _file_root_path(data.get("path"))
        if not rp:
            return jsonify({"error": "Pfad außerhalb der erlaubten Laufwerke"}), 403
        if not os.path.lexists(rp):
            return jsonify({"error": "Datei existiert nicht mehr"}), 400
        flagged = bool(data.get("flagged", True))
        flags = _media_load_flags()
        if flagged:
            flags[rp] = {
                "flagged_at": datetime.datetime.now().isoformat(timespec="seconds"),
                "note": str(data.get("note") or "")[:200],
            }
        else:
            flags.pop(rp, None)
        _media_save_flags(flags)
        return jsonify({"ok": True, "path": rp, "flagged": flagged, "total": len(flags)})

    @app.route("/api/alerts")
    def api_alerts():
        return jsonify(alert_monitor.get_status())

    @app.route("/api/config/thresholds", methods=["GET", "POST"])
    def api_config_thresholds():
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            res = alert_monitor.save_config(data)
            return jsonify({"success": True, "status": res})
        return jsonify(alert_monitor.get_status())

    @app.route("/api/gateway/test", methods=["POST"])
    def api_gateway_test():
        res = alert_monitor.check_gateway()
        return jsonify(res)

    @app.route("/api/9router/stats")
    def api_9router_stats():
        return jsonify(get_9router_stats())

    @app.route("/api/9router/token-origin")
    def api_9router_token_origin():
        # Enthaelt bewusst keine Keys: die Freischaltung fuer die Sektion
        # "ai-info" gilt fuer die Telemetrie, die Herkunfts-Auswertung ist
        # dieselbe Quelle (nur read-only) und daher gleich geschuetzt.
        if not _is_section_authorized("ai-info"):
            return jsonify({"error": "Keine Berechtigung fuer KI-INFO"}), 403
        return jsonify(get_9router_token_origin())

    @app.route("/api/hermes/aux-jev-stats")
    def api_hermes_aux_jev_stats():
        if not _is_section_authorized("ai-info"):
            return jsonify({"error": "Keine Berechtigung fuer KI-INFO"}), 403
        return jsonify(get_hermes_aux_and_jev_stats())

    @app.route("/api/routellm/stats")
    def api_routellm_stats():
        # Gleiche Quelle (nur read-only journald), gleiche Sektion.
        if not _is_section_authorized("ai-info"):
            return jsonify({"error": "Keine Berechtigung fuer KI-INFO"}), 403
        window = request.args.get("window", "24h")
        # Whitelist: das Fenster geht ungefiltert in ein journalctl-Argument.
        if window not in ("1h", "6h", "12h", "24h", "7d", "30d"):
            window = "24h"
        return jsonify(get_routellm_stats(window=window))

    @app.route("/api/history")
    def api_history():
        range_param = request.args.get("range", "1h")
        range_label, seconds = parse_range_param(range_param)
        samples = history_store.get_samples(range_seconds=seconds)
        return jsonify({
            "range": range_param,
            "seconds": seconds,
            "count": len(samples),
            "samples": samples,
        })

    @app.route("/api/discovered-servers")
    def api_discovered_servers():
        return jsonify(webserver_scanner.get_results())

    @app.route("/api/scan-webservers", methods=["GET", "POST"])
    def api_scan_webservers():
        discovered = webserver_scanner.scan()
        return jsonify({
            "status": "success",
            "count": len(discovered),
            "discovered": discovered,
            "scan_time": webserver_scanner.last_scan_time,
        })

    @app.route("/api/services/stop", methods=["POST"])
    def api_stop_service():
        if not _is_section_authorized("services"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Services nicht berechtigt"}), 403
        data = request.get_json(silent=True) or {}
        pid = data.get("pid")
        port = data.get("port")
        if not pid and not port:
            return jsonify({"success": False, "error": "PID oder Port erforderlich"}), 400

        my_pid = os.getpid()
        if (pid and int(pid) == my_pid) or (port and int(port) == 5000):
            return jsonify({"success": False, "error": "Das Dashboard selbst kann nicht beendet werden"}), 403

        stopped_processes = []
        if pid:
            try:
                pid = int(pid)
                if pid <= 1:
                    return jsonify({"success": False, "error": "Systemprozesse können nicht beendet werden"}), 403
                if psutil and psutil.pid_exists(pid):
                    p = psutil.Process(pid)
                    try:
                        p_user = p.username()
                        import getpass
                        if p_user != getpass.getuser() and os.geteuid() != 0:
                            return jsonify({"success": False, "error": f"Keine Berechtigung für Prozess von {p_user}"}), 403
                    except Exception:
                        pass
                    p.terminate()
                    try:
                        p.wait(timeout=2)
                    except psutil.TimeoutExpired:
                        p.kill()
                    stopped_processes.append(pid)
            except psutil.NoSuchProcess:
                pass
            except Exception as e:
                return jsonify({"success": False, "error": f"Fehler beim Beenden von PID {pid}: {e}"}), 500

        if port:
            try:
                port = int(port)
                cf_tunnel_manager.stop_tunnel(port)
            except Exception:
                pass

        threading.Thread(target=webserver_scanner.scan, daemon=True).start()
        return jsonify({"success": True, "stopped_pid": pid, "port": port})

    @app.route("/api/services/assign-domain", methods=["POST"])
    def api_assign_service_domain():
        if not _is_section_authorized("services"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Services nicht berechtigt"}), 403
        data = request.get_json(silent=True) or {}
        port = data.get("port")
        subdomain = data.get("subdomain")
        domain = data.get("domain", "dragonhouse.space")

        if not port:
            return jsonify({"success": False, "error": "Port ist erforderlich"}), 400
        try:
            port = int(port)
            if port < 1 or port > 65535:
                return jsonify({"success": False, "error": "Ungültiger Port"}), 400
        except (ValueError, TypeError):
            return jsonify({"success": False, "error": "Ungültiger Port"}), 400

        if not subdomain or not isinstance(subdomain, str):
            return jsonify({"success": False, "error": "Subdomain ist erforderlich"}), 400

        clean_sub = re.sub(r"[^a-z0-9-]", "", subdomain.lower().strip()).strip("-")
        if not clean_sub:
            return jsonify({"success": False, "error": "Ungültige Subdomain (nur a-z, 0-9 und -)"}), 400

        domain = str(domain).lower().strip()
        allowed_domains = {"dragonhouse.space", "pimmel.site", "dragonhouse.site"}
        if domain not in allowed_domains:
            return jsonify({"success": False, "error": "Ungültige Domain. Erlaubt: dragonhouse.space, pimmel.site"}), 400

        title = f"Service-{port}"
        for s in webserver_scanner.discovered_servers:
            if s.get("port") == port:
                title = s.get("title") or title
                break

        assigned_url = None
        if "cf_tunnel_manager" in globals() and cf_tunnel_manager:
            try:
                assigned_url = cf_tunnel_manager.assign_domain(
                    port=port,
                    subdomain=clean_sub,
                    domain=domain,
                    title=title,
                )
            except Exception as e:
                return jsonify({"success": False, "error": f"Cloudflare-Tunnel Fehler: {e}"}), 500

        if not assigned_url:
            assigned_url = f"https://{clean_sub}.{domain}"
            if "cf_tunnel_manager" in globals() and cf_tunnel_manager:
                cf_tunnel_manager._url_cache[port] = assigned_url

        # Discovered servers & Service Registry aktualisieren
        with webserver_scanner._lock:
            for srv in webserver_scanner.discovered_servers:
                if srv.get("port") == port:
                    srv["cloudflared_url"] = assigned_url

        for reg_k, reg_v in SERVICE_REGISTRY.items():
            if reg_v.get("port") == port:
                reg_v["cf_url"] = assigned_url
                break

        return jsonify({
            "success": True,
            "url": assigned_url,
            "port": port,
            "subdomain": clean_sub,
            "domain": domain,
        })

    @app.route("/api/chat/models")
    def api_chat_models():
        return jsonify(fetch_chat_models())

    @app.route("/api/chat", methods=["POST"])
    def api_chat():
        data = request.get_json(silent=True) or {}
        model = data.get("model") or "ag/gemini-3.8-flash-high"
        messages = data.get("messages")
        if not messages:
            prompt = data.get("message") or data.get("prompt") or ""
            if not prompt:
                return jsonify({"error": "messages oder message Parameter erforderlich"}), 400
            messages = [{"role": "user", "content": prompt}]
        auth_header = request.headers.get("Authorization")
        res_data, status_code = forward_chat_completion(model, messages, auth_header)
        return jsonify(res_data), status_code

    @app.route("/api/hermes/profiles", methods=["GET", "POST"])
    def api_hermes_profiles_route():
        if not _is_section_authorized("hermes"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Hermes nicht berechtigt"}), 403
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            name = data.get("name", "")
            desc = data.get("description", "")
            clone_from = data.get("clone_from", "default")
            model = data.get("model", "")
            res = create_hermes_profile(name, desc, clone_from, model)
            return jsonify(res), (200 if res.get("success") else 400)
        return jsonify({"profiles": get_hermes_profiles()})

    @app.route("/api/hermes/chat", methods=["POST"])
    def api_hermes_chat_route():
        if not _is_section_authorized("hermes"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Hermes nicht berechtigt"}), 403
        data = request.get_json(silent=True) or {}
        profile = data.get("profile", "default")
        message = data.get("message", "")
        res = hermes_chat_prompt(profile, message)
        return jsonify(res), (200 if res.get("success") else 500)

    @app.route("/api/config/ide-url", methods=["GET", "POST"])
    def api_ide_url_route():
        if not _is_section_authorized("ide"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion IDE nicht berechtigt"}), 403
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            url = data.get("url", "").strip()
            if url:
                alert_monitor.save_config({"antigravity_ide_url": url})
                return jsonify({"success": True, "url": url})
            return jsonify({"error": "URL erforderlich"}), 400
        return jsonify({"url": alert_monitor.config.get("antigravity_ide_url", "")})

    @app.route("/api/fantasy")
    def api_fantasy():
        if not _is_section_authorized("fantasy"):
            return jsonify({"error": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        ec = _get_espn_client()
        if ec:
            return jsonify(ec.fetch(force=False))
        return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503

    @app.route("/api/fantasy/refresh", methods=["GET", "POST"])
    def api_fantasy_refresh():
        if not _is_section_authorized("fantasy"):
            return jsonify({"error": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        ec = _get_espn_client()
        if ec:
            return jsonify(ec.fetch(force=True))
        return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503

    @app.route("/api/fantasy/test-flash", methods=["GET", "POST"])
    def api_fantasy_test_flash():
        if not _is_section_authorized("fantasy"):
            return jsonify({"error": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        data = request.get_json(silent=True) if request.method == "POST" else {}
        if not data:
            data = {}
        entity_id = request.args.get("entity_id") or data.get("entity_id") or "light.esstisch"
        duration_raw = request.args.get("duration") or data.get("duration") or 1.2
        try:
            duration = float(duration_raw)
        except (ValueError, TypeError):
            duration = 1.2

        ec = _get_espn_client()
        if ec:
            res = ec.trigger_flash(entity_id=entity_id, duration=duration)
            return jsonify({
                "success": bool(res),
                "message": f"Flash-Signal für {entity_id} ({duration}s) ausgelöst",
                "entity_id": entity_id,
                "duration": duration
            })
        elif ha_service:
            ha_service.flash_light(entity_id=entity_id, duration=duration, async_run=True)
            return jsonify({
                "success": True,
                "message": f"Flash-Signal für {entity_id} ({duration}s) ausgelöst",
                "entity_id": entity_id,
                "duration": duration
            })
        return jsonify({"success": False, "error": "Weder espn_client noch ha_service verfügbar"}), 503

    # Kern-Module (direkt registriert)
    from device_routes import register_device_and_cycle_routes
    register_device_and_cycle_routes(app, _is_section_authorized)

    from heating_routes import register_heating_routes
    register_heating_routes(app, ha_service, _is_section_authorized)

    from house_routes import register_house_routes
    register_house_routes(app, ha_service, _is_section_authorized)

    from mobile_routes import register_mobile_routes
    register_mobile_routes(
        app,
        ha_service,
        _is_section_authorized,
        _is_dashboard_authenticated,
        _get_current_user,
        ASSET_VERSION,
    )

    from auth_routes import (
        _get_lcars_cookie_domain,
        _is_lcars_user_management_authorized,
        register_auth_routes,
    )
    register_auth_routes(app, _is_section_authorized, _get_current_user)

    @app.route("/devteam/report", methods=["GET"])
    def devteam_report_form():
        if not _is_dashboard_authenticated():
            return redirect("/login")
        return render_template("devteam-report.html")

    # Lazy-Blueprints / On-Demand Sub-Apps (Import & Routen-Aufbau erst bei erstem Request)
    _lazy_subapps = {}
    _lazy_subapps_lock = threading.Lock()

    def _dispatch_lazy(name, registrar_factory):
        sub = _lazy_subapps.get(name)
        if sub is None:
            with _lazy_subapps_lock:
                sub = _lazy_subapps.get(name)
                if sub is None:
                    sub = Flask(f"agydashboard_lazy_{name}")
                    registrar_factory(sub)
                    _lazy_subapps[name] = sub
        return Response.from_app(sub, request.environ)

    def _reg_espn(sub):
        from espn_routes import register_espn_routes
        register_espn_routes(sub, _is_section_authorized)

    def _reg_fitness(sub):
        from fitness_routes import register_fitness_routes
        register_fitness_routes(sub, _is_section_authorized)

    def _reg_devteam(sub):
        from devteam_routes import register_devteam_routes
        register_devteam_routes(sub, _is_section_authorized)

    def _reg_knowledge(sub):
        from knowledge_routes import register_knowledge_routes
        register_knowledge_routes(sub, _is_section_authorized, _get_current_user)

    _LAZY_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH"]

    @app.route("/api/espn/<path:subpath>", methods=_LAZY_METHODS)
    def lazy_espn_dispatch(subpath):
        return _dispatch_lazy("espn", _reg_espn)

    @app.route("/api/fitness/<path:subpath>", methods=_LAZY_METHODS)
    def lazy_fitness_dispatch(subpath):
        return _dispatch_lazy("fitness", _reg_fitness)

    @app.route("/api/devteam/<path:subpath>", methods=_LAZY_METHODS)
    def lazy_devteam_dispatch(subpath):
        return _dispatch_lazy("devteam", _reg_devteam)

    @app.route("/api/knowledge", methods=_LAZY_METHODS)
    @app.route("/api/knowledge/<path:subpath>", methods=_LAZY_METHODS)
    @app.route("/api/research", methods=_LAZY_METHODS)
    @app.route("/api/research/<path:subpath>", methods=_LAZY_METHODS)
    def lazy_knowledge_dispatch(subpath=None):
        return _dispatch_lazy("knowledge", _reg_knowledge)

    def run_server():
        start_background_workers()
        host = "0.0.0.0"
        port = 5000
        try:
            from waitress import serve as waitress_serve
            print(f"[START] Starte System Dashboard via Waitress (threads=6) auf http://{host}:{port} ...", flush=True)
            waitress_serve(app, host=host, port=port, threads=6, channel_timeout=60)
            return
        except ImportError:
            pass

        # Fallback ohne externe Pakete: Werkzeug WSGI Server mit hartem 6-Thread-Pool-Limit
        from concurrent.futures import ThreadPoolExecutor
        from werkzeug.serving import BaseWSGIServer

        class BoundedWSGIServer(BaseWSGIServer):
            def __init__(self, *args, max_workers=6, **kwargs):
                self._pool = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="WSGIWorker")
                super().__init__(*args, **kwargs)

            def process_request(self, request_sock, client_address):
                self._pool.submit(self.process_request_thread, request_sock, client_address)

            def process_request_thread(self, request_sock, client_address):
                try:
                    self.finish_request(request_sock, client_address)
                except Exception:
                    self.handle_error(request_sock, client_address)
                finally:
                    self.shutdown_request(request_sock)

            def server_close(self):
                super().server_close()
                self._pool.shutdown(wait=False)

        print(f"[START] Starte System Dashboard via BoundedWSGIServer (max_workers=6) auf http://{host}:{port} ...", flush=True)
        srv = BoundedWSGIServer(host, port, app, max_workers=6)
        srv.serve_forever()


if __name__ == "__main__":
    run_server()
