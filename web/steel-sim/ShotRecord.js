/**
 * ShotRecord - everything one shot did, kept so it can be looked at afterwards.
 *
 * A bullet that goes through or bounces off something flies on as a new Shot. They all write
 * to the same record: the path in legs, and what was struck along the way. SI units.
 */

const NAMES = {
  steel: 'Steel plate',
  chain: 'Chain',
  tube: 'Steel frame',
  berm: 'Berm',
  wood: 'Sign',
  boar: 'Hog',
  zombie: 'Zombie',
  prairieDog: 'Prairie dog'
};

/** What to call the thing a collider belongs to */
export function nameOf(userData)
{
  return NAMES[userData.type] ?? NAMES[userData.soundName] ?? 'Sign';
}

function windAt(shot, position)
{
  const wind = shot.windGenerator.sample(position.x, position.y, position.z);
  const found = {
    wx: wind.x,
    wy: wind.y,
    wz: wind.z
  };
  wind.delete();
  return found;
}

export class ShotRecord
{
  /**
   * @param {Object} aim - {from, way} THREE.Vector3s: the line through the crosshair as the trigger broke
   */
  constructor(aim)
  {
    this.aim = aim;
    this.legs = []; // {shot, points: [{t, x, y, z, v, wx, wy, wz}]}, with the wind as the bullet went by
    this.events = []; // {t, x, y, z, v, name, hit, brushed, then: 'stopped'|'through'|'bounced'}
    this.main = null; // The event the shot is about
    this.passed = new Map(); // What moves -> how it stood as the bullet went by, see pass()
    this.struck = new Set(); // The ones it hit
  }

  /** A Shot starts writing here. Call before it moves. */
  join(shot)
  {
    shot.record = this;
    const p = shot.initialPosition,
      v = shot.initialVelocity;
    if (this.legs.length === 0)
    {
      // Enough to fly the same bullet again
      this.start = {
        x: p.x,
        y: p.y,
        z: p.z,
        vx: v.x,
        vy: v.y,
        vz: v.z
      };
      this.bullet = {
        ...shot.bulletParams
      };
      this.speedOfSound = shot.speedOfSound;
    }
    this.legs.push(
    {
      shot,
      points: [
      {
        t: shot.began,
        x: p.x,
        y: p.y,
        z: p.z,
        v: v.magnitude(),
        ...windAt(shot, p)
      }]
    });
  }

  addPoint(shot, time, position, speed)
  {
    const leg = this.legs.find(l => l.shot === shot);
    leg?.points.push(
    {
      t: shot.began + time,
      x: position.x,
      y: position.y,
      z: position.z,
      v: speed,
      ...windAt(shot, position)
    });
  }

  /**
   * The bullet struck something
   * @param {Shot} shot
   * @param {Object} event - {t, x, y, z, v, name, hit, brushed, then}
   */
  strike(shot, event)
  {
    const leg = this.legs.find(l => l.shot === shot);
    if (leg) leg.ended = true;
    this.events.push(event);
    // A target beats anything else, then whatever came first. A flag is only brushed past.
    if (!this.main || (event.hit && !this.main.hit) || (this.main.brushed && !event.brushed)) this.main = event;
  }

  /**
   * The bullet is as far downrange as this one, which will have moved by the time it lands
   * @param {Object} thing - Animal, zombie or target
   * @param {Object} drawn
   * @param {THREE.Object3D} [drawn.group] - What it is made of
   * @param {Object[]} [drawn.instances] - Or its share of instanced meshes, {mesh, first, count}
   */
  pass(thing, { group = null, instances = [] })
  {
    if (this.passed.has(thing)) return;
    const objects = [];
    group?.traverse(object => objects.push(
    {
      object,
      position: object.position.clone(),
      quaternion: object.quaternion.clone(),
      scale: object.scale.clone()
    }));
    this.passed.set(thing,
    {
      objects,
      matrices: instances.map(({ mesh, first, count }) => ({
        attribute: mesh.instanceMatrix,
        from: first * 16,
        values: mesh.instanceMatrix.array.slice(first * 16, (first + count) * 16)
      }))
    });
  }

