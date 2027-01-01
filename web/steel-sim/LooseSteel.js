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
  SHADOW_LAYER
}
from './RackShadows.js';

/**
 * LooseSteel - a plate, or a piece of one, that nothing holds any more.
 * It flies, tumbles over the ground and comes to rest. SI units.
 */

const GRAVITY = 9.80665; // m/s^2
const STEP_S = 1 / 240;
const RIM_POINTS = 8;
const SHRINK_S = 0.4; // Shards go away over this long
const MAX_SHARDS = 60;
const CRUMB_SECONDS = 6;

const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const between = (lo, hi) => lo + (hi - lo) * Math.random();

/** Takes everything as a disc, which is near enough for steel that lands on dirt */
export class LooseSteel
{
  constructor(radius, thickness, mass)
  {
    this.radius = radius;
    this.thickness = thickness;
    this.mass = mass;
    this.position = new THREE.Vector3();
    this.turn = new THREE.Quaternion();
    this.velocity = new THREE.Vector3();
    this.spin = new THREE.Vector3(); // rad/s, world axes
    this.landed = false;
    this.quiet = 0; // Seconds spent lying still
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

  /** Held by a chain that has run out: takes away the speed that would stretch it, and what it has stretched */
  hang(dt, lug, top, length)
  {
    const arm = _a.copy(lug).applyQuaternion(this.turn);
    const way = _n.copy(top).sub(this.position).sub(arm);
    const stretch = way.length() - length;
    if (stretch <= 0) return;
    way.normalize();
    const closing = _b.crossVectors(this.spin, arm).add(this.velocity).dot(way);
    const push = (Math.min(3, stretch * 20) - closing) / this.stiffness(arm, way);
    if (push > 0) this.kick(arm, way, push);
    this.velocity.multiplyScalar(Math.exp(-0.25 * dt));
    this.spin.multiplyScalar(Math.exp(-0.9 * dt));
  }
}
const _a = new THREE.Vector3(),
  _b = new THREE.Vector3(),
  _c = new THREE.Vector3(),
  _d = new THREE.Vector3(),
  _n = new THREE.Vector3(),
  _q = new THREE.Quaternion();

/** The pieces of plates that broke */
export class ShardFactory
{
  static shards = [];
  static scene = null;
  static surface = null;

  /**
   * @param {THREE.Scene} scene
   * @param {Function} surface - (x, z) => height of the ground, berms included
   */
  static init(scene, surface)
  {
    this.scene = scene;
    this.surface = surface;
  }

