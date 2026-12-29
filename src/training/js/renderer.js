/**
 * Hybrid 3-Layer Tactical Fireground Renderer:
 *   Layer 1 (svgBase): Side A/B/C/D orientation, Engine 1 staging, room floor thermal tints, furniture, walls
 *   Layer 2 (canvasFx): Smoke plumes, white steam conversion clouds, crackling flames/flashover,
 *                       Straight Stream jet / wide Fog Pattern cone, animated flow-path arrows
 *   Layer 3 (svgHud): Always-legible tactical temp/O2/steam/flashover pills, cached clickable doors & windows,
 *                     Door Control indicator, routed supply hoseline, firefighter crew icon, optional Victim badge
 */

import {
  ATTACK_POSITIONS,
  ENGINE_LABEL,
  ENGINE_POS,
  OPENINGS,
  OPENING_IDS,
  ROOMS,
  ROOM_IDS,
  VIEWBOX,
} from './config.js';
import { clamp, getCrewTenability, getTacticalRoomStatus, getVictimTenability } from './physics.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, textContent = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (textContent !== null) {
    el.textContent = textContent;
  }
  return el;
}

function getRoomFloorColor(roomState) {
  const tHeat = clamp((roomState.temp - 80) / 860, 0, 1);
  const tSmoke = clamp(roomState.smoke / 100, 0, 1);
  const tSteam = clamp((roomState.steam || 0) / 100, 0, 1);

  let r = 20 + tSmoke * 34;
  let g = 32 + tSmoke * 16;
  let b = 52 - tSmoke * 12;

  r = r + (192 - r) * Math.pow(tHeat, 0.85);
  g = g + (42 - g) * Math.pow(tHeat, 0.9);
  b = b + (20 - b) * Math.pow(tHeat, 0.8);

  // Steam cools visual tone slightly toward misty slate-blue
  r = r + (145 - r) * tSteam * 0.24;
  g = g + (175 - g) * tSteam * 0.28;
  b = b + (198 - b) * tSteam * 0.34;

  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

export class TacticalFloorPlanRenderer {
  constructor({ svgBase, canvasFx, svgHud, onToggleOpening, onRoomClick }) {
    this.svgBase = svgBase;
    this.canvasFx = canvasFx;
    this.ctx = canvasFx.getContext('2d');
    this.svgHud = svgHud;
    this.onToggleOpening = onToggleOpening;
    this.onRoomClick = onRoomClick;

    this.roomNodes = {};
    this.openingNodes = {};
    this._lastOpeningKeys = {};
    this.roomHitGroup = null;

    this.smokeParticles = [];
    this.steamParticles = [];
    this.embers = [];
    this.animTime = 0;

    this._initParticles();
    this._buildStaticBase();
    this._buildHudLayer();
    this.resizeCanvas();
  }

  _initParticles() {
    this.smokeParticles = [];
    this.steamParticles = [];

    for (const roomId of ROOM_IDS) {
      const { x, y, w, h } = ROOMS[roomId].rect;
      for (let i = 0; i < 18; i++) {
        this.smokeParticles.push({
          roomId,
          x: x + 26 + ((i * 71) % Math.max(1, w - 52)),
          y: y + 26 + ((i * 49) % Math.max(1, h - 52)),
          vx: (i % 2 === 0 ? 1 : -1) * (6 + (i % 5) * 2.8),
          vy: (i % 3 === 0 ? 1 : -1) * (4 + (i % 4) * 2.4),
          radius: 34 + (i % 5) * 11,
          phase: (i * 0.85) % (Math.PI * 2),
        });
      }
      for (let i = 0; i < 14; i++) {
        this.steamParticles.push({
          roomId,
          x: x + 32 + ((i * 83) % Math.max(1, w - 64)),
          y: y + 32 + ((i * 53) % Math.max(1, h - 64)),
          vx: (i % 2 === 0 ? -1 : 1) * (10 + (i % 4) * 4),
          vy: (i % 3 === 0 ? -1 : 1) * (8 + (i % 4) * 3.5),
          radius: 28 + (i % 4) * 12,
          phase: (i * 1.1) % (Math.PI * 2),
        });
      }
    }

    this.embers = [];
    for (let i = 0; i < 26; i++) {
      this.embers.push({
        offsetX: ((i * 19) % 48) - 24,
        progress: i / 26,
        speed: 0.45 + (i % 5) * 0.14,
        drift: (i % 2 === 0 ? 1 : -1) * (8 + (i % 4) * 4),
        size: 1.8 + (i % 3) * 1.1,
      });
    }
  }

  resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvasFx.width = VIEWBOX.width * dpr;
    this.canvasFx.height = VIEWBOX.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _buildStaticBase() {
    const svg = this.svgBase;
    svg.setAttribute('viewBox', `0 0 ${VIEWBOX.width} ${VIEWBOX.height}`);
    svg.innerHTML = '';

    // Exterior fireground lot background
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: VIEWBOX.width, height: VIEWBOX.height, fill: '#09111d' }));

    // Side A Street / Apparatus Apron
    svg.appendChild(svgEl('rect', { x: 0, y: 512, width: VIEWBOX.width, height: 128, fill: '#0d1726' }));
    svg.appendChild(svgEl('rect', { x: 0, y: 558, width: VIEWBOX.width, height: 54, fill: '#152030' }));
    svg.appendChild(
      svgEl('line', {
        x1: 0,
        y1: 585,
        x2: VIEWBOX.width,
        y2: 585,
        stroke: '#334155',
        'stroke-width': 2,
        'stroke-dasharray': '18 16',
      })
    );

    // Side A / B / C / D Fireground Orientation Labels
    const sideLabels = [
      { x: 460, y: 24, text: 'SIDE C  (CHARLIE — REAR)', rotate: 0 },
      { x: 548, y: 630, text: 'SIDE A  (ALPHA — FRONT / STREET)', rotate: 0 },
      { x: 16, y: 274, text: 'SIDE B (BRAVO)', rotate: -90 },
      { x: 944, y: 274, text: 'SIDE D (DELTA)', rotate: 90 },
    ];
    for (const s of sideLabels) {
      const t = svgEl(
        'text',
        {
          x: s.x,
          y: s.y,
          'text-anchor': 'middle',
          fill: '#94a3b8',
          'font-size': 12.5,
          'font-weight': 800,
          'letter-spacing': '0.14em',
          transform: s.rotate ? `rotate(${s.rotate} ${s.x} ${s.y})` : '',
        },
        s.text
      );
      svg.appendChild(t);
    }

    // Engine 1 Apparatus Graphic on Side A (Alpha)
    const eng = svgEl('g', { id: 'engine-1' });
    eng.appendChild(
      svgEl('rect', {
        x: ENGINE_POS.x - 56,
        y: ENGINE_POS.y - 20,
        width: 112,
        height: 40,
        rx: 6,
        fill: '#b91c1c',
        stroke: '#fca5a5',
        'stroke-width': 2,
      })
    );
    // Cab windshield
    eng.appendChild(
      svgEl('rect', {
        x: ENGINE_POS.x + 28,
        y: ENGINE_POS.y - 15,
        width: 22,
        height: 30,
        rx: 3,
        fill: '#0f172a',
        stroke: '#38bdf8',
        'stroke-width': 1.5,
      })
    );
    // Reflective safety stripe & pump panel
    eng.appendChild(svgEl('rect', { x: ENGINE_POS.x - 54, y: ENGINE_POS.y - 3, width: 78, height: 6, fill: '#facc15' }));
    eng.appendChild(
      svgEl(
        'text',
        {
          x: ENGINE_POS.x - 14,
          y: ENGINE_POS.y - 7,
          'text-anchor': 'middle',
          fill: '#ffffff',
          'font-size': 11,
          'font-weight': 900,
          'letter-spacing': '0.06em',
        },
        ENGINE_LABEL
      )
    );
    eng.appendChild(
      svgEl(
        'text',
        {
          x: ENGINE_POS.x - 14,
          y: ENGINE_POS.y + 15,
          'text-anchor': 'middle',
          fill: '#fde68a',
          'font-size': 9.5,
          'font-weight': 800,
        },
        'PUMP PANEL'
      )
    );
    svg.appendChild(eng);

    // House footprint shadow
    svg.appendChild(
      svgEl('rect', {
        x: 72,
        y: 38,
        width: 778,
        height: 472,
        rx: 5,
        fill: '#040811',
        opacity: 0.72,
      })
    );

    // Dynamic room floors
    for (const id of ROOM_IDS) {
      const r = ROOMS[id].rect;
      const floorRect = svgEl('rect', {
        id: `floor-${id}`,
        x: r.x,
        y: r.y,
        width: r.w,
        height: r.h,
        fill: '#142033',
      });
      svg.appendChild(floorRect);
      this.roomNodes[id] = { floorRect };
    }

    this._drawFurniture(svg);
    this._drawWalls(svg);
  }

  _drawFurniture(svg) {
    const furn = svgEl('g', { opacity: 0.28, stroke: '#94a3b8', 'stroke-width': 2, fill: '#1e293b' });
    // Bedroom A bed
    furn.appendChild(svgEl('rect', { x: 96, y: 56, width: 92, height: 62, rx: 6 }));
    furn.appendChild(svgEl('rect', { x: 102, y: 64, width: 22, height: 46, rx: 4, fill: '#334155' }));
    // Kitchen counters + stove
    furn.appendChild(svgEl('rect', { x: 454, y: 52, width: 374, height: 32, rx: 3 }));
    furn.appendChild(svgEl('rect', { x: 660, y: 162, width: 72, height: 54, rx: 6, fill: '#273449' }));
    for (const [bx, by] of [
      [679, 178],
      [713, 178],
      [679, 200],
      [713, 200],
    ]) {
      furn.appendChild(svgEl('circle', { cx: bx, cy: by, r: 8, fill: 'none', stroke: '#cbd5e1', 'stroke-width': 1.8 }));
    }
    // Living Room sofa + coffee table
    furn.appendChild(svgEl('rect', { x: 112, y: 312, width: 118, height: 144, rx: 10, fill: '#17253a', stroke: '#475569' }));
    furn.appendChild(svgEl('rect', { x: 122, y: 332, width: 34, height: 104, rx: 7 }));
    // Bedroom B bed
    furn.appendChild(svgEl('rect', { x: 728, y: 422, width: 96, height: 64, rx: 6 }));
    furn.appendChild(svgEl('rect', { x: 796, y: 430, width: 22, height: 48, rx: 4, fill: '#334155' }));
    svg.appendChild(furn);
  }

  _drawWalls(svg) {
    const walls = svgEl('g', {
      stroke: '#cbd5e1',
      'stroke-width': 9,
      'stroke-linecap': 'square',
      fill: 'none',
    });
    const seg = (x1, y1, x2, y2) => walls.appendChild(svgEl('line', { x1, y1, x2, y2 }));

    // Top outer wall (Side C)
    seg(76, 42, 846, 42);
    // Left outer wall (Side B)
    seg(76, 42, 76, 117);
    seg(76, 195, 76, 351);
    seg(76, 429, 76, 506);
    // Right outer wall (Side D)
    seg(846, 42, 846, 117);
    seg(846, 195, 846, 351);
    seg(846, 429, 846, 506);
    // Bottom outer wall (Side A)
    seg(76, 506, 249, 506);
    seg(331, 506, 846, 506);
    // Interior partitions
    seg(432, 42, 432, 272);
    seg(76, 272, 213, 272);
    seg(291, 272, 451, 272);
    seg(525, 272, 846, 272);
    seg(544, 272, 544, 351);
    seg(544, 429, 544, 506);

    svg.appendChild(walls);
  }

  _buildHudLayer() {
    const svg = this.svgHud;
    svg.setAttribute('viewBox', `0 0 ${VIEWBOX.width} ${VIEWBOX.height}`);
    svg.innerHTML = '';

    // 1. Clickable room hit areas (locked after simulation starts)
    const roomHitGroup = svgEl('g', { id: 'room-hit-areas' });
    this.roomHitGroup = roomHitGroup;
    for (const id of ROOM_IDS) {
      const r = ROOMS[id].rect;
      const hit = svgEl('rect', {
        x: r.x + 14,
        y: r.y + 14,
        width: r.w - 28,
        height: r.h - 28,
        fill: 'transparent',
        class: 'room-hit-area',
        'data-room-id': id,
      });
      hit.addEventListener('click', () => {
        if (this.onRoomClick) this.onRoomClick(id);
      });
      roomHitGroup.appendChild(hit);
    }
    svg.appendChild(roomHitGroup);

    // 2. Routed Attack Hoseline from Engine 1 -> Attack Crew
    this.hoselineShadow = svgEl('path', {
      d: '',
      fill: 'none',
      stroke: 'rgba(2, 6, 23, 0.7)',
      'stroke-width': 10,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'pointer-events': 'none',
    });
    this.hoselinePath = svgEl('path', {
      id: 'attack-hoseline',
      d: '',
      fill: 'none',
      stroke: '#eab308',
      'stroke-width': 5.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'pointer-events': 'none',
    });
    svg.appendChild(this.hoselineShadow);
    svg.appendChild(this.hoselinePath);

    // 3. Tactical Room Telemetry Badges (always legible above smoke & steam!)
    for (const id of ROOM_IDS) {
      const meta = ROOMS[id];
      const bx = meta.badgePos.x;
      const by = meta.badgePos.y;
      const g = svgEl('g', { class: 'room-hud', 'pointer-events': 'none' });

      g.appendChild(
        svgEl(
          'text',
          {
            x: bx,
            y: by - 25,
            'text-anchor': 'middle',
            fill: '#f8fafc',
            'font-size': 18.5,
            'font-weight': 800,
            'letter-spacing': '0.03em',
            class: 'svg-text-shadow',
          },
          meta.name.toUpperCase()
        )
      );

      const pillBg = svgEl('rect', {
        x: bx - 114,
        y: by - 14,
        width: 228,
        height: 36,
        rx: 18,
        fill: 'rgba(10, 17, 30, 0.92)',
        stroke: '#10b981',
        'stroke-width': 2.5,
      });
      g.appendChild(pillBg);

      const pillText = svgEl(
        'text',
        {
          x: bx,
          y: by + 10,
          'text-anchor': 'middle',
          fill: '#ecfdf5',
          'font-size': 17,
          'font-weight': 800,
          class: 'tabular-svg',
        },
        '70°F • TENABLE'
      );
      g.appendChild(pillText);

      const subBg = svgEl('rect', {
        x: bx - 102,
        y: by + 27,
        width: 204,
        height: 24,
        rx: 12,
        fill: 'rgba(10, 17, 30, 0.88)',
        stroke: 'rgba(148, 163, 184, 0.35)',
        'stroke-width': 1.2,
      });
      g.appendChild(subBg);

      const subText = svgEl(
        'text',
        {
          x: bx,
          y: by + 43,
          'text-anchor': 'middle',
          fill: '#cbd5e1',
          'font-size': 12.8,
          'font-weight': 700,
          class: 'tabular-svg',
        },
        'Smoke 0% • O₂ 100%'
      );
      g.appendChild(subText);

      svg.appendChild(g);
      this.roomNodes[id].pillBg = pillBg;
      this.roomNodes[id].pillText = pillText;
      this.roomNodes[id].subBg = subBg;
      this.roomNodes[id].subText = subText;
    }

    // 4. Fire Origin / Knockdown Badge
    this.fireBadgeGroup = svgEl('g', { id: 'fire-badge', 'pointer-events': 'none' });
    this.fireBadgeRect = svgEl('rect', {
      x: -66,
      y: 26,
      width: 132,
      height: 24,
      rx: 12,
      fill: 'rgba(127, 29, 29, 0.94)',
      stroke: '#f97316',
      'stroke-width': 2,
    });
    this.fireBadgeText = svgEl(
      'text',
      {
        x: 0,
        y: 42,
        'text-anchor': 'middle',
        fill: '#ffedd5',
        'font-size': 12.5,
        'font-weight': 800,
      },
      '🔥 SEAT OF FIRE'
    );
    this.fireBadgeGroup.appendChild(this.fireBadgeRect);
    this.fireBadgeGroup.appendChild(this.fireBadgeText);
    svg.appendChild(this.fireBadgeGroup);

    // 5. Optional Trapped Victim Tenability Indicator (UL FSRI Style)
    this.victimGroup = svgEl('g', { id: 'victim-marker', 'pointer-events': 'none' });
    this.victimRing = svgEl('circle', {
      cx: 0,
      cy: 0,
      r: 22,
      fill: '#0f172a',
      stroke: '#10b981',
      'stroke-width': 3,
    });
    this.victimGroup.appendChild(this.victimRing);
    // Simple occupant silhouette
    this.victimGroup.appendChild(svgEl('circle', { cx: 0, cy: -6, r: 6.5, fill: '#f8fafc' }));
    this.victimGroup.appendChild(
      svgEl('path', {
        d: 'M -10 11 C -10 2, 10 2, 10 11 Z',
        fill: '#94a3b8',
      })
    );
    this.victimPillBg = svgEl('rect', {
      x: -58,
      y: 24,
      width: 116,
      height: 22,
      rx: 11,
      fill: 'rgba(10, 17, 30, 0.94)',
      stroke: '#10b981',
      'stroke-width': 1.8,
    });
    this.victimPillText = svgEl(
      'text',
      {
        x: 0,
        y: 39,
        'text-anchor': 'middle',
        fill: '#d1fae5',
        'font-size': 11.5,
        'font-weight': 800,
      },
      'OCCUPANT: TENABLE'
    );
    this.victimGroup.appendChild(this.victimPillBg);
    this.victimGroup.appendChild(this.victimPillText);
    svg.appendChild(this.victimGroup);

    // 6. Attack Crew / Nozzle Icon
    this.crewGroup = svgEl('g', { id: 'attack-crew', 'pointer-events': 'none' });
    this.crewRing = svgEl('circle', {
      cx: 0,
      cy: 0,
      r: 22,
      fill: '#0f172a',
      stroke: '#facc15',
      'stroke-width': 3.2,
    });
    this.crewGroup.appendChild(this.crewRing);
    // Stylized firefighter helmet
    this.crewGroup.appendChild(
      svgEl('path', {
        d: 'M -13 4 C -12 -10, 12 -10, 13 4 L 16 7 L -16 7 Z',
        fill: '#ef4444',
        stroke: '#fde047',
        'stroke-width': 1.8,
      })
    );
    this.crewGroup.appendChild(svgEl('rect', { x: -4, y: -6, width: 8, height: 8, rx: 1.5, fill: '#facc15' }));
    this.crewLabelBg = svgEl('rect', {
      x: -56,
      y: 24,
      width: 112,
      height: 22,
      rx: 11,
      fill: '#0f172a',
      stroke: '#facc15',
      'stroke-width': 1.8,
    });
    this.crewLabelText = svgEl(
      'text',
      {
        x: 0,
        y: 39,
        'text-anchor': 'middle',
        fill: '#fef08a',
        'font-size': 10.8,
        'font-weight': 900,
      },
      'NOZZLE • 185'
    );
    this.crewGroup.appendChild(this.crewLabelBg);
    this.crewGroup.appendChild(this.crewLabelText);
    svg.appendChild(this.crewGroup);

    // 7. Interactive Doors & Windows (highest z-order, cached DOM!)
    for (const id of OPENING_IDS) {
      const opening = OPENINGS[id];
      const group = svgEl('g', {
        id: `opening-${id}`,
        class: `interactive-opening opening-${opening.kind}`,
        role: 'button',
        tabindex: '0',
        'aria-label': `Toggle ${opening.label}`,
      });

      const handleActivate = (evt) => {
        evt.stopPropagation();
        if (this.onToggleOpening) this.onToggleOpening(id);
      };

      group.addEventListener('click', handleActivate);
      group.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter' || evt.key === ' ') {
          evt.preventDefault();
          handleActivate(evt);
        }
      });

      svg.appendChild(group);
      this.openingNodes[id] = group;
    }
  }

  _renderOpening(id, isOpen, doorControlOn) {
    const o = OPENINGS[id];
    const g = this.openingNodes[id];
    g.innerHTML = '';

    const isControlled = id === 'door_front' && isOpen && doorControlOn;
    g.setAttribute('aria-pressed', String(isOpen));
    g.setAttribute(
      'aria-label',
      `${o.label}: ${isControlled ? 'Door Controlled' : isOpen ? 'Open' : 'Closed'}. Click to toggle.`
    );

    const half = o.span / 2;

    if (o.kind === 'door') {
      if (o.orientation === 'horizontal') {
        g.appendChild(svgEl('rect', { x: o.x - half - 14, y: o.y - 34, width: o.span + 28, height: 74, fill: 'transparent' }));

        if (!isOpen) {
          g.appendChild(
            svgEl('rect', {
              x: o.x - half - 2,
              y: o.y - 9,
              width: o.span + 4,
              height: 18,
              rx: 5,
              fill: 'rgba(16, 185, 129, 0.25)',
            })
          );
          g.appendChild(
            svgEl('rect', {
              x: o.x - half,
              y: o.y - 6,
              width: o.span,
              height: 12,
              rx: 3,
              fill: '#10b981',
              stroke: '#ecfdf5',
              'stroke-width': 2,
            })
          );
          g.appendChild(
            svgEl('rect', {
              x: o.x - 40,
              y: o.y + 11,
              width: 80,
              height: 22,
              rx: 11,
              fill: '#064e3b',
              stroke: '#10b981',
              'stroke-width': 1.8,
            })
          );
          g.appendChild(
            svgEl(
              'text',
              { x: o.x, y: o.y + 26, 'text-anchor': 'middle', fill: '#d1fae5', 'font-size': 11, 'font-weight': 800 },
              '🛡️ CLOSED'
            )
          );
        } else if (isControlled) {
          // Door Control: leaf pulled nearly shut around hoseline (~22 deg gap)
          const hingeX = o.x - half;
          const endX = o.x + half - 16;
          const endY = o.y + o.swingDir * 22;
          g.appendChild(
            svgEl('line', {
              x1: hingeX,
              y1: o.y,
              x2: endX,
              y2: endY,
              stroke: '#38bdf8',
              'stroke-width': 7,
              'stroke-linecap': 'round',
            })
          );
          g.appendChild(svgEl('circle', { cx: hingeX, cy: o.y, r: 4.5, fill: '#e0f2fe' }));
          g.appendChild(
            svgEl('rect', {
              x: o.x - 58,
              y: o.y + 11,
              width: 116,
              height: 22,
              rx: 11,
              fill: '#0c4a6e',
              stroke: '#38bdf8',
              'stroke-width': 2,
            })
          );
          g.appendChild(
            svgEl(
              'text',
              { x: o.x, y: o.y + 26, 'text-anchor': 'middle', fill: '#e0f2fe', 'font-size': 10.5, 'font-weight': 900 },
              '🛡️ DOOR CONTROL'
            )
          );
        } else {
          const hingeX = o.x - half;
          const leafLen = o.span * 0.78;
          const endX = hingeX + leafLen * 0.34;
          const endY = o.y + o.swingDir * leafLen * 0.92;
          g.appendChild(
            svgEl('path', {
              d: `M ${o.x + half} ${o.y} Q ${o.x + half * 0.55} ${o.y + o.swingDir * leafLen * 0.78} ${endX} ${endY}`,
              fill: 'none',
              stroke: '#fbbf24',
              'stroke-width': 2,
              'stroke-dasharray': '4 4',
              opacity: 0.85,
            })
          );
          g.appendChild(
            svgEl('line', {
              x1: hingeX,
              y1: o.y,
              x2: endX,
              y2: endY,
              stroke: '#f59e0b',
              'stroke-width': 7,
              'stroke-linecap': 'round',
            })
          );
          g.appendChild(svgEl('circle', { cx: hingeX, cy: o.y, r: 4.5, fill: '#fef3c7' }));
          g.appendChild(
            svgEl('rect', {
              x: o.x - 32,
              y: o.y + 11,
              width: 64,
              height: 22,
              rx: 11,
              fill: 'rgba(120, 53, 15, 0.92)',
              stroke: '#f59e0b',
              'stroke-width': 1.8,
            })
          );
          g.appendChild(
            svgEl(
              'text',
              { x: o.x, y: o.y + 26, 'text-anchor': 'middle', fill: '#fef3c7', 'font-size': 11, 'font-weight': 800 },
              'OPEN'
            )
          );
        }
      } else {
        // Vertical interior door (Bed B)
        g.appendChild(svgEl('rect', { x: o.x - 36, y: o.y - half - 10, width: 72, height: o.span + 20, fill: 'transparent' }));
        if (!isOpen) {
          g.appendChild(
            svgEl('rect', {
              x: o.x - 6,
              y: o.y - half,
              width: 12,
              height: o.span,
              rx: 3,
              fill: '#10b981',
              stroke: '#ecfdf5',
              'stroke-width': 2,
            })
          );
          g.appendChild(
            svgEl('rect', {
              x: o.x - 40,
              y: o.y + half + 6,
              width: 80,
              height: 22,
              rx: 11,
              fill: '#064e3b',
              stroke: '#10b981',
              'stroke-width': 1.8,
            })
          );
          g.appendChild(
            svgEl(
              'text',
              { x: o.x, y: o.y + half + 21, 'text-anchor': 'middle', fill: '#d1fae5', 'font-size': 11, 'font-weight': 800 },
              '🛡️ CLOSED'
            )
          );
        } else {
          const hingeY = o.y - half;
          const leafLen = o.span * 0.78;
          const endX = o.x + o.swingDir * leafLen * 0.92;
          const endY = hingeY + leafLen * 0.34;
          g.appendChild(
            svgEl('path', {
              d: `M ${o.x} ${o.y + half} Q ${o.x + o.swingDir * leafLen * 0.78} ${o.y + half * 0.55} ${endX} ${endY}`,
              fill: 'none',
              stroke: '#fbbf24',
              'stroke-width': 2,
              'stroke-dasharray': '4 4',
              opacity: 0.85,
            })
          );
          g.appendChild(
            svgEl('line', {
              x1: o.x,
              y1: hingeY,
              x2: endX,
              y2: endY,
              stroke: '#f59e0b',
              'stroke-width': 7,
              'stroke-linecap': 'round',
            })
          );
          g.appendChild(svgEl('circle', { cx: o.x, cy: hingeY, r: 4.5, fill: '#fef3c7' }));
          g.appendChild(
            svgEl('rect', {
              x: o.x - 32,
              y: o.y + half + 6,
              width: 64,
              height: 22,
              rx: 11,
              fill: 'rgba(120, 53, 15, 0.92)',
              stroke: '#f59e0b',
              'stroke-width': 1.8,
            })
          );
          g.appendChild(
            svgEl(
              'text',
              { x: o.x, y: o.y + half + 21, 'text-anchor': 'middle', fill: '#fef3c7', 'font-size': 11, 'font-weight': 800 },
              'OPEN'
            )
          );
        }
      }
      return;
    }

    // Exterior Windows
    const dir = o.side === 'left' ? -1 : 1;
    const tagX = o.side === 'left' ? o.x - 36 : o.x + 48;

    g.appendChild(
      svgEl('rect', {
        x: o.side === 'left' ? 4 : o.x - 16,
        y: o.y - half - 14,
        width: o.side === 'left' ? 92 : 104,
        height: o.span + 28,
        fill: 'transparent',
      })
    );

    if (!isOpen) {
      g.appendChild(
        svgEl('rect', {
          x: o.x - 5,
          y: o.y - half,
          width: 10,
          height: o.span,
          rx: 2,
          fill: '#1e3a5f',
          stroke: '#60a5fa',
          'stroke-width': 2.2,
        })
      );
      g.appendChild(
        svgEl('rect', {
          x: tagX - 28,
          y: o.y - 15,
          width: 56,
          height: 30,
          rx: 7,
          fill: 'rgba(15, 23, 42, 0.92)',
          stroke: '#475569',
          'stroke-width': 1.5,
        })
      );
      g.appendChild(
        svgEl('text', { x: tagX, y: o.y - 1, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 9.5, 'font-weight': 800 }, 'WIN')
      );
      g.appendChild(
        svgEl('text', { x: tagX, y: o.y + 11, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 10, 'font-weight': 800 }, 'CLOSED')
      );
    } else {
      g.appendChild(
        svgEl('line', {
          x1: o.x,
          y1: o.y - half,
          x2: o.x + dir * 18,
          y2: o.y - half - 12,
          stroke: '#38bdf8',
          'stroke-width': 5,
          'stroke-linecap': 'round',
        })
      );
      g.appendChild(
        svgEl('line', {
          x1: o.x,
          y1: o.y + half,
          x2: o.x + dir * 18,
          y2: o.y + half + 12,
          stroke: '#38bdf8',
          'stroke-width': 5,
          'stroke-linecap': 'round',
        })
      );
      g.appendChild(
        svgEl('line', {
          x1: o.x,
          y1: o.y - half + 4,
          x2: o.x,
          y2: o.y + half - 4,
          stroke: '#38bdf8',
          'stroke-width': 3,
          'stroke-dasharray': '5 5',
        })
      );
      g.appendChild(
        svgEl('rect', {
          x: tagX - 28,
          y: o.y - 15,
          width: 56,
          height: 30,
          rx: 7,
          fill: 'rgba(8, 47, 73, 0.95)',
          stroke: '#38bdf8',
          'stroke-width': 2,
        })
      );
      g.appendChild(
        svgEl('text', { x: tagX, y: o.y - 1, 'text-anchor': 'middle', fill: '#bae6fd', 'font-size': 9.5, 'font-weight': 800 }, 'VENT')
      );
      g.appendChild(
        svgEl('text', { x: tagX, y: o.y + 11, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 10.5, 'font-weight': 900 }, 'OPEN')
      );
    }
  }

  updateSvg(state) {
    // 1. Rooms
    for (const id of ROOM_IDS) {
      const rState = state.rooms[id];
      const nodes = this.roomNodes[id];
      const isFireRoom = id === state.fireRoom;
      const status = getTacticalRoomStatus(rState, isFireRoom, state.extinguished);

      nodes.floorRect.setAttribute('fill', getRoomFloorColor(rState));

      let strokeColor = '#10b981';
      let textColor = '#ecfdf5';
      if (status.level === 'caution') {
        strokeColor = '#f59e0b';
        textColor = '#fef3c7';
      } else if (status.level === 'danger') {
        strokeColor = '#ef4444';
        textColor = '#fee2e2';
      } else if (status.level === 'flashover') {
        strokeColor = '#facc15';
        textColor = '#fef08a';
      }

      nodes.pillBg.setAttribute('stroke', strokeColor);
      nodes.pillBg.setAttribute('fill', status.level === 'flashover' ? 'rgba(153, 27, 27, 0.96)' : 'rgba(10, 17, 30, 0.92)');
      nodes.pillText.setAttribute('fill', textColor);
      nodes.pillText.textContent = `${Math.round(rState.temp)}°F • ${status.label}`;

      const roundedSmoke = Math.round(rState.smoke);
      const roundedO2 = Math.round(rState.oxygen);
      const roundedSteam = Math.round(rState.steam || 0);

      if (roundedSteam >= 14) {
        nodes.subBg.setAttribute('stroke', '#38bdf8');
        nodes.subText.setAttribute('fill', '#bae6fd');
        nodes.subText.textContent = `Steam ${roundedSteam}% • Smoke ${roundedSmoke}%`;
      } else if (isFireRoom && roundedO2 < 46 && !state.extinguished) {
        nodes.subBg.setAttribute('stroke', '#f59e0b');
        nodes.subText.setAttribute('fill', '#fde68a');
        nodes.subText.textContent = `VENT-LTD • O₂ ${roundedO2}%`;
      } else {
        nodes.subBg.setAttribute('stroke', 'rgba(148, 163, 184, 0.35)');
        nodes.subText.setAttribute('fill', roundedSmoke >= 25 ? '#fde68a' : '#cbd5e1');
        nodes.subText.textContent = `Smoke ${roundedSmoke}% • O₂ ${roundedO2}%`;
      }
    }

    // 1b. Lock room click placement once simulation starts
    const isPlacementLocked = Boolean(state.running || state.elapsed > 0);
    if (this.roomHitGroup) {
      this.roomHitGroup.style.pointerEvents = isPlacementLocked ? 'none' : 'auto';
    }
    this.svgHud.classList.toggle('placement-locked', isPlacementLocked);

    // 2. Doors & Windows — cached so ticks NEVER drop in-flight clicks!
    for (const id of OPENING_IDS) {
      const isOpen = Boolean(state.openings[id]);
      const ctrl = id === 'door_front' ? Boolean(state.doorControl) : false;
      const cacheKey = `${isOpen}:${ctrl}`;
      if (this._lastOpeningKeys[id] !== cacheKey) {
        this._lastOpeningKeys[id] = cacheKey;
        this._renderOpening(id, isOpen, ctrl);
      }
    }

    // 3. Fire Origin / Extinguishment Badge
    if (state.fireRoom && ROOMS[state.fireRoom]) {
      const fp = ROOMS[state.fireRoom].firePos;
      this.fireBadgeGroup.setAttribute('transform', `translate(${fp.x}, ${fp.y})`);
      if (state.extinguished) {
        this.fireBadgeRect.setAttribute('fill', 'rgba(6, 78, 59, 0.94)');
        this.fireBadgeRect.setAttribute('stroke', '#10b981');
        this.fireBadgeText.setAttribute('fill', '#d1fae5');
        this.fireBadgeText.textContent = '✓ EXTINGUISHED';
      } else if (state.flashoverActive) {
        this.fireBadgeRect.setAttribute('fill', 'rgba(153, 27, 27, 0.96)');
        this.fireBadgeRect.setAttribute('stroke', '#facc15');
        this.fireBadgeText.setAttribute('fill', '#fef08a');
        this.fireBadgeText.textContent = '⚡ FLASHOVER!';
      } else if (state.ventLimited) {
        this.fireBadgeRect.setAttribute('fill', 'rgba(120, 53, 15, 0.94)');
        this.fireBadgeRect.setAttribute('stroke', '#fbbf24');
        this.fireBadgeText.setAttribute('fill', '#fef3c7');
        this.fireBadgeText.textContent = '⚠️ VENT-LIMITED';
      } else {
        const knockdown = Math.round(100 - state.rooms[state.fireRoom].fuelHeat);
        this.fireBadgeRect.setAttribute('fill', 'rgba(127, 29, 29, 0.94)');
        this.fireBadgeRect.setAttribute('stroke', '#f97316');
        this.fireBadgeText.setAttribute('fill', '#ffedd5');
        this.fireBadgeText.textContent = knockdown > 18 ? `🔥 FIRE (${knockdown}% KD)` : '🔥 SEAT OF FIRE';
      }
    }

    // 4. Optional Trapped Victim Tenability Indicator
    if (state.victimEnabled && state.victimRoom && ROOMS[state.victimRoom]) {
      const vp = ROOMS[state.victimRoom].victimPos;
      const ten = getVictimTenability(state);
      this.victimGroup.setAttribute('opacity', '1');
      this.victimGroup.setAttribute('transform', `translate(${vp.x}, ${vp.y})`);

      const vColor = ten.level === 'danger' ? '#ef4444' : ten.level === 'caution' ? '#f59e0b' : '#10b981';
      this.victimRing.setAttribute('stroke', vColor);
      this.victimPillBg.setAttribute('stroke', vColor);
      this.victimPillText.setAttribute(
        'fill',
        ten.level === 'danger' ? '#fee2e2' : ten.level === 'caution' ? '#fef3c7' : '#d1fae5'
      );
      this.victimPillText.textContent = `VICTIM: ${ten.label}`;
    } else {
      this.victimGroup.setAttribute('opacity', '0');
    }

    // 5. Routed Supply Hoseline from Engine 51 & Live Crew PPE Tenability Marker
    const hosePts = state.crewHoseRoute && state.crewHoseRoute.length >= 2
      ? state.crewHoseRoute
      : ATTACK_POSITIONS[state.attackPosition]?.hoseRoute || [];

    if (hosePts.length >= 2) {
      const d = hosePts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      this.hoselineShadow.setAttribute('d', d);
      this.hoselinePath.setAttribute('d', d);
      this.hoselinePath.setAttribute('stroke', state.waterFlowing ? '#38bdf8' : '#eab308');
    }

    const cPos = state.crewPos || ATTACK_POSITIONS[state.attackPosition]?.pos || { x: 290, y: 552 };
    const crewX = clamp(cPos.x, 58, VIEWBOX.width - 58);
    const crewY = clamp(cPos.y, 44, VIEWBOX.height - 52);
    const crewTen = getCrewTenability(state);

    this.crewGroup.setAttribute('transform', `translate(${crewX}, ${crewY})`);

    if (crewTen.isInterior && crewTen.level === 'danger') {
      this.crewRing.setAttribute('stroke', '#ef4444');
      this.crewLabelBg.setAttribute('fill', 'rgba(127, 29, 29, 0.96)');
      this.crewLabelBg.setAttribute('stroke', '#ef4444');
      this.crewLabelText.setAttribute('fill', '#fee2e2');
      this.crewLabelText.textContent = `🚨 FF CRITICAL!`;
    } else if (crewTen.isInterior && crewTen.level === 'caution') {
      this.crewRing.setAttribute('stroke', '#f59e0b');
      this.crewLabelBg.setAttribute('fill', 'rgba(120, 53, 15, 0.95)');
      this.crewLabelBg.setAttribute('stroke', '#f59e0b');
      this.crewLabelText.setAttribute('fill', '#fef3c7');
      this.crewLabelText.textContent = `⚠️ ${crewTen.label}`;
    } else if (state.waterFlowing) {
      this.crewRing.setAttribute('stroke', '#38bdf8');
      this.crewLabelBg.setAttribute('fill', '#082f49');
      this.crewLabelBg.setAttribute('stroke', '#38bdf8');
      this.crewLabelText.setAttribute('fill', '#bae6fd');
      this.crewLabelText.textContent = `💧 ${state.gpm} GPM`;
    } else {
      this.crewRing.setAttribute('stroke', crewTen.isInterior ? '#10b981' : '#facc15');
      this.crewLabelBg.setAttribute('fill', '#0f172a');
      this.crewLabelBg.setAttribute('stroke', crewTen.isInterior ? '#10b981' : '#facc15');
      this.crewLabelText.setAttribute('fill', crewTen.isInterior ? '#d1fae5' : '#fef08a');
      this.crewLabelText.textContent = crewTen.isInterior ? `FF SAFE • ${state.gpm}` : `ENG 51 • ${state.gpm}`;
    }
  }

  renderCanvas(state, frameDt) {
    const ctx = this.ctx;
    this.animTime += frameDt;
    ctx.clearRect(0, 0, VIEWBOX.width, VIEWBOX.height);

    this._drawSmokeLayer(ctx, state, frameDt);
    this._drawSteamLayer(ctx, state, frameDt);
    this._drawFire(ctx, state, frameDt);
    this._drawFlowPaths(ctx, state);
    this._drawWaterStream(ctx, state);
  }

  _drawSmokeLayer(ctx, state, frameDt) {
    const motionScale = state.running ? state.speed : 0.2;
    for (const roomId of ROOM_IDS) {
      const smoke = state.rooms[roomId].smoke;
      if (smoke <= 0.5) continue;

      const { x, y, w, h } = ROOMS[roomId].rect;
      const alphaNorm = clamp(smoke / 100, 0, 1);

      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 4, y + 4, w - 8, h - 8);
      ctx.clip();

      ctx.fillStyle = `rgba(180, 185, 195, ${alphaNorm * 0.22})`;
      ctx.fillRect(x, y, w, h);

      for (const p of this.smokeParticles) {
        if (p.roomId !== roomId) continue;
        p.x += p.vx * frameDt * motionScale;
        p.y += p.vy * frameDt * motionScale;
        if (p.x < x + 18 || p.x > x + w - 18) p.vx *= -1;
        if (p.y < y + 18 || p.y > y + h - 18) p.vy *= -1;
        p.x = clamp(p.x, x + 14, x + w - 14);
        p.y = clamp(p.y, y + 14, y + h - 14);

        const pulse = 1 + 0.14 * Math.sin(this.animTime * 1.4 + p.phase);
        const r = p.radius * pulse * (0.65 + 0.45 * alphaNorm);
        const grad = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, r);
        const coreAlpha = alphaNorm * 0.32;
        const smokeRgb = state.rooms[roomId].temp > 300 ? '220, 185, 155' : '195, 205, 218';
        grad.addColorStop(0, `rgba(${smokeRgb}, ${coreAlpha})`);
        grad.addColorStop(0.6, `rgba(${smokeRgb}, ${coreAlpha * 0.45})`);
        grad.addColorStop(1, `rgba(${smokeRgb}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  /**
   * Bright white / ice-blue billowing steam conversion plumes, visually distinct from dark smoke.
   */
  _drawSteamLayer(ctx, state, frameDt) {
    const motionScale = state.running ? state.speed : 0.3;
    for (const roomId of ROOM_IDS) {
      const steam = state.rooms[roomId].steam || 0;
      if (steam <= 1.5) continue;

      const { x, y, w, h } = ROOMS[roomId].rect;
      const norm = clamp(steam / 100, 0, 1);

      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 4, y + 4, w - 8, h - 8);
      ctx.clip();

      for (const p of this.steamParticles) {
        if (p.roomId !== roomId) continue;
        p.x += p.vx * frameDt * motionScale * 1.4;
        p.y += p.vy * frameDt * motionScale * 1.4;
        if (p.x < x + 16 || p.x > x + w - 16) p.vx *= -1;
        if (p.y < y + 16 || p.y > y + h - 16) p.vy *= -1;

        const r = p.radius * (0.75 + 0.55 * norm) * (1 + 0.16 * Math.sin(this.animTime * 2.4 + p.phase));
        const grad = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, r);
        const coreAlpha = norm * 0.46;
        grad.addColorStop(0, `rgba(240, 249, 255, ${coreAlpha})`);
        grad.addColorStop(0.5, `rgba(186, 230, 253, ${coreAlpha * 0.55})`);
        grad.addColorStop(1, 'rgba(186, 230, 253, 0)');

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  _drawFire(ctx, state, frameDt) {
    const fireId = state.fireRoom;
    if (!fireId || !ROOMS[fireId] || state.extinguished) return;

    const fState = state.rooms[fireId];
    if (fState.fireIntensity <= 0.02) return;

    const pos = ROOMS[fireId].firePos;
    const intensity = clamp(fState.fireIntensity, 0.08, 1.0);
    const flashBoost = state.flashoverActive ? 1.25 : 1.0;
    const scale = (0.5 + intensity * 0.85) * flashBoost;
    const t = this.animTime * (state.running ? 8.2 : 3.2);

    ctx.save();
    ctx.translate(pos.x, pos.y);

    const haloR = 72 * scale * (0.94 + 0.06 * Math.sin(t * 1.4));
    const halo = ctx.createRadialGradient(0, -8, 6, 0, -8, haloR);
    halo.addColorStop(0, `rgba(255, 130, 24, ${0.52 * intensity})`);
    halo.addColorStop(0.55, `rgba(239, 68, 68, ${0.26 * intensity})`);
    halo.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, -8, haloR, 0, Math.PI * 2);
    ctx.fill();

    const drawLayer = (w, h, color, phase) => {
      const sway = Math.sin(t + phase) * 5.5 * scale;
      const tipY = -h * scale * (0.92 + 0.1 * Math.cos(t * 1.5 + phase));
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, 14 * scale);
      ctx.bezierCurveTo(-w * scale, 10 * scale, -w * 0.85 * scale, -h * 0.45 * scale, sway, tipY);
      ctx.bezierCurveTo(w * 0.85 * scale, -h * 0.45 * scale, w * scale, 10 * scale, 0, 14 * scale);
      ctx.closePath();
      ctx.fill();
    };

    drawLayer(32, 58, '#dc2626', 0);
    drawLayer(24, 46, '#f97316', 1.1);
    drawLayer(15, 32, '#facc15', 2.2);
    drawLayer(8, 18, '#fffbeb', 3.1);

    const emberSpeedScale = state.running ? state.speed : 0.35;
    for (const e of this.embers) {
      e.progress = (e.progress + e.speed * frameDt * emberSpeedScale * (0.4 + intensity)) % 1;
      const ex = e.offsetX * scale + Math.sin(e.progress * 6 + e.drift) * 6;
      const ey = 8 - e.progress * 74 * scale;
      const alpha = (1 - e.progress) * intensity * 0.9;
      ctx.fillStyle = `rgba(254, 240, 138, ${alpha})`;
      ctx.beginPath();
      ctx.arc(ex, ey, e.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawWaterStream(ctx, state) {
    if (!state.waterFlowing || !state.waterStreamPoints || state.waterStreamPoints.length < 2) return;

    const pts = state.waterStreamPoints;
    const isFog = state.streamPattern === 'fog';
    const animOffset = (this.animTime * 190) % 36;

    ctx.save();
    if (!isFog) {
      // STRAIGHT / SOLID STREAM: tight high-velocity jet + target splash burst
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Outer water sheen
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.48)';
      ctx.lineWidth = state.gpm >= 250 ? 14 : state.gpm <= 125 ? 8 : 11;
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();

      // Bright core stream
      ctx.strokeStyle = '#e0f2fe';
      ctx.lineWidth = state.gpm >= 250 ? 5.5 : 4;
      ctx.setLineDash([18, 10]);
      ctx.lineDashOffset = -animOffset;
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      ctx.setLineDash([]);

      // Impact splash & water droplets at target end
      const end = pts[pts.length - 1];
      const splashR = (22 + 6 * Math.sin(this.animTime * 18)) * (state.gpm / 185);
      const grad = ctx.createRadialGradient(end.x, end.y, 2, end.x, end.y, splashR);
      grad.addColorStop(0, 'rgba(224, 242, 254, 0.85)');
      grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.45)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(end.x, end.y, splashR, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // FOG PATTERN: wide mist cone fanning from nozzle + air-entrainment vortices
      const start = pts[0];
      const end = pts[pts.length - 1];
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const dist = Math.hypot(end.x - start.x, end.y - start.y);
      const halfSpread = 0.36; // wide ~41 deg fog cone

      ctx.translate(start.x, start.y);
      ctx.rotate(angle);

      const coneGrad = ctx.createLinearGradient(0, 0, dist, 0);
      coneGrad.addColorStop(0, 'rgba(224, 242, 254, 0.78)');
      coneGrad.addColorStop(0.55, 'rgba(125, 211, 252, 0.42)');
      coneGrad.addColorStop(1, 'rgba(186, 230, 253, 0.14)');

      ctx.fillStyle = coneGrad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(dist, -Math.tan(halfSpread) * dist);
      ctx.lineTo(dist, Math.tan(halfSpread) * dist);
      ctx.closePath();
      ctx.fill();

      // Animated mist streak lines inside fog cone
      ctx.strokeStyle = 'rgba(240, 249, 255, 0.7)';
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 14]);
      ctx.lineDashOffset = -animOffset;
      for (const frac of [-0.26, -0.13, 0, 0.13, 0.26]) {
        ctx.beginPath();
        ctx.moveTo(8, 0);
        ctx.lineTo(dist, Math.tan(frac) * dist);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  _drawFlowPaths(ctx, state) {
    if (!state.flowPaths || state.flowPaths.length === 0 || state.extinguished) return;
    const animOffset = (this.animTime * (state.running ? 76 * state.speed : 32)) % 46;

    for (const fp of state.flowPaths) {
      if (fp.points.length < 2) continue;
      const alphaScale = fp.choked ? 0.38 : 1.0;

      if (fp.role === 'intake') {
        const reversed = [...fp.points].reverse();
        this._drawArrowPolyline(ctx, reversed, {
          color: `rgba(56, 189, 248, ${alphaScale})`,
          glow: `rgba(56, 189, 248, ${0.32 * alphaScale})`,
          offset: animOffset,
          lateralShift: 0,
        });
      } else if (fp.role === 'exhaust') {
        this._drawArrowPolyline(ctx, fp.points, {
          color: `rgba(251, 191, 36, ${alphaScale})`,
          coreColor: `rgba(255, 251, 235, ${alphaScale})`,
          glow: `rgba(251, 191, 36, ${0.35 * alphaScale})`,
          offset: animOffset,
          lateralShift: 0,
        });
      } else {
        const reversed = [...fp.points].reverse();
        this._drawArrowPolyline(ctx, reversed, {
          color: `rgba(56, 189, 248, ${alphaScale})`,
          glow: `rgba(56, 189, 248, ${0.28 * alphaScale})`,
          offset: animOffset,
          lateralShift: 9,
        });
        this._drawArrowPolyline(ctx, fp.points, {
          color: `rgba(251, 191, 36, ${alphaScale})`,
          coreColor: `rgba(255, 251, 235, ${alphaScale})`,
          glow: `rgba(251, 191, 36, ${0.32 * alphaScale})`,
          offset: animOffset,
          lateralShift: 9,
        });
      }
    }
  }

  _drawArrowPolyline(ctx, rawPoints, { color, coreColor = null, glow, offset, lateralShift }) {
    const pts = rawPoints.map((p, idx) => {
      if (!lateralShift) return p;
      const prev = rawPoints[Math.max(0, idx - 1)];
      const next = rawPoints[Math.min(rawPoints.length - 1, idx + 1)];
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      return { x: p.x + (-dy / len) * lateralShift, y: p.y + (dx / len) * lateralShift };
    });

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.strokeStyle = glow;
    ctx.lineWidth = 9;
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 3.2;
    ctx.setLineDash([12, 14]);
    ctx.lineDashOffset = -offset;
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
    ctx.setLineDash([]);

    const spacing = 46;
    let distAcc = offset;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen < 1) continue;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);

      let d = distAcc;
      while (d < segLen) {
        const t = d / segLen;
        this._drawChevron(ctx, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, angle, color, coreColor);
        d += spacing;
      }
      distAcc = d - segLen;
    }
    ctx.restore();
  }

  _drawChevron(ctx, x, y, angle, color, coreColor) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(9.5, 0);
    ctx.lineTo(-6, -7.5);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-6, 7.5);
    ctx.closePath();
    ctx.fill();

    if (coreColor) {
      ctx.fillStyle = coreColor;
      ctx.beginPath();
      ctx.moveTo(5.5, 0);
      ctx.lineTo(-3, -3.8);
      ctx.lineTo(-1, 0);
      ctx.lineTo(-3, 3.8);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
}
