import atexit
import os
import re
import shutil
import subprocess
import sys
import threading
import time

try:
    import yaml
except ImportError:
    yaml = None

try:
    import psutil
except ImportError:
    psutil = None

try:
    from user_service import user_service
except Exception:
    user_service = None

try:
    from auth_proxy import auth_proxy
except Exception:
    auth_proxy = None

# SERVICE_REGISTRY wird via Dependency Injection aus app.py gesetzt (kein zirkulärer Import!)
SERVICE_REGISTRY = {}

STATIC_PORT_SUBDOMAINS = {
    5000: "dash",
    8123: "ha",
    20128: "ai",
    3000: "cast",
    8000: "tele",
    5580: "mat",
    8787: "head",
    631: "port",
}
DIRECT_AUTH_PORTS = {5000, 8123, 20128}


def sync_service_registry_to_user_service(service_registry=None, u_service=None):
    reg = service_registry if service_registry is not None else SERVICE_REGISTRY
    svc = u_service if u_service is not None else user_service
    if svc and hasattr(svc, "register_service"):
        for reg_k, reg_v in reg.items():
            port = reg_v.get("port")
            s_key = reg_k
            if port == 3000:
                s_key = "pulsecast"
            elif port == 8000:
                s_key = "telemetryvault"
            elif port == 5580:
                s_key = "matter"
            elif port == 8787:
                s_key = "headroom"
            elif port == 631:
                s_key = "cups"
            sub = STATIC_PORT_SUBDOMAINS.get(port) if isinstance(port, int) else None
            svc.register_service(
                key=s_key,
                name=reg_v.get("title") or reg_v.get("name") or reg_k,
                subdomain=sub,
                port=port,
                desc=reg_v.get("description", ""),
            )


