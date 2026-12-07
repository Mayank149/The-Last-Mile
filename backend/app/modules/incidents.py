"""Incidents module: Gemini-assisted extraction, landmark auto-pinning, fallback, and verification."""

from __future__ import annotations

import json
import logging
import re
import uuid

from pydantic import BaseModel, Field

from app.config import settings
from app.models.domain import (
    Coordinates,
    Incident,
    IncidentCreateRequest,
    IncidentExtractionResult,
    IncidentStatus,
    IncidentType,
    NeedType,
    UrgencyLevel,
    VerificationStatus,
)

logger = logging.getLogger(__name__)


class _GeminiSchema(BaseModel):
    incident_type: IncidentType
    need_type: NeedType
    urgency: UrgencyLevel
    vulnerable_indicators: list[str] = Field(default_factory=list)
    location_hint: str = ""
    uncertainty_notes: str = ""
    confidence: float = Field(..., ge=0.0, le=1.0)
    ai_summary: str = ""
    recommended_actions: list[str] = Field(default_factory=list)
    recommended_team_tag: str = ""


URGENCY_TO_PRIORITY: dict[UrgencyLevel, int] = {
    UrgencyLevel.CRITICAL: 10,
    UrgencyLevel.HIGH: 7,
    UrgencyLevel.MEDIUM: 5,
    UrgencyLevel.LOW: 3,
}

NEED_TO_TEAM_TAG: dict[NeedType, str] = {
    NeedType.BOAT_RESCUE: "Rescue Raft",
    NeedType.MEDICAL_AID: "Ambulance",
    NeedType.EVACUATION: "Rescue Raft / Truck",
    NeedType.FOOD_WATER: "Rescue Truck",
    NeedType.SHELTER: "Rescue Truck",
    NeedType.ASSESSMENT: "Recon Unit",
}

# Verified Koramangala & Ejipura landmark coordinates within the bounded OSM graph.
# Only used when a landmark is clearly mentioned in the raw report.
KORAMANGALA_LANDMARKS: list[tuple[list[str], str, float, float]] = [
    (["sony world", "sony signal"], "Sony World Junction, Koramangala 4th Block", 12.9362, 77.6268),
    (["indoor stadium", "koramangala stadium"], "Koramangala Indoor Stadium", 12.9342, 77.6254),
    (["ejipura main", "ejipura cross", "ejipura"], "Ejipura Main Road", 12.9415, 77.6272),
    (["national games village", "ngv"], "National Games Village (NGV)", 12.9395, 77.6285),
    (["st. john", "st john"], "St. John's Hospital Junction", 12.9288, 77.6208),
    (["kendriya sadan"], "Kendriya Sadan, Koramangala", 12.9316, 77.6226),
    (["80 feet road", "80 ft road", "80ft"], "80 Feet Road, Koramangala 6th Block", 12.9384, 77.6216),
    (["100 feet road", "100 ft road", "100ft"], "100 Feet Road, Koramangala 3rd Block", 12.9285, 77.6284),
    (["inner ring road", "irr"], "Inner Ring Road, Ejipura-Koramangala", 12.9402, 77.6295),
    (["6th block", "sixth block"], "Koramangala 6th Block", 12.9378, 77.6205),
    (["4th block", "fourth block"], "Koramangala 4th Block", 12.9355, 77.6258),
    (["1st block", "first block"], "Koramangala 1st Block", 12.9278, 77.6365),
    (["3rd block", "third block"], "Koramangala 3rd Block", 12.9282, 77.6292),
    (["8th block", "eighth block"], "Koramangala 8th Block", 12.9408, 77.6175),
    (["madiwala"], "Madiwala Edge, Hosur Road", 12.9245, 77.6185),
]


