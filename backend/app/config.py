"""Configuration, constants, and declared modelling assumptions for THE LAST MILE."""

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


# Bounded demonstration area: Koramangala & Ejipura, Bengaluru, India
BBOX_NORTH = 12.9460
BBOX_SOUTH = 12.9220
BBOX_EAST = 77.6420
BBOX_WEST = 77.6120

AREA_NAME = "Koramangala & Ejipura, Bengaluru"

# Documented assumed speeds (km/h) by OSM highway class for Bengaluru urban-flood response
# (Calibrated for flooded urban simulation where typical cross-neighborhood responses take 15-30 min.)
ASSUMED_SPEED_KMH: dict[str, float] = {
    "trunk": 14.0,
    "trunk_link": 11.0,
    "primary": 12.0,
    "primary_link": 10.0,
    "secondary": 10.0,
    "secondary_link": 9.0,
    "tertiary": 9.0,
    "tertiary_link": 8.0,
    "residential": 7.5,
    "unclassified": 7.5,
    "living_street": 6.0,
    "service": 6.0,
}
DEFAULT_SPEED_KMH = 7.5

# Realistic urban dispatch mobilization overhead and per-segment junction delay (seconds)
DISPATCH_MOBILIZATION_SEC = 480.0
INTERSECTION_DELAY_SEC = 18.0

# Engaged-team scheduling policy:
# Total ETA for an engaged team = busy_remaining_sec + buffer_sec + travel_time_sec.
# An engaged team is chosen over an available (free) team only if its total ETA is
# more than 15 minutes (900s) shorter than the free team's ETA.
ENGAGED_TEAM_BUFFER_SEC = 900.0
ENGAGED_ADVANTAGE_THRESHOLD_SEC = 900.0

# Degraded road travel-time multiplier (simulated floodwater / partial obstruction)
DEGRADED_TIME_MULTIPLIER = 3.0


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    model_config = SettingsConfigDict(
        env_file=str(BACKEND_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
