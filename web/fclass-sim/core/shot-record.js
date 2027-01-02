// shot-record.js - Everything worth knowing about one shot, kept for the shot analysis.
//
// Taken at the trigger. The solver flies the whole shot through the wind of that moment, and a
// wind generator cannot be turned back, so the wind has to be written down right away.
//
// Units: yards, seconds, fps and mph. X = crossrange, Y = up, Z = -downrange.

import { getBTK, sampleWindAtThreeJsPosition } from './btk.js';

const GRID = 16; // yards between wind samples. The smallest swirls are a few times as large
const FIELD_SIDE = 128; // yards to each side of the line of fire
const FIELD_HEIGHT = 3; // yards above the ground

/** The wind of one moment on a grid that covers the range */
export class WindField
{
  constructor(windGenerator, length)
  {
    this.side = FIELD_SIDE;
    this.length = length;
    this.columns = 2 * FIELD_SIDE / GRID + 1;
    this.rows = Math.ceil(length / GRID) + 1;
    this.data = new Float32Array(this.columns * this.rows * 2); // Crossrange and along Z, mph
    for (let r = 0; r < this.rows; r++)
    {
      for (let c = 0; c < this.columns; c++)
      {
        const wind = sampleWindAtThreeJsPosition(windGenerator, c * GRID - FIELD_SIDE, FIELD_HEIGHT, -r * GRID);
        this.data.set([wind.x, wind.z], (r * this.columns + c) * 2);
      }
    }
  }

  /** Wind at a place on the range, mph */
  at(x, z, out)
  {
    const u = Math.min(Math.max((x + FIELD_SIDE) / GRID, 0), this.columns - 1.001),
      v = Math.min(Math.max(-z / GRID, 0), this.rows - 1.001);
    const c = Math.floor(u),
      r = Math.floor(v);
    const mix = (k) =>
    {
      const at = (r * this.columns + c) * 2 + k,
        next = at + this.columns * 2;
      const { data } = this;
      const near = data[at] + (data[at + 2] - data[at]) * (u - c),
        far = data[next] + (data[next + 2] - data[next]) * (u - c);
      return near + (far - near) * (v - r);
    };
    return out.set(mix(0), 0, mix(1));
  }
}

export class ShotRecord
{
  /**
   * @param {Object} shot
   * @param {number} shot.distance - To the target
   * @param {Object[]} shot.path - From ShotSolver.samplePath()
   * @param {Object[]} shot.stillPath - The same bullet in still air
   * @param {{x:number, y:number}} shot.aim - From the target center, where a perfect shot would go without wind
   * @param {{x:number, y:number, z:number}} shot.center - Of the target
   * @param {number} shot.weight - Bullet weight, grains
   * @param {number} shot.length - Bullet length, inches
   * @param {number} shot.speedOfSound
   * @param {Object} shot.markers - Pose of the flags, from getPose()
   * @param {Object} windGenerator
   */
  constructor(shot, windGenerator)
  {
    Object.assign(this, shot);
    this.path = shot.path.map((p) =>
    {
      const wind = sampleWindAtThreeJsPosition(windGenerator, p.x, p.y, p.z);
      return { ...p, wx: wind.x, wy: wind.y, wz: wind.z };
    });
    this.field = new WindField(windGenerator, shot.distance + 60);
    this.end = this.path[this.path.length - 1];
    this.duration = this.end.t;
    this.score = null; // Once it has landed
    this.isX = false;
  }

  /** The bullet at a time of flight: place, speed and the way it is going */
  at(time)
  {
    const { path } = this;
    let i = 1;
    while (i < path.length - 1 && path[i].t < time) i++;
    const a = path[i - 1],
      b = path[i];
    const share = Math.min(1, Math.max(0, (time - a.t) / (b.t - a.t)));
    const mix = key => a[key] + (b[key] - a[key]) * share;
    return { x: mix('x'), y: mix('y'), z: mix('z'), v: mix('v'), way: [b.x - a.x, b.y - a.y, b.z - a.z] };
  }

  /**
   * What made up the miss, from the target center. The parts add up to the impact.
   * @returns {{aim:Object, rifle:Object, wind:Object, impact:Object}} each {x, y}, positive right and up
   */
  getParts()
  {
    const still = this.stillPath[this.stillPath.length - 1];
    const { aim, center, end } = this;
    return {
      aim,
      rifle: { x: still.x - center.x - aim.x, y: still.y - center.y - aim.y },
      wind: { x: end.x - still.x, y: end.y - still.y },
      impact: { x: end.x - center.x, y: end.y - center.y }
    };
  }

  /**
   * The steady crosswind that would have moved the bullet as far, positive from left to right, mph.
   * Wind turns a bullet by wind * lost speed / speed², and the turn grows with the distance still to
   * go. So wind near the muzzle counts for more than wind at the target.
   */
  getCrosswind()
  {
    const { path } = this;
    let sum = 0,
      weights = 0;
    for (let i = 1; i < path.length; i++)
    {
      const a = path[i - 1],
        b = path[i];
      const weight = (a.v - b.v) / (a.v * b.v) * (this.distance + (a.z + b.z) / 2);
      sum += (a.wx + b.wx) / 2 * weight;
      weights += weight;
    }
    return sum / weights;
  }

  /** Energy at a speed, ft-lb */
  energyAt(v)
  {
    const { Conversions } = getBTK();
    return Conversions.joulesToFootPounds(Conversions.grainsToKg(this.weight) * Conversions.fpsToMps(v) ** 2 / 2);
  }
}