def _resolve_clear_landmark(text: str, location_hint: str) -> tuple[Coordinates | None, str, bool]:
    """Match a clearly mentioned Koramangala/Ejipura landmark without inventing coordinates."""
    combined = f"{location_hint} {text}".lower()
    # Skip auto-pinning if the text explicitly signals ambiguity ("somewhere", "dropped call", "unknown")
    if any(amb in combined for amb in ["somewhere", "ambiguous", "unknown", "dropped", "not sure"]):
        return None, location_hint, False

    for aliases, canonical, lat, lon in KORAMANGALA_LANDMARKS:
        if any(alias in combined for alias in aliases):
            return Coordinates(lat=lat, lon=lon), canonical, True

    return None, location_hint, False


def _default_actions_for_need(need_type: NeedType, indicators: list[str]) -> list[str]:
    actions_map: dict[NeedType, list[str]] = {
        NeedType.BOAT_RESCUE: [
            "Deploy inflatable rescue raft with life jackets and throw-lines.",
            "Evacuate stranded individuals to Koramangala Indoor Stadium or NGV shelter.",
        ],
        NeedType.MEDICAL_AID: [
            "Dispatch ambulance with emergency stabilization & portable oxygen/power kit.",
            "Coordinate direct transfer to St. John's Medical Point if needed.",
        ],
        NeedType.EVACUATION: [
            "Secure perimeter and guide residents to elevated assembly point.",
            "Transport evacuees to nearest open relief shelter.",
        ],
        NeedType.FOOD_WATER: [
            "Load drinking water, infant formula, and dry rations onto rescue truck.",
            "Verify road depth before entering inner residential lanes.",
        ],
        NeedType.SHELTER: [
            "Confirm available bed capacity at nearby relief camps.",
            "Arrange shuttle transport for affected households.",
        ],
        NeedType.ASSESSMENT: [
            "Send rapid recon unit to assess water depth and electrical hazards.",
            "Report road passability back to command dashboard.",
        ],
    }
    actions = list(actions_map.get(need_type, actions_map[NeedType.ASSESSMENT]))
    if "electrical_hazard" in indicators:
        actions.insert(0, "Coordinate BESCOM power isolation before team entry.")
    return actions[:3]


def extract_incident_from_text(message: str) -> IncidentExtractionResult:
    """Extract structured incident fields using Gemini API, falling back locally if unavailable."""
    if settings.gemini_api_key.strip():
        try:
            return _extract_with_gemini(message)
        except Exception as exc:
            logger.warning(
                "Gemini extraction failed (%s: %s); falling back locally.",
                type(exc).__name__,
                exc,
            )
            fallback = _local_fallback_extract(message)
            fallback.uncertainty_notes = (
                f"{fallback.uncertainty_notes} (Gemini unavailable: {type(exc).__name__}; used local fallback.)"
            ).strip()
            return fallback
    return _local_fallback_extract(message)


