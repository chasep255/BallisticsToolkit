import * as THREE from 'three';
import
{
  Config
}
from './config.js';
import
{
  DustCloudFactory
}
from './DustCloud.js';
import
{
  weather
}
from './Environment.js';
import
{
  SHADOW_LAYER
}
from './RackShadows.js';
import
{
  SteelTargetFactory
}
from './SteelTarget.js';
import
{
  TargetRack,
  TargetRackFactory,
  bar
}
from './TargetRack.js';
import
{
  bermRise,
  bermShape
}
from './Terrain.js';

/**
 * ReactiveTargets - steel that does more than swing on chains.
 *
 *   star      Texas star: a free wheel with a plate on each arm. A hit plate drops off and
 *             the rest are left out of balance, so the wheel starts to turn.
 *   tree      Dueling tree: paddles that swing round the post to the other side.
 *   plates    Plate rack: plates on a bottom hinge that fall flat.
 *   spinner   A big and a small plate on one pivot. Well timed hits take it over the top.
 *
 * Each one is a TargetRack to the rest of the simulator (frame, shadow, obstacles). The
 * plates themselves are btk.SteelTarget objects, which do the hit test, the momentum
 * transfer and the paint. What carries them is worked out here, in SI units.
 */

const GRAVITY = 9.80665; // m/s^2
const STEP_S = 1 / 240;
const TEXTURE_SIZE = 128; // Pixels across a plate
const GROW_S = 0.3; // A new plate appears over this long
const RISE_S = 0.8; // A fallen plate stands up over this long
const RIM_POINTS = 8;

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

/** One round plate: where it is, how it moves, and its btk.SteelTarget */
class Plate
{
  constructor(diameter, thickness, color)
  {
    const btk = window.btk;
    this.radius = diameter / 2;
    this.width = diameter; // Meters, for the sound of a hit
    this.thickness = thickness;
    this.steelTarget = new btk.SteelTarget(diameter, diameter, thickness, true, TEXTURE_SIZE);
    this.steelTarget.setColors(...color, 140, 140, 140);
    this.paint = {
      r: color[0],
      g: color[1],
      b: color[2]
    };
    this.steelTarget.initializeTexture();
    this.mass = this.steelTarget.getMass(); // kg
    this.position = new THREE.Vector3();
    this.turn = new THREE.Quaternion();
    this.velocity = new THREE.Vector3();
    this.spin = new THREE.Vector3(); // rad/s, world axes
    this.loose = false; // Off its mount
    this.landed = false;
    this.quiet = 0; // Seconds spent lying still
    this.resetIn = null; // Seconds until it is put back
    this.size = 1;
    this.index = 0;
    this.owner = null;
    this.moving = true;
    // Reused for every call into btk
    this.btk = {
      position: new btk.Vector3D(0, 0, 0),
      velocity: new btk.Vector3D(0, 0, 0),
      spin: new btk.Vector3D(0, 0, 0),
      turn: new btk.Quaternion()
    };
  }

  isMoving()
  {
    return this.moving;
  }

  /** Tell btk where the plate is, for the next hit test */
  sync()
  {
    const copy = (from, to) =>
    {
      to.x = from.x;
      to.y = from.y;
      to.z = from.z;
    };
    copy(this.position, this.btk.position);
    copy(this.velocity, this.btk.velocity);
    copy(this.spin, this.btk.spin);
    copy(this.turn, this.btk.turn);
    this.btk.turn.w = this.turn.w;
    this.steelTarget.setMotion(this.btk.position, this.btk.turn, this.btk.velocity, this.btk.spin);
  }

  /** Called by the simulator when a bullet strikes */
  hit(bullet)
  {
    this.sync();
    const at = bullet.getPosition();
    const point = new THREE.Vector3(at.x, at.y, at.z);
    at.delete();
    this.steelTarget.hit(bullet);
    ReactiveTargetFactory.copyTexture(this);
    const v = this.steelTarget.getVelocity(),
      w = this.steelTarget.getAngularVelocity();
    const velocity = new THREE.Vector3(v.x, v.y, v.z),
      spin = new THREE.Vector3(w.x, w.y, w.z);
    v.delete();
    w.delete();
    if (this.loose)
    {
      this.velocity.copy(velocity);
      this.spin.copy(spin);
      this.quiet = 0;
      this.owner.awake = true;
      return;
    }
    const impulse = velocity.clone().sub(this.velocity).multiplyScalar(this.mass);
    this.owner.struck(this, point, impulse, velocity, spin);
    this.owner.awake = true;
  }

