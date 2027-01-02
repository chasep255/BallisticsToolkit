/**
 * ShotAnalysis - a closer look at the last shot.
 *
 * The range stands still as it was just after the impact. A free camera looks at it from any side,
 * with the path of the bullet drawn through the air and the bullet itself on a slider.
 */

import * as THREE from 'three';
import
{
  Line2
}
from 'three/addons/lines/Line2.js';
import
{
  LineGeometry
}
from 'three/addons/lines/LineGeometry.js';
import
{
  LineMaterial
}
from 'three/addons/lines/LineMaterial.js';
import
{
  Config
}
from './config.js';
import
{
  TONE_GLSL
}
from './ScopeOptics.js';
import
{
  createShooter
}
from './Shooter.js';
import
{
  WindArrows,
  WIND_FASTEST,
  WIND_GRADIENT
}
from './WindArrows.js';

const FOV = 46; // degrees, along the shorter side of the page
const NEAREST = 0.35; // m from the camera to what it turns around
const CLEARANCE = 0.25; // m the camera stays above the ground
const PLAY_SLOWER = 4; // times slower than the real flight
const PLAY_LEAST = 3; // seconds
// The path runs from red at the muzzle velocity through green to blue at this share of it
const SLOWEST = 0.3,
  SLOWEST_HUE = 0.6;

// Pictures drawn after each change. Some drivers now and then skip one, and the last has to stay up.
const DRAWS = 20;
// Wind arrows along the path
const WIND_SIZE = 1.8; // times as large as the ones over the range
const WIND_APART = 0.10; // Least space between two, as a share of the distance to the camera
const WIND_STEP = 0.5; // m, the finest spacing
const WIND_LABELS = [0.1, 0.3, 0.5, 0.7, 0.9, 1]; // Shares of the way that say the speed

const clamp = THREE.MathUtils.clamp;

export class ShotAnalysis
{
  /**
   * @param {Object} options
   * @param {HTMLElement} options.holder - Lies right behind the canvas
   * @param {THREE.WebGLRenderer} options.renderer
   * @param {THREE.Scene} options.scene
   * @param {Object} options.landscape
   * @param {function(number, number): number} options.surfaceAt - Height of the ground with the berms
   * @param {function(THREE.Camera)} options.onView - Called before each picture
   * @param {function()} options.onClose
   */
  constructor({ holder, renderer, scene, landscape, surfaceAt, onView, onClose })
  {
    this.holder = holder;
    this.renderer = renderer;
    this.scene = scene;
    this.landscape = landscape;
    this.surfaceAt = surfaceAt;
    this.onView = onView;
    this.onClose = onClose;
    this.isOpen = false;
    this.showWind = true;
    this.target = new THREE.Vector3(); // What the camera turns around
    this.pointers = new Map();
    this.shade = []; // Each takes away one of the shadows of the shooter
    this.size = new THREE.Vector2();
    this.createPage();
  }

  // ===== PAGE =====

