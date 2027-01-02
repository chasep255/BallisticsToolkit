// shot-analysis.js - A closer look at one shot.
//
// The range stands still as it was when the shot was fired. A free camera looks at it from any
// side, with the path of the bullet drawn through the air, the wind it flew through, and the
// bullet itself on a slider. On the target it shows what made up the miss.

import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { getBTK } from '../core/btk.js';
import { finishPicture } from './light.js';
import { createShooter } from './shooter.js';
import { WIND_FASTEST, WIND_GRADIENT, WindArrows } from './wind-arrows.js';

const FOV = 46; // degrees, along the shorter side of the picture
const FAR = 12000; // yards
const NEAREST = 0.35; // yards from the camera to what it turns around
const CLEARANCE = 0.25; // yards the camera stays above the ground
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
const WIND_STEP = 0.5; // yards, the finest spacing
const WIND_LABELS = [0.1, 0.3, 0.5, 0.7, 0.9]; // Shares of the way that say the speed
const PARTS = { rifle: 0xffa03c, wind: 0x35b8ff }; // On the target: what moved the shot off the aim
const INCHES = 36; // in a yard
const UP = new THREE.Vector3(0, 1, 0);

const clamp = THREE.MathUtils.clamp;
const whole = (value) => Math.round(value).toLocaleString('en-US');

