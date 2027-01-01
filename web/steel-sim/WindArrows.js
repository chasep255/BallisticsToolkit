/**
 * WindArrows - the wind over the whole range, drawn as arrows for the shot analysis.
 *
 * WindField keeps the wind of one moment on a grid that covers the map. WindArrows draws it just
 * above the ground, colored by speed. The arrows keep their size on the screen, and there are more
 * of them where the camera is close.
 */

import * as THREE from 'three';
import
{
  Terrain
}
from './Terrain.js';

const GRID = 16; // m between samples. The smallest swirls are about three times as large.
const SAMPLE_HEIGHT = 2; // m
const LEAST_SIDE = 260; // m to each side, where the map is narrower than that
const MOST = 5000; // Arrows
const FINEST = 8; // m between arrows right next to the camera
const LEVELS = 7; // Each twice as far apart as the one before
const APART = 0.033; // Least space between two, as a share of the distance to the camera
// Lengths as a share of the distance to the camera
const LENGTH = 0.018, // In a light wind
  LENGTH_MORE = 0.0035, // For each m/s on top
  HEAD = 0.011,
  THICK = 0.0009;
const LIGHT = 0.6; // m/s, below which they shrink to nothing
const COLORS = ['#2f6bff', '#35b8ff', '#4dffd0', '#ffe14a', '#ff8a3a', '#ff4a4a'].map(c => new THREE.Color(c));
export const WIND_FASTEST = 15; // mph, where the colors end
const UP = new THREE.Vector3(0, 1, 0);

/** How far to each side of the line of fire the wind is shown */
function sideAt(z)
{
  return Math.max(LEAST_SIDE, Terrain.halfWidthAt(z));
}

function lengthFor(speed)
{
  return (LENGTH + LENGTH_MORE * speed) * Math.min(1, speed / LIGHT);
}

/** CSS gradient with the colors of the arrows */
export const WIND_GRADIENT = `linear-gradient(90deg, ${COLORS.map(c => `#${c.getHexString()}`).join(', ')})`;

export class WindField
{
  /**
   * @param {Object} windGenerator - BTK WindGenerator
   * @param {number} range - m, how far downrange to cover
   */
  constructor(windGenerator, range)
  {
    this.windGenerator = windGenerator;
    this.range = range;
    this.rows = [];
  }

  /** Sample some more rows. Done over a few frames, it holds up none of them. */
  fill(rows = Infinity)
  {
    for (; rows > 0 && (this.rows.length - 1) * GRID < this.range; rows--)
    {
      const z = -this.rows.length * GRID,
        side = Math.ceil(sideAt(z) / GRID) + 1;
      const row = new Float32Array((2 * side + 1) * 2);
      for (let i = -side; i <= side; i++)
      {
        const wind = this.windGenerator.sample(i * GRID, SAMPLE_HEIGHT, z);
        row[(i + side) * 2] = wind.x;
        row[(i + side) * 2 + 1] = wind.z;
        wind.delete();
      }
      this.rows.push(row);
    }
    return this;
  }

  /** Wind at a place on the map, m/s */
  at(x, z, out)
  {
    const v = THREE.MathUtils.clamp(-z / GRID, 0, this.rows.length - 1.001),
      j = Math.floor(v);
    const across = (row, k) =>
    {
      const side = (row.length / 2 - 1) / 2;
      const u = THREE.MathUtils.clamp(x / GRID + side, 0, 2 * side - 0.001),
        i = Math.floor(u);
      return row[i * 2 + k] + (row[i * 2 + 2 + k] - row[i * 2 + k]) * (u - i);
    };
    const mix = k => THREE.MathUtils.lerp(across(this.rows[j], k), across(this.rows[j + 1], k), v - j);
    return out.set(mix(0), 0, mix(1));
  }
}

export class WindArrows
{
  /**
   * @param {THREE.Object3D} parent
   * @param {function(number, number): number} surfaceAt - Height of the ground
   */
  constructor(parent, surfaceAt)
  {
    this.surfaceAt = surfaceAt;
    const material = new THREE.MeshBasicMaterial(
    {
      fog: false
    });
    const shaft = new THREE.CylinderGeometry(1, 1, 1, 6).translate(0, 0.5, 0),
      head = new THREE.ConeGeometry(1, 1, 10).translate(0, 0.5, 0);
    this.meshes = [shaft, head].map(geometry =>
    {
      const mesh = new THREE.InstancedMesh(geometry, material, MOST);
      mesh.setColorAt(0, COLORS[0]); // Makes room for the colors
      mesh.frustumCulled = false;
      parent.add(mesh);
      return mesh;
    });
    this.count = 0;
    this.turn = new THREE.Quaternion();
    this.way = new THREE.Vector3();
    this.tip = new THREE.Vector3();
    this.size = new THREE.Vector3();
    this.matrix = new THREE.Matrix4();
    this.color = new THREE.Color();
  }