  /** Free flight, then tumbling over the ground until it lies still */
  fall(dt, surface)
  {
    this.velocity.y -= GRAVITY * dt;
    this.position.addScaledVector(this.velocity, dt);
    const speed = this.spin.length();
    if (speed > 1e-6) this.turn.premultiply(_q.setFromAxisAngle(_a.copy(this.spin).divideScalar(speed), speed * dt)).normalize();

    if (this.position.y - this.radius > surface(this.position.x, this.position.z) + 0.3) return;
    let deepest = 0,
      touching = false;
    for (let i = 0; i < RIM_POINTS; i++)
    {
      const angle = i / RIM_POINTS * Math.PI * 2;
      const arm = _a.set(Math.cos(angle) * this.radius, Math.sin(angle) * this.radius, 0).applyQuaternion(this.turn);
      const x = this.position.x + arm.x,
        z = this.position.z + arm.z;
      const ground = surface(x, z) + this.thickness / 2;
      const depth = ground - (this.position.y + arm.y);
      if (depth <= 0) continue;
      touching = true;
      deepest = Math.max(deepest, depth);
      const e = 0.05;
      const normal = _n.set(ground - this.thickness / 2 - surface(x + e, z), e, ground - this.thickness / 2 - surface(x, z + e)).normalize();
      const slide = _b.crossVectors(this.spin, arm).add(this.velocity);
      const closing = slide.dot(normal);
      if (closing >= 0) continue;
      slide.addScaledVector(normal, -closing);
      const push = -closing * (closing < -0.8 ? 1.2 : 1) / this.stiffness(arm, normal); // Dirt gives little back
      const slip = slide.length();
      this.kick(arm, normal, push);
      if (slip > 1e-4)
      {
        slide.divideScalar(slip);
        this.kick(arm, slide, -Math.min(0.7 * push, slip / this.stiffness(arm, slide)));
      }
    }
    if (!touching) return;
    if (!this.landed)
    {
      this.landed = true;
      DustCloudFactory.create(
      {
        position: this.position.clone(),
        color: Config.GROUND_DUST_CONFIG.color,
        kind: 'dirt',
        size: 0.35,
        normal: Y
      });
    }
    this.position.y += deepest * 0.4;
    this.velocity.multiplyScalar(Math.exp(-2.0 * dt));
    this.spin.multiplyScalar(Math.exp(-5.0 * dt));
    this.quiet = this.velocity.length() < 0.25 && this.spin.length() < 1.2 ? this.quiet + dt : 0;
  }

  /** Inverse of the mass felt at a rim point along a direction, 1/kg */
  stiffness(arm, direction)
  {
    return 1 / this.mass + this.turnBy(_c.crossVectors(arm, direction)).cross(arm).dot(direction);
  }

  kick(arm, direction, impulse)
  {
    this.velocity.addScaledVector(direction, impulse / this.mass);
    this.spin.addScaledVector(this.turnBy(_c.crossVectors(arm, direction)), impulse);
  }

  /** Apply the inverse inertia of a disc to a world vector, in place */
  turnBy(v)
  {
    const face = _d.copy(Z).applyQuaternion(this.turn);
    const along = v.dot(face);
    const mr2 = this.mass * this.radius * this.radius;
    return v.addScaledVector(face, -along).multiplyScalar(4 / mr2).addScaledVector(face, along * 2 / mr2);
  }

  dispose()
  {
    Object.values(this.btk).forEach(value => value.delete());
    this.steelTarget.delete();
    this.steelTarget = null;
  }
}
const _a = new THREE.Vector3(),
  _b = new THREE.Vector3(),
  _c = new THREE.Vector3(),
  _d = new THREE.Vector3(),
  _n = new THREE.Vector3(),
  _q = new THREE.Quaternion();