  createPage()
  {
    const root = this.root = document.createElement('div');
    root.className = 'analysis';
    root.hidden = true;
    root.tabIndex = -1; // Takes the focus when it opens, so the space bar plays
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Last shot');
    root.innerHTML = `
      <div class="analysis-marks"></div>
      <div class="analysis-card">
        <div class="analysis-title"></div>
        <dl class="analysis-stats"></dl>
        <div class="analysis-wind">
          <span>Wind, mph</span>
          <div style="background: ${WIND_GRADIENT}"></div>
          ${[0, 1, 2, 3].map(k => `<i>${k * WIND_FASTEST / 3}${k === 3 ? '+' : ''}</i>`).join('')}
        </div>
      </div>
      <button type="button" class="analysis-close" aria-label="Back to shooting">&#10005;</button>
      <div class="analysis-bar">
        <input type="range" min="0" max="1000" step="1" value="1000" aria-label="Time of flight">
        <div class="analysis-row">
          <button type="button" data-do="play">Play</button>
          <button type="button" data-do="impact">Impact</button>
          <button type="button" data-do="path">Whole path</button>
          <button type="button" data-do="wind" aria-pressed="true">Wind</button>
          <output class="analysis-now"></output>
        </div>
      </div>`;
    this.holder.appendChild(root);
    const find = selector => root.querySelector(selector);
    this.marks = find('.analysis-marks');
    this.card = find('.analysis-card');
    this.bar = find('.analysis-bar');
    this.title = find('.analysis-title');
    this.stats = find('.analysis-stats');
    this.slider = find('input');
    this.now = find('.analysis-now');
    this.playButton = find('[data-do="play"]');

    find('.analysis-close').addEventListener('click', () => this.close());
    find('[data-do="impact"]').addEventListener('click', () => this.viewImpact());
    find('[data-do="path"]').addEventListener('click', () => this.viewPath());
    this.windButton = find('[data-do="wind"]');
    this.windScale = find('.analysis-wind');
    this.windButton.addEventListener('click', () =>
    {
      this.showWind = !this.showWind;
      this.windButton.setAttribute('aria-pressed', this.showWind);
      this.windScale.hidden = !this.showWind;
      this.toDraw = DRAWS;
    });
    this.playButton.addEventListener('click', () => this.togglePlay());
    this.slider.addEventListener('input', () =>
    {
      this.stopPlay();
      this.setTime(this.slider.value / 1000 * this.duration);
      this.followBullet();
    });

    // Anywhere else turns the camera. Two fingers zoom.
    root.addEventListener('pointerdown', (e) =>
    {
      if (e.target.closest('button, input')) return;
      e.preventDefault();
      root.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId,
      {
        x: e.clientX,
        y: e.clientY
      });
    });
    root.addEventListener('pointermove', (e) => this.onDrag(e));
    for (const name of ['pointerup', 'pointercancel']) root.addEventListener(name, (e) => this.pointers.delete(e.pointerId));
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.addEventListener('wheel', (e) =>
    {
      e.preventDefault();
      e.stopPropagation();
      this.zoom(Math.exp(clamp(e.deltaY, -100, 100) * 0.0016));
    },
    {
      passive: false
    });
  }

  onDrag(event)
  {
    const last = this.pointers.get(event.pointerId);
    if (!last) return;
    const spread = () =>
    {
      const [a, b] = [...this.pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const two = this.pointers.size === 2;
    const before = two ? spread() : 0;
    const dx = event.clientX - last.x,
      dy = event.clientY - last.y;
    last.x = event.clientX;
    last.y = event.clientY;
    if (two)
    {
      this.zoom(before / Math.max(spread(), 1));
      return;
    }
    if (this.pointers.size > 2) return;
    const turn = 3.2 / this.root.clientHeight;
    this.yaw -= dx * turn;
    this.pitch = clamp(this.pitch + dy * turn, -0.35, 1.5);
    this.toDraw = DRAWS;
  }

  zoom(by)
  {
    this.distance = clamp(this.distance * by, NEAREST, this.farthest);
    this.toDraw = DRAWS;
  }

  /** @returns {boolean} The key was for this view */
  onKey(event)
  {
    const key = event.key.toLowerCase();
    const step = this.duration / (event.shiftKey ? 20 : 200);
    if (key === 'escape' || key === 'a') this.close();
    else if (event.target.matches?.('button') && (key === ' ' || key === 'enter')) return false; // The button takes it
    else if (key === ' ') this.togglePlay();
    else if (key === '+' || key === '=') this.zoom(0.85);
    else if (key === '-' || key === '_') this.zoom(1 / 0.85);
    else if (key === 'arrowleft' || key === 'arrowright')
    {
      this.stopPlay();
      this.setTime(this.time + (key === 'arrowleft' ? -step : step));
      this.followBullet();
    }
    else return false;
    event.preventDefault();
    return true;
  }

  // ===== OPEN AND CLOSE =====

  /**
   * @param {ShotRecord} record
   * @param {Object} options
   * @param {Object|null} options.measured - From ShotRecord.measure()
   * @param {WindField} options.windField - At the moment of the impact
   * @param {boolean} options.moa - Say angles in MOA rather than mils
   * @param {number} options.samples - MSAA
   */
  open(record, { measured, windField, moa, samples })
  {
    this.record = record;
    this.windField = windField;
    this.duration = record.getDuration();
    this.isOpen = true;
    this.playing = false;
    this.playButton.textContent = 'Play';
    this.farthest = Math.max(60, this.reach() * 1.6);

    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, Config.CAMERA_FAR_PLANE);
    this.picture = new THREE.WebGLRenderTarget(4, 4,
    {
      type: THREE.HalfFloatType,
      samples
    });
    this.screen = createScreen(this.picture.texture);
    this.screenCamera = new THREE.Camera();
    this.drawPath();
    this.drawWind();
    this.addShooter();
    this.tell(measured, moa);
    this.root.hidden = false;
    this.root.focus(
    {
      preventScroll: true
    });
    this.viewImpact();
    if (!record.main) this.viewPath();
  }

  close()
  {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.hidden = true;
    this.pointers.clear();
    this.scene.remove(this.things);
    this.landscape.getSurroundings().removeFromParent(); // Kept for next time
    this.discard(this.things);
    this.things = null;
    for (const remove of this.shade.reverse()) remove();
    this.shade = [];
    this.marks.replaceChildren();
    this.markers = [];
    this.picture.dispose();
    this.screen.children[0].geometry.dispose();
    this.screen.children[0].material.dispose();
    this.record = null;
    this.windField = null;
    this.onClose();
  }

  dispose()
  {
    this.onClose = () =>
    {};
    this.close();
    this.root.remove();
  }

  /** The rifle the path comes out of, and the man behind it. He turns up as soon as his model is here. */
  async addShooter()
  {
    const
    {
      things,
      landscape
    } = this;
    try
    {
      const shooter = await createShooter(
      {
        muzzle: this.record.legs[0].points[0],
        groundAt: this.surfaceAt,
        uniforms: landscape.uniforms
      });
      if (this.things !== things)
      {
        this.discard(shooter); // Closed or on another shot by now
        return;
      }
      things.add(shooter);
      this.shade = shooter.userData.shade.map(place => landscape.shadows.addPlace(place));
      landscape.shadows.redraw();
      this.toDraw = DRAWS;
    }
    catch (error)
    {
      console.warn('[ShotAnalysis] No model of the shooter:', error); // The rest works without him
    }
  }

  discard(group)
  {
    group.traverse(object =>
    {
      object.geometry?.dispose();
      object.material?.dispose();
    });
  }

  // ===== THE PATH =====

  /** How far downrange it got, meters */
  reach()
  {
    return Math.max(...this.record.legs.flatMap(leg => leg.points.map(p => -p.z)));
  }

  drawPath()
  {
    const record = this.record;
    this.things = new THREE.Group();
    const fastest = record.legs[0].points[0].v;
    // Colored where it can be seen, and a faint ghost of it where something is in the way
    const line = (points, colors, width, strength, order) =>
    {
      for (const hidden of [true, false])
      {
        const geometry = new LineGeometry();
        geometry.setPositions(points);
        if (colors) geometry.setColors(colors);
        const mesh = new Line2(geometry, new LineMaterial(
        {
          color: colors ? 0xffffff : 0xd8e6f2,
          vertexColors: Boolean(colors),
          linewidth: hidden ? width * 0.6 : width,
          transparent: true,
          opacity: hidden ? strength * 0.22 : strength,
          depthTest: !hidden,
          depthWrite: false
        }));
        mesh.renderOrder = order + (hidden ? 0 : 1);
        mesh.frustumCulled = false;
        this.things.add(mesh);
      }
    };
    const color = new THREE.Color();
    for (const leg of record.legs)
    {
      if (leg.points.length < 2) continue;
      const points = [],
        colors = [];
      for (const p of leg.points)
      {
        points.push(p.x, p.y, p.z);
        color.setHSL(clamp((1 - p.v / fastest) / (1 - SLOWEST), 0, 1) * SLOWEST_HUE, 1, 0.5);
        colors.push(color.r, color.g, color.b);
      }
      line(points, colors, 3.5, 1, 52);
    }
    // Where the crosshair was pointing
    const
    {
      from,
      way
    } = record.aim;
    const far = ((record.main ? -record.main.z : this.reach()) + from.z) / -way.z;
    line([from.x, from.y, from.z, from.x + way.x * far, from.y + way.y * far, from.z + way.z * far], null, 1.8, 0.75, 50);

    this.bullet = createBullet();
    this.things.add(this.bullet);
    this.things.add(this.landscape.getSurroundings());
    this.scene.add(this.things);

    // Names for the places that matter
    this.markers = [];
    const start = record.legs[0].points[0];
    this.addMarker(start, 'Muzzle');
    const first = record.legs[0].points;
    const top = first.reduce((best, p) => p.y > best.y ? p : best, start);
    if (top !== start && top !== first[first.length - 1]) this.addMarker(top, `Highest point, ${yards(-top.z)} yd`);
    const slow = first.find(p => p.v < record.speedOfSound);
    if (slow && slow !== start) this.addMarker(slow, `Below the speed of sound, ${yards(-slow.z)} yd`);
    for (const event of record.events)
    {
      if (event.brushed) continue;
      const after = event.then === 'through' ? ', went through' : event.then === 'bounced' ? ', bounced off' : '';
      this.addMarker(event, event.name + after, event === record.main ? 'main' : '');
    }
    for (const leg of record.legs)
    {
      if (!leg.ended) this.addMarker(leg.points[leg.points.length - 1], leg.shot.alive ? 'Still flying' : 'Flew out of sight');
    }
  }

  /** Arrows over the whole range, and bigger ones along the path with the wind as the bullet went by */
  drawWind()
  {
    this.arrows = new WindArrows(this.things, this.surfaceAt);
    this.windFrom = null; // Where the camera was when they were placed

    // Evenly along the first flight. `step` says at which spacings a place has its turn.
    const points = this.record.legs[0].points;
    this.windPlaces = [];
    let gone = 0,
      next = 0;
    const place = (a, b, share) =>
    {
      const mix = key => a[key] + (b[key] - a[key]) * share;
      return {
        at: new THREE.Vector3(mix('x'), mix('y'), mix('z')),
        wind: new THREE.Vector3(mix('wx'), mix('wy'), mix('wz')),
        along: new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize()
      };
    };
    for (let i = 1; i < points.length; i++)
    {
      const a = points[i - 1],
        b = points[i];
      const long = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      for (; next * WIND_STEP < gone + long; next++)
      {
        this.windPlaces.push(
        {
          ...place(a, b, (next * WIND_STEP - gone) / long),
          step: next === 0 ? Infinity : WIND_STEP * (next & -next) // The largest power of two that divides it
        });
      }
      gone += long;
    }
    for (const share of WIND_LABELS)
    {
      const spot = this.windPlaces[Math.round(share * (this.windPlaces.length - 1))];
      const mph = window.btk.Conversions.mpsToMph(spot.wind.length());
      spot.step = Infinity;
      spot.marker = this.addMarker(spot.at, `${mph.toFixed(1)} mph`, 'wind');
    }
  }

  placeWind()
  {
    const camera = this.camera,
      arrows = this.arrows,
      ray = new THREE.Vector3();
    if (this.windFrom?.equals(camera.position) && this.windShown === this.showWind) return; // Nothing would change
    this.windFrom = camera.position.clone();
    this.windShown = this.showWind;
    arrows.clear();
    // The few with a label first, so they are never the ones left out
    const places = this.showWind ? [...this.windPlaces.filter(p => p.marker), ...this.windPlaces.filter(p => !p.marker)] : [];
    for (const place of places)
    {
      const away = camera.position.distanceTo(place.at);
      // Looking along the path, places far apart end up close together in the picture
      const apart = place.step === Infinity ? Infinity : place.step * ray.subVectors(place.at, camera.position).cross(place.along).length() / away;
      if (apart < away * WIND_APART) continue;
      const tip = arrows.add(place.at, place.wind, away, WIND_SIZE);
      if (tip) place.marker?.at.copy(tip);
    }
    if (this.showWind) arrows.addField(this.windField, camera);
    arrows.finish();
  }

  /** @param {string} [kind] - 'main' for what it hit, 'wind' for a wind speed */
  addMarker(at, text, kind = '')
  {
    const element = document.createElement('div');
    element.className = `analysis-mark ${kind}`;
    element.textContent = text;
    this.marks.appendChild(element);
    const marker = {
      element,
      kind,
      width: 0,
      at: new THREE.Vector3(at.x, at.y, at.z)
    };
    this.markers.push(marker);
    return marker;
  }

  // ===== NUMBERS =====

  tell(measured, moa)
  {
    const
    {
      Conversions
    } = window.btk;
    const record = this.record,
      main = record.main;
    const first = record.legs[0].points[0];
    const end = main ?? record.at(this.duration);
    const inches = meters => `${Math.abs(Conversions.metersToInches(meters)).toFixed(1)} in`;
    const angle = (meters, range) => moa ?
      `${Math.abs(Conversions.radiansToMoa(meters / range)).toFixed(1)} MOA` :
      `${Math.abs(meters / range * 1000).toFixed(2)} mil`;
    const rows = [];
    const row = (name, value) => rows.push([name, value]);

    this.title.textContent = main ? `${main.hit ? 'Hit' : 'Miss'}: ${main.name.toLowerCase()} at ${yards(-main.z)} yd` : 'Nothing hit';
    row('Time of flight', `${(main?.t ?? this.duration).toFixed(2)} s`);
    row('Speed', `${speed(first.v)} to ${speed(end.v)} fps`);
    row(main ? 'Mach at impact' : 'Mach at the end', (end.v / record.speedOfSound).toFixed(2));
    row('Energy', `${energy(record.energyAt(first.v))} to ${energy(record.energyAt(end.v))} ft-lb`);
    if (main)
    {
      const off = record.offAim(main);
      const place = (meters, more, less) => `${inches(meters)} ${meters >= 0 ? more : less} (${angle(meters, off.range)})`.replaceAll(' ', '\u00a0'); // Kept on one line
      row('From crosshair', `${place(off.right, 'right', 'left')}, ${place(off.up, 'high', 'low')}`);
      if (measured && main === record.events[0])
      {
        row('Drop from bore', `${inches(measured.drop)} (${angle(measured.drop, -main.z)})`);
        row('Wind drift', place(measured.windRight, 'right', 'left'));
        const cross = record.crosswind(main.t);
        row('Crosswind, avg', `${Math.abs(Conversions.mpsToMph(cross)).toFixed(1)} mph from the ${cross >= 0 ? 'left' : 'right'}`);
      }
    }
    this.stats.replaceChildren(...rows.flatMap(([name, value]) =>
    {
      const dt = document.createElement('dt'),
        dd = document.createElement('dd');
      dt.textContent = name;
      dd.textContent = value;
      return [dt, dd];
    }));
  }

  // ===== VIEWS =====

  setTime(time)
  {
    this.time = clamp(time, 0, this.duration);
    const at = this.at = this.record.at(this.time);
    this.slider.value = Math.round(this.time / this.duration * 1000);
    this.now.textContent = `${this.time.toFixed(2)} s, ${yards(-at.z)} yd, ${speed(at.v)} fps`;
    this.toDraw = DRAWS;
  }

  followBullet()
  {
    // From the view of the whole path, go to the bullet
    if (this.wide)
    {
      this.wide = false;
      this.yaw = 0.7;
      this.pitch = 0.2;
      this.distance = 5;
    }
    this.target.set(this.at.x, this.at.y, this.at.z);
    this.toDraw = DRAWS;
  }

  viewImpact()
  {
    this.stopPlay();
    this.setTime(this.record.main?.t ?? this.duration);
    this.wide = false;
    this.target.set(this.at.x, this.at.y, this.at.z);
    this.yaw = 0.6;
    this.pitch = 0.2;
    this.distance = 4;
    this.toDraw = DRAWS;
  }

  /** From the side and above, far enough back to fit it all in */
  viewPath()
  {
    this.stopPlay();
    const end = this.record.main ?? this.at;
    const start = this.record.legs[0].points[0];
    this.wide = true;
    this.target.set((start.x + end.x) / 2, (start.y + end.y) / 2, (start.z + end.z) / 2);
    const long = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    // High enough to see which way the wind arrows point. An upright page has more room along the range.
    const upright = this.getAspect() < 1;
    this.yaw = upright ? 0.4 : 0.95;
    this.pitch = upright ? 0.8 : 0.55;
    this.distance = clamp(long * (upright ? 0.8 / this.getFreeView().share : 0.95), 4, this.farthest);
    this.toDraw = DRAWS;
  }

  togglePlay()
  {
    if (this.playing)
    {
      this.stopPlay();
      return;
    }
    // From the beginning, unless it was left somewhere along the way
    const close = time => Math.abs(this.time - time) < this.duration * 0.03;
    if (close(this.duration) || (this.record.main && close(this.record.main.t))) this.setTime(0);
    this.playing = true;
    this.playButton.textContent = 'Pause';
    this.lastTick = null;
    if (!this.wide) this.followBullet();
  }

  stopPlay()
  {
    this.playing = false;
    this.playButton.textContent = 'Play';
  }

  // ===== DRAWING =====

  getAspect()
  {
    this.renderer.getSize(this.size);
    return this.size.x / this.size.y;
  }

  /** Where the page is free from top to bottom: its middle in pixels, and its share of the height */
  getFreeView()
  {
    const high = this.root.clientHeight;
    // Beside a narrow card there is room enough
    const top = this.card.offsetWidth > this.root.clientWidth * 0.6 ? this.card.offsetTop + this.card.offsetHeight : 0;
    const bottom = top > 0 ? this.bar.offsetTop : high;
    return {
      middle: (top + bottom) / 2,
      share: Math.max(0.3, (bottom - top) / high)
    };
  }

  resize()
  {
    this.toDraw = DRAWS;
  }

  /** Called every frame. Soon after the last change nothing more is drawn, which spares the battery. */
  render()
  {
    if (this.playing)
    {
      const now = performance.now();
      const dt = Math.min(0.1, (now - (this.lastTick ?? now)) / 1000);
      this.lastTick = now;
      this.setTime(this.time + dt * Math.min(1 / PLAY_SLOWER, this.duration / PLAY_LEAST));
      if (!this.wide) this.followBullet();
      if (this.time >= this.duration) this.stopPlay();
    }
    if (this.toDraw === 0) return;
    this.toDraw--;

    const renderer = this.renderer,
      camera = this.camera;
    const aspect = this.getAspect();
    const ratio = renderer.getPixelRatio();
    const width = Math.round(this.size.x * ratio),
      height = Math.round(this.size.y * ratio);
    if (this.picture.width !== width || this.picture.height !== height) this.picture.setSize(width, height);

    camera.aspect = aspect;
    camera.fov = aspect >= 1 ? FOV : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(FOV / 2)) / aspect));
    const flat = Math.cos(this.pitch) * this.distance;
    camera.position.set(this.target.x + Math.sin(this.yaw) * flat, this.target.y + Math.sin(this.pitch) * this.distance, this.target.z + Math.cos(this.yaw) * flat);
    camera.position.y = Math.max(camera.position.y, this.surfaceAt(camera.position.x, camera.position.z) + CLEARANCE);
    camera.near = clamp(this.distance * 0.04, 0.03, 1);
    // In the middle of what the numbers and buttons leave free
    const free = this.getFreeView();
    camera.setViewOffset(this.size.x, this.size.y, 0, this.size.y / 2 - free.middle, this.size.x, this.size.y); // Updates the projection too
    camera.lookAt(this.target);
    camera.updateMatrixWorld();

    // Larger than life, so it shows from anywhere
    const at = this.at;
    this.bullet.position.set(at.x, at.y, at.z);
    this.bullet.quaternion.setFromUnitVectors(UP, this.way ? this.way.set(...at.way) : (this.way = new THREE.Vector3(...at.way)));
    this.bullet.scale.setScalar(Math.max(this.record.bullet.length, camera.position.distanceTo(this.bullet.position) * 0.045));

    this.placeWind();
    this.onView(camera);
    this.landscape.vegetation.prepareRound(camera);
    renderer.setRenderTarget(this.picture);
    renderer.clear();
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(null);
    renderer.getContext().flush(); // See Scope.render()
    renderer.clear();
    renderer.render(this.screen, this.screenCamera);
    this.placeMarkers();
  }

  placeMarkers()
  {
    const wide = this.root.clientWidth,
      high = this.root.clientHeight;
    const p = new THREE.Vector3();
    const taken = [];
    // The main one first, so others make room for it, and the wind last
    const rank = marker => ['main', '', 'wind'].indexOf(marker.kind);
    const inOrder = this.markers.filter(m => this.showWind || m.kind !== 'wind').sort((a, b) => rank(a) - rank(b));
    for (const marker of this.markers) marker.element.hidden = true;
    for (const marker of inOrder)
    {
      p.copy(marker.at).project(this.camera);
      const x = (p.x + 1) / 2 * wide,
        y = (1 - p.y) / 2 * high;
      const shown = p.z < 1 && x > 0 && x < wide && y > 0 && y < high && !taken.some(t => Math.abs(t.x - x) < 90 && Math.abs(t.y - y) < 24);
      marker.element.hidden = !shown;
      if (!shown) continue;
      taken.push(
      {
        x,
        y
      });
      marker.width ||= marker.element.offsetWidth;
      const left = x + marker.width > wide && x > marker.width; // No room on the right
      marker.element.classList.toggle('left', left);
      const room = wide - x - 4;
      marker.element.style.maxWidth = !left && room < marker.width ? `${room}px` : ''; // Nor on the left: in two lines
      marker.element.classList.toggle('tight', !left && room < marker.width);
      marker.element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
  }
}

