/**
 * Hybrid 3-layer Floor Plan Renderer:
 *   Layer 1 (svgBase): Yard, Meeting Spot, room floor tints, architectural furniture, walls
 *   Layer 2 (canvasFx): Smooth 60fps smoke plumes, crackling flames, embers, animated flow-path arrows
 *   Layer 3 (svgHud): Always-legible room badges, clickable doors/windows, escape trail, kid avatar
 */

import { OPENINGS, OPENING_IDS, OUTSIDE_ZONE, ROOMS, ROOM_IDS, VIEWBOX } from './config.js';
import { clamp, getRoomStatus } from './physics.js';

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

/**
 * Computes smooth room floor fill color from cool blue-slate -> smoky amber -> vivid orange-red.
 */
function getRoomFloorColor(roomState) {
  const tHeat = clamp((roomState.temp - 80) / 720, 0, 1);
  const tSmoke = clamp(roomState.smoke / 100, 0, 1);

  // Base cool dark slate-blue: rgb(22, 35, 56)
  // Smoky haze mid-tone: rgb(58, 52, 46)
  // Hot danger crimson-orange: rgb(168, 42, 24)
  let r = 22 + tSmoke * 38;
  let g = 35 + tSmoke * 17;
  let b = 56 - tSmoke * 14;

  r = r + (175 - r) * Math.pow(tHeat, 0.85);
  g = g + (48 - g) * Math.pow(tHeat, 0.9);
  b = b + (22 - b) * Math.pow(tHeat, 0.8);

  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

export class FloorPlanRenderer {
  constructor({ svgBase, canvasFx, svgHud, onToggleOpening, onRoomClick }) {
    this.svgBase = svgBase;
    this.canvasFx = canvasFx;
    this.ctx = canvasFx.getContext('2d');
    this.svgHud = svgHud;
    this.onToggleOpening = onToggleOpening;
    this.onRoomClick = onRoomClick;

    this.roomNodes = {};
    this.openingNodes = {};
    this._lastOpeningStates = {};
    this.roomHitGroup = null;
    this.smokeParticles = [];
    this.embers = [];
    this.animTime = 0;

    this._initParticles();
    this._buildStaticBase();
    this._buildHudLayer();
    this.resizeCanvas();
  }

  _initParticles() {
    // Pre-seed deterministic-feeling organic smoke puffs for each room
    this.smokeParticles = [];
    for (const roomId of ROOM_IDS) {
      const { x, y, w, h } = ROOMS[roomId].rect;
      const count = 20;
      for (let i = 0; i < count; i++) {
        this.smokeParticles.push({
          roomId,
          x: x + 28 + ((i * 73) % Math.max(1, w - 56)),
          y: y + 28 + ((i * 47) % Math.max(1, h - 56)),
          vx: ((i % 2 === 0 ? 1 : -1) * (6 + (i % 5) * 3)),
          vy: ((i % 3 === 0 ? 1 : -1) * (4 + (i % 4) * 2.5)),
          radius: 34 + (i % 5) * 12,
          phase: (i * 0.9) % (Math.PI * 2),
        });
      }
    }

    // Fire embers
    this.embers = [];
    for (let i = 0; i < 24; i++) {
      this.embers.push({
        offsetX: ((i * 19) % 44) - 22,
        progress: (i / 24),
        speed: 0.45 + (i % 5) * 0.14,
        drift: ((i % 2 === 0 ? 1 : -1) * (8 + (i % 4) * 4)),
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

    // Defs for subtle depth and soft yard gradient
    const defs = svgEl('defs');
    const yardGrad = svgEl('linearGradient', { id: 'yardGrad', x1: '0', y1: '0', x2: '0', y2: '1' });
    yardGrad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#0b1420' }));
    yardGrad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#0d1d24' }));
    defs.appendChild(yardGrad);
    svg.appendChild(defs);

    // Outdoor lawn background
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: VIEWBOX.width, height: VIEWBOX.height, fill: 'url(#yardGrad)' }));

    // Front Yard subtle ground divider & walkway from Front Door to Meeting Spot
    svg.appendChild(svgEl('rect', { x: 0, y: 512, width: VIEWBOX.width, height: 128, fill: '#0e1f24' }));
    // Stone walkway path
    svg.appendChild(
      svgEl('path', {
        d: 'M 262 508 L 318 508 L 318 564 L 622 564 L 622 598 L 262 598 Z',
        fill: '#1b2b38',
        stroke: '#2c4254',
        'stroke-width': 2,
      })
    );
    // Subtle yard label positioned cleanly along bottom lawn (zero overlap with Front Door pill)
    svg.appendChild(
      svgEl(
        'text',
        {
          x: 446,
          y: 626,
          'text-anchor': 'middle',
          fill: '#64748b',
          'font-size': 12.5,
          'font-weight': 700,
          'letter-spacing': '0.12em',
        },
        'FRONT YARD • SAFE OUTSIDE AIR'
      )
    );

    // Family Meeting Spot (Big Oak Tree + Mailbox + Safe Zone Ring)
    const ms = OUTSIDE_ZONE.meetingSpot;
    const msGroup = svgEl('g', { id: 'meeting-spot-group' });
    msGroup.appendChild(
      svgEl('ellipse', {
        cx: ms.x,
        cy: ms.y + 4,
        rx: 106,
        ry: 44,
        fill: 'rgba(16, 185, 129, 0.12)',
        stroke: '#10b981',
        'stroke-width': 2.5,
        'stroke-dasharray': '7 5',
      })
    );
    // Stylized Oak Tree (right side of Meeting Spot)
    msGroup.appendChild(svgEl('rect', { x: ms.x + 42, y: ms.y - 6, width: 14, height: 32, rx: 3, fill: '#784c2b' }));
    msGroup.appendChild(svgEl('circle', { cx: ms.x + 49, cy: ms.y - 18, r: 22, fill: '#15803d' }));
    msGroup.appendChild(svgEl('circle', { cx: ms.x + 34, cy: ms.y - 10, r: 16, fill: '#16a34a' }));
    msGroup.appendChild(svgEl('circle', { cx: ms.x + 64, cy: ms.y - 10, r: 16, fill: '#15803d' }));
    // Stylized Mailbox
    msGroup.appendChild(svgEl('rect', { x: ms.x + 6, y: ms.y - 4, width: 6, height: 28, fill: '#94a3b8' }));
    msGroup.appendChild(svgEl('rect', { x: ms.x - 6, y: ms.y - 16, width: 26, height: 15, rx: 5, fill: '#38bdf8' }));
    msGroup.appendChild(svgEl('rect', { x: ms.x + 14, y: ms.y - 22, width: 4, height: 10, fill: '#ef4444' }));
    // Meeting Spot label cleanly below ring and escaped player pill
    msGroup.appendChild(
      svgEl(
        'text',
        {
          x: ms.x + 4,
          y: ms.y + 58,
          'text-anchor': 'middle',
          fill: '#34d399',
          'font-size': 13.5,
          'font-weight': 800,
          'letter-spacing': '0.07em',
        },
        '★ FAMILY MEETING SPOT'
      )
    );
    svg.appendChild(msGroup);

    // House Drop Shadow
    svg.appendChild(
      svgEl('rect', {
        x: 72,
        y: 34,
        width: 778,
        height: 478,
        rx: 6,
        fill: '#060a13',
        opacity: 0.7,
      })
    );

    // Room Floor Rectangles (updated dynamically with heat/smoke tint)
    for (const id of ROOM_IDS) {
      const r = ROOMS[id].rect;
      const floorRect = svgEl('rect', {
        id: `floor-${id}`,
        x: r.x,
        y: r.y,
        width: r.w,
        height: r.h,
        fill: '#162338',
      });
      svg.appendChild(floorRect);
      this.roomNodes[id] = { floorRect };
    }

    // Subtle Architectural Furniture Silhouettes (immediately recognizable for kids!)
    this._drawFurniture(svg);

    // Crisp Structural Walls with genuine cutouts for every Door & Window
    this._drawWalls(svg);
  }

  _drawFurniture(svg) {
    const furn = svgEl('g', { opacity: 0.32, stroke: '#94a3b8', 'stroke-width': 2, fill: '#1e293b' });

    // Bedroom A: Bed (top-left) + pillow + nightstand
    furn.appendChild(svgEl('rect', { x: 96, y: 54, width: 92, height: 64, rx: 6 }));
    furn.appendChild(svgEl('rect', { x: 102, y: 62, width: 22, height: 48, rx: 4, fill: '#334155' }));
    furn.appendChild(svgEl('line', { x1: 138, y1: 54, x2: 138, y2: 118 }));
    furn.appendChild(svgEl('rect', { x: 96, y: 126, width: 28, height: 24, rx: 4 }));

    // Kitchen: Countertop along top & right + 4-burner Stove + Island
    furn.appendChild(svgEl('rect', { x: 454, y: 48, width: 374, height: 34, rx: 3 }));
    furn.appendChild(svgEl('rect', { x: 794, y: 82, width: 34, height: 50, rx: 3 }));
    // Stove burners (near Kitchen fire origin)
    furn.appendChild(svgEl('rect', { x: 660, y: 162, width: 72, height: 54, rx: 6, fill: '#273449' }));
    const burners = [
      [679, 178],
      [713, 178],
      [679, 200],
      [713, 200],
    ];
    for (const [bx, by] of burners) {
      furn.appendChild(svgEl('circle', { cx: bx, cy: by, r: 8, fill: 'none', stroke: '#cbd5e1', 'stroke-width': 1.8 }));
    }

    // Living Room / Hallway: Sofa + Coffee Table + Rug
    furn.appendChild(svgEl('rect', { x: 112, y: 312, width: 124, height: 148, rx: 10, fill: '#17253a', stroke: '#475569' }));
    furn.appendChild(svgEl('rect', { x: 124, y: 332, width: 36, height: 108, rx: 7 }));
    furn.appendChild(svgEl('rect', { x: 174, y: 356, width: 42, height: 60, rx: 5 }));

    // Bedroom B: Bed (bottom-right) + pillow + nightstand
    furn.appendChild(svgEl('rect', { x: 728, y: 424, width: 96, height: 66, rx: 6 }));
    furn.appendChild(svgEl('rect', { x: 796, y: 432, width: 22, height: 50, rx: 4, fill: '#334155' }));
    furn.appendChild(svgEl('line', { x1: 780, y1: 424, x2: 780, y2: 490 }));
    furn.appendChild(svgEl('rect', { x: 688, y: 462, width: 30, height: 26, rx: 4 }));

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

    // Top outer wall: (76, 38) -> (846, 38)
    seg(76, 38, 846, 38);

    // Left outer wall: x=76, cutouts at win_bedA (117..195) and win_living (351..429)
    seg(76, 38, 76, 117);
    seg(76, 195, 76, 351);
    seg(76, 429, 76, 508);

    // Right outer wall: x=846, cutouts at win_kitchen (117..195) and win_bedB (351..429)
    seg(846, 38, 846, 117);
    seg(846, 195, 846, 351);
    seg(846, 429, 846, 508);

    // Bottom outer wall: y=508, cutout at door_front (249..331)
    seg(76, 508, 249, 508);
    seg(331, 508, 846, 508);

    // Interior vertical wall (Bedroom A | Kitchen): x=432, y: 38..272
    seg(432, 38, 432, 272);

    // Interior horizontal wall: y=272, cutouts at door_bedA (213..291) & door_kitchen (451..525)
    seg(76, 272, 213, 272);
    seg(291, 272, 451, 272);
    seg(525, 272, 846, 272);

    // Interior vertical wall (Living Room | Bedroom B): x=544, y: 272..508, cutout at door_bedB (351..429)
    seg(544, 272, 544, 351);
    seg(544, 429, 544, 508);

    svg.appendChild(walls);
  }

  _buildHudLayer() {
    const svg = this.svgHud;
    svg.setAttribute('viewBox', `0 0 ${VIEWBOX.width} ${VIEWBOX.height}`);
    svg.innerHTML = '';

    // 1. Clickable room zones (active only before simulation starts)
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

    // 2. Escape route dashed trail (hidden unless player escaped)
    this.escapeRoutePath = svgEl('path', {
      id: 'escape-route-trail',
      d: '',
      fill: 'none',
      stroke: '#34d399',
      'stroke-width': 6,
      'stroke-dasharray': '12 8',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      opacity: 0,
    });
    svg.appendChild(this.escapeRoutePath);

    // 3. Room Titles & Live High-Contrast Telemetry Badges (always legible over smoke!)
    for (const id of ROOM_IDS) {
      const meta = ROOMS[id];
      const bx = meta.badgePos.x;
      const by = meta.badgePos.y;

      const g = svgEl('g', { class: 'room-hud', 'pointer-events': 'none' });

      // Room Name Header
      const titleText = svgEl(
        'text',
        {
          x: bx,
          y: by - 26,
          'text-anchor': 'middle',
          fill: '#f8fafc',
          'font-size': 19,
          'font-weight': 800,
          'letter-spacing': '0.03em',
          class: 'svg-text-shadow',
        },
        meta.name.toUpperCase()
      );
      g.appendChild(titleText);

      // Status Pill Background
      const pillBg = svgEl('rect', {
        x: bx - 104,
        y: by - 14,
        width: 208,
        height: 36,
        rx: 18,
        fill: 'rgba(15, 23, 42, 0.9)',
        stroke: '#10b981',
        'stroke-width': 2.5,
      });
      g.appendChild(pillBg);

      // Status Pill Primary Text (e.g. "70°F • SAFE")
      const pillText = svgEl(
        'text',
        {
          x: bx,
          y: by + 10,
          'text-anchor': 'middle',
          fill: '#ecfdf5',
          'font-size': 18,
          'font-weight': 800,
          class: 'tabular-svg',
        },
        '70°F • SAFE'
      );
      g.appendChild(pillText);

      // Sub-telemetry pill (Smoke % + Oxygen % when relevant)
      const subBg = svgEl('rect', {
        x: bx - 88,
        y: by + 27,
        width: 176,
        height: 24,
        rx: 12,
        fill: 'rgba(15, 23, 42, 0.85)',
        stroke: 'rgba(148, 163, 184, 0.35)',
        'stroke-width': 1.2,
      });
      g.appendChild(subBg);

      const subText = svgEl(
        'text',
        {
          x: bx,
          y: by + 44,
          'text-anchor': 'middle',
          fill: '#cbd5e1',
          'font-size': 13.5,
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

    // 4. Outside Badge
    const outG = svgEl('g', { 'pointer-events': 'none' });
    outG.appendChild(
      svgEl('rect', {
        x: OUTSIDE_ZONE.badgePos.x - 108,
        y: OUTSIDE_ZONE.badgePos.y - 20,
        width: 216,
        height: 42,
        rx: 21,
        fill: 'rgba(15, 23, 42, 0.92)',
        stroke: '#38bdf8',
        'stroke-width': 2.2,
      })
    );
    outG.appendChild(
      svgEl(
        'text',
        {
          x: OUTSIDE_ZONE.badgePos.x,
          y: OUTSIDE_ZONE.badgePos.y + 6,
          'text-anchor': 'middle',
          fill: '#e0f2fe',
          'font-size': 16.5,
          'font-weight': 800,
        },
        '70°F • FRESH AIR'
      )
    );
    svg.appendChild(outG);

    // 5. Fire Origin Label Pill (floats beneath flame)
    this.fireBadgeGroup = svgEl('g', { id: 'fire-badge', 'pointer-events': 'none' });
    this.fireBadgeRect = svgEl('rect', {
      x: -54,
      y: 26,
      width: 108,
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
        y: 43,
        'text-anchor': 'middle',
        fill: '#ffedd5',
        'font-size': 13,
        'font-weight': 800,
      },
      '🔥 FIRE'
    );
    this.fireBadgeGroup.appendChild(this.fireBadgeRect);
    this.fireBadgeGroup.appendChild(this.fireBadgeText);
    svg.appendChild(this.fireBadgeGroup);

    // 6. Player ("YOU") Avatar
    this.playerGroup = svgEl('g', { id: 'player-avatar', 'pointer-events': 'none' });
    this.playerRing = svgEl('circle', {
      cx: 0,
      cy: 0,
      r: 25,
      fill: '#0f172a',
      stroke: '#38bdf8',
      'stroke-width': 3.5,
    });
    // Kid head & shoulders icon (standing vs stay-low)
    this.playerStandIcon = svgEl('g');
    this.playerStandIcon.appendChild(svgEl('circle', { cx: 0, cy: -7, r: 8, fill: '#fde047' }));
    this.playerStandIcon.appendChild(
      svgEl('path', {
        d: 'M -12 13 C -12 2, 12 2, 12 13 Z',
        fill: '#38bdf8',
      })
    );

    this.playerLowIcon = svgEl('g', { opacity: 0 });
    // Crouched crawling silhouette
    this.playerLowIcon.appendChild(svgEl('circle', { cx: 9, cy: 2, r: 6.5, fill: '#fde047' }));
    this.playerLowIcon.appendChild(
      svgEl('path', {
        d: 'M -12 11 L 4 5 L 12 12 L -12 12 Z',
        fill: '#34d399',
      })
    );

    this.playerLabelBg = svgEl('rect', {
      x: -46,
      y: 26,
      width: 92,
      height: 22,
      rx: 11,
      fill: '#0f172a',
      stroke: '#38bdf8',
      'stroke-width': 1.8,
    });
    this.playerLabelText = svgEl(
      'text',
      {
        x: 0,
        y: 41,
        'text-anchor': 'middle',
        fill: '#f8fafc',
        'font-size': 12.5,
        'font-weight': 800,
      },
      'YOU'
    );
    this.playerGroup.appendChild(this.playerRing);
    this.playerGroup.appendChild(this.playerStandIcon);
    this.playerGroup.appendChild(this.playerLowIcon);
    this.playerGroup.appendChild(this.playerLabelBg);
    this.playerGroup.appendChild(this.playerLabelText);
    svg.appendChild(this.playerGroup);

    // 7. Interactive Doors & Windows (highest z-order so clicks never miss!)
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

  /**
   * Renders a single door or window SVG control according to its open/closed state.
   */
  _renderOpening(id, isOpen) {
    const o = OPENINGS[id];
    const g = this.openingNodes[id];
    g.innerHTML = '';
    g.setAttribute('aria-pressed', String(isOpen));
    g.setAttribute('aria-label', `${o.label}: ${isOpen ? 'Open' : 'Closed'}. Click to toggle.`);

    const half = o.span / 2;

    if (o.kind === 'door') {
      if (o.orientation === 'horizontal') {
        // Generous clickable hit box covering doorway + status pill
        g.appendChild(svgEl('rect', { x: o.x - half - 14, y: o.y - 34, width: o.span + 28, height: 74, fill: 'transparent' }));

        if (!isOpen) {
          // CLOSED: Solid reinforced barrier + emerald shield aura & badge
          g.appendChild(
            svgEl('rect', {
              x: o.x - half - 2,
              y: o.y - 9,
              width: o.span + 4,
              height: 18,
              rx: 5,
              fill: 'rgba(16, 185, 129, 0.28)',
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
          // Shield pill
          g.appendChild(
            svgEl('rect', {
              x: o.x - 42,
              y: o.y + 11,
              width: 84,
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
              {
                x: o.x,
                y: o.y + 26,
                'text-anchor': 'middle',
                fill: '#d1fae5',
                'font-size': 11.5,
                'font-weight': 800,
              },
              '🛡️ CLOSED'
            )
          );
        } else {
          // OPEN: Swung inward leaf + dashed arc + OPEN badge
          const hingeX = o.x - half;
          const leafLen = o.span * 0.78;
          const endX = hingeX + leafLen * 0.34;
          const endY = o.y + o.swingDir * leafLen * 0.92;

          // Swing arc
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
          // Door leaf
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
          // Hinge dot
          g.appendChild(svgEl('circle', { cx: hingeX, cy: o.y, r: 4.5, fill: '#fef3c7' }));
          // OPEN pill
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
              {
                x: o.x,
                y: o.y + 26,
                'text-anchor': 'middle',
                fill: '#fef3c7',
                'font-size': 11.5,
                'font-weight': 800,
              },
              'OPEN'
            )
          );
        }
      } else {
        // Vertical interior door (Bedroom B Door)
        g.appendChild(svgEl('rect', { x: o.x - 36, y: o.y - half - 10, width: 72, height: o.span + 20, fill: 'transparent' }));

        if (!isOpen) {
          g.appendChild(
            svgEl('rect', {
              x: o.x - 9,
              y: o.y - half - 2,
              width: 18,
              height: o.span + 4,
              rx: 5,
              fill: 'rgba(16, 185, 129, 0.28)',
            })
          );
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
              x: o.x - 42,
              y: o.y + half + 6,
              width: 84,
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
              {
                x: o.x,
                y: o.y + half + 21,
                'text-anchor': 'middle',
                fill: '#d1fae5',
                'font-size': 11.5,
                'font-weight': 800,
              },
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
              {
                x: o.x,
                y: o.y + half + 21,
                'text-anchor': 'middle',
                fill: '#fef3c7',
                'font-size': 11.5,
                'font-weight': 800,
              },
              'OPEN'
            )
          );
        }
      }
      return;
    }

    // Exterior Windows (vertical on left or right outer walls)
    const dir = o.side === 'left' ? -1 : 1;
    const tagX = o.side === 'left' ? o.x - 38 : o.x + 56;

    // Hit target
    g.appendChild(
      svgEl('rect', {
        x: o.side === 'left' ? 4 : o.x - 16,
        y: o.y - half - 14,
        width: o.side === 'left' ? 92 : 108,
        height: o.span + 28,
        fill: 'transparent',
      })
    );

    if (!isOpen) {
      // Closed double-pane glass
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
      g.appendChild(svgEl('line', { x1: o.x, y1: o.y - half + 4, x2: o.x, y2: o.y + half - 4, stroke: '#93c5fd', 'stroke-width': 1.5 }));
      // Tag
      g.appendChild(
        svgEl('rect', {
          x: tagX - 31,
          y: o.y - 16,
          width: 62,
          height: 32,
          rx: 8,
          fill: 'rgba(15, 23, 42, 0.92)',
          stroke: '#475569',
          'stroke-width': 1.6,
        })
      );
      g.appendChild(
        svgEl(
          'text',
          { x: tagX, y: o.y - 2, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 10, 'font-weight': 800 },
          'WINDOW'
        )
      );
      g.appendChild(
        svgEl(
          'text',
          { x: tagX, y: o.y + 11, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 10.5, 'font-weight': 800 },
          'CLOSED'
        )
      );
    } else {
      // Open casement sashes swung outward + glowing cyan vent opening
      g.appendChild(
        svgEl('line', {
          x1: o.x,
          y1: o.y - half,
          x2: o.x + dir * 20,
          y2: o.y - half - 14,
          stroke: '#38bdf8',
          'stroke-width': 5,
          'stroke-linecap': 'round',
        })
      );
      g.appendChild(
        svgEl('line', {
          x1: o.x,
          y1: o.y + half,
          x2: o.x + dir * 20,
          y2: o.y + half + 14,
          stroke: '#38bdf8',
          'stroke-width': 5,
          'stroke-linecap': 'round',
        })
      );
      // Dashed air gap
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
      // Tag
      g.appendChild(
        svgEl('rect', {
          x: tagX - 31,
          y: o.y - 16,
          width: 62,
          height: 32,
          rx: 8,
          fill: 'rgba(8, 47, 73, 0.95)',
          stroke: '#38bdf8',
          'stroke-width': 2,
        })
      );
      g.appendChild(
        svgEl(
          'text',
          { x: tagX, y: o.y - 2, 'text-anchor': 'middle', fill: '#bae6fd', 'font-size': 10, 'font-weight': 800 },
          'WINDOW'
        )
      );
      g.appendChild(
        svgEl(
          'text',
          { x: tagX, y: o.y + 11, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 11, 'font-weight': 900 },
          'OPEN'
        )
      );
    }
  }

  /**
   * Synchronizes all SVG elements (floor tints, room badges, doors/windows, player, fire label)
   * with the current simulation state.
   */
  updateSvg(state) {
    // 1. Rooms
    for (const id of ROOM_IDS) {
      const rState = state.rooms[id];
      const nodes = this.roomNodes[id];
      const status = getRoomStatus(rState);

      nodes.floorRect.setAttribute('fill', getRoomFloorColor(rState));

      const roundedTemp = Math.round(rState.temp);
      const roundedSmoke = Math.round(rState.smoke);
      const roundedO2 = Math.round(rState.oxygen);

      let strokeColor = '#10b981';
      let textColor = '#ecfdf5';
      if (status.level === 'caution') {
        strokeColor = '#f59e0b';
        textColor = '#fef3c7';
      } else if (status.level === 'danger') {
        strokeColor = '#ef4444';
        textColor = '#fee2e2';
      }

      nodes.pillBg.setAttribute('stroke', strokeColor);
      nodes.pillText.setAttribute('fill', textColor);
      nodes.pillText.textContent = `${roundedTemp}°F • ${status.label}`;

      // Highlight low oxygen in fire room for Smother Cup lesson
      if (id === state.fireRoom && roundedO2 < 50) {
        nodes.subBg.setAttribute('stroke', '#38bdf8');
        nodes.subText.setAttribute('fill', '#7dd3fc');
        nodes.subText.textContent = `Smoke ${roundedSmoke}% • O₂ ${roundedO2}% LOW`;
      } else {
        nodes.subBg.setAttribute('stroke', 'rgba(148, 163, 184, 0.35)');
        nodes.subText.setAttribute('fill', roundedSmoke >= 20 ? '#fde68a' : '#cbd5e1');
        nodes.subText.textContent = `Smoke ${roundedSmoke}% • O₂ ${roundedO2}%`;
      }
    }

    // 1b. Disable room body click targets once simulation has started (only doors/windows stay interactive)
    const isPlacementLocked = Boolean(state.running || state.elapsed > 0);
    if (this.roomHitGroup) {
      this.roomHitGroup.style.pointerEvents = isPlacementLocked ? 'none' : 'auto';
    }
    this.svgHud.classList.toggle('placement-locked', isPlacementLocked);

    // 2. Doors & Windows — ONLY rebuild DOM when an opening's state actually changed
    //    so in-flight mousedown->mouseup clicks are never interrupted by simulation ticks!
    for (const id of OPENING_IDS) {
      const isOpen = Boolean(state.openings[id]);
      if (this._lastOpeningStates[id] !== isOpen) {
        this._lastOpeningStates[id] = isOpen;
        this._renderOpening(id, isOpen);
      }
    }

    // 3. Fire Origin Badge
    if (state.fireRoom && ROOMS[state.fireRoom]) {
      const fp = ROOMS[state.fireRoom].firePos;
      this.fireBadgeGroup.setAttribute('transform', `translate(${fp.x}, ${fp.y})`);
      if (state.oxygenStarved) {
        this.fireBadgeRect.setAttribute('stroke', '#38bdf8');
        this.fireBadgeText.textContent = 'LOW O₂ • SMOLDER';
        this.fireBadgeRect.setAttribute('x', -68);
        this.fireBadgeRect.setAttribute('width', 136);
      } else {
        this.fireBadgeRect.setAttribute('stroke', '#f97316');
        this.fireBadgeText.textContent = '🔥 FIRE ORIGIN';
        this.fireBadgeRect.setAttribute('x', -58);
        this.fireBadgeRect.setAttribute('width', 116);
      }
    }

    // 4. Player ("YOU") Avatar & Stay-Low / Escaped State
    if (state.playerEscaped) {
      const sp = OUTSIDE_ZONE.playerSafePos;
      this.playerGroup.setAttribute('transform', `translate(${sp.x}, ${sp.y})`);
      this.playerRing.setAttribute('stroke', '#10b981');
      this.playerStandIcon.setAttribute('opacity', '1');
      this.playerLowIcon.setAttribute('opacity', '0');
      this.playerLabelBg.setAttribute('stroke', '#10b981');
      this.playerLabelText.textContent = 'YOU • SAFE ✓';

      // Show dashed escape route from origin room (through interior door if used) to Meeting Spot
      const roomMeta = ROOMS[state.playerRoom];
      let pts;
      if (
        state.playerRoom === 'living' &&
        state.playerEscapeMethod === 'front_door' &&
        state.playerMovedThroughDoor &&
        OPENINGS[state.playerMovedThroughDoor] &&
        ROOMS[state.playerOriginRoom]
      ) {
        const originMeta = ROOMS[state.playerOriginRoom];
        const viaDoor = OPENINGS[state.playerMovedThroughDoor];
        pts = [
          { ...originMeta.playerPos },
          { x: viaDoor.x, y: viaDoor.y },
          ...roomMeta.escapeRoute,
        ];
      } else if (state.playerRoom === 'living' && state.playerEscapeMethod === 'window') {
        pts = roomMeta.windowEscapeRoute;
      } else {
        pts = roomMeta.escapeRoute;
      }
      const d = pts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      this.escapeRoutePath.setAttribute('d', d);
      this.escapeRoutePath.setAttribute('opacity', '0.95');
    } else if (state.playerRoom && ROOMS[state.playerRoom]) {
      const pp = ROOMS[state.playerRoom].playerPos;
      this.playerGroup.setAttribute('transform', `translate(${pp.x}, ${pp.y})`);
      this.escapeRoutePath.setAttribute('opacity', '0');

      const stayLow = Boolean(state.playerStayLow);
      this.playerStandIcon.setAttribute('opacity', stayLow ? '0' : '1');
      this.playerLowIcon.setAttribute('opacity', stayLow ? '1' : '0');
      this.playerRing.setAttribute('stroke', stayLow ? '#34d399' : '#38bdf8');
      this.playerLabelBg.setAttribute('stroke', stayLow ? '#34d399' : '#38bdf8');
      this.playerLabelText.textContent = stayLow ? 'STAY LOW!' : 'YOU';
    }
  }

  /**
   * Renders one 60fps animation frame of billowing smoke, flames, embers, and flow-path arrows.
   */
  renderCanvas(state, frameDt) {
    const ctx = this.ctx;
    this.animTime += frameDt;
    ctx.clearRect(0, 0, VIEWBOX.width, VIEWBOX.height);

    // 1. Billowing Smoke Plumes clipped cleanly to each room
    this._drawSmokeLayer(ctx, state, frameDt);

    // 2. Dynamic Fire Flames & Embers in fireRoom
    this._drawFire(ctx, state, frameDt);

    // 3. Animated Flow Path Arrows (Cyan Cool Air IN / Amber-White Hot Smoke OUT)
    this._drawFlowPaths(ctx, state);
  }

  _drawSmokeLayer(ctx, state, frameDt) {
    const motionScale = state.running ? state.speed : 0.25;

    for (const roomId of ROOM_IDS) {
      const smoke = state.rooms[roomId].smoke;
      if (smoke <= 0.5) continue;

      const { x, y, w, h } = ROOMS[roomId].rect;
      const alphaNorm = clamp(smoke / 100, 0, 1);

      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 4, y + 4, w - 8, h - 8);
      ctx.clip();

      // Subtle atmospheric haze base
      ctx.fillStyle = `rgba(218, 224, 232, ${alphaNorm * 0.24})`;
      ctx.fillRect(x, y, w, h);

      // Soft drifting smoke puffs
      for (const p of this.smokeParticles) {
        if (p.roomId !== roomId) continue;

        p.x += p.vx * frameDt * motionScale;
        p.y += p.vy * frameDt * motionScale;

        // Bounce gently inside room boundaries
        if (p.x < x + 18 || p.x > x + w - 18) p.vx *= -1;
        if (p.y < y + 18 || p.y > y + h - 18) p.vy *= -1;
        p.x = clamp(p.x, x + 14, x + w - 14);
        p.y = clamp(p.y, y + 14, y + h - 14);

        const pulse = 1 + 0.14 * Math.sin(this.animTime * 1.4 + p.phase);
        const r = p.radius * pulse * (0.65 + 0.45 * alphaNorm);

        const grad = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, r);
        const coreAlpha = alphaNorm * 0.34;
        // Tint slightly warm amber in hotter rooms
        const isHot = state.rooms[roomId].temp > 260;
        const smokeRgb = isHot ? '235, 205, 175' : '215, 223, 232';
        grad.addColorStop(0, `rgba(${smokeRgb}, ${coreAlpha})`);
        grad.addColorStop(0.55, `rgba(${smokeRgb}, ${coreAlpha * 0.5})`);
        grad.addColorStop(1, `rgba(${smokeRgb}, 0)`);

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
    if (!fireId || !ROOMS[fireId]) return;

    const fState = state.rooms[fireId];
    const pos = ROOMS[fireId].firePos;
    const intensity = clamp(fState.fireIntensity, 0.08, 1.0);
    const scale = 0.52 + intensity * 0.82;
    const t = this.animTime * (state.running ? 7.5 : 3.2);

    ctx.save();
    ctx.translate(pos.x, pos.y);

    // Radiant heat halo
    const haloRadius = 64 * scale * (0.94 + 0.06 * Math.sin(t * 1.3));
    const halo = ctx.createRadialGradient(0, -6, 6, 0, -6, haloRadius);
    halo.addColorStop(0, `rgba(255, 120, 20, ${0.46 * intensity})`);
    halo.addColorStop(0.55, `rgba(239, 68, 68, ${0.22 * intensity})`);
    halo.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, -6, haloRadius, 0, Math.PI * 2);
    ctx.fill();

    // Outer crimson-orange flame
    const drawFlameLayer = (w, h, color, phaseOffset) => {
      const sway = Math.sin(t + phaseOffset) * 5 * scale;
      const tipY = -h * scale * (0.92 + 0.1 * Math.cos(t * 1.4 + phaseOffset));
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, 14 * scale);
      ctx.bezierCurveTo(-w * scale, 10 * scale, -w * 0.85 * scale, -h * 0.45 * scale, sway, tipY);
      ctx.bezierCurveTo(w * 0.85 * scale, -h * 0.45 * scale, w * scale, 10 * scale, 0, 14 * scale);
      ctx.closePath();
      ctx.fill();
    };

    drawFlameLayer(30, 56, '#ea580c', 0);
    drawFlameLayer(22, 44, '#f97316', 1.1);
    drawFlameLayer(14, 30, '#facc15', 2.2);
    drawFlameLayer(7, 17, '#fffbeb', 3.1);

    // Rising glowing embers
    const emberSpeedScale = state.running ? state.speed : 0.35;
    for (const e of this.embers) {
      e.progress = (e.progress + e.speed * frameDt * emberSpeedScale * (0.4 + intensity)) % 1;
      const ex = e.offsetX * scale + Math.sin(e.progress * 6 + e.drift) * 6;
      const ey = 8 - e.progress * 68 * scale;
      const alpha = (1 - e.progress) * intensity * 0.9;
      ctx.fillStyle = `rgba(254, 240, 138, ${alpha})`;
      ctx.beginPath();
      ctx.arc(ex, ey, e.size, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  _drawFlowPaths(ctx, state) {
    if (!state.flowPaths || state.flowPaths.length === 0) return;

    const animOffset = (this.animTime * (state.running ? 78 * state.speed : 34)) % 46;

    for (const fp of state.flowPaths) {
      if (fp.points.length < 2) continue;

      if (fp.role === 'intake') {
        // Cool fresh cyan air rushing IN from outside -> fire!
        const reversed = [...fp.points].reverse();
        this._drawAnimatedArrowPolyline(ctx, reversed, {
          color: '#38bdf8',
          glow: 'rgba(56, 189, 248, 0.35)',
          offset: animOffset,
          lateralShift: 0,
        });
      } else if (fp.role === 'exhaust') {
        // Superheated amber/white smoke rushing OUT from fire -> open window/door!
        this._drawAnimatedArrowPolyline(ctx, fp.points, {
          color: '#fbbf24',
          coreColor: '#fffbeb',
          glow: 'rgba(251, 191, 36, 0.38)',
          offset: animOffset,
          lateralShift: 0,
        });
      } else {
        // Bidirectional single vent: cool cyan low air IN on one lane, hot amber smoke OUT on the other!
        const reversed = [...fp.points].reverse();
        this._drawAnimatedArrowPolyline(ctx, reversed, {
          color: '#38bdf8',
          glow: 'rgba(56, 189, 248, 0.3)',
          offset: animOffset,
          lateralShift: 9,
        });
        this._drawAnimatedArrowPolyline(ctx, fp.points, {
          color: '#fbbf24',
          coreColor: '#fffbeb',
          glow: 'rgba(251, 191, 36, 0.34)',
          offset: animOffset,
          lateralShift: 9,
        });
      }
    }
  }

  _drawAnimatedArrowPolyline(ctx, rawPoints, { color, coreColor = null, glow, offset, lateralShift }) {
    // Shift polyline slightly laterally if needed so bidirectional arrows never collide
    const pts = rawPoints.map((p, idx) => {
      if (!lateralShift) return p;
      const prev = rawPoints[Math.max(0, idx - 1)];
      const next = rawPoints[Math.min(rawPoints.length - 1, idx + 1)];
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      return { x: p.x + nx * lateralShift, y: p.y + ny * lateralShift };
    });

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Soft glowing flow ribbon
    ctx.strokeStyle = glow;
    ctx.lineWidth = 10;
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();

    // Dashed centerline
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.5;
    ctx.setLineDash([12, 14]);
    ctx.lineDashOffset = -offset;
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
    ctx.setLineDash([]);

    // Animated directional chevron arrowheads spaced evenly along path length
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
        const ax = a.x + (b.x - a.x) * t;
        const ay = a.y + (b.y - a.y) * t;
        this._drawChevron(ctx, ax, ay, angle, color, coreColor);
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
    ctx.moveTo(10, 0);
    ctx.lineTo(-6, -8);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-6, 8);
    ctx.closePath();
    ctx.fill();

    if (coreColor) {
      ctx.fillStyle = coreColor;
      ctx.beginPath();
      ctx.moveTo(6, 0);
      ctx.lineTo(-3, -4);
      ctx.lineTo(-1, 0);
      ctx.lineTo(-3, 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
}
