import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import
{
  WindFlagFactory
}
from './WindFlag.js';
import
{
  WindSockFactory
}
from './WindSock.js';
import
{
  DustCloudFactory
}
from './DustCloud.js';
import
{
  Config
}
from './config.js';
import
{
  keepOut,
  rackBoxes
}
from './Obstacles.js';
import
{
  weather
}
from './Environment.js';

const LOG_PREFIX = '[Zombie]';
const DETAIL_RANGE = 320; // m, ones past this are drawn with the simple shape
const DETAIL_VIEW = 90; // m from the free camera of the shot analysis
const HEIGHT = 1.9; // m, how deep one starts in the ground
const MAX_WOUNDS = 12;
const GRAVITY = 9.81;
const LOOK_AHEAD = 20; // m, how far off an obstacle is walked around
const BLOOD = {
  r: 96,
  g: 232,
  b: 30
};

// Rags and skin, as shares of the color in the model
const SHIRTS = [
  [0.95, 0.90, 0.78],
  [0.55, 0.14, 0.10],
  [0.20, 0.30, 0.52],
  [0.34, 0.16, 0.42],
  [0.34, 0.34, 0.36]
];
const TROUSERS = [
  [0.16, 0.20, 0.34],
  [0.26, 0.19, 0.12],
  [0.13, 0.13, 0.14]
];
const SKINS = [
  [1, 1, 1],
  [0.80, 1.12, 0.90],
  [0.95, 1.15, 0.60]
];

// What comes off when a bone is shot: the bone it breaks at, and every bone that goes with it
const LIMBS = {
  head: ['head', 'jaw'],
  armL: ['armL', 'foreL', 'handL'],
  foreL: ['foreL', 'handL'],
  armR: ['armR', 'foreR', 'handR'],
  foreR: ['foreR', 'handR'],
  thighL: ['thighL', 'shinL', 'footL'],
  shinL: ['shinL', 'footL'],
  thighR: ['thighR', 'shinR', 'footR'],
  shinR: ['shinR', 'footR']
};
const BREAKS_AT = {
  handL: 'foreL',
  handR: 'foreR',
  footL: 'shinL',
  footR: 'shinR'
};
const STUMPS = {
  head: 0.075,
  arm: 0.065,
  fore: 0.045,
  thigh: 0.080,
  shin: 0.050
}; // m, how far up the raw end reaches

const _matrix = new THREE.Matrix4(),
  _position = new THREE.Vector3(),
  _quaternion = new THREE.Quaternion(),
  _scale = new THREE.Vector3(),
  _turn = new THREE.Quaternion(),
  _axis2 = new THREE.Vector3();

const pick = list => list[Math.floor(Math.random() * list.length)];
const between = (lo, hi) => lo + (hi - lo) * Math.random();

/** A piece that has come off: flies, tumbles, bounces, lies there, and fades */
class Gib
{
  /**
   * @param {Object} part - From ZombieFactory.parts
   * @param {Zombie} zombie - Who loses it
   * @param {Object} look - Its colors and wounds, a copy, as the zombie comes back with others
   * @param {THREE.Vector3} velocity - m/s, some scatter is added
   */
  constructor(part, zombie, look, velocity)
  {
    this.material = ZombieFactory.createMaterial(look);
    this.pivot = new THREE.Group();
    const mesh = new THREE.Mesh(part.geometry, this.material);
    mesh.position.copy(part.center).negate();
    this.pivot.add(mesh);
    this.radius = part.radius * zombie.size;

    // Starts where that part of the body is now
    const bone = zombie.bones[part.bone];
    _matrix.multiplyMatrices(bone.matrixWorld, zombie.inverses[part.bone]).decompose(this.pivot.position, this.pivot.quaternion, this.pivot.scale);
    this.pivot.position.copy(part.center).applyMatrix4(_matrix);

    this.velocity = velocity.clone().add(new THREE.Vector3(between(-1.5, 1.5), between(1.8, 4.2), between(-1.5, 1.5)));
    this.axis = new THREE.Vector3(between(-1, 1), between(-1, 1), between(-1, 1)).normalize();
    this.spin = between(6, 15);
    this.age = 0;
    this.drip = 0;
    ZombieFactory.scene.add(this.pivot);
  }

  /** @returns {boolean} False once it is gone */
  update(dt)
  {
    this.age += dt;
    const p = this.pivot.position;
    if (this.spin > 0)
    {
      this.velocity.y -= GRAVITY * dt;
      p.addScaledVector(this.velocity, dt);
      this.pivot.quaternion.premultiply(_turn.setFromAxisAngle(this.axis, this.spin * dt));
      const floor = ZombieFactory.groundAt(p.x, p.z) + this.radius * 0.45;
      if (p.y < floor)
      {
        p.y = floor;
        this.velocity.set(this.velocity.x * 0.45, Math.abs(this.velocity.y) * 0.28, this.velocity.z * 0.45);
        this.spin *= 0.45;
        if (this.velocity.length() < 0.7) this.spin = 0;
      }
      this.drip += dt;
      if (this.drip > 0.035)
      {
        this.drip = 0;
        ZombieFactory.drop(p, this.velocity, 0.25);
      }
    }
    const left = Config.ZOMBIE_CONFIG.limbSeconds - this.age;
    this.material.opacity = THREE.MathUtils.clamp(left / 1.5, 0, 1);
    return left > 0;
  }