/** Shared parts of every reactive target. Subclasses do the mechanics. */
class ReactiveTarget extends TargetRack
{
  constructor(options)
  {
    super(options);
    this.config = options.config;
    this.plates = [];
    this.arms = []; // Moving bars: {from, to, radius}, world meters
    this.awake = true;
    this.landscape = options.landscape;
    const berm = bermShape(options.config);
    this.surface = (x, z) =>
    {
      const ground = this.landscape.getHeightAt(x, z);
      const inside = berm && x > berm.minX && x < berm.maxX && z < berm.near && z > berm.far;
      return inside ? ground + Math.max(0, bermRise(berm, x, z)) : ground;
    };
  }

  addPlate(diameter, thickness, color)
  {
    const plate = new Plate(diameter, thickness, color);
    plate.owner = this;
    this.plates.push(plate);
    return plate;
  }

  addArm(radius)
  {
    const arm = {
      from: new THREE.Vector3(),
      to: new THREE.Vector3(),
      radius
    };
    this.arms.push(arm);
    return arm;
  }

  /** Draw nothing but the bars: there are no chains or eye bolts */
  getFittings()
  {
    return this.fittings ?? [];
  }

  getTargets()
  {
    return this.plates;
  }

  setBars(bars, feet = [])
  {
    this.frameMeshes = bars.map(geometry => new THREE.Mesh(geometry));
    this.fittings = feet.map(foot => new THREE.BoxGeometry(0.22, 0.016, 0.22).translate(foot.x, foot.y + 0.012, foot.z).toNonIndexed());
  }

  update(dt)
  {
    for (const plate of this.plates)
    {
      if (plate.resetIn !== null)
      {
        plate.resetIn -= dt;
        if (plate.resetIn <= 0)
        {
          plate.resetIn = null;
          this.reset(plate);
          this.awake = true;
        }
      }
      if (plate.size < 1)
      {
        plate.size = Math.min(1, plate.size + dt / GROW_S);
        this.awake = true;
      }
    }
    if (!this.awake)
    {
      this.plates.forEach(plate => plate.moving = false);
      return;
    }
    const steps = Math.max(1, Math.ceil(dt / STEP_S));
    for (let i = 0; i < steps; i++)
    {
      this.step(dt / steps);
      for (const plate of this.plates)
      {
        if (plate.loose && plate.quiet < 0.4) plate.fall(dt / steps, this.surface);
      }
    }
    this.place();
    for (const plate of this.plates)
    {
      plate.moving = true;
      plate.sync();
    }
    ReactiveTargetFactory.draw(this);
    this.awake = !this.settled() || this.plates.some(plate => plate.size < 1 || (plate.loose && plate.quiet < 0.4));
  }

  /** Put a plate on a turning arm: position, attitude, and the velocity that goes with it */
  carry(plate, pivot, arm, axis, angle, rate)
  {
    plate.turn.setFromAxisAngle(axis, angle);
    plate.position.copy(arm).add(pivot);
    plate.spin.copy(axis).multiplyScalar(rate);
    plate.velocity.crossVectors(plate.spin, arm);
  }

  dispose()
  {
    this.plates.forEach(plate => plate.dispose());
    this.plates = [];
    super.dispose();
  }
}

/** Free wheel facing the shooter */
class TexasStar extends ReactiveTarget
{
  constructor(options)
  {
    super(options);
    const c = this.config.reactive;
    this.reach = c.reach; // Hub to plate center
    this.hub = new THREE.Vector3(this.center.x, this.bottomLeft.y + c.hubHeight, this.center.z);
    this.angle = 0.2; // Clockwise from the shooter's side, rad
    this.rate = 0; // rad/s
    const count = 5;
    for (let i = 0; i < count; i++)
    {
      this.addPlate(c.plate, c.thickness, [255, 176, 24]).seat = i / count * Math.PI * 2;
      this.addArm(0.013);
    }
    this.hubBar = this.addArm(0.055);
    this.armInertia = count * 1.3 * this.reach * this.reach / 3 + 0.01; // kg m^2

    const foot = this.bottomLeft.y,
      z = this.center.z - 0.13;
    const V = (x, y, zz) => new THREE.Vector3(this.center.x + x, y, zz);
    const top = this.hub.y;
    this.setBars([
      bar(V(0, foot - 0.3, z), V(0, top + 0.06, z), 0.032),
      bar(V(0, top, z - 0.03), V(0, top, this.center.z), 0.018),
      bar(V(0, top - 0.35, z), V(0, foot - 0.1, z - 0.85), 0.02),
      bar(V(-0.42, foot + 0.03, z), V(0.42, foot + 0.03, z), 0.025)
    ], [V(0, foot, z)]);
    this.place();
  }