def _extract_with_gemini(message: str) -> IncidentExtractionResult:
    from google import genai
    from google.genai import types

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options=types.HttpOptions(api_version="v1beta"),
    )
    prompt = (
        "You are an emergency operations AI triage assistant for urban flooding in Koramangala & Ejipura, Bengaluru.\n"
        "Extract structured fields from the raw emergency report below and return ONLY valid JSON matching the schema:\n"
        "- ai_summary: 1 concise operational sentence summarizing the situation and who is at risk.\n"
        "- recommended_actions: 2 to 3 short, concrete immediate actions for responders.\n"
        "- recommended_team_tag: best unit type from ['Rescue Raft', 'Ambulance', 'Rescue Truck', 'Recon Unit'].\n"
        "- location_hint: specific road/landmark/block mentioned (or 'Unspecified / ambiguous' if unclear).\n"
        "- uncertainty_notes: note any missing details or ambiguity.\n"
        "Do NOT invent coordinates or street numbers not present in the message.\n\n"
        f"Report: {message}"
    )

    candidate_models = list(dict.fromkeys([settings.gemini_model, "gemini-3.5-flash-lite"]))
    response = None
    last_exc: Exception | None = None
    for model_name in candidate_models:
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=_GeminiSchema,
                    temperature=0.1,
                ),
            )
            break
        except Exception as exc:
            logger.warning("Gemini model %s failed (%s: %s)", model_name, type(exc).__name__, exc)
            last_exc = exc

    if response is None or not response.text:
        raise RuntimeError(f"All Gemini models failed: {last_exc}")

    parsed = _GeminiSchema.model_validate(json.loads(response.text))
    coords, resolved_hint, auto_marked = _resolve_clear_landmark(
        message, parsed.location_hint or ""
    )

    team_tag = parsed.recommended_team_tag or NEED_TO_TEAM_TAG.get(parsed.need_type, "Recon Unit")
    summary = parsed.ai_summary or f"{parsed.urgency.value.title()} {parsed.incident_type.value.replace('_', ' ')} near {resolved_hint or 'reported area'}."
    actions = parsed.recommended_actions or _default_actions_for_need(
        parsed.need_type, parsed.vulnerable_indicators
    )

    uncertainty = parsed.uncertainty_notes or (
        f"Auto-pinned to {resolved_hint} from clear landmark in report."
        if auto_marked
        else "Location ambiguous; operator pin required on map."
    )

    return IncidentExtractionResult(
        original_message=message,
        incident_type=parsed.incident_type,
        need_type=parsed.need_type,
        urgency=parsed.urgency,
        priority_score=URGENCY_TO_PRIORITY[parsed.urgency],
        required_capability=parsed.need_type.value,
        estimated_demand=1,
        vulnerable_indicators=parsed.vulnerable_indicators,
        location_hint=resolved_hint or parsed.location_hint or "Unspecified location",
        uncertainty_notes=uncertainty,
        confidence=parsed.confidence,
        coordinates=coords,
        verification=(
            VerificationStatus.VERIFIED if auto_marked else VerificationStatus.UNVERIFIED_LOCATION
        ),
        extraction_source="gemini",
        ai_summary=summary,
        recommended_actions=actions,
        recommended_team_tag=team_tag,
        location_auto_marked=auto_marked,
    )