  /**
   * Break a plate: a few big pieces along the cracks, and crumbs from around the hole
   * @param {Object} plate - {position, turn, velocity, width, height, thickness, mass, oval}
   * @param {Object} look - {material, layer} the plate is drawn with, so its paint and marks stay on the pieces
   * @param {THREE.Vector3} point - Where it was hit, in the world
   * @param {Object} strike - From strikeOf(), with the way the bullet went
   * @param {number} reach - From damageOf()
   * @param {number} seconds - How long they lie there
   */
  static shatter(plate, look, point, strike, reach, seconds)
  {
    const hit = point.clone().sub(plate.position).applyQuaternion(plate.turn.clone().invert());
    hit.x = THREE.MathUtils.clamp(hit.x, -0.42 * plate.width, 0.42 * plate.width);
    hit.y = THREE.MathUtils.clamp(hit.y, -0.42 * plate.height, 0.42 * plate.height);
    if (plate.oval)
    {
      const out = Math.hypot(hit.x / plate.width, hit.y / plate.height) / 0.42;
      if (out > 1) hit.divideScalar(out);
    }
    const whole = plate.width * plate.height * (plate.oval ? Math.PI / 4 : 1);
    const way = strike.way ?? plate.velocity.clone().normalize(),
      speed = plate.velocity.length();
    const count = THREE.MathUtils.clamp(Math.round(1.2 + 1.3 * reach + between(-0.7, 0.9)), 2, 6);
    for (const { outline, crumb } of this.crack(plate, hit, count, strike.diameter ?? 0.013))
    {
      const signed = THREE.ShapeUtils.area(outline);
      const center = new THREE.Vector2();
      outline.forEach((p, i) =>
      {
        const q = outline[(i + 1) % outline.length];
        center.addScaledVector(p.clone().add(q), p.cross(q) / (6 * signed));
      });
      const size = Math.max(...outline.map(p => p.distanceTo(center)));
      const shard = new LooseSteel(size * 0.8, plate.thickness, Math.max(0.01, plate.mass * Math.abs(signed) / whole));
      shard.turn.copy(plate.turn);
      shard.position.set(center.x, center.y, 0).applyQuaternion(plate.turn).add(plate.position);
      const arm = new THREE.Vector3(center.x - hit.x, center.y - hit.y, 0);
      const far = arm.length() || 1;
      const out = arm.divideScalar(far).applyQuaternion(plate.turn);
      if (crumb)
      {
        // Blown out of the back with what is left of the bullet
        shard.velocity.copy(way).multiplyScalar(between(8, 30)).addScaledVector(out, between(2, 9));
        shard.spin.set(between(-60, 60), between(-60, 60), between(-60, 60));
        shard.landed = true; // Too light to raise dust
      }
      else
      {
        // Steel is heavy: the pieces part slowly, and each folds back where the bullet went in
        shard.velocity.copy(plate.velocity).multiplyScalar(between(0.75, 1.15)).addScaledVector(out, between(0.4, 1.3) * strike.size);
        shard.velocity.y += between(0, 0.8);
        shard.spin.crossVectors(way, out).multiplyScalar(Math.min(16, between(0.3, 0.7) * (speed + 2) / far));
        shard.spin.addScaledVector(way, between(-2.5, 2.5));
      }
      shard.left = crumb ? Math.min(seconds, CRUMB_SECONDS) : seconds;

      // Drawn as the plates are, with one in the batch, so the shader is ready
      shard.mesh = new THREE.InstancedMesh(this.shape(outline, center, plate), look.material, 1);
      shard.mesh.geometry.setAttribute('instanceTargetIndex', new THREE.InstancedBufferAttribute(new Float32Array([look.layer]), 1));
      shard.mesh.frustumCulled = false;
      shard.mesh.layers.enable(SHADOW_LAYER);
      this.scene.add(shard.mesh);
      this.shards.push(shard);
      this.place(shard);
    }
    while (this.shards.length > MAX_SHARDS) this.drop(this.shards.shift());
  }

  /**
   * Cracks run from a hole to the edges, and the steel right around the hole crumbles
   * @returns {Object[]} {outline, crumb}, counterclockwise outlines in the plate's own plane
   */
  static crack(plate, hit, count, caliber)
  {
    const a = plate.width / 2,
      b = plate.height / 2;
    const rim = (angle) =>
    {
      const c = Math.cos(angle),
        s = Math.sin(angle);
      if (!plate.oval)
      {
        const tx = Math.abs(c) < 1e-9 ? Infinity : (Math.sign(c) * a - hit.x) / c,
          ty = Math.abs(s) < 1e-9 ? Infinity : (Math.sign(s) * b - hit.y) / s;
        return Math.min(tx, ty);
      }
      const A = (c / a) ** 2 + (s / b) ** 2,
        B = hit.x * c / (a * a) + hit.y * s / (b * b),
        C = (hit.x / a) ** 2 + (hit.y / b) ** 2 - 1;
      return (-B + Math.sqrt(B * B - A * C)) / A;
    };
    const at = (angle, r) => new THREE.Vector2(hit.x + Math.cos(angle) * r, hit.y + Math.sin(angle) * r);
    const TURN = 2 * Math.PI;
    const first = Math.random() * TURN;
    const wide = Math.min(2.5 * caliber, 0.16 * Math.min(plate.width, plate.height));
    const phases = [Math.random() * TURN, Math.random() * TURN];
    const ring = angle => Math.min(0.5 * rim(angle), wide * (1 + 0.25 * Math.sin(3 * angle + phases[0]) + 0.15 * Math.sin(7 * angle + phases[1])));
    const cuts = Array.from(
    {
      length: count
    }, (_, i) => first + (i + between(-0.3, 0.3)) / count * TURN);
    const cracks = cuts.map((angle) =>
    {
      // It wanders, with a tooth here and there, and both pieces share the line
      const from = ring(angle),
        r = rim(angle);
      const line = [at(angle, from)];
      const bend = between(-0.14, 0.14);
      for (const t of [0.14, 0.3, 0.45, 0.6, 0.74, 0.88]) line.push(at(angle + bend * Math.sin(Math.PI * t) + between(-0.05, 0.05), from + (r - from) * (t + between(-0.04, 0.04))));
      return [...line, at(angle, r)];
    });
    /** Along the crumbled edge, without its ends */
    const arc = (from, to) =>
    {
      const steps = Math.max(1, Math.ceil((to - from) / 0.3));
      return Array.from(
      {
        length: steps - 1
      }, (_, i) => from + (i + 1) / steps * (to - from)).map(angle => at(angle, ring(angle)));
    };
    const corners = plate.oval ? [] : [
      [a, b],
      [-a, b],
      [-a, -b],
      [a, -b]
    ].map(([x, y]) => Math.atan2(y - hit.y, x - hit.x));
    const pieces = cuts.map((from, i) =>
    {
      const to = i + 1 < count ? cuts[i + 1] : cuts[0] + TURN;
      const angles = corners.map(angle => from + ((angle - from) % TURN + TURN) % TURN).filter(angle => angle > from + 0.01 && angle < to - 0.01);
      if (plate.oval)
        for (let angle = from + 0.2; angle < to - 0.1; angle += 0.2) angles.push(angle);
      angles.sort((p, q) => p - q);
      return {
        outline: [...cracks[i], ...angles.map(angle => at(angle, rim(angle))), ...[...cracks[(i + 1) % count]].reverse(), ...arc(from, to).reverse()],
        crumb: false
      };
    });
    const CRUMBS = 7;
    for (let i = 0; i < CRUMBS; i++)
    {
      if (Math.random() < 0.3) continue; // Gone to dust
      const from = first + i / CRUMBS * TURN,
        to = from + TURN / CRUMBS;
      pieces.push(
      {
        outline: [at(from, 0.4 * ring(from)), at(from, ring(from)), ...arc(from, to), at(to, ring(to)), at(to, 0.4 * ring(to))],
        crumb: true
      });
    }
    return pieces;
  }