  dispose()
  {
    this.pivot.removeFromParent();
    this.material.dispose(); // The shape is shared
  }
}

/**
 * Zombie - climbs out of the ground downrange and comes for the shooter.
 * What a hit does goes with the energy the bullet brings: a .22 only wounds, a rifle takes off what it
 * strikes, and a big one blows the whole thing apart. One that lives through a hit gets angry and runs,
 * without an arm if need be, but not without a leg.
 */
export class Zombie
{
  constructor(model, objectId)
  {
    this.objectId = objectId;
    this.config = Config.ZOMBIE_CONFIG;
    this.group = SkeletonUtils.clone(model.scene);
    this.group.rotation.order = 'YXZ'; // Heading, then slope
    this.size = between(0.94, 1.08);
    this.group.scale.setScalar(this.size);
    for (const shell of ZombieFactory.shells) this.group.getObjectByName(shell.node).removeFromParent();

    this.look = {
      uShirt:
      {
        value: new THREE.Color()
      },
      uTrousers:
      {
        value: new THREE.Color()
      },
      uSkin:
      {
        value: new THREE.Color()
      },
      uWounds:
      {
        value: Array.from(
        {
          length: MAX_WOUNDS
        }, () => new THREE.Vector4())
      }
    };
    this.material = ZombieFactory.createMaterial(this.look);
    for (const name of ['near', 'far'])
    {
      const mesh = this[name] = this.group.getObjectByName(name);
      mesh.material = this.material;
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 2.4); // Room for any pose, so it is never measured
    }
    ZombieFactory.scene.add(this.group);

    const skeleton = this.near.skeleton;
    this.bones = {};
    this.inverses = {};
    skeleton.bones.forEach((bone, i) =>
    {
      this.bones[bone.name] = bone;
      this.inverses[bone.name] = skeleton.boneInverses[i];
    });

