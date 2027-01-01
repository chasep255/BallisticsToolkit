import * as THREE from 'three';

/**
 * Trace - the pressure wake a bullet leaves in the air.
 *
 * Each shot drops a trail of points that drift on the wind and fade. The scope
 * bends light along that trail (see ScopeOptics.js), which is what trace is.
 */

const LIFE_S = 0.7;
const FADE_S = 0.19; // The wake loses most of its strength in this time
// Limits on how wide the wake looks, as shares of the picture height. Up close, or looking straight
// down the path, its true width would bend half the view.
const THINNEST = 0.0038;
const WIDEST = 0.0105;
const WIDEST_CHASE = 0.02;
const POINTS_PER_VIEW = 96; // Shared out evenly between the bullets in the air
const POINTS_PER_TRAIL = 24;
const TRAILS_PER_VIEW = 8;

export class Trace
{
  static trails = new Map(); // shot -> array of points, oldest first

  /**
   * Note where a bullet was `age` seconds ago, and the wind there
   * @param {Object} wake - {wide, strong} from wakeOf()
   */
  static add(shot, x, y, z, windGenerator, age, wake)
  {
    let trail = Trace.trails.get(shot);
    if (!trail) Trace.trails.set(shot, trail = []);
    const w = windGenerator.sample(x, y, z);
    trail.push(
    {
      x,
      y,
      z,
      wx: w.x,
      wy: w.y,
      wz: w.z,
      age,
      wake
    });
    w.delete();
  }

  static update(dt)
  {
    for (const [shot, trail] of Trace.trails)
    {
      for (const p of trail)
      {
        p.age += dt;
        p.x += p.wx * dt;
        p.y += p.wy * dt;
        p.z += p.wz * dt;
      }
      while (trail.length > 0 && trail[0].age > LIFE_S) trail.shift();
      if (trail.length === 0) Trace.trails.delete(shot);
    }
  }

  /**
   * Fill the shader's trace data for one camera
   * @param {THREE.Vector4[]} points - x, y and radius in mils, and strength
   * @param {THREE.Vector4[]} boxes - What each trail covers, in mils: left, bottom, right, top
   * @param {THREE.Vector2[]} ranges - First and last point of each trail
   * @param {number} fovMil - Picture height in mils
   * @param {boolean} chase - Riding behind the bullet, so the near wake shows too
   * @returns {number} Trails used
   */
  static project(camera, points, boxes, ranges, fovMil, chase)
  {
    // Bullets still flying come before ones that have landed, then the latest shots
    const trails = [...Trace.trails.values()].reverse()
      .sort((a, b) => a[a.length - 1].age - b[b.length - 1].age)
      .slice(0, TRAILS_PER_VIEW);
    const share = Math.min(POINTS_PER_TRAIL, Math.floor(POINTS_PER_VIEW / Math.max(1, trails.length)));
    let count = 0,
      used = 0;
    for (const trail of trails)
    {
      const first = count;
      const box = boxes[used].set(Infinity, Infinity, -Infinity, -Infinity);
      const wanted = Math.min(share, trail.length);
      const newest = trail[trail.length - 1].age;
      const flying = newest < 0.03;
      for (let i = 0; i < wanted; i++)
      {
        // Evenly spread, always ending on the newest point
        const p = trail[trail.length - 1 - Math.round((wanted - 1 - i) * (trail.length - 1) / Math.max(1, wanted - 1))];
        const v = Trace._v.set(p.x, p.y, p.z).applyMatrix4(camera.matrixWorldInverse);
        const depth = -v.z;
        if (depth < 1) continue;
        const x = v.x / depth * 1000,
          y = v.y / depth * 1000;
        // The wake swells a little as it ages
        const radius = THREE.MathUtils.clamp((0.055 + 0.11 * p.age) * p.wake.wide / depth * 1000, fovMil * THINNEST * p.wake.wide, fovMil * (chase ? WIDEST_CHASE : WIDEST) * p.wake.wide);
        // The shock wave right at the bullet bends light the most
        const shock = flying ? 1 + 0.6 * Math.exp(-(p.age - newest) / 0.018) : 1;
        const ramp = chase ? THREE.MathUtils.smoothstep(depth, 1, 9) * 0.8 : THREE.MathUtils.clamp((depth - 40) / 90, 0, 1);
        points[count++].set(x, y, radius, Math.exp(-p.age / FADE_S) * ramp * shock * p.wake.strong);
        const reach = radius * TRACE_REACH;
        box.set(Math.min(box.x, x - reach), Math.min(box.y, y - reach), Math.max(box.z, x + reach), Math.max(box.w, y + reach));
      }
      if (count - first < 2)
      {
        count = first;
        continue;
      }
      ranges[used++].set(first, count - 1);
    }
    return used;
  }

  static clear()
  {
    Trace.trails.clear();
  }

  static _v = new THREE.Vector3();
}

export const TRACE_POINTS = POINTS_PER_VIEW;
export const TRACE_TRAILS = TRAILS_PER_VIEW;
export const TRACE_REACH = 1.6; // The ripple ends this many radii from the path
