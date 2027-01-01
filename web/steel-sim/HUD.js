/**
 * HUD.js - the readout card and the turret dial beside the scope.
 * Both are drawn on small canvases, only when something on them changes.
 */

import * as THREE from 'three';
import
{
  CARD_SHAPE
}
from './Layout.js';

const FONT = 'system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const CARD_WIDTH = 220; // Drawing units
const CARD_HEIGHT = Math.round(CARD_WIDTH * CARD_SHAPE);
const FOOT = 34; // Height of the bottom line of the card
const DIAL = 200; // Drawing units
const RESET_RADIUS = 0.34; // Of the dial's radius
const PRESS_MS = 130;

// Button positions: angle of the middle of each, counterclockwise from the right
const SIDES = [
  {
    action: 'dialRight',
    label: 'R',
    angle: 0
  },
  {
    action: 'dialUp',
    label: 'U',
    angle: Math.PI / 2
  },
  {
    action: 'dialLeft',
    label: 'L',
    angle: Math.PI
  },
  {
    action: 'dialDown',
    label: 'D',
    angle: -Math.PI / 2
  }
];

export class HUD
{
  constructor(config)
  {
    this.compositionScene = config.compositionScene;
    this.fps = 0;
    this.dial = {
      elevation: '0.0 U',
      windage: '0.0 R',
      units: 'MRAD'
    };
    this.impact = null;
    this.pressed = null;
    this.pressTimer = null;
    this.where = null;

    this.card = this.createPanel(1000);
    this.pad = this.createPanel(1001);
  }