    // One shell for each bone, so bullets meet it in the shape it has at that moment
    const debugMode = new URLSearchParams(window.location.search).get('debug') === '1';
    this.colliders = ZombieFactory.shells.map(shell =>
    {
      const geometry = shell.geometry.clone().scale(this.size, this.size, this.size);
      const collider = {
        bone: shell.bone,
        on: true,
        handle: ZombieFactory.impactDetector.addMeshFromGeometry(geometry,
        {
          type: 'zombie',
          zombieObjectId: this.objectId,
          bone: shell.bone
        })
      };
      if (debugMode)
      {
        collider.outline = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial(
        {
          wireframe: true,
          color: 0x00ff00,
          depthTest: false
        }));
        collider.outline.renderOrder = 999;
        ZombieFactory.scene.add(collider.outline);
      }
      else geometry.dispose();
      return collider;
    });

    this.mixer = new THREE.AnimationMixer(this.group);
    this.actions = {};
    for (const clip of model.animations)
    {
      const action = this.actions[clip.name] = this.mixer.clipAction(clip);
      if (!clip.name.startsWith('fall')) continue;
      action.setLoop(THREE.LoopOnce);
      action.clampWhenFinished = true;
    }
    this.spawn();
  }

  /** Put it together again and send it up from a new grave */
  spawn()
  {
    const shade = between(0.8, 1.15);
    this.look.uShirt.value.setRGB(...pick(SHIRTS)).multiplyScalar(shade);
    this.look.uTrousers.value.setRGB(...pick(TROUSERS)).multiplyScalar(between(0.8, 1.3));
    this.look.uSkin.value.setRGB(...pick(SKINS));
    for (const wound of this.look.uWounds.value) wound.set(0, 0, 0, 0);
    this.wounds = 0;
    this.lost = new Set();
    this.health = between(0.85, 1.25);
    this.wear = {}; // J each limb has taken so far
    this.jolt = 0; // How far the last hit rocked it back, rad
    this.push = new THREE.Vector3(); // Which way that was
    this.twist = 0;
    this.slide = new THREE.Vector3(); // m/s, a body carried along by the bullet
    this.bleeding = [];
    this.group.visible = true;
    for (const bone of Object.values(this.bones)) bone.scale.setScalar(1);

    const spot = ZombieFactory.openGrave();
    this.position = new THREE.Vector3(spot.x, 0, spot.z);
    this.goal = between(-1, 1) * this.config.spread; // Where along the firing line it is headed
    this.heading = between(-0.4, 0.4);
    this.speed = this.config.walkingSpeed * between(0.7, 1.9);
    this.angry = false;
    this.weave = 0; // Seconds until it picks another line, when angry
    this.tilt = 0;
    this.state = 'rising'; // then 'walking', then 'dead', or 'gone' when it gets through
    this.clock = 0;
    this.material.opacity = 1;
    this.mixer.stopAllAction();
    this.action = null;
    this.play('walk', 0);
    this.action.time = Math.random() * this.action.getClip().duration;
    for (const collider of this.colliders) this.enable(collider, true);
  }

  enable(collider, on)
  {
    collider.on = on;
    ZombieFactory.impactDetector.setColliderEnabled(collider.handle, on);
    if (collider.outline) collider.outline.visible = on;
  }

  /** Go over to another clip in some seconds */
  play(name, seconds)
  {
    const next = this.actions[name];
    next.reset().play();
    next.paused = false;
    next.setEffectiveTimeScale(1).setEffectiveWeight(1);
    if (this.action && seconds > 0) next.crossFadeFrom(this.action, seconds, false);
    this.action = next;
  }

  /**
   * A bullet strikes
   * @param {string} bone - Which part it hit
   * @param {THREE.Vector3} point - Where, in the world
   * @param {THREE.Vector3} velocity - Of the bullet, m/s
   * @param {Object} strike - From strikeOf()
   * @returns {number} Energy the bullet leaves in it, J
   */
  hit(bone, point, velocity, strike)
  {
    if (this.state === 'dead' || this.state === 'gone') return 0;
    const direction = velocity.clone().normalize();
    const limb = BREAKS_AT[bone] ?? bone,
      config = this.config,
      energy = strike.energy;
    const isHead = bone === 'head' || bone === 'jaw',
      isLimb = !isHead && limb in LIMBS;

    // Now and then a rifle blows one apart. A big one nearly always does.
    const burst = energy < 800 ? 0 : THREE.MathUtils.clamp(0.12 + (energy - 2000) / 11000, 0.05, 0.95);
    if (Math.random() < burst * (isHead ? 0.6 : isLimb ? 0.3 : 1))
    {
      this.burst(point, direction, strike);
      return 1500 + 0.5 * energy;
    }

    // Remembered on the body as it stands in the model, so the hole moves with the skin
    const local = point.clone().applyMatrix4(_matrix.multiplyMatrices(this.bones[bone].matrixWorld, this.inverses[bone]).invert());
    this.wound(local, between(0.045, 0.065) * THREE.MathUtils.clamp(strike.size, 0.5, 1.5));
    this.spray(point, direction, isHead ? 1.9 : 1.25, strike);
    const full = (energy / config.bodyEnergy) ** 0.8; // What it would do to the body

    if (isHead)
    {
      if (energy > config.headOffEnergy) this.tear('head', direction, strike);
      this.health -= energy > config.headEnergy ? 9 : 0.5;
    }
    else if (isLimb)
    {
      this.wear[limb] = (this.wear[limb] ?? 0) + energy;
      const off = this.wear[limb] > config.limbEnergy;
      const leg = limb.startsWith('thigh') || limb.startsWith('shin');
      if (off) this.tear(limb, direction, strike);
      // Nobody walks on one leg. An arm it can spare, if the rest of it was not shaken too badly.
      this.health -= off ? (leg ? 9 : config.armLoss + energy / 20000) : Math.min(0.3, 0.25 * full);
    }
    else
    {
      // Out through the back, and bigger
      if (energy > 250) this.wound(local.clone().setZ(-Math.sign(local.z || 1) * 0.11), between(0.075, 0.10) * THREE.MathUtils.clamp(strike.size, 0.6, 1.5));
      if (bone === 'chest' && energy > 800 && Math.random() < Math.min(0.8, 0.15 + energy / 9000)) this.tear(local.x > 0 ? 'armL' : 'armR', direction, strike);
      this.health -= full;
    }

    if (this.health <= 0) this.die(direction, strike);
    else this.stagger(direction, local.x, strike);
    return isLimb ? 80 + 0.1 * energy : 600 + 0.35 * energy;
  }

  /** Rocked by a hit that did not put it down */
  stagger(direction, side, strike)
  {
    this.jolt = Math.min(0.42, 0.06 + 0.10 * Math.sqrt(strike.momentum));
    this.push.copy(direction);
    this.twist = Math.sign(side) * Math.min(1, Math.abs(side) / 0.15);
    this.weave = 0; // Off on another line
    this.angry = true;
  }

  spray(position, direction, size, strike)
  {
    DustCloudFactory.create(
    {
      kind: 'gore',
      position,
      color: BLOOD,
      size: size * strike.size,
      amount: strike.size,
      normal: direction
    });
  }

  wound(local, radius)
  {
    this.look.uWounds.value[this.wounds++ % MAX_WOUNDS].set(local.x, local.y, local.z, radius);
  }

  /** Take a limb off and send it flying */
  tear(limb, direction, strike)
  {
    if (this.lost.has(limb)) return;
    const joint = ZombieFactory.joints[limb];
    this.wound(joint, STUMPS[limb.replace(/[LR]$/, '')]);
    const look = this.copyLook();
    for (const part of ZombieFactory.parts[limb])
    {
      if (this.lost.has(part.bone)) continue; // Went earlier
      ZombieFactory.gibs.push(new Gib(part, this, look, direction.clone().multiplyScalar((limb === 'head' ? between(2, 5) : between(1, 3.2)) * strike.size)));
    }
    for (const bone of LIMBS[limb]) this.lost.add(bone);
    // Bullets go through where it was
    for (const collider of this.colliders)
    {
      if (collider.on && this.lost.has(collider.bone)) this.enable(collider, false);
    }
    // Everything past the joint shrinks to nothing, which leaves a stump
    this.bones[limb].scale.setScalar(1e-4);
    this.bleeding.push(
    {
      bone: limb,
      left: limb === 'head' ? 3.5 : 2.5,
      wait: 0
    });
  }

  /** All of it at once: every piece flies off on its own */
  burst(point, direction, strike)
  {
    // Raw wherever it comes apart
    this.wounds = 0;
    for (const [limb, joint] of Object.entries(ZombieFactory.joints)) this.wound(joint, STUMPS[limb.replace(/[LR]$/, '')] ?? 0.10);
    const look = this.copyLook();
    const force = 0.5 + 0.5 * strike.size;
    for (const part of ['head', 'armL', 'armR', 'thighL', 'thighR', 'torso'].flatMap(name => ZombieFactory.parts[name]))
    {
      if (this.lost.has(part.bone)) continue; // Already gone
      const gib = new Gib(part, this, look, direction.clone().multiplyScalar(between(0.5, 2.5) * force));
      const out = gib.pivot.position.clone().sub(point);
      gib.velocity.addScaledVector(out.normalize(), between(1.5, 4.5) * force);
      ZombieFactory.gibs.push(gib);
    }
    this.spray(point, direction, 2.4, strike);
    for (const bone of ['hips', 'chest']) this.spray(new THREE.Vector3().setFromMatrixPosition(this.bones[bone].matrixWorld), direction, 1.8, strike);
    this.die(direction, strike);
    this.group.visible = false;
  }

  /** The colors and wounds of this moment, for pieces that come off */
  copyLook()
  {
    return Object.fromEntries(Object.entries(this.look).map(([name,
    {
      value
    }]) => [name,
    {
      value: Array.isArray(value) ? value.map(v => v.clone()) : value.clone()
    }]));
  }

  die(direction, strike)
  {
    this.state = 'dead';
    this.slide.set(direction.x, 0, direction.z).multiplyScalar(strike.momentum / 30); // Some 70 kg, and a little for show
    this.clock = 0;
    for (const collider of this.colliders) this.enable(collider, false);
    // Away from the shot, as it faces it, but now and then it just folds up
    const facing = direction.x * Math.sin(this.heading) + direction.z * Math.cos(this.heading);
    this.play(facing < 0 && Math.random() < 0.75 ? 'fallBack' : 'fallFront', 0.10);
  }

  /** Bones to where they are in this moment, then the shells for bullets to the bones */
  settle()
  {
    this.group.updateMatrixWorld(true);
    for (const collider of this.colliders)
    {
      if (!collider.on) continue;
      _matrix.multiplyMatrices(this.bones[collider.bone].matrixWorld, this.inverses[collider.bone]).decompose(_position, _quaternion, _scale);
      ZombieFactory.impactDetector.moveCollider(collider.handle, _position.x, _position.y, _position.z, _quaternion.x, _quaternion.y, _quaternion.z, _quaternion.w);
      if (collider.outline)
      {
        collider.outline.position.copy(_position);
        collider.outline.quaternion.copy(_quaternion);
      }
    }
  }

  update(dt)
  {
    this.clock += dt;
    const ground = ZombieFactory.groundAt;
    let sink = 0;

    if (this.state === 'rising')
    {
      const up = Math.min(1, this.clock / this.config.riseSeconds);
      sink = HEIGHT * this.size * (1 - up) ** 1.5;
      if (Math.random() < dt * 14) ZombieFactory.disturb(this.position, 0.5);
      if (up >= 1) this.state = 'walking';
      this.pace = this.config.walkingSpeed;
    }
    else if (this.state === 'walking')
    {
      // Feet stay put on the ground. The clip is made for one of size 1.
      if (this.angry && this.pace !== this.config.runningSpeed && this.jolt < 0.12)
      {
        this.pace = this.config.runningSpeed;
        this.speed = this.pace * between(0.85, 1.15);
        this.play('run', 0.3);
      }
      const speed = this.speed * Math.max(0, 1 - 4 * this.jolt); // A hit stops it for a moment
      this.action.setEffectiveTimeScale(speed / (this.pace * this.size));
      this.advance(speed * dt, dt);
      if (this.position.z > -this.config.endRange) this.vanish();
    }
    else if (this.state === 'dead' || this.state === 'gone')
    {
      const left = (this.state === 'gone' ? 0 : this.config.lieSeconds) + 2 - this.clock;
      this.material.opacity = THREE.MathUtils.clamp(left / 2, 0, 1);
      if (left <= 0)
      {
        this.spawn();
        this.update(0); // Into the ground at the new place, before anyone sees it
        return;
      }
    }

    this.mixer.update(dt);
    this.jolt *= Math.exp(-3 * dt);
    if (this.state === 'dead')
    {
      this.position.addScaledVector(this.slide, dt);
      this.slide.multiplyScalar(Math.exp(-3 * dt));
    }
    // Flat on the slope when down, upright on its feet
    this.tilt = this.state === 'dead' ? Math.min(1, this.clock * 1.5) : 0;
    const fx = Math.sin(this.heading) * 0.7,
      fz = Math.cos(this.heading) * 0.7,
      {
        x,
        z
      } = this.position;
    this.group.position.set(x, ground(x, z) - sink, z);
    this.group.rotation.set(-this.tilt * Math.atan((ground(x + fx, z + fz) - ground(x - fx, z - fz)) / 1.4), this.heading, 0);
    if (this.state !== 'dead' && this.jolt > 0.001)
    {
      // The top goes the way of the bullet, and a shoulder or hip that was hit goes first
      const sin = Math.sin(this.heading),
        cos = Math.cos(this.heading);
      const ahead = this.push.x * sin + this.push.z * cos,
        aside = this.push.x * cos - this.push.z * sin;
      this.group.rotation.x += ahead * this.jolt;
      this.group.rotation.z -= aside * this.jolt;
      this.group.rotation.y -= ahead * this.twist * this.jolt * 1.5;
    }
    this.settle();
    if (this.group.visible) this.bleed(dt);
  }

  /** One step toward the shooter, around whatever is in the way */
  advance(distance, dt)
  {
    const p = this.position;
    if (this.angry && (this.weave -= dt) <= 0)
    {
      // Cuts across to one side, then the other
      this.weave = between(2.5, 5);
      const limit = this.config.spread * 1.5;
      this.side = p.x > limit ? -1 : p.x < -limit ? 1 : -(this.side ?? pick([-1, 1]));
      this.goal = p.x + this.side * between(8, 22);
    }
    const way = ZombieFactory.steer(p.x, p.z, this.goal);
    let turn = Math.atan2(way.x, way.z) - this.heading;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    const most = this.config.turnSpeed * (this.angry ? 2.5 : 1) * dt;
    this.heading += THREE.MathUtils.clamp(turn, -most, most);
    p.x += Math.sin(this.heading) * distance;
    p.z += Math.cos(this.heading) * distance;
    keepOut(p, ZombieFactory.racks); // At a run it cannot always turn in time
  }

  /** Too close to the scope to draw: fade, and start over downrange */
  vanish()
  {
    this.state = 'gone';
    this.clock = 0;
    for (const collider of this.colliders) this.enable(collider, false);
  }

  /** Stumps pump for a while */
  bleed(dt)
  {
    for (const stump of this.bleeding)
    {
      stump.left -= dt;
      stump.wait -= dt;
      if (stump.wait > 0 || stump.left <= 0) continue;
      stump.wait = 0.03;
      const beat = 0.35 + 0.65 * Math.max(0, Math.sin(stump.left * 14)),
        bone = this.bones[stump.bone];
      _position.setFromMatrixPosition(bone.matrixWorld);
      // Out along the limb that is no longer there
      bone.parent.matrixWorld.decompose(_scale, _quaternion, _axis2);
      const out = ZombieFactory.ways[stump.bone].clone().applyQuaternion(_quaternion).multiplyScalar(3.4 * beat * Math.min(1, stump.left));
      ZombieFactory.drop(_position, out, 0.8);
      ZombieFactory.drop(_position, out, 0.8);
    }
    this.bleeding = this.bleeding.filter(stump => stump.left > 0);
  }

  dispose()
  {
    for (const collider of this.colliders)
    {
      ZombieFactory.impactDetector.removeCollider(collider.handle);
      if (!collider.outline) continue;
      collider.outline.removeFromParent();
      collider.outline.geometry.dispose();
      collider.outline.material.dispose();
    }
    this.colliders = [];
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.group);
    this.group.removeFromParent();
    this.near.skeleton.dispose();
    this.far.skeleton.dispose();
    this.material.dispose(); // The shapes are shared and belong to the model
  }
}

