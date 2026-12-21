# THE LAST MILE

**AI-Assisted Urban Flood Response Intelligence, Routing & Resource Allocation**

> ## 30-Second Executive Summary
> **The Problem:** During urban floods (like Bengaluru's monsoon waterlogging), emergency calls arrive as messy text, roads flood unpredictably, and low-connectivity neighborhoods go silent—causing naive first-come-first-served dispatch to miss critical emergencies and blindspots.
>
> **Our Solution:** **THE LAST MILE** pairs a **deterministic geospatial & optimization core** (real OpenStreetMap road graph + NetworkX shortest-path simulation + Google OR-Tools MILP dispatch) with **Gemini AI** for structured report triage and **AOMI**—an interactive operations copilot that locates landmarks, routes vehicles, and **critiques suboptimal human decisions**.
>
> **Why It Matters:**
> - **Zero Hallucinated Dispatch:** Algorithms—not LLMs—calculate routes, travel times, and team assignments; AI never invents coordinates for vague reports.
> - **Live Mid-Dispatch Rerouting:** Block a flooded road while vehicles are moving and teams immediately detour from their live GPS position.
> - **Uncertainty-Aware Blindspots:** Sparse reporting is treated as *information uncertainty*, never as proof that nobody needs help.

---

## Platform Tour

### 1. Command Cockpit & Live Situational Map
Real OpenStreetMap road network for **Koramangala & Ejipura, Bengaluru** (`1,766` intersections, `4,449` road segments) rendered as a dark tactical HUD with severity-coded pulsing incident beacons (`CRIT`, `HIGH`, `MED`), realistic 3D tactical vehicle medallions (**Rafts, Ambulances, Fire/Rescue Trucks, Recon 4x4, Aerial Drone, Rescue Helicopter**), spread-out **Relief Shelters**, and an interactive enlargeable **3D Sector Scanner** (rendering unavailable shelters as red triangles).

![Command Cockpit Overview](docs/screenshots/command-cockpit-overview.png)

### 2. Real-Time Fleet Tracking, Simulation & OR-Tools Dispatch
Separate **Route Simulation** (tests road reachability & detours from teams' live positions without resetting moving units) from **OR-Tools Dispatch / Re-Dispatch** (optimizes capability-matched assignments, handles shelter drop-off/resupply shuttles, automatically frees busy units via real-time countdown, and clears route trails upon arrival). High-priority aerial units (**Falcon Aerial Drone** and **Garuda Rescue Helicopter**) fly straight-line paths bypassing road closures under AOMI's strict control.

![Live Fleet & Dispatch Controls](docs/screenshots/live-fleet-dispatch-controls.png)

### 3. AOMI — Advanced Operational Management Intelligence
An agentic **Gemini function-calling** operations copilot with full Command Cockpit map parity. Ask AOMI about blocked roads, optimal paths, coverage gaps, or how the platform works; instruct it to mark/clear locations, toggle shelter availability, assign/dispatch/recall units (including straight-line aerial flight), or resolve incidents—and it **actively critiques risky or mismatched decisions** with better alternatives.

![AOMI AI Operations Copilot](docs/screenshots/aomi-assistant-workspace.png)

### 4. AI Incident Intake & Triage (FR-01)
Extracts urgency, needed vehicle tag, concise operational summary, and recommended actions from raw distress messages via **Gemini API** (with deterministic local fallback). Clear landmarks auto-pin on the map; ambiguous calls stay `unverified_location` until an operator pins them.

![AI Incident Intake](docs/screenshots/ai-incident-intake.png)

### 5. Road Disruptions & Operations Queue (FR-02 / FR-03)
Search all `4,449` OSM road segments, simulate closures (`Blocked`) or flood slowdowns (`Degraded 3×`), inspect before/after travel times, and manage active vs. **Resolved Incidents** queues.

![Operations & Road Disruptions](docs/screenshots/operations-road-disruptions.png)

---

## Modular Monolith Architecture

| Layer | Tech Stack | Responsibility |
| :--- | :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite, Leaflet (`Canvas` renderer) | Command Cockpit, AOMI Copilot, Intake, Operations, Gaps & Dispatch |
| **Backend** | Python 3.12, FastAPI, Pydantic v2 | REST API, validation, in-memory scenario state |
| **Road Graph** | OSMnx, NetworkX | Bounded Bengaluru road network (`1,766` nodes, `4,449` edges) & live rerouting |
| **Optimization** | Google OR-Tools (`SCIP`/`CBC` MILP) | Capability/capacity-constrained dispatch vs greedy baseline |
| **AI & Triage** | Google Gemini API (`v1beta`) + Local Fallback | Report extraction, landmark auto-pinning, AOMI copilot & critique |

---

## Quick Start (Local Demo)

### 1. Backend (FastAPI)
```powershell
pip install -r backend\requirements.txt
# Optional: copy backend\.env.example to backend\.env and add GEMINI_API_KEY
# (Works offline automatically using deterministic local fallback if omitted)
cd backend
uvicorn app.main:app --reload --port 8000
```

### 2. Frontend (React + Vite)
```powershell
cd frontend
npm install
npm run dev
```
Open **`http://localhost:5173`** in your browser.

---

## Verification & Tests
```powershell
# Backend test suite (19 tests across all modules + AOMI)
python -m pytest -p no:anyio -p no:langsmith backend/tests -v

# Frontend TypeScript & production build check
cd frontend
npm run build
```

---

## Declared Assumptions & Limitations
- **Real Base Map, Synthetic Scenario:** Road geometry and classes come from OpenStreetMap (`© OpenStreetMap contributors`, ODbL); all incidents, teams, shelters, and flood disruptions are simulated for hackathon demonstration.
- **Modelled Travel Times:** ETAs use OSM edge lengths and documented road-class speed assumptions (`backend/app/config.py`), not live traffic or flood-depth sensors.
- **Human-in-the-Loop:** No autonomous real-world dispatch is performed; operators review AI-extracted fields, unverified locations, and solver recommendations.