  /** Stand the ones it missed where they were as it went by */
  placePassed()
  {
    for (const [thing, { objects, matrices }] of this.passed)
    {
      if (this.struck.has(thing)) continue;
      for (const { object, position, quaternion, scale } of objects)
      {
        object.position.copy(position);
        object.quaternion.copy(quaternion);
        object.scale.copy(scale);
      }
      for (const { attribute, from, values } of matrices)
      {
        attribute.array.set(values, from);
        attribute.needsUpdate = true;
      }
    }
  }

  get energy()
  {
    return this.main ? this.energyAt(this.main.v) : 0;
  }

  energyAt(speed)
  {
    return 0.5 * this.bullet.mass * speed * speed;
  }

  /** Nothing of it is still flying, or it is past the end of the range */
  isDone(range)
  {
    return this.legs.every(leg => !leg.shot.alive || -leg.points[leg.points.length - 1].z > range);
  }

  getDuration()
  {
    return Math.max(...this.legs.map(leg => leg.points[leg.points.length - 1].t));
  }

  /** Where the bullet was, seconds after the trigger: {x, y, z, v, wx, wy, wz, way: [x, y, z]} */
  at(time)
  {
    let leg = this.legs[0];
    for (const other of this.legs)
      if (other.points[0].t < time) leg = other; // At the moment itself, as it came in
    const points = leg.points;
    let i = 1;
    while (i < points.length - 1 && points[i].t < time) i++;
    const b = points[Math.min(i, points.length - 1)],
      a = points[Math.max(0, Math.min(i, points.length - 1) - 1)];
    const share = b.t > a.t ? Math.min(1, Math.max(0, (time - a.t) / (b.t - a.t))) : 1;
    const mix = key => a[key] + (b[key] - a[key]) * share;
    const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    return {
      x: mix('x'),
      y: mix('y'),
      z: mix('z'),
      v: mix('v'),
      wx: mix('wx'),
      wy: mix('wy'),
      wz: mix('wz'),
      way: length > 1e-6 ? [(b.x - a.x) / length, (b.y - a.y) / length, (b.z - a.z) / length] : [0, 0, -1]
    };
  }

  /** Average wind across the line of fire up to a moment, m/s, + blowing to the right */
  crosswind(until)
  {
    const points = this.legs[0].points.filter(p => p.t <= until);
    return points.reduce((sum, p) => sum + p.wx, 0) / points.length;
  }

  /** How far a point is right of and above the line through the crosshair, in meters, and how far out that is */
  offAim(point)
  {
    const
    {
      from,
      way
    } = this.aim;
    const range = (from.z - point.z) / -way.z;
    return {
      right: point.x - (from.x + way.x * range),
      up: point.y - (from.y + way.y * range),
      range
    };
  }

  /**
   * What the air and gravity did to it on the way to the first thing it struck
   * @returns {Object|null} {windRight, windUp, drop} in meters
   */
  measure(btk, atmosphere, step)
  {
    const first = this.events[0];
    if (!first) return null;
    const s = this.start,
      b = this.bullet;
    const share = (s.z - first.z) / -s.vz;
    const made = [];
    const keep = (thing) =>
    {
      made.push(thing);
      return thing;
    };
    // The same bullet again, in still air
    const plain = keep(new btk.Bullet(b.mass, b.diameter, b.length, b.bc, b.dragFunction === 'G1' ? btk.DragFunction.G1 : btk.DragFunction.G7));
    const bullet = keep(new btk.Bullet(plain, keep(new btk.Vector3D(s.x, s.y, s.z)), keep(new btk.Vector3D(s.vx, s.vy, s.vz)), b.spinRate || 0));
    const calm = keep(new btk.BallisticsSimulator());
    calm.setInitialBullet(bullet);
    calm.setAtmosphere(atmosphere);
    calm.simulate(-first.z, step, first.t * 1.5 + 0.1);
    const end = keep(calm.getCurrentBullet());
    const p = keep(end.getPosition()),
      v = keep(end.getVelocity());
    const past = (first.z - p.z) / v.z; // Seconds back to the same distance
    const result = {
      windRight: first.x - (p.x + v.x * past),
      windUp: first.y - (p.y + v.y * past),
      drop: s.y + s.vy * share - first.y
    };
    made.reverse().forEach(thing => thing.delete());
    return result;
  }
}