export class ZombieFactory
{
  /** Ground height in meters at x, z. Set by the simulator. */
  static groundAt = () => 0;

  /** @type {Zombie[]} */
  static zombies = [];

  /** @type {Gib[]} Limbs lying about */
  static gibs = [];

  static scene = null;
  static impactDetector = null;
  static uniforms = null;

  /** Draw the closer ones in full. Off at low quality. */
  static detail = true;

  /** What bullets hit, {node, bone, geometry}, one piece per bone */
  static shells = [];

  /** Shapes that come off with each limb, and the torso, {bone, geometry, center, radius} */
  static parts = {};

  /** Where each limb is joined on, and which way it leaves the body, in the model */
  static joints = {};
  static ways = {};

  /** Unseen mesh that keeps the shader for loose pieces ready */
  static spare = null;

  /** Boxes to walk around, {x0, x1, z0, z1} */
  static obstacles = [];

  /** The racks and berms among them, as they stand */
  static racks = [];

  /**
   * @param {THREE.Scene} scene
   * @param {Object} model - From ModelManager {scene, animations}, made by tools/make_zombie.py
   * @param {Object} impactDetector
   * @param {Object} uniforms - Landscape uniforms, for the sun and clouds
   */
  static init(scene, model, impactDetector, uniforms)
  {
    ZombieFactory.scene = scene;
    ZombieFactory.impactDetector = impactDetector;
    ZombieFactory.uniforms = uniforms;
    ZombieFactory.shells = model.scene.children.filter(node => node.name.startsWith('hit_')).map(node => (
    {
      node: node.name,
      bone: node.name.slice(4),
      geometry: node.geometry
    }));
    ZombieFactory.cutLimbs(model.scene);
    ZombieFactory.findObstacles();
    for (let i = 0; i < Config.ZOMBIE_CONFIG.count; i++) ZombieFactory.zombies.push(new Zombie(model, i + 1));
    // Never seen, but it has the shader for loose pieces made along with the others
    ZombieFactory.spare = new THREE.Mesh(ZombieFactory.parts.head[0].geometry, ZombieFactory.createMaterial(ZombieFactory.zombies[0].look));
    ZombieFactory.spare.visible = false;
    scene.add(ZombieFactory.spare);
    console.log(`${LOG_PREFIX} ${ZombieFactory.zombies.length} on the range`);
  }