  /** A flat piece with both faces and its edge. Texture places are those of the whole plate (see SteelTargetFactory). */
  static shape(outline, center, plate)
  {
    const positions = [],
      uvs = [];
    const deep = plate.thickness / 2;
    const onRim = p => plate.oval ?
      Math.hypot(2 * p.x / plate.width, 2 * p.y / plate.height) > 0.995 :
      Math.max(Math.abs(2 * p.x / plate.width), Math.abs(2 * p.y / plate.height)) > 0.995;
    const add = (p, side, face, edge = -1) =>
    {
      positions.push(p.x - center.x, p.y - center.y, side * deep);
      if (face) uvs.push((p.x / plate.width + 0.5) * 0.5 + (side > 0 ? 0.5 : 0), p.y / plate.height + 0.5);
      else uvs.push(edge, -1);
    };
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(outline, []))
    {
      for (const n of [i, k, j]) add(outline[n], -1, true);
      for (const n of [i, j, k]) add(outline[n], 1, true);
    }
    outline.forEach((p, i) =>
    {
      const q = outline[(i + 1) % outline.length];
      const edge = onRim(p) && onRim(q) ? -1 : -2; // -2 is a fresh break
      for (const [point, side] of [
          [p, -1],
          [q, -1],
          [q, 1],
          [p, -1],
          [q, 1],
          [p, 1]
        ]) add(point, side, false, edge);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.computeVertexNormals();
    return geometry;
  }

  static place(shard)
  {
    shard.mesh.setMatrixAt(0, _m.compose(shard.position, shard.turn, _a.setScalar(Math.max(1e-3, Math.min(1, shard.left / SHRINK_S)))));
    shard.mesh.instanceMatrix.needsUpdate = true;
  }

  static update(dt)
  {
    const steps = Math.max(1, Math.ceil(dt / STEP_S));
    this.shards = this.shards.filter((shard) =>
    {
      shard.left -= dt;
      if (shard.left <= 0)
      {
        this.drop(shard);
        return false;
      }
      const moving = shard.quiet < 0.4;
      for (let i = 0; i < steps && shard.quiet < 0.4; i++) shard.fall(dt / steps, this.surface);
      if (moving || shard.left < SHRINK_S) this.place(shard);
      return true;
    });
  }

  /** The material belongs to the plates */
  static drop(shard)
  {
    this.scene.remove(shard.mesh);
    shard.mesh.geometry.dispose();
    shard.mesh.dispose();
  }

  /** Call before the plates are deleted */
  static deleteAll()
  {
    this.shards.forEach(shard => this.drop(shard));
    this.shards = [];
    this.scene = null;
  }
}
const _m = new THREE.Matrix4();

/** A piece of chain: points a link apart, held at its last point, or at neither end */
export class Rope
{
  /**
   * @param {THREE.Vector3[]} points - From the free end to the held one
   * @param {number} pitch - Meters between them
   * @param {THREE.Vector3} whip - m/s the free end starts with
   */
  constructor(points, pitch, whip)
  {
    this.points = points;
    this.pitch = pitch;
    this.velocities = points.map((_, i) => whip.clone().multiplyScalar(1 - i / points.length));
    this.before = points.map(point => point.clone());
  }