  /** @private A flat canvas on the page */
  createPanel(renderOrder)
  {
    const canvas = document.createElement('canvas');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial(
    {
      map: texture,
      transparent: true,
      premultipliedAlpha: true,
      depthTest: false,
      depthWrite: false
    }));
    texture.premultiplyAlpha = true;
    mesh.renderOrder = renderOrder;
    mesh.frustumCulled = false;
    this.compositionScene.add(mesh);
    return {
      canvas,
      ctx: canvas.getContext('2d'),
      texture,
      mesh
    };
  }

  /**
   * Position everything
   * @param {Object} layout - From pageLayout()
   * @param {number} pageHeight - CSS pixels
   */
  place(layout, pageHeight)
  {
    this.where = layout;
    const density = pageHeight / 2 * Math.min(window.devicePixelRatio || 1, 2);
    const fit = (panel, x, y, width, height, units) =>
    {
      panel.mesh.position.set(x, y, 5);
      panel.mesh.scale.set(width, height, 1);
      // One canvas pixel per screen pixel keeps the text sharp
      const pixels = Math.max(64, Math.round(width * density));
      panel.scale = pixels / units;
      panel.canvas.width = pixels;
      panel.canvas.height = Math.round(pixels * height / width);
      panel.texture.dispose(); // The canvas changed size
    };
    fit(this.card, layout.card.x, layout.card.y, layout.card.width, layout.card.width * CARD_SHAPE, CARD_WIDTH);
    fit(this.pad, layout.dial.x, layout.dial.y, layout.dial.diameter, layout.dial.diameter, DIAL);
    this.drawCard();
    this.drawPad();
  }

  /** @private */
  drawCard()
  {
    if (!this.where) return;
    const
    {
      ctx,
      canvas,
      texture,
      scale
    } = this.card;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    const w = CARD_WIDTH,
      h = CARD_HEIGHT;

    // Plate
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, h - 2, 11);
    ctx.clip();
    const plate = ctx.createLinearGradient(0, 0, 0, h);
    plate.addColorStop(0, '#22272b');
    plate.addColorStop(1, '#14171a');
    ctx.fillStyle = plate;
    ctx.fillRect(0, 0, w, h);

    ctx.textBaseline = 'alphabetic';
    const line = (label, value, y) =>
    {
      ctx.textAlign = 'left';
      ctx.font = `600 13px ${FONT}`;
      ctx.fillStyle = '#98a2a8';
      ctx.fillText(label, 14, y);
      ctx.textAlign = 'right';
      ctx.font = `500 11px ${FONT}`;
      ctx.fillText(this.dial.units, w - 13, y);
      ctx.font = `600 26px ${FONT}`;
      ctx.fillStyle = '#f4f6f5';
      ctx.fillText(value, w - 50, y + 2);
    };
    const row = (h - FOOT) / 2;
    line('Elevation', this.dial.elevation, row * 0.5 + 8);
    line('Windage', this.dial.windage, row * 1.5 + 6);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.fillRect(14, row, w - 28, 1);

    // Bottom line: the call on the last shot, with the frame rate always beside it
    const middle = h - FOOT / 2 + 1;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fillRect(0, h - FOOT, w, FOOT);
    ctx.textBaseline = 'middle';
    if (this.impact)
    {
      const hit = this.impact === 'hit';
      const wide = w - 84;
      ctx.fillStyle = hit ? '#1f8a48' : '#a62c2c';
      ctx.fillRect(0, h - FOOT, wide, FOOT);
      ctx.font = `700 17px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(hit ? 'IMPACT' : 'MISS', wide / 2, middle);
    }
    else
    {
      ctx.font = `600 13px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#98a2a8';
      ctx.fillText('Frame rate', 14, middle);
    }
    ctx.font = `600 15px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#e3e8e7';
    ctx.fillText(`${this.fps} fps`, w - 13, middle);
    ctx.restore();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, h - 2, 11);
    ctx.stroke();
    texture.needsUpdate = true;
  }

  /** @private A turret seen from above: knurled rim, four sides to press, reset in the middle */
  drawPad()
  {
    if (!this.where) return;
    const
    {
      ctx,
      canvas,
      texture,
      scale
    } = this.pad;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    const c = DIAL / 2;
    ctx.translate(c, c);
    const metal = (radius, top, bottom) =>
    {
      const g = ctx.createLinearGradient(0, -radius, 0, radius);
      g.addColorStop(0, top);
      g.addColorStop(1, bottom);
      return g;
    };

    // Rim with cut teeth
    ctx.fillStyle = metal(98, '#4a5157', '#1b1f22');
    ctx.beginPath();
    ctx.arc(0, 0, 98, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < 72; i++)
    {
      const a = i / 72 * Math.PI * 2;
      ctx.moveTo(Math.cos(a) * 91, Math.sin(a) * 91);
      ctx.lineTo(Math.cos(a) * 97.5, Math.sin(a) * 97.5);
    }
    ctx.stroke();

    // Face
    ctx.fillStyle = metal(89, '#2b3135', '#171a1d');
    ctx.beginPath();
    ctx.arc(0, 0, 89, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const inner = 98 * RESET_RADIUS;
    for (const side of SIDES)
    {
      const a = -side.angle; // Canvas Y points down
      if (this.pressed === side.action)
      {
        ctx.fillStyle = 'rgba(214, 72, 52, 0.55)';
        ctx.beginPath();
        ctx.arc(0, 0, 88, a - Math.PI / 4, a + Math.PI / 4);
        ctx.arc(0, 0, inner + 3, a + Math.PI / 4, a - Math.PI / 4, true);
        ctx.fill();
      }
      // Split between this side and the next
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a + Math.PI / 4) * (inner + 3), Math.sin(a + Math.PI / 4) * (inner + 3));
      ctx.lineTo(Math.cos(a + Math.PI / 4) * 88, Math.sin(a + Math.PI / 4) * 88);
      ctx.stroke();

      // Arrow
      ctx.save();
      ctx.rotate(a);
      ctx.strokeStyle = '#dfe4e3';
      ctx.lineWidth = 3.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(73, -9);
      ctx.lineTo(81, 0);
      ctx.lineTo(73, 9);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#f4f6f5';
      ctx.font = `700 25px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(side.label, Math.cos(a) * 55, Math.sin(a) * 55 + 1.5);
    }

    // Reset
    ctx.fillStyle = this.pressed === 'dialReset' ? '#b8432f' : metal(inner, '#3b4247', '#202428');
    ctx.beginPath();
    ctx.arc(0, 0, inner, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = '#f4f6f5';
    ctx.fillStyle = '#f4f6f5';
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.arc(0, 0, 13, -Math.PI * 0.32, Math.PI * 1.35);
    ctx.stroke();
    ctx.beginPath(); // Arrow head at the open end of the circle
    ctx.moveTo(1.5, -16.5);
    ctx.lineTo(-10.5, -17.5);
    ctx.lineTo(-4.5, -6.5);
    ctx.fill();
    texture.needsUpdate = true;
  }

  updateDial(elevationMRAD, windageMRAD, scopeType = 'mrad')
  {
    // Convert to display units using BTK conversion functions
    const moa = scopeType === 'moa';
    const elevation = moa ? btk.Conversions.mradToMoa(elevationMRAD) : elevationMRAD;
    const windage = moa ? btk.Conversions.mradToMoa(windageMRAD) : windageMRAD;
    // Decimal precision: 2 for MOA, 1 for MRAD
    const decimals = moa ? 2 : 1;
    this.dial = {
      elevation: `${Math.abs(elevation).toFixed(decimals)} ${elevation >= 0 ? 'U' : 'D'}`,
      windage: `${Math.abs(windage).toFixed(decimals)} ${windage <= 0 ? 'R' : 'L'}`,
      units: moa ? 'MOA' : 'MRAD'
    };
    this.drawCard();
  }

  /**
   * Update frame rate display
   * @param {number} fps - Frames per second to display
   */
  updateFrameRate(fps)
  {
    const rounded = Math.round(fps);
    if (rounded === this.fps) return;
    this.fps = rounded;
    this.drawCard();
  }

  /**
   * Update impact/miss status display
   * @param {Object|null} impactInfo - Impact information {type: 'hit'|'miss'} or null to clear
   */
  updateImpactStatus(impactInfo)
  {
    const impact = impactInfo?.type ?? null;
    if (impact === this.impact) return;
    this.impact = impact;
    this.drawCard();
  }

  /** Light up a side of the dial for a moment */
  showPress(action)
  {
    clearTimeout(this.pressTimer);
    this.pressTimer = setTimeout(() =>
    {
      this.pressed = null;
      this.drawPad();
    }, PRESS_MS);
    if (this.pressed === action) return;
    this.pressed = action;
    this.drawPad();
  }

  /**
   * Which part of the dial is at a point
   * @param {number} normX - Page X (-aspect to +aspect)
   * @param {number} normY - Page Y (-1 to +1)
   * @returns {string|null} - Action name if hit, null otherwise
   */
  getDialButtonHit(normX, normY)
  {
    if (!this.where) return null;
    const dx = normX - this.where.dial.x,
      dy = normY - this.where.dial.y;
    const r = Math.hypot(dx, dy) / (this.where.dial.diameter / 2);
    if (r > 1.04) return null;
    if (r < RESET_RADIUS) return 'dialReset';
    if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'dialRight' : 'dialLeft';
    return dy > 0 ? 'dialUp' : 'dialDown';
  }

  /** On the readouts, or on the dial or close beside it, where a tap is not meant to fire */
  isOnPanel(normX, normY)
  {
    if (!this.where) return false;
    const
    {
      card,
      dial
    } = this.where;
    if (Math.hypot(normX - dial.x, normY - dial.y) < dial.diameter / 2 * 1.25) return true;
    return Math.abs(normX - card.x) < card.width / 2 && Math.abs(normY - card.y) < card.width * CARD_SHAPE / 2;
  }

  setVisible(visible)
  {
    this.card.mesh.visible = visible;
  }

  dispose()
  {
    clearTimeout(this.pressTimer);
    this.where = null;
    for (const panel of [this.card, this.pad])
    {
      this.compositionScene?.remove(panel.mesh);
      panel.mesh.geometry.dispose();
      panel.mesh.material.dispose();
      panel.texture.dispose();
    }
  }
}