  /** Cut the shapes of the loose limbs out of the whole model */
  static cutLimbs(scene)
  {
    const skin = scene.getObjectByName('near'),
      bones = skin.skeleton.bones,
      g = skin.geometry,
      at = g.attributes.position,
      index = g.index.array;
    const owner = new Uint8Array(at.count);
    for (let i = 0; i < at.count; i++)
    {
      let most = 0;
      for (let k = 0; k < 4; k++)
      {
        const w = g.attributes.skinWeight.getComponent(i, k);
        if (w <= most) continue;
        most = w;
        owner[i] = g.attributes.skinIndex.getComponent(i, k);
      }
    }
    const home = bones.map((_, i) => new THREE.Vector3().setFromMatrixPosition(_matrix.copy(skin.skeleton.boneInverses[i]).invert()));
    const which = name => bones.findIndex(bone => bone.name === name);

    const cut = (bone, wanted) =>
    {
      const source = [];
      for (let i = 0; i < index.length; i += 3)
      {
        if (wanted(index[i]) && wanted(index[i + 1]) && wanted(index[i + 2])) source.push(index[i], index[i + 1], index[i + 2]);
      }
      const seen = new Map();
      const order = source.map(i => seen.get(i) ?? (seen.set(i, seen.size), seen.size - 1));
      const geometry = new THREE.BufferGeometry();
      for (const [name, size] of [['position', 3], ['normal', 3], ['color', 4]])
      {
        const data = new Float32Array(seen.size * size);
        for (const [from, to] of seen)
        {
          for (let k = 0; k < size; k++) data[to * size + k] = g.attributes[name].getComponent(from, k);
        }
        geometry.setAttribute(name, new THREE.BufferAttribute(data, size));
      }
      geometry.setIndex(order);
      geometry.computeBoundingSphere();
      return {
        bone,
        geometry,
        center: geometry.boundingSphere.center.clone(),
        radius: Math.min(geometry.boundingSphere.radius, 0.16)
      };
    };

    ZombieFactory.parts = {};
    for (const [limb, names] of Object.entries(LIMBS))
    {
      const k = which(limb);
      ZombieFactory.joints[limb] = home[k];
      const set = new Set(names.map(which));
      if (limb === 'head')
      {
        // Bursts into the jaw, the crown and the face
        const head = which('head'),
          jaw = which('jaw');
        ZombieFactory.parts.head = [
          cut('jaw', i => owner[i] === jaw),
          cut('head', i => owner[i] === head && at.getY(i) > 1.712),
          cut('head', i => owner[i] === head && at.getY(i) <= 1.728 && at.getY(i) > 1.56)
        ];
        ZombieFactory.ways.head = new THREE.Vector3(0, 1, 0);
        continue;
      }
      ZombieFactory.parts[limb] = [cut(limb, i => set.has(owner[i]))];
      ZombieFactory.ways[limb] = home[which(names[1])].clone().sub(home[k]).normalize();
    }
    // Arms and legs come off in two pieces
    for (const side of ['L', 'R'])
    {
      for (const [whole, rest] of [['arm', 'fore'], ['thigh', 'shin']])
      {
        const only = which(whole + side);
        ZombieFactory.parts[whole + side] = [cut(whole + side, i => owner[i] === only), ...ZombieFactory.parts[rest + side]];
      }
    }
    ZombieFactory.parts.torso = ['chest', 'spine', 'hips'].map(name => cut(name, i => owner[i] === which(name)));
    ZombieFactory.joints.chest = home[which('chest')];
    ZombieFactory.joints.spine = home[which('spine')];
  }

