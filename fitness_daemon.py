#!/usr/bin/env python3
"""
Fitness Polling Daemon for agydashboard.
Periodically fetches fitness metrics every 10 minutes (600s),
saves them to PostgreSQL 'fitnessvault', and syncs states to Home Assistant.
Supports:
--once: run a single sync and exit
"""

import argparse
import logging
import sys
import time
from fitness_service import fitness_service

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] [FitnessDaemon] %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)]
)
logger = logging.getLogger("fitness_daemon")

def run_loop(interval_seconds=600):
    logger.info(f"Starte Fitness Daemon (Intervall: {interval_seconds}s / 10 Minuten)...")
    while True:
        try:
            logger.info("Starte periodischen Fitness-Sync...")
            res = fitness_service.sync_all()
            if res.get("success"):
                logger.info(f"Fitness-Sync erfolgreich: {res.get('records_synced')} Tage aktualisiert.")
            else:
                logger.warning(f"Fitness-Sync fehlgeschlagen: {res.get('error')}")
        except Exception as e:
            logger.error(f"Unerwarteter Fehler im Sync-Loop: {e}")

        time.sleep(interval_seconds)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Fitness Polling Daemon")
    parser.add_argument("--once", action="store_true", help="Einmalige Synchronisation und Beenden")
    parser.add_argument("--interval", type=int, default=600, help="Intervall in Sekunden (Default: 600)")
    args = parser.parse_args()

    if args.once:
        res = fitness_service.sync_all()
        print("Ergebnis:", res)
        sys.exit(0 if res.get("success") else 1)
    else:
        run_loop(args.interval)