export class ShotAnalysis
{
  /**
   * @param {Object} options
   * @param {HTMLCanvasElement} options.canvas - The view lies over it
   * @param {THREE.WebGLRenderer} options.renderer
   * @param {THREE.Scene} options.scene
   * @param {EnvironmentRenderer} options.environment
   * @param {number} options.samples - MSAA
   * @param {number} options.frameSize - Of the target, yards
   * @param {function()} options.onClose
   */
  constructor({ canvas, renderer, scene, environment, samples, frameSize, onClose })
  {
    this.canvas = canvas;
    this.renderer = renderer;
    this.scene = scene;
    this.environment = environment;
    this.surfaceAt = (x, z) => environment.terrain.surfaceAt(x, z);
    this.samples = samples;
    this.frameSize = frameSize;
    this.onClose = onClose;
    this.isOpen = false;
    this.showWind = true;
    this.target = new THREE.Vector3(); // What the camera turns around
    this.pointers = new Map();
    this.size = new THREE.Vector2();
    this.onResize = () => this.fit();
    window.addEventListener('resize', this.onResize);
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
    root.setAttribute('aria-label', 'Shot analysis');
    root.innerHTML = `
      <div class="analysis-marks"></div>
      <div class="analysis-card">
        <button type="button" class="analysis-title" aria-expanded="false"></button>
        <dl class="analysis-stats"></dl>
        <div class="analysis-wind">
          <span>Wind, mph</span>
          <div style="background: ${WIND_GRADIENT}"></div>
          ${[0, 1, 2, 3].map(k => `<i>${k * WIND_FASTEST / 3}${k === 3 ? '+' : ''}</i>`).join('')}
        </div>
      </div>
      <button type="button" class="analysis-close" aria-label="Back to the match">&#10005;</button>
      <div class="analysis-bar">
        <input type="range" min="0" max="1000" step="1" value="1000" aria-label="Time of flight">
        <div class="analysis-row">
          <button type="button" data-do="play">Play</button>
          <button type="button" data-do="impact">Target</button>
          <button type="button" data-do="path">Whole path</button>
          <button type="button" data-do="wind" aria-pressed="true">Wind</button>
          <output class="analysis-now"></output>
        </div>
      </div>`;
    this.canvas.parentElement.appendChild(root);
    const find = selector => root.querySelector(selector);
    this.marks = find('.analysis-marks');
    this.card = find('.analysis-card');
    this.bar = find('.analysis-bar');
    this.title = find('.analysis-title');
    this.stats = find('.analysis-stats');
    this.slider = find('input');
    this.now = find('.analysis-now');
    this.playButton = find('[data-do="play"]');
    this.windButton = find('[data-do="wind"]');
    this.windScale = find('.analysis-wind');

    // Where there is no room for the numbers, they are behind the title
    this.title.addEventListener('click', () => this.title.setAttribute('aria-expanded', this.card.classList.toggle('open')));
    find('.analysis-close').addEventListener('click', () => this.close());
    find('[data-do="impact"]').addEventListener('click', () => this.viewImpact());
    find('[data-do="path"]').addEventListener('click', () => this.viewPath());
    this.playButton.addEventListener('click', () => this.togglePlay());
    this.windButton.addEventListener('click', () =>
    {
      this.showWind = !this.showWind;
      this.windButton.setAttribute('aria-pressed', this.showWind);
      this.windScale.hidden = !this.showWind;
      this.toDraw = DRAWS;
    });
    this.slider.addEventListener('input', () =>
    {
      this.stopPlay();
      this.setTime(this.slider.value / 1000 * this.record.duration);
      this.followBullet();
    });

    // Anywhere else turns the camera. Two fingers zoom.
    root.addEventListener('pointerdown', (e) =>
    {
      if (e.target.closest('button, input')) return;
      e.preventDefault();
      root.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    root.addEventListener('pointermove', (e) => this.onDrag(e));
    for (const name of ['pointerup', 'pointercancel']) root.addEventListener(name, (e) => this.pointers.delete(e.pointerId));
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.addEventListener('wheel', (e) =>
    {
      e.preventDefault();
      this.zoom(Math.exp(clamp(e.deltaY, -100, 100) * 0.0016));
    }, { passive: false });
  }

  /** Lie exactly over the canvas, wherever the page has put it */
  fit()
  {
    if (!this.isOpen) return;
    const { canvas, root } = this;
    root.style.left = `${canvas.offsetLeft + canvas.clientLeft}px`;
    root.style.top = `${canvas.offsetTop + canvas.clientTop}px`;
    root.style.width = `${canvas.clientWidth}px`;
    root.style.height = `${canvas.clientHeight}px`;
    this.toDraw = DRAWS;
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
    const step = this.record.duration / (event.shiftKey ? 20 : 200);
    if (key === 'escape' || key === 'v') this.close();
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
   * @param {string} label - Which shot this is
   */
  open(record, label)
  {
    this.record = record;
    this.isOpen = true;
    this.farthest = Math.max(60, record.distance * 1.6);
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, FAR);
    this.picture = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: this.samples });
    this.screen = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), finishPicture(new THREE.MeshBasicMaterial(
    {
      map: this.picture.texture,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    })));
    this.screenCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    this.markers = [];
    this.things = new THREE.Group();
    this.drawPath();
    this.drawMiss();
    this.drawWind();
    this.bullet = createBullet();
    this.things.add(this.bullet);
    this.scene.add(this.things);
    this.addShooter();
    this.environment.showSurroundings(true);
    this.tell(label);
    this.root.hidden = false;
    this.fit();
    this.root.focus({ preventScroll: true });
    this.viewImpact();
  }

  close()
  {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.hidden = true;
    this.pointers.clear();
    this.scene.remove(this.things);
    this.environment.showSurroundings(false);
    this.discard(this.things);
    this.things = null;
    this.marks.replaceChildren();
    this.markers = [];
    this.picture.dispose();
    this.screen.geometry.dispose();
    this.screen.material.dispose();
    this.record = null;
    this.onClose();
  }

  dispose()
  {
    this.onClose = () =>
    {};
    this.close();
    window.removeEventListener('resize', this.onResize);
    this.root.remove();
  }

  /** The rifle the path comes out of, and the man behind it. He turns up as soon as his model is here. */
  async addShooter()
  {
    const { things, environment } = this;
    try
    {
      const shooter = await createShooter(
      {
        muzzle: this.record.path[0],
        groundAt: (x, z) => environment.getTerrainHeight(x, z),
        ground: environment.createGroundMaterial('BERM')
      });
      things.add(shooter);
      if (this.things === things) this.toDraw = DRAWS;
      else this.discard(shooter); // Closed or on another shot by now
    }
    catch (error)
    {
      console.warn('[ShotAnalysis] No model of the shooter:', error); // The rest works without him
    }
  }

  discard(group)
  {
    group.traverse((object) =>
    {
      object.geometry?.dispose();
      object.material?.dispose();
      if (object.isInstancedMesh) object.dispose();
    });
  }

  // ===== THE PATH =====

  /** A line that can be seen, and a faint ghost of it where something is in the way */
  addLine(points, { colors, color = 0xffffff, width, strength, order })
  {
    for (const hidden of [true, false])
    {
      const geometry = new LineGeometry();
      geometry.setPositions(points.flatMap(p => [p.x, p.y, p.z]));
      if (colors) geometry.setColors(colors);
      const line = new Line2(geometry, new LineMaterial(
      {
        color,
        vertexColors: Boolean(colors),
        linewidth: hidden ? width * 0.6 : width,
        transparent: true,
        opacity: hidden ? strength * 0.22 : strength,
        depthTest: !hidden,
        depthWrite: false
      }));
      line.renderOrder = order + (hidden ? 0 : 1);
      line.frustumCulled = false;
      this.things.add(line);
    }
  }

  drawPath()
  {
    const { path, stillPath, speedOfSound, end } = this.record;
    const start = path[0];
    const color = new THREE.Color();
    const colors = path.flatMap((p) =>
    {
      color.setHSL(clamp((1 - p.v / start.v) / (1 - SLOWEST), 0, 1) * SLOWEST_HUE, 1, 0.5);
      return [color.r, color.g, color.b];
    });
    // The path it would have taken in still air
    this.addLine(stillPath, { color: 0xd8e6f2, width: 1.8, strength: 0.75, order: 50 });
    this.addLine(path, { colors, width: 3.5, strength: 1, order: 52 });

    // Names for the places that matter
    this.addMarker(start, 'Muzzle');
    const top = path.reduce((best, p) => p.y > best.y ? p : best, start);
    if (top !== start && top !== end) this.addMarker(top, `Highest point, ${whole(-top.z)} yd`);
    const slow = path.find(p => p.v < speedOfSound);
    if (slow && slow !== start) this.addMarker(slow, `Below the speed of sound, ${whole(-slow.z)} yd`);
  }

  /** On the target: from the aim to where the rifle sent it, and from there to where the wind took it */
  drawMiss()
  {
    const { record } = this;
    const { score, isX, center, end } = record;
    const { aim, rifle } = record.getParts();
    const onFace = (x, y) => new THREE.Vector3(center.x + x, center.y + y, center.z + 0.09);
    const from = onFace(aim.x, aim.y),
      still = onFace(aim.x + rifle.x, aim.y + rifle.y),
      hit = onFace(end.x - center.x, end.y - center.y);
    this.addLine([from, still], { color: PARTS.rifle, width: 3, strength: 1, order: 54 });
    this.addLine([still, hit], { color: PARTS.wind, width: 3, strength: 1, order: 54 });
    this.addMarker(hit, `Impact: ${isX ? 'X' : score || 'miss'}`, 'main');
    this.addMarker(from, 'Aim with dial', 'aim');
    this.addMarker(still, 'Without wind', 'still');
  }

  /** Arrows over the whole range, and bigger ones along the path with the wind the bullet flew through */
  drawWind()
  {
    this.arrows = new WindArrows(this.things, this.surfaceAt);
    this.windFrom = null; // Where the camera was when they were placed

    // Evenly along the path. `step` says at which spacings a place has its turn.
    const { path } = this.record;
    this.windPlaces = [];
    let gone = 0,
      next = 0;
    for (let i = 1; i < path.length; i++)
    {
      const a = path[i - 1],
        b = path[i];
      const long = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      for (; next * WIND_STEP < gone + long; next++)
      {
        const share = (next * WIND_STEP - gone) / long;
        const mix = key => a[key] + (b[key] - a[key]) * share;
        this.windPlaces.push(
        {
          at: new THREE.Vector3(mix('x'), mix('y'), mix('z')),
          wind: new THREE.Vector3(mix('wx'), mix('wy'), mix('wz')),
          along: new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize(),
          step: next === 0 ? Infinity : WIND_STEP * (next & -next) // The largest power of two that divides it
        });
      }
      gone += long;
    }
    for (const share of WIND_LABELS)
    {
      const spot = this.windPlaces[Math.round(share * (this.windPlaces.length - 1))];
      spot.step = Infinity;
      spot.marker = this.addMarker(spot.at, `${spot.wind.length().toFixed(1)} mph`, 'wind');
    }
  }

  placeWind()
  {
    const { camera, arrows } = this;
    if (this.windFrom?.equals(camera.position) && this.windShown === this.showWind) return; // Nothing would change
    this.windFrom = camera.position.clone();
    this.windShown = this.showWind;
    arrows.clear();
    if (this.showWind)
    {
      const ray = new THREE.Vector3();
      // The few with a label first, so they are never the ones left out
      for (const place of [...this.windPlaces.filter(p => p.marker), ...this.windPlaces.filter(p => !p.marker)])
      {
        const away = camera.position.distanceTo(place.at);
        // Looking along the path, places far apart end up close together in the picture
        const apart = place.step === Infinity ? Infinity : place.step * ray.subVectors(place.at, camera.position).cross(place.along).length() / away;
        if (apart < away * WIND_APART) continue;
        const tip = arrows.add(place.at, place.wind, away, WIND_SIZE);
        if (tip) place.marker?.at.copy(tip);
      }
      arrows.addField(this.record.field, camera);
    }
    arrows.finish();
  }

  /** @param {string} [kind] - 'main' for the impact, 'wind' for a wind speed, or a part of the miss */
  addMarker(at, text, kind = '')
  {
    const element = document.createElement('div');
    element.className = `analysis-mark ${kind}`;
    element.textContent = text;
    this.marks.appendChild(element);
    const marker = { element, kind, width: 0, at: new THREE.Vector3(at.x, at.y, at.z) };
    this.markers.push(marker);
    return marker;
  }

  // ===== NUMBERS =====

  tell(label)
  {
    const { Conversions } = getBTK();
    const { record } = this;
    const first = record.path[0],
      { end, score, isX } = record;
    const parts = record.getParts();
    // Inches and MOA at the target, each with its direction
    const offset = ({ x, y }) => [[x, 'right', 'left'], [y, 'up', 'down']].map(([yards, more, less]) =>
      `${Math.abs(yards * INCHES).toFixed(1)} in ${yards >= 0 ? more : less} (${Math.abs(Conversions.radiansToMoa(yards / record.distance)).toFixed(2)})`.replaceAll(' ', '\u00a0')).join(', ');
    const cross = record.getCrosswind();
    const rows = [
      ['Time of flight', `${record.duration.toFixed(2)} s`],
      ['Speed', `${whole(first.v)} to ${whole(end.v)} fps, Mach\u00a0${(end.v / record.speedOfSound).toFixed(2)}`],
      ['Energy', `${whole(record.energyAt(first.v))} to ${whole(record.energyAt(end.v))} ft-lb`],
      ['Net crosswind', `${Math.abs(cross).toFixed(1)} mph from the ${cross >= 0 ? 'left' : 'right'}`],
      ['From center', 'inches (MOA)', 'head'],
      ['Aim with dial', offset(parts.aim), 'aim'],
      ['Rifle and load', offset(parts.rifle), 'rifle'],
      ['Wind', offset(parts.wind), 'wind'],
      ['Impact', offset(parts.impact), 'impact']
    ];
    this.title.textContent = `${label}: ${isX ? 'X' : score || 'miss'}`;
    this.stats.replaceChildren(...rows.flatMap(([name, value, kind = '']) =>
    {
      const dt = document.createElement('dt'),
        dd = document.createElement('dd');
      dt.className = dd.className = kind;
      dt.textContent = name;
      dd.textContent = value;
      return [dt, dd];
    }));
  }

  // ===== VIEWS =====

  setTime(time)
  {
    const { record } = this;
    this.time = clamp(time, 0, record.duration);
    const at = this.at = record.at(this.time);
    this.slider.value = Math.round(this.time / record.duration * 1000);
    this.now.textContent = `${this.time.toFixed(2)} s, ${whole(-at.z)} yd, ${whole(at.v)} fps`;
    this.toDraw = DRAWS;
  }

  followBullet()
  {
    // From the view of the whole path or the target, go to the bullet
    if (this.view !== 'bullet')
    {
      this.view = 'bullet';
      this.yaw = 0.7;
      this.pitch = 0.2;
      this.distance = 5;
    }
    this.target.set(this.at.x, this.at.y, this.at.z);
    this.toDraw = DRAWS;
  }

  /** The target face, from a little to the side */
  viewImpact()
  {
    const { record } = this;
    const { aim, impact } = record.getParts();
    this.stopPlay();
    this.setTime(record.duration);
    this.view = 'target';
    // Close enough to read a tight shot, far enough for a wild one
    const off = Math.max(Math.hypot(aim.x, aim.y), Math.hypot(impact.x, impact.y));
    const size = clamp(off * 3.6, this.frameSize * 0.42, Math.max(this.frameSize, off * 2.4));
    this.target.set(record.center.x, record.center.y, record.center.z);
    this.yaw = 0.35;
    this.pitch = 0.12;
    this.distance = Math.min(size * 1.5 / this.getFreeView().share, this.farthest);
    this.toDraw = DRAWS;
  }

  /** From the side and above, far enough back to fit it all in */
  viewPath()
  {
    const { path, end, distance } = this.record;
    this.stopPlay();
    const start = path[0];
    this.view = 'path';
    this.target.set((start.x + end.x) / 2, (start.y + end.y) / 2, (start.z + end.z) / 2);
    // High enough to see over the woods and which way the wind arrows point
    this.yaw = 0.8;
    this.pitch = 0.6;
    this.distance = distance * 1.06;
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
    if (this.time > this.record.duration * 0.97) this.setTime(0);
    this.playing = true;
    this.playButton.textContent = 'Pause';
    this.lastTick = null;
    if (this.view !== 'path') this.followBullet();
  }

  stopPlay()
  {
    this.playing = false;
    this.playButton.textContent = 'Play';
  }

  // ===== DRAWING =====

  /** Where the picture is free from top to bottom: its middle in pixels, and its share of the height */
  getFreeView()
  {
    const high = this.root.clientHeight;
    // Beside a narrow card there is room enough
    const top = this.card.offsetWidth > this.root.clientWidth * 0.6 && !this.card.classList.contains('open') ? this.card.offsetTop + this.card.offsetHeight : 0;
    const bottom = top > 0 ? this.bar.offsetTop : high;
    return { middle: (top + bottom) / 2, share: Math.max(0.3, (bottom - top) / high) };
  }

  /** Called every frame. Soon after the last change nothing more is drawn, which spares the battery. */
  render()
  {
    const { record, renderer, camera } = this;
    if (this.playing)
    {
      const now = performance.now();
      const dt = Math.min(0.1, (now - (this.lastTick ?? now)) / 1000);
      this.lastTick = now;
      this.setTime(this.time + dt * Math.min(1 / PLAY_SLOWER, record.duration / PLAY_LEAST));
      if (this.view === 'bullet') this.followBullet();
      if (this.time >= record.duration) this.stopPlay();
    }
    if (this.toDraw === 0) return;
    this.toDraw--;

    renderer.getSize(this.size);
    const { x: wide, y: high } = this.size;
    const ratio = renderer.getPixelRatio();
    const width = Math.round(wide * ratio),
      height = Math.round(high * ratio);
    if (this.picture.width !== width || this.picture.height !== height) this.picture.setSize(width, height);

    camera.aspect = wide / high;
    const flat = Math.cos(this.pitch) * this.distance;
    camera.position.set(this.target.x + Math.sin(this.yaw) * flat, this.target.y + Math.sin(this.pitch) * this.distance, this.target.z + Math.cos(this.yaw) * flat);
    camera.position.y = Math.max(camera.position.y, this.surfaceAt(camera.position.x, camera.position.z) + CLEARANCE);
    camera.near = clamp(this.distance * 0.04, 0.03, 1);
    // In the middle of what the numbers and buttons leave free. This updates the projection too.
    camera.setViewOffset(wide, high, 0, high / 2 - this.getFreeView().middle * high / this.root.clientHeight, wide, high);
    camera.lookAt(this.target);
    camera.updateMatrixWorld();

    // Larger than life, so it shows from anywhere. Its tip is where the bullet is.
    const { at } = this;
    const way = new THREE.Vector3(...at.way).normalize();
    this.bullet.quaternion.setFromUnitVectors(UP, way);
    const size = Math.max(record.length / INCHES, camera.position.distanceTo(at) * 0.035);
    this.bullet.scale.setScalar(size);
    this.bullet.position.set(at.x, at.y, at.z).addScaledVector(way, -size / 2);

    this.placeWind();
    this.environment.prepareRound(camera);
    renderer.setRenderTarget(this.picture);
    renderer.clear();
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(null);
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
    const order = ['main', 'aim', 'still', '', 'wind'];
    const inOrder = this.markers.filter(m => this.showWind || m.kind !== 'wind').sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const marker of this.markers) marker.element.hidden = true;
    for (const marker of inOrder)
    {
      p.copy(marker.at).project(this.camera);
      const x = (p.x + 1) / 2 * wide,
        y = (1 - p.y) / 2 * high;
      if (p.z > 1 || x < 0 || x > wide || y < 0 || y > high || taken.some(t => Math.abs(t.x - x) < 90 && Math.abs(t.y - y) < 20)) continue;
      const { element } = marker;
      element.hidden = false;
      taken.push({ x, y });
      marker.width ||= element.offsetWidth;
      const left = x + marker.width > wide && x > marker.width; // No room on the right
      const room = wide - x - 4,
        tight = !left && room < marker.width; // Nor on the left: in two lines
      element.classList.toggle('left', left);
      element.classList.toggle('tight', tight);
      element.style.maxWidth = tight ? `${room}px` : '';
      element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
  }
}

/** A boat tail bullet one unit long, pointing up the Y axis */
function createBullet()
{
  const outline = [[0, 0], [0.095, 0], [0.122, 0.14], [0.122, 0.48], [0.108, 0.64], [0.075, 0.80], [0.035, 0.94], [0.012, 1], [0, 1]];
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(outline.map(([x, y]) => new THREE.Vector2(x, y - 0.5)), 24), new THREE.MeshStandardMaterial(
  {
    color: 0xb8723a,
    roughness: 0.28,
    metalness: 1
  }));
  mesh.frustumCulled = false;
  return mesh;
}