  static findObstacles()
  {
    const room = 1.0; // m, half a zombie and its arms
    ZombieFactory.racks = rackBoxes(0);
    ZombieFactory.obstacles = ZombieFactory.racks.map(box => (
    {
      ...box
    }));
    for (const marker of [...WindFlagFactory.getAll(), ...WindSockFactory.getAll()])
    {
      const
      {
        x,
        z
      } = marker.position;
      ZombieFactory.obstacles.push(
      {
        x0: x - 0.2,
        x1: x + 0.2,
        z0: z - 0.3,
        z1: z + 0.3
      });
    }
    for (const box of ZombieFactory.obstacles)
    {
      box.x0 -= room;
      box.x1 += room;
    }
  }

  /** The stretches across the range that are blocked between here and a little ahead, joined where they overlap */
  static blocked(z)
  {
    const ahead = ZombieFactory.obstacles.filter(box => box.z1 > z && box.z0 < z + LOOK_AHEAD).sort((a, b) => a.x0 - b.x0);
    const out = [];
    for (const box of ahead)
    {
      const last = out[out.length - 1];
      if (last && box.x0 < last.x1)
      {
        last.x1 = Math.max(last.x1, box.x1);
        last.z0 = Math.min(last.z0, box.z0);
      }
      else out.push(
      {
        ...box
      });
    }
    return out;
  }