  /**
   * @param {number} h - s
   * @param {THREE.Vector3|null} held - Where the last point is now
   * @param {Function} surface - (x, z) => height of the ground
   * @param {Function} [clear] - Moves a point out of what it must not pass through
   */
  step(h, held, surface, clear)
  {
    const { points, before, velocities, pitch } = this;
    const end = points.length - 1;
    points.forEach((point, i) =>
    {
      before[i].copy(point);
      velocities[i].y -= 9.81 * h;
      point.addScaledVector(velocities[i].multiplyScalar(Math.exp(-1.2 * h)), h);
    });
    for (let pass = 0; pass < 10; pass++)
    {
      if (held) points[end].copy(held);
      for (let i = end; i > 0; i--)
      {
        const way = _a.subVectors(points[i - 1], points[i]);
        const off = (way.length() - pitch) / (way.length() || 1);
        const fixed = held && i === end;
        if (!fixed) points[i].addScaledVector(way, off * 0.5);
        points[i - 1].addScaledVector(way, fixed ? -off : -off * 0.5);
      }
    }
    if (held) points[end].copy(held);
    points.forEach((point, i) =>
    {
      if (clear && i < end) clear(point);
      velocities[i].subVectors(point, before[i]).divideScalar(h);
      const floor = surface(point.x, point.z) + 0.01;
      if (point.y >= floor || (held && i === end)) return;
      point.y = floor;
      velocities[i].multiplyScalar(0.5).setY(0);
    });
  }
}

const SLUGS = 16;
const SLUG_SECONDS = 8;

/** Flattened bullets that bounced off steel, until they have lain on the ground a while */
export class SlugFactory
{
  static mesh = null;
  static slugs = [];
  static surface = null;

  /**
   * @param {THREE.Scene} scene
   * @param {Function} surface - (x, z) => height of whatever is there, meters
   */
  static init(scene, surface)
  {
    this.surface = surface;
    const geometry = new THREE.CylinderGeometry(0.5, 0.42, 0.35, 10);
    const material = new THREE.MeshStandardMaterial(
    {
      color: 0x8d8f94,
      roughness: 0.45,
      metalness: 0.7
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, SLUGS);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  static create(position, velocity, diameter)
  {
    if (!this.mesh) return;
    if (this.slugs.length >= SLUGS) this.slugs.shift();
    this.slugs.push(
    {
      position: position.clone(),
      velocity: velocity.clone(),
      axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      angle: 0,
      spin: 40 + 80 * Math.random(), // rad/s
      size: 1.8 * diameter,
      age: 0
    });
  }

  static update(dt)
  {
    if (!this.mesh || (this.slugs.length === 0 && this.mesh.count === 0)) return;
    this.slugs = this.slugs.filter(slug => (slug.age += dt) < SLUG_SECONDS);
    const turn = new THREE.Quaternion(),
      size = new THREE.Vector3(),
      matrix = new THREE.Matrix4();
    this.slugs.forEach((slug, i) =>
    {
      const { position, velocity } = slug;
      velocity.y -= 9.81 * dt;
      velocity.multiplyScalar(Math.exp(-0.25 * dt));
      position.addScaledVector(velocity, dt);
      slug.angle += slug.spin * dt;
      const floor = this.surface(position.x, position.z) + 0.2 * slug.size;
      if (position.y < floor)
      {
        position.y = floor;
        velocity.y = Math.abs(velocity.y) < 0.6 ? 0 : -0.2 * velocity.y;
        velocity.x *= 0.45;
        velocity.z *= 0.45;
        slug.spin *= 0.4;
      }
      this.mesh.setMatrixAt(i, matrix.compose(position, turn.setFromAxisAngle(slug.axis, slug.angle), size.setScalar(slug.size)));
    });
    this.mesh.count = this.slugs.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  static deleteAll()
  {
    this.mesh?.removeFromParent();
    this.mesh?.geometry.dispose();
    this.mesh?.material.dispose();
    this.mesh?.dispose();
    this.mesh = null;
    this.slugs = [];
  }
}
