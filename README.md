# From Spark to Safety 2.0 — Interactive Smoke & Flow Path Simulator

An interactive, projector-first fire safety simulator built for **KidzMash** (ages 5–12) to visually teach how smoke travels, how **flow paths** feed fires, why **"Close Before You Doze"** saves lives, and how to make safe escape decisions.

## Highlights

- **Single-File Offline Bundle**: Modular `src/` codebase compiles with a zero-dependency Node.js script (`scripts/build.mjs`) into a single self-contained HTML file (`dist/index.html` and `dist/fire-flow-simulator.html`) — zero external CDNs or runtime dependencies.
- **Projector-First High-Contrast UI**: Tuned to fit cleanly at `1280×720` (zero vertical scrolling) and `1920×1080`, plus responsive stacking for phones scanned from a QR handout.
- **Hybrid SVG + Canvas Rendering**: Crisp vector walls, clickable doors/windows, and always-legible room temperature/smoke badges layered over 60fps billowing smoke plumes, flickering flames, embers, and animated flow-path arrows.
- **4 One-Click Stage Presets**:
  1. **Nighttime Fire (Doors Open)** — Kitchen fire with bedroom doors open.
  2. **Close Before You Doze!** — Same kitchen fire with Bedroom A's door closed (~100°F shield vs. ~1,000°F fire).
  3. **Flow Path Trap** — Living room fire + open Front Door + Bedroom A door & window open (shows fresh cyan air feeding the fire and hot smoke pulled straight through Bedroom A).
  4. **Safe Escape Path** — Launches **Escape Challenge** mode with *Feel Door (Back of Hand)*, *Close / Open Door*, and *Use Window / Exit* to the Family Meeting Spot.
- **Fire Triangle / Smother Cup Demo**: Use **Smother Fire** (or close all openings to the fire room) to watch O₂ drop and the flame throttle down.
- **Optional Stage Sound Effects**: Synthesized Web Audio smoke alarm chirp, door slam, hot-door warning, and victory chime — muted by default.

## Presenter Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Start / Pause simulation |
| `R` | Reset current preset |
| `1` – `4` | Load Stage Presets 1–4 |
| `E` | Toggle Escape Challenge mode |
| `M` | Mute / Unmute sound effects |

## Fire Department Training Page (`fire-training.html`)

A dedicated standalone tactical page (`dist/fire-training.html`) built on the same 5-zone structure for company officer and firefighter fire dynamics training (UL FSRI / NFPA 1700):

- **Side A / B / C / D Fireground Orientation** with **Engine 1** staging, routed attack hoseline, and live-switchable **Exterior (Transitional Attack)** & **Interior Hallway Advance** nozzle positions.
- **Water Impact Physics**:
  - **Straight Stream vs. Fog Pattern** (deep reach & thermal-layer preservation vs. air entrainment, steam expansion, and hydraulic ventilation).
  - **Selectable Flow Rate** (`125` / `185` / `250 GPM`) with live gallon tracking and knockdown percentage.
  - **Steam Conversion**, **Ventilation-Induced Flashover** (`>= 1,100°F`), **Door Control** (choking Side A Entry airflow), **Re-Flash** if water stops before deep-seated fuel is suppressed, and an optional **Victim Tenability** readout.
- **Training Officer Shortcuts**: `Space` (Run/Pause), `W` (Apply/Shut Down Water), `F` (Straight/Fog), `D` (Door Control), `R` (Reset), `1`–`5` (UL FSRI Presets), `M` (Mute/Unmute).

## Local Development & Testing

Requires Node.js 20+ (zero `npm install` needed):

```bash
# Run physics & scenario unit tests (both KidzMash and FD Training)
npm test

# Build standalone offline HTML bundles:
#   dist/index.html, dist/fire-flow-simulator.html, and dist/fire-training.html
npm run build
```

Open `dist/fire-flow-simulator.html` or `dist/fire-training.html` directly in any browser (works completely offline over `file://`).

## GitHub Pages Deployment

Pushes to `main` (or manual workflow runs) trigger `.github/workflows/deploy-pages.yml`, which runs `npm test`, builds `dist/`, and publishes both pages to GitHub Pages.