  /** Which way to walk from x, z to get past everything and on to goal */
  static steer(x, z, goal)
  {
    let aim = goal,
      near = LOOK_AHEAD;
    for (const box of ZombieFactory.blocked(z))
    {
      if (x > box.x0 && x < box.x1)
      {
        aim = x - box.x0 < box.x1 - x ? box.x0 - 0.1 : box.x1 + 0.1;
        near = Math.max(box.z0 - z, 0.5);
        break;
      }
      // Beside it: do not cut in before it is passed
      if (x <= box.x0) aim = Math.min(aim, box.x0 - 0.05);
      else aim = Math.max(aim, box.x1 + 0.05);
    }
    return {
      x: aim - x,
      z: near
    };
  }

  /** An open spot downrange to come up from */
  static openGrave()
  {
    const config = Config.ZOMBIE_CONFIG;
    let x = 0,
      z = 0;
    for (let i = 0; i < 60; i++)
    {
      x = between(-1, 1) * config.spread;
      z = -between(config.minRange, config.maxRange);
      if (!ZombieFactory.blocked(z).some(box => x > box.x0 && x < box.x1) &&
        ZombieFactory.zombies.every(other => Math.hypot(other.position.x - x, other.position.z - z) > 15)) break;
    }
    return {
      x,
      z
    };
  }

  /** Dirt thrown up from the grave */
  static disturb(at, size)
  {
    DustCloudFactory.create(
    {
      kind: 'dirt',
      position: new THREE.Vector3(at.x + between(-0.3, 0.3), ZombieFactory.groundAt(at.x, at.z), at.z + between(-0.3, 0.3)),
      color:
      {
        r: 120,
        g: 98,
        b: 70
      },
      size: size * between(0.5, 1)
    });
  }

  /** One falling drop of blood */
  static drop(at, velocity, scatter)
  {
    const v = velocity.clone();
    v.x += between(-scatter, scatter);
    v.y += between(-scatter, scatter);
    v.z += between(-scatter, scatter);
    DustCloudFactory.emit(at, v, between(0.012, 0.030), 0.01, between(0.45, 0.9), ZombieFactory.blood, 1, 1, 1,
    {
      drag: 0.5,
      smear: 1.5,
      glow: 0.25
    });
  }

  static blood = new THREE.Color().setRGB(BLOOD.r / 255, BLOOD.g / 255, BLOOD.b / 255, THREE.SRGBColorSpace);