  struck(plate, point, impulse, velocity, spin)
  {
    // The bullet knocks the plate off its post. The wheel feels only what is off square
    const lever = point.clone().sub(this.hub);
    this.rate -= 0.25 * lever.cross(impulse).z / this.inertia();
    plate.loose = true;
    plate.landed = false;
    plate.quiet = 0;
    plate.velocity.copy(velocity);
    plate.spin.copy(spin);
    plate.resetIn = ReactiveTargetFactory.resetSeconds;
  }

  inertia()
  {
    let total = this.armInertia;
    for (const plate of this.plates)
      if (!plate.loose) total += plate.mass * this.reach * this.reach;
    return total;
  }

  step(dt)
  {
    let torque = 0;
    for (const plate of this.plates)
      if (!plate.loose) torque += plate.mass * plate.size * GRAVITY * this.reach * Math.sin(this.angle + plate.seat);
    torque -= 0.30 * this.rate;
    this.push = torque;
    const inertia = this.inertia();
    this.rate += torque / inertia * dt;
    // Bearing drag can stop the wheel but not turn it
    const drag = 0.22 / inertia * dt;
    this.rate = Math.abs(this.rate) <= drag ? 0 : this.rate - Math.sign(this.rate) * drag;
    this.angle += this.rate * dt;
  }

  settled()
  {
    return this.rate === 0 && Math.abs(this.push) < 0.22;
  }

  place()
  {
    this.plates.forEach((plate, i) =>
    {
      const angle = this.angle + plate.seat;
      const out = new THREE.Vector3(Math.sin(angle), Math.cos(angle), 0);
      this.arms[i].from.copy(this.hub);
      this.arms[i].to.copy(this.hub).addScaledVector(out, this.reach + 0.04);
      if (!plate.loose) this.carry(plate, this.hub, out.multiplyScalar(this.reach).setZ(0.03), Z, -angle, -this.rate);
    });
    this.hubBar.from.copy(this.hub).setZ(this.hub.z - 0.03);
    this.hubBar.to.copy(this.hub).setZ(this.hub.z + 0.035);
  }

  reset(plate)
  {
    plate.loose = false;
    plate.size = 0.02;
    plate.steelTarget.clearImpacts();
    ReactiveTargetFactory.copyTexture(plate);
  }
}

/** Paddles that swing round a post, from one side to the other */
class DuelingTree extends ReactiveTarget
{
  constructor(options)
  {
    super(options);
    const c = this.config.reactive;
    this.reach = c.reach;
    const count = 6;
    const foot = this.bottomLeft.y;
    for (let i = 0; i < count; i++)
    {
      const plate = this.addPlate(c.plate, c.thickness, i % 2 ? [255, 120, 20] : [40, 110, 255]);
      plate.pivot = new THREE.Vector3(this.center.x, foot + c.firstHeight + i * c.spacing, this.center.z);
      plate.angle = i % 2 ? Math.PI : 0; // 0 = on the right, pi = on the left
      plate.rate = 0;
      this.addArm(0.011);
    }
    const V = (x, y, z) => new THREE.Vector3(this.center.x + x, y, this.center.z + z);
    const top = foot + c.firstHeight + (count - 0.35) * c.spacing;
    this.setBars([
      bar(V(0, foot - 0.3, 0), V(0, top, 0), 0.028),
      bar(V(-0.4, foot + 0.03, 0), V(0.4, foot + 0.03, 0), 0.025),
      bar(V(0, foot + 0.03, -0.5), V(0, foot + 0.03, 0.4), 0.025)
    ], [V(0, foot, 0)]);
    this.place();
  }

  struck(plate, point, impulse)
  {
    const lever = point.sub(plate.pivot);
    plate.rate += lever.cross(impulse).y / this.inertia(plate);
  }

  inertia(plate)
  {
    return plate.mass * (this.reach * this.reach + plate.radius * plate.radius / 4) + 0.02;
  }

