import datetime
import re
import sys
import threading
import time
import urllib.error
import urllib.request

try:
    import psutil
except ImportError:
    psutil = None


class WebserverDiscoveryScanner:
    """Hintergrund-Dienst zur periodischen Erkennung aller laufenden Webserver.
    Sucht alle 5 Minuten (300 Sekunden) nach allen lauschenden Prozessen und ermittelt
    für jeden Dienst:
    - Port, PID, Prozessname, Befehlszeile
    - Lokale LAN-Adresse (z.B. http://192.168.31.210:PORT) - NIEMALS 127.0.0.1
    - Tailscale-Adresse (z.B. http://homeserver.tail3a782b.ts.net:PORT)
    - Cloudflared-Quick-Tunnel-Adresse (automatisch angelegt falls fehlend)
    """

    def __init__(
        self,
        interval_seconds=1800,
        get_lan_ip_fn=None,
        get_tailscale_info_fn=None,
        cf_tunnel_manager=None,
        service_registry=None,
        user_service=None,
        static_port_subdomains=None,
    ):
        self.interval = interval_seconds
        self._get_lan_ip_fn = get_lan_ip_fn
        self._get_tailscale_info_fn = get_tailscale_info_fn
        self._cf_tunnel_manager = cf_tunnel_manager
        self._service_registry = service_registry
        self._user_service = user_service
        self._static_port_subdomains = static_port_subdomains
        self._running = False
        self._thread = None
        self._lock = threading.Lock()
        self.last_scan_ts = 0
        self.last_scan_time = "Initialisierung..."
        self.next_scan_ts = 0
        self.scan_count = 0
        self.is_scanning = False
        self.discovered_servers = []

    def configure(
        self,
        get_lan_ip_fn=None,
        get_tailscale_info_fn=None,
        cf_tunnel_manager=None,
        service_registry=None,
        user_service=None,
        static_port_subdomains=None,
        interval_seconds=None,
    ):
        """Injiziert Abhängigkeiten ohne zirkulären `import app`."""
        if get_lan_ip_fn is not None:
            self._get_lan_ip_fn = get_lan_ip_fn
        if get_tailscale_info_fn is not None:
            self._get_tailscale_info_fn = get_tailscale_info_fn
        if cf_tunnel_manager is not None:
            self._cf_tunnel_manager = cf_tunnel_manager
        if service_registry is not None:
            self._service_registry = service_registry
        if user_service is not None:
            self._user_service = user_service
        if static_port_subdomains is not None:
            self._static_port_subdomains = static_port_subdomains
        if interval_seconds is not None:
            self.interval = interval_seconds

    def _get_lan_ip(self):
        if self._get_lan_ip_fn:
            return self._get_lan_ip_fn()
        return "127.0.0.1"

    def _get_tailscale_info(self):
        if self._get_tailscale_info_fn:
            return self._get_tailscale_info_fn()
        return {}

    def _get_cf_tunnel_manager(self):
        return self._cf_tunnel_manager

    def _get_service_registry(self):
        return self._service_registry if self._service_registry is not None else {}

    def _get_user_service(self):
        return self._user_service

    def _get_static_port_subdomains(self):
        return self._static_port_subdomains if self._static_port_subdomains is not None else {}

    def get_cloudflared_map(self):
        cf_mgr = self._get_cf_tunnel_manager()
        if cf_mgr:
            return cf_mgr.get_all_urls()
        return {}

    def scan(self):
        with self._lock:
            self.is_scanning = True

        lan_ip = self._get_lan_ip()
        ts_info = self._get_tailscale_info()
        ts_host = ts_info.get("domain") or ts_info.get("ip") or lan_ip
        cf_map = self.get_cloudflared_map()
        cf_mgr = self._get_cf_tunnel_manager()
        service_registry = self._get_service_registry()
        user_service = self._get_user_service()
        static_port_subdomains = self._get_static_port_subdomains()

        ports_dict = {}
        if psutil:
            try:
                for c in psutil.net_connections(kind="tcp"):
                    if c.status == "LISTEN":
                        p = c.laddr.port
                        if p not in ports_dict:
                            ports_dict[p] = {"ip": c.laddr.ip, "pid": c.pid}
            except Exception as e:
                print(f"[WARN] Socket-Scan Fehler: {e}", file=sys.stderr)

        discovered = []
        skip_ports = {22, 111, 5050, 5432}

        for port, info in sorted(ports_dict.items()):
            if port in skip_ports:
                continue

            pid = info["pid"]
            pname = "Unbekannt"
            cmd = "N/A"
            cpu_percent = 0.0
            memory_mb = 0.0
            memory_percent = 0.0
            if pid and psutil:
                try:
                    proc = psutil.Process(pid)
                    pname = proc.name()
                    cmd = " ".join(proc.cmdline())
                    try:
                        cpu_percent = round(proc.cpu_percent(interval=0.0), 1)
                    except Exception:
                        pass
                    try:
                        mem_info = proc.memory_info()
                        memory_mb = round(mem_info.rss / (1024 * 1024), 1)
                        memory_percent = round(proc.memory_percent(), 1)
                    except Exception:
                        pass
                except Exception:
                    pass

            if "cloudflared" in pname and port > 20000:
                continue

            is_http = False
            http_status = None
            server_hdr = None
            latency_ms = None
            t0 = time.time()

            # Kein Self-Probe auf Port 5000 (agydashboard selbst) oder 5050 (Auth-Proxy)
            if port == 5000:
                is_http = True
                http_status = 200
                server_hdr = "agydashboard"
                latency_ms = 0
            else:
                probe_hosts = ["127.0.0.1", "localhost"]
                if info["ip"] in ["::1", "::"]:
                    probe_hosts = ["[::1]", "127.0.0.1"]

                for phost in probe_hosts:
                    try:
                        req = urllib.request.Request(f"http://{phost}:{port}/", headers={"User-Agent": "System-Discovery/1.0"})
                        with urllib.request.urlopen(req, timeout=0.25) as resp:
                            http_status = resp.status
                            is_http = True
                            server_hdr = resp.headers.get("Server")
                            latency_ms = int((time.time() - t0) * 1000)
                            break
                    except urllib.error.HTTPError as e:
                        http_status = e.code
                        is_http = True
                        server_hdr = e.headers.get("Server")
                        latency_ms = int((time.time() - t0) * 1000)
                        break
                    except Exception:
                        pass

                web_procs = ["node", "python", "python3", "uvicorn", "gunicorn", "headroom", "caddy", "nginx", "apache2"]
                if not is_http and any(wp in pname.lower() for wp in web_procs) and port < 32768:
                    is_http = True
                    http_status = 200

            if not is_http:
                continue

            title = f"{pname.capitalize()} (Port {port})"
            icon = "🌐"
            for reg_key, reg_val in service_registry.items():
                if reg_val["port"] == port:
                    title = reg_val["title"]
                    icon = reg_val["icon"]
                    break

            if title.startswith(pname.capitalize()):
                if "xdcc" in cmd.lower() or port == 3000:
                    title = "xdcc-load-cast"
                    icon = "🚀"
                elif "agydashboard" in cmd.lower() or port == 5000:
                    title = "agydashboard (System)"
                    icon = "📟"
                elif "telemetry" in cmd.lower() or port == 8000:
                    title = "TelemetryVault"
                    icon = "🏎️"
                elif "homeassistant" in cmd.lower() or port == 8123:
                    title = "Home Assistant"
                    icon = "🏠"
                elif "matter" in cmd.lower() or port == 5580:
                    title = "Matter Server"
                    icon = "🔌"
                elif "headroom" in cmd.lower() or port == 8787:
                    title = "Headroom AI Compression"
                    icon = "🧠"
                elif "9router" in cmd.lower() or port == 20128:
                    title = "9Router AI Router"
                    icon = "⚙️"
                elif "vite" in cmd.lower() or port == 5173:
                    title = "Vite Dev Client"
                    icon = "⚡"
                elif port == 3001:
                    title = "Node Server (3001)"
                    icon = "🟢"

            # GRUNDSATZ: NIEMALS 127.0.0.1 anzeigen - immer netzwerkfähige Adressen
            lan_url = f"http://{lan_ip}:{port}"
            ts_url = f"http://{ts_host}:{port}"
            cf_url = cf_map.get(port)

            # Rein lesend: KEINE automatische Cloudflare-Tunnel/DNS-Erstellung mehr!
            # Neue Domains/Tunnel werden ausschließlich explizit über /api/services/assign-domain angelegt.

            for reg_key, reg_val in service_registry.items():
                if reg_val["port"] == port:
                    reg_val["lan_url"] = lan_url
                    if ts_info.get("active"):
                        reg_val["tailscale_url"] = f"http://{ts_host}:{port}"
                    if cf_url:
                        reg_val["cf_url"] = cf_url

            # Nur bekannte / konfigurierte Dienste in users.db registrieren (verhindert Müll-Einträge für Zufallsports)
            is_known_service = (
                port in static_port_subdomains
                or any(reg_v.get("port") == port for reg_v in service_registry.values())
                or bool(cf_url)
            )
            if is_known_service and user_service and hasattr(user_service, "register_service"):
                svc_key = None
                for reg_k, reg_v in service_registry.items():
                    if reg_v.get("port") == port:
                        svc_key = reg_k
                        break
                if port == 3000:
                    svc_key = "pulsecast"
                elif port == 8000:
                    svc_key = "telemetryvault"
                elif port == 5580:
                    svc_key = "matter"
                elif port == 8787:
                    svc_key = "headroom"
                elif port == 631:
                    svc_key = "cups"
                elif not svc_key:
                    svc_key = static_port_subdomains.get(port) or pname.lower().replace(" ", "_")

                sub_cand = static_port_subdomains.get(port)
                if not sub_cand and cf_url:
                    m_sub = re.search(r"https?://([a-z0-9-]+)\.", cf_url)
                    if m_sub:
                        sub_cand = m_sub.group(1)

                user_service.register_service(
                    key=str(svc_key),
                    name=title,
                    subdomain=sub_cand,
                    port=port,
                    desc=f"{pname} (Port {port})",
                )

            discovered.append({
                "port": port,
                "title": title,
                "icon": icon,
                "pid": pid,
                "process_name": pname,
                "cmdline": cmd[:90] + ("..." if len(cmd) > 90 else ""),
                "bind_addr": info["ip"],
                "is_http": is_http,
                "http_status": http_status,
                "server_header": server_hdr or "N/A",
                "latency_ms": latency_ms or 1,
                "lan_url": lan_url,
                "tailscale_url": ts_url,
                "cloudflared_url": cf_url,
                "cpu_percent": cpu_percent,
                "memory_mb": memory_mb,
                "memory_percent": memory_percent,
                "status": "online",
                "last_seen": datetime.datetime.now().strftime("%H:%M:%S"),
            })

        # Kurz abwarten falls neue Tunnel gerade gestartet wurden, um URLs direkt zu erfassen
        pending = [d for d in discovered if not d.get("cloudflared_url") and d.get("port", 99999) < 32768]
        if pending and cf_mgr:
            for d in pending:
                u = cf_mgr.get_url(d["port"])
                if u:
                    d["cloudflared_url"] = u
                    for reg_key, reg_val in service_registry.items():
                        if reg_val["port"] == d["port"]:
                            reg_val["cf_url"] = u

        now_ts = time.time()
        with self._lock:
            self.discovered_servers = discovered
            self.last_scan_ts = now_ts
            self.last_scan_time = datetime.datetime.now().strftime("%H:%M:%S")
            self.next_scan_ts = now_ts + self.interval
            self.scan_count += 1
            self.is_scanning = False

        print(f"[DISCOVERY] Scan #{self.scan_count} abgeschlossen: {len(discovered)} Webserver aktiv.", flush=True)
        return discovered

    def _worker(self):
        # Initialer Scan asynchron im Hintergrund, damit der HTTP-Server sofort startet
        time.sleep(2)
        if self._running:
            try:
                self.scan()
            except Exception as e:
                print(f"[WARN] Initialer Webserver-Scan fehlgeschlagen: {e}", file=sys.stderr)
        while self._running:
            slept = 0
            while self._running and slept < self.interval:
                time.sleep(1)
                slept += 1
            if self._running:
                try:
                    self.scan()
                except Exception as e:
                    print(f"[WARN] Fehler im WebserverScanner: {e}", file=sys.stderr)

    def start(self):
        if not self._running:
            self._running = True
            self.next_scan_ts = time.time() + self.interval
            self._thread = threading.Thread(target=self._worker, name="WebserverScannerWorker", daemon=True)
            self._thread.start()

    def stop(self):
        self._running = False

    def get_results(self):
        with self._lock:
            cf_mgr = self._get_cf_tunnel_manager()
            cf_map = cf_mgr.get_all_urls() if cf_mgr else {}
            service_registry = self._get_service_registry()
            discovered = []
            for srv in self.discovered_servers:
                srv_copy = dict(srv)
                pid = srv_copy.get("pid")
                if pid and psutil:
                    try:
                        p = psutil.Process(pid)
                        if p.is_running():
                            try:
                                srv_copy["cpu_percent"] = round(p.cpu_percent(interval=0.0), 1)
                            except Exception:
                                pass
                            try:
                                mem = p.memory_info()
                                srv_copy["memory_mb"] = round(mem.rss / (1024 * 1024), 1)
                                srv_copy["memory_percent"] = round(p.memory_percent(), 1)
                            except Exception:
                                pass
                    except Exception:
                        pass
                p = srv_copy.get("port")
                if p:
                    # Dynamisch Cloudflared-URL aktualisieren sobald verfügbar
                    if not srv_copy.get("cloudflared_url") and p in cf_map:
                        srv_copy["cloudflared_url"] = cf_map[p]
                        srv["cloudflared_url"] = cf_map[p]
                        for reg_key, reg_val in service_registry.items():
                            if reg_val["port"] == p:
                                reg_val["cf_url"] = cf_map[p]
                discovered.append(srv_copy)

            remaining = max(0, int(self.next_scan_ts - time.time())) if self.next_scan_ts else self.interval
            return {
                "discovered": discovered,
                "last_scan_time": self.last_scan_time,
                "next_scan_seconds": remaining,
                "scan_count": self.scan_count,
                "is_scanning": self.is_scanning,
            }


# Globaler Discovery Scanner (Intervall 1800s / 30 Min, rein lesend ohne Auto-Tunnel)
webserver_scanner = WebserverDiscoveryScanner(interval_seconds=1800)