  /** @param {Object} look - Uniforms for the rags, the skin and the wounds of one zombie, shared with its loose limbs */
  static createMaterial(look)
  {
    return weather(new THREE.MeshStandardMaterial(
    {
      vertexColors: true,
      side: THREE.DoubleSide,
      metalness: 0
    }), ZombieFactory.uniforms,
    {
      key: 'zombie',
      surface: `
        // Fades by leaving out pixels, so it never shows its insides
        if (opacity < 1.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= opacity) discard;
        // Alpha tells the parts apart: 1 shirt, 0.8 trousers, 0.6 skin, 0.4 bone, 0.2 hair, 0 eyes
        float kind = vColor.a;
        vec3 tint = kind > 0.9 ? uShirt : kind > 0.7 ? uTrousers : kind > 0.5 ? uSkin : vec3(1.0);
        diffuseColor.rgb *= tint;
        float cloth = step(0.7, kind);
        float weave = texture2D(uNoise, vBody.xy * 3.1 + vBody.z * 1.7).r;
        diffuseColor.rgb *= 0.75 + 0.5 * weave;
        rough = cloth > 0.5 ? 0.92 : kind > 0.5 ? 0.42 + 0.3 * weave : 0.55;
        float glowing = 1.0 - step(0.1, kind);
        // Torn open, it is raw inside
        if (!gl_FrontFacing && kind > 0.3) {
          diffuseColor.rgb = vec3(0.05, 0.34, 0.01) * (0.5 + weave);
          rough = 0.2;
        }
        // Wounds: a dark hole, raw green around it, and runs of it down the body
        for (int i = 0; i < ${MAX_WOUNDS}; i++) {
          vec4 w = uWounds[i];
          if (w.w <= 0.0) continue;
          vec3 away = vBody - w.xyz;
          float n = texture2D(uNoise, vBody.xy * 6.0 + vBody.z * 4.0 + float(i) * 0.37).r - 0.5;
          float run = texture2D(uNoise, vec2((vBody.x + vBody.z * 0.6) * 5.0 + float(i) * 0.21, 0.5)).g;
          if (away.y < 0.0) away.y *= mix(0.85, 0.20, smoothstep(0.45, 0.65, run));
          float d = length(away) / w.w + n * 0.9;
          float wet = 1.0 - smoothstep(1.15, 1.45, d);
          float hole = 1.0 - smoothstep(0.25, 0.50, d);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.10, 0.62, 0.02), vec3(0.02, 0.10, 0.01), hole), wet);
          rough = mix(rough, 0.12, wet);
          glowing *= 1.0 - wet;
        }`,
      extend: (shader) =>
      {
        Object.assign(shader.uniforms, look);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vBody;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBody = position;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
            varying vec3 vBody;
            uniform vec3 uShirt, uTrousers, uSkin;
            uniform vec4 uWounds[${MAX_WOUNDS}];`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            totalEmissiveRadiance += glowing * vec3(3.6, 2.4, 0.15);`);
      }
    });
  }

  /** @param {boolean} on - Draw the closer ones in full */
  static setDetail(on)
  {
    ZombieFactory.detail = on;
  }

  /** For a camera that leaves the bench: the full shape on the ones near it, however far downrange */
  static showDetail(eye)
  {
    for (const zombie of ZombieFactory.zombies)
    {
      zombie.near.visible = zombie.group.position.distanceTo(eye) < DETAIL_VIEW;
      zombie.far.visible = !zombie.near.visible;
    }
  }

  static updateAll(dt)
  {
    for (const zombie of ZombieFactory.zombies)
    {
      zombie.update(dt);
      zombie.near.visible = ZombieFactory.detail && zombie.position.z > -DETAIL_RANGE;
      zombie.far.visible = !zombie.near.visible;
    }
    ZombieFactory.gibs = ZombieFactory.gibs.filter(gib =>
    {
      if (gib.update(dt)) return true;
      gib.dispose();
      return false;
    });
  }

  static getAll()
  {
    return ZombieFactory.zombies;
  }

  static getByObjectId(objectId)
  {
    return ZombieFactory.zombies.find(zombie => zombie.objectId === objectId) ?? null;
  }

  static dispose()
  {
    for (const thing of [...ZombieFactory.zombies, ...ZombieFactory.gibs]) thing.dispose();
    for (const part of new Set(Object.values(ZombieFactory.parts).flat())) part.geometry.dispose();
    ZombieFactory.spare?.removeFromParent();
    ZombieFactory.spare?.material.dispose();
    ZombieFactory.spare = null;
    ZombieFactory.zombies = [];
    ZombieFactory.gibs = [];
    ZombieFactory.parts = {};
    ZombieFactory.shells = [];
    ZombieFactory.obstacles = [];
    ZombieFactory.scene = null;
    ZombieFactory.impactDetector = null;
    ZombieFactory.uniforms = null;
  }
}