  step(dt)
  {
    for (const plate of this.plates)
    {
      // The hinge is tipped a little, so a paddle settles to whichever side is nearer
      plate.rate += (-0.9 * Math.sin(2 * plate.angle) - 0.03 * plate.rate) / this.inertia(plate) * dt;
      plate.angle += plate.rate * dt;
      const stop = plate.angle < 0 ? 0 : plate.angle > Math.PI ? Math.PI : null;
      if (stop === null) continue;
      plate.angle = stop;
      plate.rate = Math.abs(plate.rate) < 0.6 ? 0 : -plate.rate * 0.22;
    }
  }

  settled()
  {
    return this.plates.every(plate => plate.rate === 0);
  }

  place()
  {
    this.plates.forEach((plate, i) =>
    {
      const out = new THREE.Vector3(Math.cos(plate.angle), 0, -Math.sin(plate.angle));
      this.arms[i].from.copy(plate.pivot);
      this.arms[i].to.copy(plate.pivot).addScaledVector(out, this.reach - plate.radius * 0.7);
      this.carry(plate, plate.pivot, out.multiplyScalar(this.reach), Y, plate.angle, plate.rate);
    });
  }

  reset()
  {}
}

/** Plates standing on a bar, hinged at the bottom */
class PlateRack extends ReactiveTarget
{
  constructor(options)
  {
    super(options);
    const c = this.config.reactive;
    const count = 6;
    const foot = this.bottomLeft.y,
      rail = foot + c.railHeight;
    for (let i = 0; i < count; i++)
    {
      const plate = this.addPlate(c.plate, c.thickness, [255, 40, 40]);
      plate.pivot = new THREE.Vector3(this.bottomLeft.x + (i + 0.5) / count * this.width, rail + 0.03, this.center.z);
      plate.angle = PlateRack.REST; // Tipped back from upright
      plate.rate = 0;
      this.addArm(0.012);
    }
    const V = (x, y, z) => new THREE.Vector3(x, y, this.center.z + z);
    const bars = [
      bar(V(this.bottomLeft.x - 0.05, rail, 0), V(this.topRight.x + 0.05, rail, 0), 0.03),
      bar(V(this.bottomLeft.x - 0.05, rail, -0.2), V(this.topRight.x + 0.05, rail, -0.2), 0.018)
    ];
    const feet = [];
    for (const x of [this.bottomLeft.x, this.topRight.x])
    {
      bars.push(bar(V(x, foot - 0.3, 0), V(x, rail, 0), 0.026));
      bars.push(bar(V(x, foot - 0.1, -0.6), V(x, rail, -0.1), 0.018));
      bars.push(bar(V(x, rail, 0), V(x, rail, -0.2), 0.018));
      feet.push(V(x, foot, 0));
    }
    this.setBars(bars, feet);
    this.place();
  }

  struck(plate, point, impulse)
  {
    if (plate.rising) return;
    const lever = point.sub(plate.pivot);
    plate.rate -= lever.cross(impulse).x / this.inertia(plate);
  }

  inertia(plate)
  {
    const r = plate.radius + 0.02;
    return plate.mass * (r * r + plate.radius * plate.radius / 4);
  }

  step(dt)
  {
    for (const plate of this.plates)
    {
      if (plate.rising)
      {
        plate.angle -= PlateRack.DOWN / RISE_S * dt;
        plate.rate = 0;
        if (plate.angle <= PlateRack.REST)
        {
          plate.angle = PlateRack.REST;
          plate.rising = false;
        }
        continue;
      }
      if (plate.rate === 0 && (plate.angle === PlateRack.REST || plate.angle === PlateRack.DOWN)) continue;
      plate.rate += plate.mass * GRAVITY * (plate.radius + 0.02) * Math.sin(plate.angle) / this.inertia(plate) * dt;
      plate.angle += plate.rate * dt;
      if (plate.angle >= PlateRack.DOWN)
      {
        plate.angle = PlateRack.DOWN;
        plate.rate = plate.rate < 1.5 ? 0 : -plate.rate * 0.2;
        plate.resetIn ??= ReactiveTargetFactory.resetSeconds;
      }
      else if (plate.angle < PlateRack.REST)
      {
        plate.angle = PlateRack.REST;
        plate.rate = 0;
      }
    }
  }