  clear()
  {
    this.count = 0;
  }

  /**
   * @param {THREE.Vector3} at - Where it starts
   * @param {THREE.Vector3} wind - m/s
   * @param {number} away - m to the camera
   * @param {number} scale - 1 for the usual size
   * @returns {THREE.Vector3|null} Its tip, until the next call
   */
  add(at, wind, away, scale)
  {
    const speed = wind.length();
    const long = lengthFor(speed) * away * scale;
    if (this.count >= MOST || long < away * 1e-3) return null;
    const { way, tip, size, turn, matrix } = this;
    way.copy(wind).divideScalar(speed);
    turn.setFromUnitVectors(UP, way);
    const point = Math.min(long * 0.6, away * HEAD * scale), // Length of the head
      thick = away * THICK * scale;
    const [shafts, heads] = this.meshes;
    shafts.setMatrixAt(this.count, matrix.compose(at, turn, size.set(thick, long - point, thick)));
    tip.copy(at).addScaledVector(way, long - point);
    heads.setMatrixAt(this.count, matrix.compose(tip, turn, size.set(point * 0.36, point, point * 0.36)));

    const step = Math.min(window.btk.Conversions.mpsToMph(speed) / WIND_FASTEST, 0.9999) * (COLORS.length - 1),
      low = Math.floor(step);
    this.color.copy(COLORS[low]).lerp(COLORS[low + 1], step - low);
    for (const mesh of this.meshes) mesh.setColorAt(this.count, this.color);
    this.count++;
    return tip.addScaledVector(way, point);
  }

  /** Arrows over all of the map. Far ones are spaced wider, and new ones grow in as the camera gets closer. */
  addField(field, camera)
  {
    const eye = camera.position,
      at = new THREE.Vector3(),
      wind = new THREE.Vector3();
    for (let level = 0; level < LEVELS; level++)
    {
      const step = FINEST * 2 ** level,
        last = level === LEVELS - 1;
      const reach = last ? Infinity : step * Math.SQRT2 / APART; // Farther out these are too close together
      const from = Math.max(0, Math.ceil((-eye.z - reach) / step)),
        to = Math.floor(Math.min(field.range, -eye.z + reach) / step);
      for (let j = from; j <= to; j++)
      {
        const z = -j * step,
          half = sideAt(z);
        const end = Math.floor(Math.min(half, eye.x + reach) / step);
        for (let i = Math.ceil(Math.max(-half, eye.x - reach) / step); i <= end; i++)
        {
          if (!last && i % 2 === 0 && j % 2 === 0) continue; // Belongs to the next level
          const x = i * step;
          at.set(x, 0, z);
          const flat = Math.hypot(x - eye.x, z - eye.z);
          if (flat > reach) continue;
          const ground = this.surfaceAt(x, z);
          const away = Math.hypot(flat, eye.y - ground);
          // Seen at a flat angle, they end up closer together in the picture
          const need = away * APART / Math.sqrt(Math.max(0.03, (eye.y - ground) / away));
          const own = i % 2 !== 0 && j % 2 !== 0 ? step * Math.SQRT2 : step; // These alone make a wider grid that is turned 45 degrees
          const grown = last ? 1 : THREE.MathUtils.smoothstep(own, need, need * 1.2);
          if (grown === 0) continue;
          field.at(x, z, wind);
          at.y = ground + 1.5 + away * 0.012;
          const speed = wind.length();
          if (speed < 0.05) continue;
          at.addScaledVector(wind, -lengthFor(speed) * away * grown / 2 / speed); // The middle goes on the place
          this.add(at, wind, away, grown);
        }
      }
    }
  }

  /** Call after the last one was added */
  finish()
  {
    for (const mesh of this.meshes)
    {
      mesh.count = this.count;
      mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true;
    }
  }
}