class CloudflaredNamedTunnelManager:
    """Verwaltet Cloudflare Named Tunnel (pimmel-tunnel) für entdeckte Webdienste.
    Konfiguriert Ingress-Regeln in /home/cb/.cloudflared/config.yml und registriert
    2-4 Buchstaben DNS-Subdomains auf *.dragonhouse.space.
    """

    def __init__(
        self,
        config_path="/home/cb/.cloudflared/config.yml",
        binary_path="/home/cb/bin/cloudflared",
        tunnel_name="pimmel-tunnel",
        base_domain="dragonhouse.space",
    ):
        self.config_path = config_path
        self.binary_path = (
            binary_path
            if (os.path.isfile(binary_path) and os.access(binary_path, os.X_OK))
            else (shutil.which("cloudflared") or "cloudflared")
        )
        self.tunnel_name = tunnel_name
        self.base_domain = base_domain
        self._lock = threading.RLock()
        self._restart_lock = threading.RLock()
        self._last_restart_ts = 0.0
        self._url_cache = {}  # port -> "https://<subdomain>.dragonhouse.space"
        self._config_mtime = -1.0
        self._hostnames_cache = set()
        self.service_registry = {}
        self._load_config_cache(force=True)
        self.kill_legacy_quick_tunnels()

    def set_service_registry(self, registry: dict):
        """Injiziert SERVICE_REGISTRY ohne zirkulären `import app`."""
        global SERVICE_REGISTRY
        if registry is not None:
            self.service_registry = registry
            SERVICE_REGISTRY = registry

    def kill_legacy_quick_tunnels(self):
        """Beendet alte trycloudflare Quick-Tunnel-Prozesse."""
        if not psutil:
            return
        try:
            for proc in psutil.process_iter(["pid", "name", "cmdline"]):
                try:
                    cmd = proc.info.get("cmdline") or []
                    cmd_str = " ".join(cmd)
                    if "cloudflared" in cmd_str and ("--url" in cmd_str or "trycloudflare.com" in cmd_str):
                        print(f"[CLOUDFLARED] Beende alten Quick-Tunnel PID {proc.pid}: {cmd_str[:60]}...", flush=True)
                        proc.terminate()
                        try:
                            proc.wait(timeout=1.0)
                        except Exception:
                            proc.kill()
                except Exception:
                    pass
        except Exception as e:
            print(f"[WARN] Fehler beim Beenden alter Quick-Tunnel: {e}", file=sys.stderr)

    def _load_config_cache(self, force: bool = False):
        """Liest bestehende Mappings aus config.yml via mtime-Cache (kein unnötiges YAML-Parsen)."""
        if not os.path.exists(self.config_path) or not yaml:
            for p, sub in STATIC_PORT_SUBDOMAINS.items():
                self._url_cache.setdefault(p, f"https://{sub}.{self.base_domain}")
            return

        try:
            mtime = os.path.getmtime(self.config_path)
        except OSError:
            return

        if not force and self._config_mtime == mtime and self._url_cache:
            return

        new_cache = {}
        new_hostnames = set()
        for p, sub in STATIC_PORT_SUBDOMAINS.items():
            new_cache[p] = f"https://{sub}.{self.base_domain}"

        try:
            with open(self.config_path, "r", encoding="utf-8") as f:
                data = yaml.safe_load(f) or {}
            ingress = data.get("ingress", [])
            for rule in ingress:
                hostname = rule.get("hostname", "")
                service = rule.get("service", "")
                if hostname:
                    new_hostnames.add(hostname.lower().strip())
                if hostname and service:
                    m = re.search(r":(\d+)$", service)
                    if m:
                        port = int(m.group(1))
                        if port == 5050:
                            sub = hostname.split(".")[0]
                            for sp, sname in STATIC_PORT_SUBDOMAINS.items():
                                if sname == sub:
                                    new_cache[sp] = f"https://{hostname}"
                                    break
                            if auth_proxy and sub in auth_proxy.subdomain_map:
                                p_auth = auth_proxy.subdomain_map[sub]["port"]
                                new_cache[p_auth] = f"https://{hostname}"
                        else:
                            if port not in new_cache or hostname.startswith("dash."):
                                new_cache[port] = f"https://{hostname}"
            self._url_cache = new_cache
            self._hostnames_cache = new_hostnames
            self._config_mtime = mtime
        except Exception as e:
            print(f"[WARN] Fehler beim Laden von {self.config_path}: {e}", file=sys.stderr)

    def get_existing_hostnames(self) -> set:
        """Gibt alle in config.yml konfigurierten Hostnames zurück (mtime-gecacht)."""
        with self._lock:
            self._load_config_cache()
            return set(self._hostnames_cache)

    def generate_subdomain(self, port: int, process_name: str = "", title: str = "") -> str:
        """Erzeugt ein eindeutiges 2-4 Zeichen Kürzel (^[a-z0-9]{2,4}$)."""
        if port in STATIC_PORT_SUBDOMAINS:
            return STATIC_PORT_SUBDOMAINS[port]

        existing_hosts = self.get_existing_hostnames()
        existing_subdomains = {h.split(".")[0] for h in existing_hosts if h.endswith(f".{self.base_domain}")}

        generic_words = {
            "python", "python3", "node", "nodejs", "docker", "system", "server",
            "uvicorn", "gunicorn", "app", "flask", "vite", "unknown", "unbekannt",
            "process", "service", "daemon", "client", "worker", "web", "http",
            "simplehttp", "simple"
        }
        raw_text = f"{process_name} {title}".lower()
        tokens = re.findall(r"[a-z0-9]+", raw_text)

        candidates = []
        for token in tokens:
            if token in generic_words or token.isdigit():
                continue
            if 2 <= len(token) <= 4:
                candidates.append(token)
            elif len(token) > 4:
                candidates.append(token[:4])
                candidates.append(token[:3])

        for cand in candidates:
            if re.match(r"^[a-z0-9]{2,4}$", cand) and cand not in existing_subdomains:
                return cand

        port_str = str(port)
        fallback_candidates = []
        if len(port_str) >= 3:
            fallback_candidates.append(f"s{port_str[-3:]}")
        if len(port_str) >= 2:
            fallback_candidates.append(f"s{port_str[-2:]}")
        fallback_candidates.append(f"p{port_str[-3:]}" if len(port_str) >= 3 else f"p{port_str}")

        for fc in fallback_candidates:
            if re.match(r"^[a-z0-9]{2,4}$", fc) and fc not in existing_subdomains:
                return fc

        for i in range(1, 100):
            fc = f"s{i:02d}"
            if fc not in existing_subdomains:
                return fc

        return f"s{port % 1000:03d}"[:4]

    def _route_dns(self, subdomain: str, domain: str | None = None) -> bool:
        """Führt cloudflared tunnel route dns -f pimmel-tunnel <subdomain>.<domain> aus."""
        base = domain or self.base_domain
        hostname = f"{subdomain}.{base}"
        cmd = [self.binary_path, "tunnel", "route", "dns", "-f", self.tunnel_name, hostname]
        try:
            print(f"[CLOUDFLARED] Registriere DNS CNAME: {hostname}...", flush=True)
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
            if res.returncode == 0:
                print(f"[CLOUDFLARED] DNS CNAME erfolgreich registriert: {hostname}", flush=True)
                return True
            else:
                print(f"[CLOUDFLARED] DNS Route Fehler ({res.returncode}): {res.stderr.strip()}", file=sys.stderr)
                return False
        except Exception as e:
            print(f"[CLOUDFLARED] DNS Route Ausnahme für {hostname}: {e}", file=sys.stderr)
            return False

    def _restart_service_debounced(self):
        """Startet cloudflared.service mit Cooldown-Debounce (3s) neu."""
        with self._restart_lock:
            now = time.time()
            elapsed = now - self._last_restart_ts
            if elapsed < 3.0:
                time.sleep(3.0 - elapsed)
            try:
                print("[CLOUDFLARED] Starte systemctl --user restart cloudflared...", flush=True)
                subprocess.run(["systemctl", "--user", "restart", "cloudflared"], check=True, timeout=10)
                self._last_restart_ts = time.time()
                print("[CLOUDFLARED] cloudflared.service erfolgreich neugestartet.", flush=True)
            except Exception as e:
                print(f"[WARN] Fehler beim Neustarten von cloudflared.service: {e}", file=sys.stderr)

    def ensure_tunnel(self, port: int, process_name: str = "", title: str = "") -> str | None:
        """Prüft config.yml, generiert Subdomain falls unbekannt, erstellt DNS-Eintrag,
        fügt Ingress-Regel ein, validiert & startet cloudflared.service neu.
        """
        if port in (22, 111, 5432) or port >= 32768:
            return None

        with self._lock:
            existing_url = self.get_url(port)
            if existing_url:
                return existing_url

            subdomain = self.generate_subdomain(port, process_name=process_name, title=title)
            hostname = f"{subdomain}.{self.base_domain}"
            if port in DIRECT_AUTH_PORTS:
                target_service = f"http://localhost:{port}"
            else:
                target_service = "http://localhost:5050"
                if auth_proxy:
                    auth_proxy.register_subdomain(
                        subdomain=subdomain,
                        target_port=port,
                        service_key=subdomain,
                        name=title or process_name or subdomain.upper(),
                    )

            dns_ok = self._route_dns(subdomain)
            if not dns_ok:
                print(f"[WARN] DNS-Provisionierung für {hostname} fehlgeschlagen, fahre fort.", file=sys.stderr)

            bak_path = f"{self.config_path}.bak"
            try:
                if os.path.exists(self.config_path):
                    shutil.copyfile(self.config_path, bak_path)

                with open(self.config_path, "r", encoding="utf-8") as f:
                    data = yaml.safe_load(f) or {}

                ingress = data.get("ingress", [])

                updated = False
                for r in ingress:
                    if r.get("hostname") == hostname:
                        r["service"] = target_service
                        updated = True
                        break

                if not updated:
                    new_rule = {"hostname": hostname, "service": target_service}
                    catch_all_idx = -1
                    for idx, r in enumerate(ingress):
                        if r.get("service") == "http_status:404" or "hostname" not in r:
                            catch_all_idx = idx
                            break
                    if catch_all_idx >= 0:
                        ingress.insert(catch_all_idx, new_rule)
                    else:
                        ingress.append(new_rule)

                data["ingress"] = ingress

                with open(self.config_path, "w", encoding="utf-8") as f:
                    yaml.dump(data, f, sort_keys=False)

                val_res = subprocess.run(
                    [self.binary_path, "tunnel", "--config", self.config_path, "ingress", "validate"],
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
                if val_res.returncode != 0:
                    print(f"[CLOUDFLARED] Validierungsfehler! Rollback auf {bak_path}: {val_res.stderr}", file=sys.stderr)
                    if os.path.exists(bak_path):
                        shutil.copyfile(bak_path, self.config_path)
                    return None

                print(f"[CLOUDFLARED] Ingress-Regel validiert für {hostname} -> {target_service}", flush=True)

            except Exception as e:
                print(f"[CLOUDFLARED] Fehler beim Aktualisieren von {self.config_path}: {e}", file=sys.stderr)
                if os.path.exists(bak_path):
                    shutil.copyfile(bak_path, self.config_path)
                return None

            self._restart_service_debounced()
            full_url = f"https://{hostname}"
            self._url_cache[port] = full_url
            return full_url

    def assign_domain(self, port: int, subdomain: str, domain: str = "dragonhouse.space", title: str = "") -> str | None:
        """Weist einem Port eine explizite Subdomain unter dragonhouse.space oder pimmel.site zu."""
        if port in (22, 111, 5432) or port >= 65535 or port < 1:
            return None

        valid_domains = {"dragonhouse.space", "pimmel.site", "dragonhouse.site"}
        if domain not in valid_domains:
            domain = self.base_domain

        subdomain = re.sub(r"[^a-z0-9-]", "", subdomain.lower().strip()).strip("-")
        if not subdomain:
            return None

        hostname = f"{subdomain}.{domain}"
        with self._lock:
            if port in DIRECT_AUTH_PORTS:
                target_service = f"http://localhost:{port}"
            else:
                target_service = "http://localhost:5050"
                if auth_proxy:
                    auth_proxy.register_subdomain(
                        subdomain=subdomain,
                        target_port=port,
                        service_key=subdomain,
                        name=title or subdomain.upper(),
                    )

            dns_ok = self._route_dns(subdomain, domain=domain)
            if not dns_ok:
                print(f"[WARN] DNS-Provisionierung für {hostname} fehlgeschlagen, fahre fort.", file=sys.stderr)

            if not os.path.exists(self.config_path) or not yaml:
                full_url = f"https://{hostname}"
                self._url_cache[port] = full_url
                for reg_k, reg_v in (self.service_registry or SERVICE_REGISTRY).items():
                    if reg_v.get("port") == port:
                        reg_v["cf_url"] = full_url
                        break
                return full_url

            bak_path = f"{self.config_path}.bak"
            try:
                shutil.copyfile(self.config_path, bak_path)

                with open(self.config_path, "r", encoding="utf-8") as f:
                    data = yaml.safe_load(f) or {}

                ingress = data.get("ingress", [])

                updated = False
                for r in ingress:
                    if r.get("hostname") == hostname:
                        r["service"] = target_service
                        updated = True
                        break

                if not updated:
                    new_rule = {"hostname": hostname, "service": target_service}
                    catch_all_idx = -1
                    for idx, r in enumerate(ingress):
                        if r.get("service") == "http_status:404" or "hostname" not in r:
                            catch_all_idx = idx
                            break
                    if catch_all_idx >= 0:
                        ingress.insert(catch_all_idx, new_rule)
                    else:
                        ingress.append(new_rule)

                data["ingress"] = ingress

                with open(self.config_path, "w", encoding="utf-8") as f:
                    yaml.dump(data, f, sort_keys=False)

                val_res = subprocess.run(
                    [self.binary_path, "tunnel", "--config", self.config_path, "ingress", "validate"],
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
                if val_res.returncode != 0:
                    print(f"[CLOUDFLARED] Validierungsfehler! Rollback auf {bak_path}: {val_res.stderr}", file=sys.stderr)
                    if os.path.exists(bak_path):
                        shutil.copyfile(bak_path, self.config_path)
                    return None

                print(f"[CLOUDFLARED] Ingress-Regel validiert für {hostname} -> {target_service}", flush=True)

            except Exception as e:
                print(f"[CLOUDFLARED] Fehler beim Aktualisieren von {self.config_path}: {e}", file=sys.stderr)
                if os.path.exists(bak_path):
                    shutil.copyfile(bak_path, self.config_path)
                return None

            self._restart_service_debounced()
            full_url = f"https://{hostname}"
            self._url_cache[port] = full_url

            for reg_k, reg_v in (self.service_registry or SERVICE_REGISTRY).items():
                if reg_v.get("port") == port:
                    reg_v["cf_url"] = full_url
                    break

            if user_service and hasattr(user_service, "register_service"):
                user_service.register_service(
                    key=subdomain,
                    name=title or subdomain.upper(),
                    subdomain=subdomain,
                    port=port,
                    desc=f"Port {port} via {hostname}",
                )

            return full_url

    def get_url(self, port: int) -> str | None:
        """Gibt die Cloudflare URL für einen Port zurück (mtime-gecacht)."""
        with self._lock:
            self._load_config_cache()
            if port in self._url_cache:
                return self._url_cache[port]
            if port in STATIC_PORT_SUBDOMAINS:
                u = f"https://{STATIC_PORT_SUBDOMAINS[port]}.{self.base_domain}"
                self._url_cache[port] = u
                return u
            return None

    def get_all_urls(self) -> dict:
        """Gibt {port: url} aller konfigurierten Services zurück."""
        with self._lock:
            self._load_config_cache()
            return dict(self._url_cache)

    def stop_tunnel(self, port: int):
        """Optional: Bereinigung bei Dienstbeendigung."""
        with self._lock:
            if port in STATIC_PORT_SUBDOMAINS:
                return
            self._url_cache.pop(port, None)

    def stop_all(self):
        """Wird bei Exit aufgerufen."""
        pass


CloudflaredTunnelManager = CloudflaredNamedTunnelManager
cf_tunnel_manager = CloudflaredNamedTunnelManager()
atexit.register(cf_tunnel_manager.stop_all)