  settled()
  {
    return this.plates.every(plate => plate.rate === 0 && !plate.rising);
  }

  place()
  {
    this.plates.forEach((plate, i) =>
    {
      const up = new THREE.Vector3(0, Math.cos(plate.angle), -Math.sin(plate.angle));
      this.arms[i].from.copy(plate.pivot);
      this.arms[i].to.copy(plate.pivot).addScaledVector(up, plate.radius * 0.5);
      this.carry(plate, plate.pivot, up.multiplyScalar(plate.radius + 0.02), X, -plate.angle, -plate.rate);
      // Welded to the front of its hinge arm
      plate.position.addScaledVector(_a.copy(Z).applyQuaternion(plate.turn), 0.02);
    });
  }

  reset(plate)
  {
    plate.rising = true;
  }
}
PlateRack.REST = -0.06; // rad, leaning on its front stop
PlateRack.DOWN = 1.52;

/** A big plate below and a small one above on one pivot */
class Spinner extends ReactiveTarget
{
  constructor(options)
  {
    super(options);
    const c = this.config.reactive;
    this.reach = c.reach;
    this.hub = new THREE.Vector3(this.center.x, this.bottomLeft.y + c.hubHeight, this.center.z);
    this.angle = 0; // Lower plate swung away from the shooter, rad
    this.rate = 0;
    this.addPlate(c.plate, c.thickness, [255, 176, 24]).side = -1;
    this.addPlate(c.smallPlate, c.thickness, [255, 40, 40]).side = 1;
    this.addArm(0.014);
    const V = (x, y, z) => new THREE.Vector3(this.center.x + x, y, this.center.z + z);
    const foot = this.bottomLeft.y,
      top = this.hub.y,
      half = c.plate / 2 + 0.10;
    const bars = [bar(V(-half, top, 0), V(half, top, 0), 0.016)];
    const feet = [];
    for (const x of [-half, half])
    {
      bars.push(bar(V(x, foot - 0.3, 0), V(x, top + 0.04, 0), 0.026));
      bars.push(bar(V(x, foot - 0.1, -0.5), V(x, top - 0.3, 0), 0.018));
      feet.push(V(x, foot, 0));
    }
    this.setBars(bars, feet);
    this.place();
  }

  inertia()
  {
    return this.plates.reduce((sum, plate) => sum + plate.mass * (this.reach * this.reach + plate.radius * plate.radius / 4), 0.03);
  }

  struck(plate, point, impulse)
  {
    this.rate += point.sub(this.hub).cross(impulse).x / this.inertia();
  }

  step(dt)
  {
    const uneven = this.plates[0].mass - this.plates[1].mass;
    this.push = -uneven * GRAVITY * this.reach * Math.sin(this.angle) - 0.05 * this.rate;
    const inertia = this.inertia();
    this.rate += this.push / inertia * dt;
    const drag = 0.14 / inertia * dt;
    this.rate = Math.abs(this.rate) <= drag ? 0 : this.rate - Math.sign(this.rate) * drag;
    this.angle += this.rate * dt;
  }

  settled()
  {
    return this.rate === 0 && Math.abs(this.push) < 0.14;
  }

  place()
  {
    const down = new THREE.Vector3(0, -Math.cos(this.angle), -Math.sin(this.angle));
    this.arms[0].from.copy(this.hub).addScaledVector(down, this.reach);
    this.arms[0].to.copy(this.hub).addScaledVector(down, -this.reach);
    for (const plate of this.plates)
    {
      this.carry(plate, this.hub, down.clone().multiplyScalar(-plate.side * this.reach), X, this.angle, this.rate);
      plate.position.addScaledVector(_a.copy(Z).applyQuaternion(plate.turn), 0.022);
    }
  }

  reset()
  {}
}

const KINDS = {
  star: TexasStar,
  tree: DuelingTree,
  plates: PlateRack,
  spinner: Spinner
};

/** Owns the drawing of every reactive target: one mesh for plates, one for moving bars */
export class ReactiveTargetFactory
{
  static targets = [];
  static plates = [];
  static resetSeconds = 20; // Until a fallen plate is back
  static scene = null;
  static plateMesh = null;
  static armMesh = null;
  static texture = null;
  static textureData = null;

