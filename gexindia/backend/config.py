"""Data locations and persisted user settings."""
from __future__ import annotations

import json
import os
from pathlib import Path
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("GEX_DATA_DIR") or ROOT / "data")
DATA_DIR.mkdir(parents=True, exist_ok=True)
SETTINGS_FILE = DATA_DIR / "settings.json"
DB_FILE = DATA_DIR / "gex.sqlite3"

load_dotenv(ROOT / ".env")

IST = ZoneInfo("Asia/Kolkata")

DEFAULT_SETTINGS = {
    # Coins whose nearest expiries are recorded continuously. Empty = every underlying Delta lists options on.
    "poll_symbols": [],
    # How many upcoming expiries are recorded per coin (any expiry can still be opened on demand).
    "poll_expiries": 2,
    # Risk-free rate used when gamma is re-priced with Black-Scholes (crypto options: ~0).
    "risk_free_rate": 0.0,
}


def load_settings() -> dict:
    s = json.loads(json.dumps(DEFAULT_SETTINGS))
    if SETTINGS_FILE.exists():
        try:
            saved = json.loads(SETTINGS_FILE.read_text())
            for k, v in saved.items():
                if k in s and v is not None:
                    s[k] = v
        except json.JSONDecodeError:
            pass
    return s


def save_settings(s: dict) -> None:
    SETTINGS_FILE.write_text(json.dumps(s, indent=2))
    try:
        os.chmod(SETTINGS_FILE, 0o600)
    except OSError:
        pass