def _local_fallback_extract(message: str) -> IncidentExtractionResult:
    """Deterministic keyword-based extraction when Gemini API is unset or unavailable."""
    lower = message.lower()

    if any(
        k in lower
        for k in ["dialysis", "medical", "insulin", "pregnant", "injured", "hospital", "ambulance", "breathing"]
    ):
        incident_type = IncidentType.MEDICAL_EMERGENCY
        need_type = NeedType.MEDICAL_AID
    elif any(
        k in lower
        for k in ["trapped", "stranded", "boat", "chest", "waist", "roof", "elderly", "wheelchair"]
    ):
        incident_type = IncidentType.STRANDED_PERSONS
        need_type = NeedType.BOAT_RESCUE
    elif any(k in lower for k in ["evacuat", "rescue", "move", "shelter"]):
        incident_type = IncidentType.FLOODING
        need_type = NeedType.EVACUATION
    elif any(k in lower for k in ["food", "water", "baby", "ration", "drinking", "milk"]):
        incident_type = IncidentType.FLOODING
        need_type = NeedType.FOOD_WATER
    elif any(k in lower for k in ["transformer", "wire", "electric", "power", "collapse", "wall"]):
        incident_type = IncidentType.INFRASTRUCTURE_DAMAGE
        need_type = NeedType.ASSESSMENT
    else:
        incident_type = IncidentType.FLOODING
        need_type = NeedType.ASSESSMENT

    if any(
        k in lower
        for k in ["critical", "urgent", "dialysis", "chest", "rising fast", "rising rapidly", "elderly", "infant", "spark"]
    ):
        urgency = UrgencyLevel.CRITICAL
    elif any(k in lower for k in ["trapped", "stranded", "waist", "power out", "evacuat", "blocked"]):
        urgency = UrgencyLevel.HIGH
    elif any(k in lower for k in ["food", "drinking water", "waterlogging", "knee"]):
        urgency = UrgencyLevel.MEDIUM
    else:
        urgency = UrgencyLevel.LOW

    indicators: list[str] = []
    indicator_map = {
        "elderly": ["elderly", "senior", "old"],
        "infant_or_child": ["baby", "infant", "child", "children"],
        "medical_dependency": ["dialysis", "insulin", "oxygen", "pregnant", "patient"],
        "mobility_impairment": ["wheelchair", "unable to climb", "bedridden"],
        "electrical_hazard": ["transformer", "spark", "live wire", "electrical"],
        "power_outage": ["power out", "no power", "blackout"],
    }
    for label, keywords in indicator_map.items():
        if any(k in lower for k in keywords):
            indicators.append(label)

    coords, resolved_hint, auto_marked = _resolve_clear_landmark(message, "")
    if auto_marked:
        location_hint = resolved_hint
        confidence = 0.86
        uncertainty = f"Auto-pinned to {resolved_hint} from clear landmark in report."
    else:
        m = re.search(r"(?:near|at|in)\s+([A-Za-z0-9\s,/-]{4,40})", message, re.IGNORECASE)
        if m:
            location_hint = m.group(1).strip(" .,")
            confidence = 0.52
            uncertainty = "Approximate text hint only; coordinates require operator pin on map."
        else:
            location_hint = "Unspecified / ambiguous location"
            confidence = 0.35
            uncertainty = "No clear landmark found; coordinates remain unresolved until operator selection."

    team_tag = NEED_TO_TEAM_TAG.get(need_type, "Recon Unit")
    summary = (
        f"{urgency.value.title()} {incident_type.value.replace('_', ' ')} at {location_hint}; "
        f"requires {team_tag.lower()}."
    )
    actions = _default_actions_for_need(need_type, indicators)

    return IncidentExtractionResult(
        original_message=message,
        incident_type=incident_type,
        need_type=need_type,
        urgency=urgency,
        priority_score=URGENCY_TO_PRIORITY[urgency],
        required_capability=need_type.value,
        estimated_demand=1,
        vulnerable_indicators=indicators,
        location_hint=location_hint,
        uncertainty_notes=uncertainty,
        confidence=confidence,
        coordinates=coords,
        verification=(
            VerificationStatus.VERIFIED if auto_marked else VerificationStatus.UNVERIFIED_LOCATION
        ),
        extraction_source="local_fallback",
        ai_summary=summary,
        recommended_actions=actions,
        recommended_team_tag=team_tag,
        location_auto_marked=auto_marked,
    )


def create_incident_record(req: IncidentCreateRequest) -> Incident:
    """Validate and construct a new Incident record from operator-reviewed fields."""
    if req.coordinates is not None and req.operator_confirmed:
        verification = VerificationStatus.VERIFIED
    elif req.coordinates is None:
        verification = VerificationStatus.UNVERIFIED_LOCATION
    else:
        verification = VerificationStatus.PENDING_REVIEW

    inc_id = f"inc-{uuid.uuid4().hex[:6]}"
    return Incident(
        id=inc_id,
        original_message=req.original_message,
        incident_type=req.incident_type,
        need_type=req.need_type,
        urgency=req.urgency,
        priority_score=req.priority_score,
        required_capability=req.required_capability or req.need_type.value,
        estimated_demand=req.estimated_demand,
        vulnerable_indicators=req.vulnerable_indicators,
        location_hint=req.location_hint,
        uncertainty_notes=req.uncertainty_notes,
        coordinates=req.coordinates,
        confidence=req.confidence,
        verification=verification,
        status=IncidentStatus.OPEN,
        extraction_source=req.extraction_source,
        ai_summary=req.ai_summary,
        recommended_actions=req.recommended_actions,
        recommended_team_tag=req.recommended_team_tag or NEED_TO_TEAM_TAG.get(req.need_type, "Recon Unit"),
        location_auto_marked=req.location_auto_marked,
    )