  /**
   * Build one from its entry in Config.TARGET_RACKS_CONFIG
   * @param {Object} config - Entry with a `reactive` part
   * @param {Object} options - {bottomLeft, topRight, scene, landscape}
   */
  static create(config, options)
  {
    const target = new KINDS[config.reactive.kind](
    {
      ...options,
      config
    });
    this.targets.push(target);
    TargetRackFactory.racks.push(target); // Frame, shadow and obstacle like any other rack
    return target;
  }

  /** Call once after all are created */
  static initialize(scene, uniforms)
  {
    this.scene = scene;
    this.plates = this.targets.flatMap(target => target.plates);
    if (this.plates.length === 0) return;
    const layer = TEXTURE_SIZE * 2 * TEXTURE_SIZE * 4;
    this.textureData = new Uint8Array(layer * this.plates.length);
    this.texture = new THREE.DataArrayTexture(this.textureData, TEXTURE_SIZE * 2, TEXTURE_SIZE, this.plates.length);
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    const geometry = SteelTargetFactory.createUnitCircleGeometry();
    geometry.setAttribute('instanceTargetIndex', new THREE.InstancedBufferAttribute(Float32Array.from(this.plates, (_, i) => i), 1));
    this.plateMesh = new THREE.InstancedMesh(geometry, SteelTargetFactory.createInstancedMaterial(this.texture, uniforms), this.plates.length);
    this.plates.forEach((plate, i) =>
    {
      plate.index = i;
      plate.sync(); // The collision grid reads positions before the first step
      this.textureData.set(plate.steelTarget.getTexture(), i * layer);
    });
    this.texture.needsUpdate = true;

    let bars = 0;
    for (const target of this.targets)
      for (const arm of target.arms) arm.index = bars++;
    this.armMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 12), weather(new THREE.MeshStandardMaterial(
    {
      color: 0x55585b,
      roughness: 0.55,
      metalness: 0.7
    }), uniforms,
    {
      key: 'arm',
      surface: ''
    }), bars);
    this.armMesh.raycast = () =>
    {}; // Focus on the plates
    for (const mesh of [this.plateMesh, this.armMesh])
    {
      mesh.frustumCulled = false;
      mesh.layers.enable(SHADOW_LAYER);
      scene.add(mesh);
    }
    this.targets.forEach(target => this.draw(target));
  }

  /** Lay out one target's plates and bars */
  static draw(target)
  {
    if (!this.plateMesh) return;
    for (const plate of target.plates)
    {
      _b.set(plate.radius * 2 * plate.size, plate.radius * 2 * plate.size, plate.thickness);
      this.plateMesh.setMatrixAt(plate.index, _m.compose(plate.position, plate.turn, _b));
    }
    for (const arm of target.arms)
    {
      const along = _a.subVectors(arm.to, arm.from);
      const length = along.length();
      _q.setFromUnitVectors(Y, along.divideScalar(length));
      _c.addVectors(arm.from, arm.to).multiplyScalar(0.5);
      this.armMesh.setMatrixAt(arm.index, _m.compose(_c, _q, _b.set(arm.radius, length, arm.radius)));
    }
    this.plateMesh.instanceMatrix.needsUpdate = true;
    this.plateMesh.boundingSphere = null; // Worked out again when the range finder needs it
    this.armMesh.instanceMatrix.needsUpdate = true;
  }

  /** Send one plate's paint to the GPU */
  static copyTexture(plate)
  {
    if (!this.texture) return;
    this.textureData.set(plate.steelTarget.getTexture(), plate.index * TEXTURE_SIZE * 2 * TEXTURE_SIZE * 4);
    this.texture.addLayerUpdate(plate.index);
    this.texture.needsUpdate = true;
  }

  static update(dt)
  {
    for (const target of this.targets) target.update(dt);
  }

  static getPlates()
  {
    return this.targets.flatMap(target => target.plates);
  }

  /** The targets themselves are disposed with the other racks */
  static deleteAll()
  {
    for (const mesh of [this.plateMesh, this.armMesh])
    {
      if (!mesh) continue;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
    this.texture?.dispose();
    this.plateMesh = this.armMesh = this.texture = this.textureData = this.scene = null;
    this.targets = [];
    this.plates = [];
  }
}
const _m = new THREE.Matrix4();