const UP = new THREE.Vector3(0, 1, 0);

function yards(meters)
{
  return Math.round(window.btk.Conversions.metersToYards(meters)).toLocaleString('en-US');
}

function speed(mps)
{
  return Math.round(window.btk.Conversions.mpsToFps(mps)).toLocaleString('en-US');
}

function energy(joules)
{
  return Math.round(window.btk.Conversions.joulesToFootPounds(joules)).toLocaleString('en-US');
}

/** A boat tail bullet one unit long, pointing up the Y axis */
function createBullet()
{
  const outline = [[0, 0], [0.095, 0], [0.122, 0.14], [0.122, 0.48], [0.108, 0.64], [0.075, 0.80], [0.035, 0.94], [0.012, 1], [0, 1]];
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(outline.map(p => new THREE.Vector2(p[0], p[1] - 0.5)), 24), new THREE.MeshStandardMaterial(
  {
    color: 0xb8723a,
    roughness: 0.28,
    metalness: 1.0
  }));
  mesh.frustumCulled = false;
  return mesh;
}

/** Puts the finished picture on the page with the same exposure as the scope */
function createScreen(texture)
{
  const screen = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial(
  {
    uniforms:
    {
      uPicture:
      {
        value: texture
      }
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      varying vec2 vUv;
      uniform sampler2D uPicture;
      ${TONE_GLSL}
      void main() {
        gl_FragColor = vec4(grade(film(texture2D(uPicture, vUv).rgb)), 1.0);
        #include <colorspace_fragment>
      }
    `,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  }));
  mesh.frustumCulled = false;
  screen.add(mesh);
  return screen;
}
