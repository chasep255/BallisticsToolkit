import * as THREE from 'three';
import
{
  Config
}
from './config.js';
import
{
  weather
}
from './Environment.js';
import
{
  cutsChain,
  damageOf
}
from './Impact.js';
import
{
  LooseSteel,
  Rope,
  ShardFactory
}
from './LooseSteel.js';
import
{
  SHADOW_LAYER
}
from './RackShadows.js';

// Atlas configuration - texture is 2x width for front/back halves
const ATLAS_TILE_WIDTH = 1024; // 2x for front/back
const ATLAS_TILE_HEIGHT = 512;

// Chain links, meters
const LINK_PITCH = 0.036;
const LINK_WIRE_RADIUS = 0.0045;
const LINK_HALF_WIDTH = 0.0105;

/** Eye bolt under the beam that a chain hangs from, meters */
export const EYE_BOLT = {
  radius: 0.017, // Middle of the wire
  wire: 0.0045,
  below: 0.024 // Middle of the eye below the underside of the beam
};
/** Where the top link rests in the eye, below the middle of the beam */
export function eyeDrop()
{
  return Config.TARGET_CONFIG.beamRadius + EYE_BOLT.below + EYE_BOLT.radius - LINK_WIRE_RADIUS;
}
const DENT_DEPTH = '0.010'; // m the full range of the texture's height stands for, exaggerated to show at 100 yd
const CHAIN_STIFFNESS = 10000; // N/m, SPRING_CONSTANT in steel_target.h
// How far above the plate's edge the chain rests in the ring on the plate. It takes up what is
// left over when the chain is not a whole number of links.
const LUG_HEIGHT = 0.012,
  LUG_LOWEST = 0.008,
  LUG_HIGHEST = 0.022;
// How far from the twist axis a chain rides when the pair is wound together. Matches
// CHAIN_TOUCH_RADIUS in steel_target.h, so what is drawn is what the physics does.
const CHAIN_TOUCH_RADIUS = 0.015;
const RESET_SECONDS = 20; // Until a plate that came off is back
const GROW_S = 0.3; // It appears over this long
const STEP_S = 1 / 240;

const UP = new THREE.Vector3(0, 1, 0),
  RIGHT = new THREE.Vector3(1, 0, 0),
  _along = new THREE.Vector3(),
  _x = new THREE.Vector3(),
  _z = new THREE.Vector3(),
  _turn = new THREE.Quaternion();

/**
 * Wrapper class for C++ SteelTarget physics object.
 * No longer creates individual meshes - uses merged geometry from factory.
 * 
 * Requires window.btk to be initialized (loaded by main application).
 */
export class SteelTarget
{
  /**
   * Create a new steel target
   * @param {Object} options - Configuration options
   * @param {Object} options.position - Position in meters (SI units) {x, y, z} (required)
   * @param {number} options.width - Width in meters (required)
   * @param {number} options.height - Height in meters (required)
   * @param {number} options.thickness - Thickness in meters (default from config)
   * @param {boolean} options.isOval - True for oval shape, false for rectangle (default false)
   * @param {number} options.beamHeight - Height of overhead beam in meters
   * @param {number} options.attachmentAngle - Angle in radians for oval attachment point
   * @param {number} options.outwardOffset - How much wider apart the chains are at the beam than at the plate, per side, in meters
   * @param {THREE.Scene} options.scene - Three.js scene (required)
   */
  constructor(options)
  {
    const
    {
      position,
      width,
      height,
      thickness,
      isOval = false,
      beamHeight = Config.TARGET_CONFIG.defaultBeamHeight,
      attachmentAngle = Math.PI / 4,
      outwardOffset = 0,
      scene
    } = options;

    if (!scene) throw new Error('Scene is required');
    if (!position) throw new Error('Position is required');
    if (width === undefined || width === null) throw new Error('Width is required');
    if (height === undefined || height === null) throw new Error('Height is required');
    this.width = Math.max(width, height); // Meters, for the sound of a hit
    this.halfWidth = width / 2;
    this.halfHeight = height / 2;
    this.paint = {
      r: 255,
      g: 40,
      b: 40
    }; // The color btk.SteelTarget starts with, for the flakes a hit knocks off

    const btk = window.btk;

    this.scene = scene;
    this.outwardOffset = outwardOffset;
    this.isOval = isOval;
    this.thickness = thickness;

    // Target index in merged geometry (assigned by factory)
    this.targetIndex = null;
    this.vertexOffset = null; // Offset in merged vertex buffer
    this.vertexCount = null; // Number of vertices for this target
    this.atlasOffset = null; // Offset in atlas (y position)

    // Calculate attachment points
    let attachmentX, attachmentY;
    if (isOval)
    {
      const radius = width / 2;
      attachmentX = radius * Math.sin(attachmentAngle);
      attachmentY = radius * Math.cos(attachmentAngle);
    }
    else
    {
      attachmentX = width / 3;
      attachmentY = height / 2;
    }

    // Create BTK steel target (physics + rendering data)
    const initialPos = new btk.Vector3D(position.x, position.y, position.z);
    const defaultNormal = new btk.Vector3D(0, 0, -1);
    this.steelTarget = new btk.SteelTarget(width, height, thickness, isOval, initialPos, defaultNormal, ATLAS_TILE_HEIGHT);
    initialPos.delete();
    defaultNormal.delete();

    // Add chain anchors
    const leftLocalAttach = new btk.Vector3D(-attachmentX, attachmentY, -thickness / 2);
    const rightLocalAttach = new btk.Vector3D(+attachmentX, attachmentY, -thickness / 2);

    const leftWorldAttach = this.steelTarget.localToWorld(leftLocalAttach);
    const rightWorldAttach = this.steelTarget.localToWorld(rightLocalAttach);

    const leftWorldFixed = new btk.Vector3D(
      leftWorldAttach.x - this.outwardOffset,
      beamHeight - eyeDrop(),
      leftWorldAttach.z
    );
    const rightWorldFixed = new btk.Vector3D(
      rightWorldAttach.x + this.outwardOffset,
      beamHeight - eyeDrop(),
      rightWorldAttach.z
    );

    this.steelTarget.addChainAnchor(leftLocalAttach, leftWorldFixed);
    this.steelTarget.addChainAnchor(rightLocalAttach, rightWorldFixed);

    leftWorldAttach.delete();
    rightWorldAttach.delete();
    leftLocalAttach.delete();
    rightLocalAttach.delete();
    leftWorldFixed.delete();
    rightWorldFixed.delete();

    // Fixed end, plate end and hanging length of each chain
    this.chains = [];
    const anchors = this.steelTarget.getAnchors();
    // The physics hangs plates on springs, which a big gong stretches by this much
    const sag = this.steelTarget.getMass() * 9.81 / anchors.size() / CHAIN_STIFFNESS;
    for (let i = 0; i < anchors.size(); i++)
    {
      const anchor = anchors.get(i);
      const hangs = anchor.restLength + sag;
      const links = Math.max(1, Math.round((hangs - LUG_HEIGHT) / LINK_PITCH));
      this.chains.push(
      {
        top: new THREE.Vector3(anchor.worldFixed.x, anchor.worldFixed.y, anchor.worldFixed.z),
        local: anchor.localAttachment, // btk.Vector3D, owned by this target
        rest: hangs,
        links,
        lug: THREE.MathUtils.clamp(hangs - links * LINK_PITCH, LUG_LOWEST, LUG_HIGHEST),
        firstLink: null, // Assigned by factory
        rattle: 0, // How hard it is shaking from a hit, 1 = a lot
        collider: null, // Handle in the impact detector
        parted: null // {link, upper, lower} once it broke: which link went, and a Rope for each piece
      });
      anchor.worldFixed.delete();
    }

    this.home = this.readMotion(new LooseSteel(this.width / 2, thickness, this.steelTarget.getMass())); // Hanging straight

    // Once a chain has given way: the plate as LooseSteel, until it is hung up again
    this.loose = null;
    this.broken = false; // In pieces, see ShardFactory
    this.resetIn = 0;
    this.size = 1;
  }

  /** Move btk's plate to where LooseSteel says it is */
  setMotion({ position, turn, velocity, spin })
  {
    const btk = window.btk;
    const v = [position, velocity, spin].map(from => new btk.Vector3D(from.x, from.y, from.z)),
      q = new btk.Quaternion();
    Object.assign(q, { w: turn.w, x: turn.x, y: turn.y, z: turn.z });
    this.steelTarget.setMotion(v[0], q, v[1], v[2]);
    [...v, q].forEach(value => value.delete());
  }

  /** Read btk's plate into a LooseSteel */
  readMotion(into)
  {
    const s = this.steelTarget;
    for (const [to, from] of [
        [into.position, s.getCenterOfMass()],
        [into.velocity, s.getVelocity()],
        [into.spin, s.getAngularVelocity()]
      ])
    {
      to.set(from.x, from.y, from.z);
      from.delete();
    }
    const q = s.getOrientation();
    into.turn.set(q.x, q.y, q.z, q.w).normalize();
    q.delete();
    return into;
  }

  /** From here on LooseSteel moves the plate, until it is hung up again */
  comeLoose()
  {
    this.loose = this.readMotion(new LooseSteel(this.width / 2, this.thickness, this.steelTarget.getMass()));
    this.resetIn = RESET_SECONDS;
  }

  /** Where a chain is fastened to a plate that is loose */
  lugOf(chain)
  {
    const { position, turn } = this.loose;
    return new THREE.Vector3(chain.local.x, chain.local.y + chain.lug, chain.local.z).applyQuaternion(turn).add(position);
  }

  /**
   * A chain breaks at one link
   * @param {Object} chain - One of this.chains
   * @param {number} whip - m/s the broken ends fly off at
   * @param {THREE.Vector3} [point] - Where it was hit. Without one, any link may go.
   */
  letGo(chain, whip, point = null)
  {
    const lug = this.lugOf(chain),
      along = _along.subVectors(chain.top, lug);
    const share = point ? _x.subVectors(point, lug).dot(along) / along.lengthSq() : Math.random();
    const link = THREE.MathUtils.clamp(Math.floor(share * chain.links), 0, chain.links - 1);
    const points = Array.from({ length: chain.links + 1 }, (_, i) => new THREE.Vector3().lerpVectors(lug, chain.top, i / chain.links));
    const fly = () => new THREE.Vector3((Math.random() - 0.5) * whip, 0, -whip * (0.6 + 0.4 * Math.random()));
    chain.rattle = 0;
    chain.parted = {
      link,
      side: Math.random() < 0.5 ? -1 : 1, // Of the plate the lower piece falls down
      lower: new Rope(points.slice(0, link + 1).reverse(), LINK_PITCH, fly()),
      upper: new Rope(points.slice(link + 1), LINK_PITCH, fly())
    };
    SteelTargetFactory.impactDetector?.setColliderEnabled(chain.collider, false);
  }

  /**
   * A bullet strikes one of the chains, which breaks or only rattles
   * @param {Object} chain - One of this.chains
   * @param {Object} strike - From strikeOf()
   * @param {THREE.Vector3} point - Where
   */
  hitChain(chain, strike, point)
  {
    SteelTargetFactory._moveToMoving(this);
    if (!cutsChain(strike))
    {
      chain.rattle = Math.min(1, 0.35 + strike.momentum / 10);
      return false;
    }
    if (!this.loose) this.comeLoose();
    this.loose.quiet = 0;
    this.letGo(chain, Math.min(7, 2 + strike.momentum / 4), point);
    return true;
  }

  /**
   * The hit was too much for a chain, or for the plate
   * @param {Object} damage - From damageOf()
   * @param {THREE.Vector3} point - Where it was hit
   * @param {Object} strike - From strikeOf()
   */
  comeApart(damage, point, strike)
  {
    const size = this.steelTarget.getDimensions();
    const width = size.x,
      height = size.y,
      thickness = size.z;
    size.delete();
    this.comeLoose();
    // The chain nearer the hit goes, and often the other with it
    const near = this.chains[0].top.distanceTo(point) < this.chains[1].top.distanceTo(point) ? 0 : 1;
    const both = damage.kind === 'shatter' || Math.random() < 0.4;
    // It whips away with the plate that tore it
    const whip = Math.min(9, 2 + 0.8 * this.loose.velocity.length());
    this.chains.forEach((chain, i) =>
    {
      if (both || i === near) this.letGo(chain, whip);
    });
    if (damage.kind !== 'shatter') return;
    ShardFactory.shatter(
    {
      position: this.loose.position,
      turn: this.loose.turn,
      velocity: this.loose.velocity,
      width,
      height,
      thickness,
      mass: this.loose.mass,
      oval: this.isOval
    },
    {
      material: (this.isOval ? SteelTargetFactory.ovalInstancedMesh : SteelTargetFactory.rectInstancedMesh).material,
      layer: this.targetIndex
    }, point, strike, damage.reach, RESET_SECONDS);
    this.broken = true;
    this.size = 0;
    this.loose.position.y = -1000; // Out of the way of bullets
    this.setMotion(this.loose);
  }

  /** Swing from the chain that is left, or fall, and after a while hang there again as new */
  stepLoose(dt)
  {
    const plate = this.loose;
    this.resetIn -= dt;
    if (this.resetIn <= 0)
    {
      this.loose = null;
      this.broken = false;
      this.size = 0.02;
      for (const chain of this.chains)
      {
        chain.parted = null;
        SteelTargetFactory.impactDetector?.setColliderEnabled(chain.collider, true);
      }
      this.setMotion(this.home);
      this.steelTarget.clearImpacts();
      this.updateTexture();
      return;
    }
    const steps = Math.max(1, Math.ceil(dt / STEP_S)),
      h = dt / steps;
    const ropes = () =>
    {
      for (const { parted, top, local, lug } of this.chains)
      {
        if (!parted) continue;
        parted.upper.step(h, top, ShardFactory.surface);
        if (this.broken) parted.lower.step(h, null, ShardFactory.surface);
        else parted.lower.step(h, this.lugOf({ local, lug }), ShardFactory.surface, point => this.clearOf(point, parted.side));
      }
    };
    const held = this.chains.filter(chain => !chain.parted);
    const still = this.broken || (held.length === 0 && plate.quiet >= 0.4);
    for (let i = 0; i < steps; i++)
    {
      if (!still)
      {
        plate.fall(h, ShardFactory.surface);
        for (const chain of held) plate.hang(h, chain.local, chain.top, chain.rest);
      }
      ropes();
    }
    if (!still) this.setMotion(plate);
  }

  /** Keep a point of a dangling chain out of the plate, on one side of it */
  clearOf(point, side)
  {
    const { position, turn } = this.loose;
    const at = _x.subVectors(point, position).applyQuaternion(_turn.copy(turn).invert());
    const room = this.thickness / 2 + LINK_HALF_WIDTH;
    if (Math.abs(at.x) > this.halfWidth || Math.abs(at.y) > this.halfHeight || at.z * side > room) return;
    at.z = side * room;
    point.copy(at.applyQuaternion(turn)).add(position);
  }

  /**
   * Check if target is moving
   * @returns {boolean}
   */
  isMoving()
  {
    if (this.loose || this.size < 1 || this.chains.some(chain => chain.rattle > 0)) return true;
    return this.steelTarget ? this.steelTarget.isMoving() : false;
  }

  /**
   * Step physics simulation
   * @param {number} dt - Time step in seconds
   */
  stepPhysics(dt)
  {
    if (!this.steelTarget) return;
    for (const chain of this.chains)
    {
      chain.rattle *= Math.exp(-3.5 * dt);
      if (chain.rattle < 0.02) chain.rattle = 0;
    }
    if (this.loose)
    {
      this.stepLoose(dt);
      return;
    }
    if (this.size < 1) this.size = Math.min(1, this.size + dt / GROW_S);
    this.steelTarget.timeStep(dt);
  }

  /**
   * Update instance attributes (called by factory for moving targets)
   */
  updateMesh()
  {
    if (!this.steelTarget || this.targetIndex === null) return;
    SteelTargetFactory.updateInstanceAttributes(this);
  }

  /** Its share of the instanced meshes: the plate, and each chain with the ring at its end */
  getInstances()
  {
    const data = SteelTargetFactory.instanceData.get(this);
    if (!data) return [];
    const plate = {
      mesh: data.isOval ? SteelTargetFactory.ovalInstancedMesh : SteelTargetFactory.rectInstancedMesh,
      first: data.instanceId,
      count: 1
    };
    return [plate, ...this.chains.map(chain => ({
      mesh: SteelTargetFactory.chainMesh,
      first: chain.firstLink,
      count: chain.links + 1
    }))];
  }

  /**
   * Update texture in atlas
   */
  updateTexture()
  {
    if (!this.steelTarget || this.targetIndex === null) return;
    SteelTargetFactory.copyTextureToAtlas(this);
  }

  /**
   * Lay each chain link by link between its eye bolt and the plate. A plate knocked upward
   * leaves slack, which bows out behind. One that has spun past about half a turn has its
   * two chains wound round each other.
   */
  updateChainLines()
  {
    const mesh = SteelTargetFactory.chainMesh;
    if (!this.steelTarget || !mesh || this.chains.length !== 2) return;
    if (this.loose)
    {
      this.updateTornChains(mesh);
      return;
    }

    const TOUCH = CHAIN_TOUCH_RADIUS;
    const turn = this.steelTarget.getOrientation();
    const facing = SteelTargetFactory._quaternion.set(turn.x, turn.y, turn.z, turn.w).normalize();
    turn.delete();
    const plateUp = new THREE.Vector3(0, 1, 0).applyQuaternion(facing);
    const bottoms = this.chains.map((chain) =>
    {
      const w = this.steelTarget.localToWorld(chain.local);
      const v = new THREE.Vector3(w.x, w.y, w.z);
      w.delete();
      return v.addScaledVector(plateUp, chain.lug);
    });
    const tops = this.chains.map(chain => chain.top);
    const middleLow = bottoms[0].clone().add(bottoms[1]).multiplyScalar(0.5);
    const middleHigh = tops[0].clone().add(tops[1]).multiplyScalar(0.5);
    const radiusLow = Math.max(TOUCH * 1.01, middleLow.distanceTo(bottoms[0]));
    const radiusHigh = Math.max(TOUCH * 1.01, middleHigh.distanceTo(tops[0]));
    const angleLow = Math.acos(TOUCH / radiusLow);
    const angleHigh = Math.acos(TOUCH / radiusHigh);
    const twist = this.steelTarget.getTwist();
    const way = Math.sign(twist);
    const wound = Math.abs(twist) - angleLow - angleHigh; // Radians spent on the column
    const spoke = (angle, out) => out.set(Math.cos(angle) * TOUCH, 0, -Math.sin(angle) * TOUCH);

    const at = new THREE.Vector3(),
      last = new THREE.Vector3(),
      a = new THREE.Vector3();
    this.chains.forEach((chain, c) =>
    {
      const from = bottoms[c];
      const length = from.distanceTo(chain.top);
      const bow = -Math.sqrt(Math.max(0, 0.375 * length * (chain.rest - chain.lug - length))); // Downrange
      const out = chain.top.clone().sub(middleHigh);
      const topAngle = Math.atan2(-out.z, out.x);
      const start = from.clone().sub(middleLow);
      const shake = chain.rattle * 0.03 * Math.sin(performance.now() * 0.075);
      last.copy(from);
      this.aimCollider(chain, from);
      for (let i = 0; i < chain.links; i++)
      {
        const t = (i + 1) / chain.links;
        if (wound <= 0)
        {
          at.lerpVectors(from, chain.top, t);
          at.z += bow * 4 * t * (1 - t) + shake * Math.sin(Math.PI * t);
        }
        else
        {
          // In to the column, round it, and out again, at an even slope
          const s1 = radiusLow * Math.sin(angleLow);
          const s3 = radiusHigh * Math.sin(angleHigh);
          const s = t * (s1 + s3 + wound * TOUCH);
          const low = topAngle + twist - way * angleLow;
          if (s < s1) at.lerpVectors(start, spoke(low, a), s / s1);
          else if (s < s1 + wound * TOUCH) spoke(low - way * (s - s1) / TOUCH, at);
          else at.lerpVectors(spoke(topAngle + way * angleHigh, a), out, (s - s1 - wound * TOUCH) / s3);
          at.add(a.lerpVectors(middleLow, middleHigh, t));
        }
        this.placeLink(mesh, chain, i, last, at);
        last.copy(at);
      }
      this.placeRing(mesh, chain, from, facing, plateUp);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** Keep what bullets meet of a chain in line with what is drawn */
  aimCollider(chain, lug)
  {
    if (chain.collider === null) return;
    const along = _along.subVectors(chain.top, lug).normalize();
    const turn = _turn.setFromUnitVectors(UP, along),
      middle = _x.addVectors(chain.top, lug).multiplyScalar(0.5);
    SteelTargetFactory.impactDetector.moveCollider(chain.collider, middle.x, middle.y, middle.z, turn.x, turn.y, turn.z, turn.w);
  }

  /** One link of a chain, counted from the plate, between two points */
  placeLink(mesh, chain, i, from, to)
  {
    const along = _along.subVectors(to, from);
    const reach = along.length() / LINK_PITCH;
    along.normalize();
    const z = _z.crossVectors(Math.abs(along.x) > 0.95 ? UP : RIGHT, along).normalize(),
      x = _x.crossVectors(along, z);
    // Every other link sits a quarter turn round, starting square to the ring on the plate
    const matrix = SteelTargetFactory._matrix;
    if (i % 2 === 0) matrix.makeBasis(z, along.multiplyScalar(reach), x.negate());
    else matrix.makeBasis(x, along.multiplyScalar(reach), z);
    matrix.setPosition(_x.addVectors(from, to).multiplyScalar(0.5));
    mesh.setMatrixAt(chain.firstLink + i, matrix);
  }

  /** The ring welded to the plate, flat to it and half sunk in its edge */
  placeRing(mesh, chain, lug, facing, plateUp)
  {
    const matrix = SteelTargetFactory._matrix;
    matrix.makeRotationFromQuaternion(facing);
    if (this.broken) matrix.makeScale(0, 0, 0);
    matrix.setPosition(_x.copy(lug).addScaledVector(plateUp, -LINK_PITCH / 2));
    mesh.setMatrixAt(chain.firstLink + chain.links, matrix);
  }

  /** Chains after one or both have let go of the plate */
  updateTornChains(mesh)
  {
    const plate = this.loose;
    const plateUp = new THREE.Vector3(0, 1, 0).applyQuaternion(plate.turn);
    const last = new THREE.Vector3(),
      at = new THREE.Vector3();
    for (const chain of this.chains)
    {
      const lug = this.lugOf(chain);
      if (chain.parted)
      {
        const { link, upper, lower } = chain.parted;
        for (let i = 0; i < chain.links; i++)
        {
          if (i === link) mesh.setMatrixAt(chain.firstLink + i, SteelTargetFactory._matrix.makeScale(0, 0, 0));
          else if (i < link) this.placeLink(mesh, chain, i, lower.points[link - i], lower.points[link - i - 1]);
          else this.placeLink(mesh, chain, i, upper.points[i - link - 1], upper.points[i - link]);
        }
      }
      else
      {
        this.aimCollider(chain, lug);
        const long = chain.links * LINK_PITCH;
        const slack = Math.sqrt(Math.max(0, 0.375 * lug.distanceTo(chain.top) * (long - lug.distanceTo(chain.top))));
        last.copy(lug);
        for (let i = 0; i < chain.links; i++)
        {
          const t = (i + 1) / chain.links; // 0 at the plate, 1 at the beam
          at.lerpVectors(lug, chain.top, t);
          at.y -= slack * 4 * t * (1 - t);
          this.placeLink(mesh, chain, i, last, at);
          last.copy(at);
        }
      }
      this.placeRing(mesh, chain, lug, plate.turn, plateUp);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * A bullet strikes
   * @param {Object} bullet - btk.Bullet instance
   * @param {Object} strike - From strikeOf()
   */
  hit(bullet, strike)
  {
    if (!this.steelTarget) return;
    const where = bullet.getPosition();
    const point = new THREE.Vector3(where.x, where.y, where.z);
    where.delete();
    const turn = this.steelTarget.getOrientation(),
      middle = this.steelTarget.getCenterOfMass();
    const local = point.clone().sub(middle).applyQuaternion(new THREE.Quaternion(turn.x, turn.y, turn.z, turn.w).normalize().invert());
    turn.delete();
    middle.delete();
    this.steelTarget.hit(bullet);
    if (strike.punch > 1) punchHole(this.steelTarget, local, 0.65 * strike.diameter, ATLAS_TILE_HEIGHT);
    this.updateTexture();
    SteelTargetFactory._moveToMoving(this);
    if (this.loose)
    {
      this.readMotion(this.loose).quiet = 0;
      return;
    }
    const damage = this.chains.length === 2 ? damageOf(strike,
    {
      mass: this.steelTarget.getMass(),
      width: 2 * this.halfWidth,
      height: 2 * this.halfHeight,
      thickness: this.thickness
    }) : null;
    if (damage) this.comeApart(damage, point, strike);
  }

  /**
   * Check trajectory intersection
   * @param {btk.Trajectory} trajectory
   * @returns {btk.TrajectoryPoint|null}
   */
  intersectTrajectory(trajectory)
  {
    if (!this.steelTarget) return null;
    const hit = this.steelTarget.intersectTrajectory(trajectory);
    return (hit !== undefined && hit !== null) ? hit : null;
  }

  /**
   * Enable/disable debug logging
   * @param {boolean} enabled
   */
  setDebug(enabled)
  {
    if (this.steelTarget && typeof this.steelTarget.setDebug === 'function')
    {
      this.steelTarget.setDebug(!!enabled);
    }
  }

  /**
   * Clean up resources
   */
  dispose()
  {
    this.chains.forEach(chain => chain.local.delete());
    this.chains = [];
    if (this.steelTarget)
    {
      this.steelTarget.delete();
      this.steelTarget = null;
    }

    this.targetIndex = null;
    this.vertexOffset = null;
    this.vertexCount = null;
    this.atlasOffset = null;
  }
}

/**
 * Cut a hole in the picture of a plate, right through both faces. The alpha of its texture is the
 * height of the surface, and nothing but a hole goes down to 0.
 * @param {Object} steelTarget - btk.SteelTarget
 * @param {THREE.Vector3} at - In the plate's own frame, m
 * @param {number} radius - m
 * @param {number} tall - Pixels down the texture, which is twice as wide
 */
export function punchHole(steelTarget, at, radius, tall)
{
  const size = steelTarget.getDimensions();
  const dx = size.x / tall,
    dy = size.y / tall;
  size.delete();
  const texels = steelTarget.getTexture(); // A view of the real one
  const r = Math.max(radius, 1.2 * Math.max(dx, dy));
  const phase = Math.random() * 6.28;
  const cx = at.x / dx + tall / 2,
    cy = at.y / dy + tall / 2;
  for (let y = Math.max(0, Math.floor(cy - 1.2 * r / dy)); y <= Math.min(tall - 1, cy + 1.2 * r / dy); y++)
  {
    for (let x = Math.max(0, Math.floor(cx - 1.2 * r / dx)); x <= Math.min(tall - 1, cx + 1.2 * r / dx); x++)
    {
      const px = (x + 0.5 - cx) * dx,
        py = (y + 0.5 - cy) * dy;
      if (Math.hypot(px, py) > r * (1 + 0.1 * Math.sin(5 * Math.atan2(py, px) + phase))) continue;
      for (const face of [0, tall]) texels[(y * 2 * tall + face + x) * 4 + 3] = 0;
    }
  }
}

/**
 * Factory class for steel targets with merged geometry rendering.
 * All targets share one BufferGeometry and one texture atlas.
 * Result: 1 draw call for all targets.
 */
export class SteelTargetFactory
{
  // Target collections
  static allTargets = new Set();
  static movingTargets = new Set();

  // Instanced mesh state
  static rectInstancedMesh = null;
  static ovalInstancedMesh = null;
  static edgeInstancedMesh = null;
  static atlasTexture = null;
  static atlasData = null;

  // Instance data tracking
  static instanceData = new Map(); // target -> {instanceId, isOval}
  static nextInstanceId = 0;

  // Chain instancing
  static linkSides = [12, 5]; // See Quality.js
  static chainMesh = null;
  static chainScene = null;

  // Scene reference
  static scene = null;
  static uniforms = null;
  static impactDetector = null;

  /**
   * Create a new steel target (adds to pending, no mesh yet)
   * @param {Object} options
   * @returns {SteelTarget}
   */
  static create(options)
  {
    const target = new SteelTarget(options);
    this.allTargets.add(target);
    this.movingTargets.add(target);
    return target;
  }

  /**
   * Initialize instanced meshes after all targets are created.
   * Call this once after all targets exist.
   * @param {THREE.Scene} scene
   * @param {Object} uniforms - Landscape uniforms, for weathering and shadows
   */
  static initializeMergedMesh(scene, uniforms)
  {
    this.scene = scene;
    this.uniforms = uniforms;
    const targets = [...this.allTargets];
    const numTargets = targets.length;

    if (numTargets === 0) return;

    console.log(`SteelTargetFactory.initializeMergedMesh: ${numTargets} targets`);

    // Separate targets by shape
    const rectTargets = [];
    const ovalTargets = [];

    for (const target of targets)
    {
      const isOval = target.steelTarget.isOval();
      if (isOval)
      {
        ovalTargets.push(target);
      }
      else
      {
        rectTargets.push(target);
      }
    }

    // Create texture array (one layer per target)
    const pixelsPerLayer = ATLAS_TILE_WIDTH * ATLAS_TILE_HEIGHT * 4;
    this.atlasData = new Uint8Array(pixelsPerLayer * numTargets);

    this.atlasTexture = new THREE.DataArrayTexture(
      this.atlasData,
      ATLAS_TILE_WIDTH,
      ATLAS_TILE_HEIGHT,
      numTargets
    );
    this.atlasTexture.format = THREE.RGBAFormat;
    this.atlasTexture.type = THREE.UnsignedByteType;
    this.atlasTexture.minFilter = THREE.LinearFilter;
    this.atlasTexture.magFilter = THREE.LinearFilter;
    this.atlasTexture.flipY = false;
    this.atlasTexture.colorSpace = THREE.LinearSRGBColorSpace;

    // Copy textures to array
    let targetIndex = 0;
    for (const target of targets)
    {
      target.targetIndex = targetIndex;
      target.atlasOffset = targetIndex;

      const srcData = target.steelTarget.getTexture();
      const layerOffset = targetIndex * pixelsPerLayer;
      this.atlasData.set(srcData, layerOffset);
      targetIndex++;
    }

    // Create base geometries
    const unitQuadGeometry = this.createUnitQuadGeometry();
    const unitCircleGeometry = this.createUnitCircleGeometry();

    // Create materials with custom shaders for texture array
    const rectMaterial = this.createInstancedMaterial();
    const ovalMaterial = this.createInstancedMaterial();

    // Create instanced meshes using standard Three.js setMatrixAt approach
    if (rectTargets.length > 0)
    {
      this.rectInstancedMesh = new THREE.InstancedMesh(unitQuadGeometry, rectMaterial, rectTargets.length);
      this.rectInstancedMesh.layers.enable(SHADOW_LAYER);
      this.rectInstancedMesh.frustumCulled = false;
      this.setupInstanceMatrices(this.rectInstancedMesh, rectTargets);
      scene.add(this.rectInstancedMesh);
      console.log(`  Created rect instanced mesh: ${rectTargets.length} instances`);
    }

    if (ovalTargets.length > 0)
    {
      this.ovalInstancedMesh = new THREE.InstancedMesh(unitCircleGeometry, ovalMaterial, ovalTargets.length);
      this.ovalInstancedMesh.layers.enable(SHADOW_LAYER);
      this.ovalInstancedMesh.frustumCulled = false;
      this.setupInstanceMatrices(this.ovalInstancedMesh, ovalTargets);
      scene.add(this.ovalInstancedMesh);
      console.log(`  Created oval instanced mesh: ${ovalTargets.length} instances`);
    }

    this.atlasTexture.needsUpdate = true;

    console.log(`  Texture array: ${ATLAS_TILE_WIDTH}x${ATLAS_TILE_HEIGHT} x ${numTargets} layers`);
    console.log(`  Rect instances: ${rectTargets.length}, Oval instances: ${ovalTargets.length}`);
  }

  /**
   * Create unit box geometry (1x1x1, centered at origin) with custom UVs
   * Front and back faces get proper texture UVs, edge faces get -1 UVs (for shader to color gray)
   */
  static createUnitQuadGeometry()
  {
    const geometry = new THREE.BufferGeometry();

    // Half dimensions
    const hw = 0.5,
      hh = 0.5,
      hd = 0.5;

    // Vertices: front face (z=-0.5), back face (z=+0.5), and 4 edge faces
    const positions = new Float32Array([
      // Front face (facing -Z) - 2 triangles
      -hw, -hh, -hd, hw, -hh, -hd, hw, hh, -hd,
      -hw, -hh, -hd, hw, hh, -hd, -hw, hh, -hd,
      // Back face (facing +Z) - 2 triangles
      hw, -hh, hd, -hw, -hh, hd, -hw, hh, hd,
      hw, -hh, hd, -hw, hh, hd, hw, hh, hd,
      // Bottom edge (facing -Y)
      -hw, -hh, -hd, -hw, -hh, hd, hw, -hh, hd,
      -hw, -hh, -hd, hw, -hh, hd, hw, -hh, -hd,
      // Top edge (facing +Y)
      -hw, hh, hd, -hw, hh, -hd, hw, hh, -hd,
      -hw, hh, hd, hw, hh, -hd, hw, hh, hd,
      // Left edge (facing -X)
      -hw, -hh, hd, -hw, -hh, -hd, -hw, hh, -hd,
      -hw, -hh, hd, -hw, hh, -hd, -hw, hh, hd,
      // Right edge (facing +X)
      hw, -hh, -hd, hw, -hh, hd, hw, hh, hd,
      hw, -hh, -hd, hw, hh, hd, hw, hh, -hd,
    ]);

    // UVs: texture is 2x width - left half (u=0-0.5) for front, right half (u=0.5-1) for back
    // Edges get -1 UVs (shader will color gray)
    const uvs = new Float32Array([
      // Front face - uses left half of texture (u=0 to 0.5)
      // Vertices: (-hw,-hh,-hd), (hw,-hh,-hd), (hw,hh,-hd), (-hw,-hh,-hd), (hw,hh,-hd), (-hw,hh,-hd)
      0, 0, 0.5, 0, 0.5, 1,
      0, 0, 0.5, 1, 0, 1,
      // Back face - uses right half of texture (u=0.5 to 1.0)
      // Vertices: (hw,-hh,hd), (-hw,-hh,hd), (-hw,hh,hd), (hw,-hh,hd), (-hw,hh,hd), (hw,hh,hd)
      // When viewed from +Z: (hw,-hh) is RIGHT, (-hw,-hh) is LEFT
      // Map so right side gets u=1, left side gets u=0.5
      1, 0, 0.5, 0, 0.5, 1,
      1, 0, 0.5, 1, 1, 1,
      // Edge faces - negative UVs to signal "no texture"
      -1, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
    ]);

    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.computeVertexNormals();

    return geometry;
  }

  /**
   * Create unit cylinder geometry with custom UVs for oval targets
   * Front and back circular faces get texture, edge ring gets -1 UVs
   */
  static createUnitCircleGeometry()
  {
    const segments = 32;
    const geometry = new THREE.BufferGeometry();

    const positions = [];
    const uvs = [];

    const rx = 0.5,
      ry = 0.5,
      hd = 0.5; // Half dimensions

    // Front face (z = -hd) - triangle fan from center
    // Uses left half of texture (u=0 to 0.5)
    for (let i = 0; i < segments; i++)
    {
      const angle1 = (2 * Math.PI * i) / segments;
      const angle2 = (2 * Math.PI * (i + 1)) / segments;

      const cos1 = Math.cos(angle1),
        sin1 = Math.sin(angle1);
      const cos2 = Math.cos(angle2),
        sin2 = Math.sin(angle2);

      // Triangle: center, v1, v2
      positions.push(0, 0, -hd);
      positions.push(rx * cos1, ry * sin1, -hd);
      positions.push(rx * cos2, ry * sin2, -hd);

      // UVs: map to left half (u=0 to 0.5)
      uvs.push(0.25, 0.5); // center at u=0.25
      uvs.push(0.25 + cos1 * 0.25, 0.5 + sin1 * 0.5);
      uvs.push(0.25 + cos2 * 0.25, 0.5 + sin2 * 0.5);
    }

    // Back face (z = +hd) - triangle fan from center (reversed winding)
    // Uses right half of texture (u=0.5 to 1.0)
    for (let i = 0; i < segments; i++)
    {
      const angle1 = (2 * Math.PI * i) / segments;
      const angle2 = (2 * Math.PI * (i + 1)) / segments;

      const cos1 = Math.cos(angle1),
        sin1 = Math.sin(angle1);
      const cos2 = Math.cos(angle2),
        sin2 = Math.sin(angle2);

      // Triangle: center, v2, v1 (reversed for correct facing)
      positions.push(0, 0, hd);
      positions.push(rx * cos2, ry * sin2, hd);
      positions.push(rx * cos1, ry * sin1, hd);

      // UVs: map to right half (u=0.5 to 1.0)
      // Right side (cos=1) maps to u=1, left side (cos=-1) maps to u=0.5
      uvs.push(0.75, 0.5); // center at u=0.75
      uvs.push(0.75 + cos2 * 0.25, 0.5 + sin2 * 0.5);
      uvs.push(0.75 + cos1 * 0.25, 0.5 + sin1 * 0.5);
    }

    // Edge faces (connecting front and back) - quads as 2 triangles each
    for (let i = 0; i < segments; i++)
    {
      const angle1 = (2 * Math.PI * i) / segments;
      const angle2 = (2 * Math.PI * (i + 1)) / segments;

      const cos1 = Math.cos(angle1),
        sin1 = Math.sin(angle1);
      const cos2 = Math.cos(angle2),
        sin2 = Math.sin(angle2);

      const x1 = rx * cos1,
        y1 = ry * sin1;
      const x2 = rx * cos2,
        y2 = ry * sin2;

      // Two triangles for the edge quad
      positions.push(x1, y1, -hd);
      positions.push(x1, y1, hd);
      positions.push(x2, y2, -hd);

      positions.push(x2, y2, -hd);
      positions.push(x1, y1, hd);
      positions.push(x2, y2, hd);

      // Edge UVs: -1 to signal "no texture"
      uvs.push(-1, -1, -1, -1, -1, -1);
      uvs.push(-1, -1, -1, -1, -1, -1);
    }

    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    geometry.computeVertexNormals();

    return geometry;
  }

  /**
   * Create material with texture array for instanced rendering
   */
  static createInstancedMaterial(paint = this.atlasTexture, uniforms = this.uniforms)
  {
    const material = new THREE.MeshStandardMaterial(
    {
      side: THREE.DoubleSide,
      roughness: 0.55,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    return weather(material, uniforms,
    {
      key: 'plate',
      surface: `
        float wear = texture2D(uNoise, vWeather.xy * 1.7 + vTargetIndex * 0.37).r;
        float fine = texture2D(uNoise, vWeather.xy * 9.0 + vTargetIndex * 0.71).g;
        if (vPlateUv.x < -1.5) {
          // Fresh break: bright and grainy
          diffuseColor.rgb = vec3(0.50, 0.50, 0.52) * (0.55 + 0.75 * texture2D(uNoise, vWeather.xy * 31.0 + vWeather.zz * 23.0).g);
          rough = 0.5;
          metal = 0.45;
        } else if (vPlateUv.x < 0.0) {
          // Flame-cut edge: brown scale
          diffuseColor.rgb = mix(vec3(0.16, 0.13, 0.11), vec3(0.24, 0.12, 0.06), smoothstep(0.4, 0.7, wear));
          rough = 0.75;
          metal = 0.35;
        } else {
          vec4 skin = texture(mapArray, vec3(vPlateUv, vTargetIndex));
          if (skin.a < 0.11) discard; // Shot through, see punchHole()
          // Inside a hole it is bare steel
          diffuseColor = vec4(pow(vOutside > 0.0 ? skin.rgb : vec3(0.42), vec3(2.2)), 1.0);
          // Paint is far from grey, so whatever is grey has been shot bare
          float hi = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
          float lo = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
          float bare = 1.0 - smoothstep(0.05, 0.5, (hi - lo) / max(hi, 0.01));
          // Sun-faded, dusty paint
          vec3 paint = mix(diffuseColor.rgb, vec3(0.42, 0.30, 0.22), 0.02 + 0.10 * smoothstep(0.45, 0.75, wear)) * (0.62 + 0.36 * fine);
          // 0.267 is the bare metal color of the texture, which hits make brighter or smear with lead
          float shine = clamp(hi / 0.267, 0.25, 1.9);
          diffuseColor.rgb = mix(paint, vec3(0.42, 0.42, 0.43) * shine * (0.85 + 0.3 * fine), bare);
          rough = mix(0.62, mix(0.62, 0.36, smoothstep(0.4, 1.5, shine)), bare);
          metal = bare * 0.7 * smoothstep(0.2, 1.1, shine);
        }`,
      extend: (shader) =>
      {
        // Per-instance layer of the texture array
        shader.uniforms.mapArray = {
          value: paint
        };
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float instanceTargetIndex;\nvarying float vTargetIndex;\nvarying vec2 vPlateUv;\nvarying float vOutside;')
          .replace('#include <uv_vertex>', '#include <uv_vertex>\nvTargetIndex = instanceTargetIndex;\nvPlateUv = uv;')
          // Whether this face is seen from outside, or through a hole in the other one. The faces of
          // whole plates are wound the other way from those of broken pieces, so gl_FrontFacing cannot tell.
          .replace('#include <project_vertex>', `#include <project_vertex>
            vOutside = -sign(position.z) * dot((modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz, mvPosition.xyz);`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform highp sampler2DArray mapArray;\nvarying float vTargetIndex;\nvarying vec2 vPlateUv;\nvarying float vOutside;')
          .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
            if (vPlateUv.x >= 0.0) {
              // Chipped paint has an edge and every hit leaves a shallow dish
              vec2 uvX = dFdx(vPlateUv), uvY = dFdy(vPlateUv);
              float height = texture(mapArray, vec3(vPlateUv, vTargetIndex)).a;
              float riseX = (texture(mapArray, vec3(vPlateUv + uvX, vTargetIndex)).a - height) * ${DENT_DEPTH};
              float riseY = (texture(mapArray, vec3(vPlateUv + uvY, vTargetIndex)).a - height) * ${DENT_DEPTH};
              vec3 alongX = dFdx(-vViewPosition), alongY = dFdy(-vViewPosition);
              vec3 slopeX = cross(alongY, normal), slopeY = cross(normal, alongX);
              float area = dot(alongX, slopeX) * faceDirection;
              normal = normalize(abs(area) * normal - sign(area) * (riseX * slopeX + riseY * slopeY));
            }`);
      }
    });
  }

  // Reusable objects for matrix computation
  static _matrix = new THREE.Matrix4();
  static _position = new THREE.Vector3();
  static _quaternion = new THREE.Quaternion();
  static _scale = new THREE.Vector3();

  /**
   * Setup instance matrices and target index attributes using standard Three.js approach
   */
  static setupInstanceMatrices(instancedMesh, targets)
  {
    const count = targets.length;
    const targetIndexArray = new Float32Array(count);

    for (let i = 0; i < count; i++)
    {
      const target = targets[i];
      const pos = target.steelTarget.getCenterOfMass();
      const orient = target.steelTarget.getOrientation();
      const dims = target.steelTarget.getDimensions();

      // Set position
      this._position.set(pos.x, pos.y, pos.z);

      // Set orientation (from C++ quaternion)
      this._quaternion.set(orient.x, orient.y, orient.z, orient.w);
      this._quaternion.normalize();

      // Set scale (width, height, thickness)
      this._scale.set(dims.x, dims.y, dims.z);

      // Compose matrix and set
      this._matrix.compose(this._position, this._quaternion, this._scale);
      instancedMesh.setMatrixAt(i, this._matrix);

      pos.delete();
      orient.delete();
      dims.delete();

      // Store target index for texture array
      targetIndexArray[i] = target.targetIndex;

      // Store instance info for updates
      this.instanceData.set(target,
      {
        instanceId: i,
        isOval: target.steelTarget.isOval()
      });
    }

    // Add target index as instanced attribute
    instancedMesh.geometry.setAttribute('instanceTargetIndex', new THREE.InstancedBufferAttribute(targetIndexArray, 1));
    instancedMesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Initialize chain instancing
   * @param {THREE.Scene} scene
   */
  static initializeChainInstancing(scene)
  {
    let links = 0;
    for (const target of this.allTargets)
    {
      for (const chain of target.chains)
      {
        chain.firstLink = links;
        links += chain.links + 1; // And the ring on the plate
      }
    }
    if (links === 0) return;

    this.chainScene = scene;
    const material = weather(new THREE.MeshStandardMaterial(
    {
      color: 0x6d6a66,
      roughness: 0.5,
      metalness: 0.8
    }), this.uniforms,
    {
      key: 'chain',
      surface: `
        float rust = smoothstep(0.50, 0.68, texture2D(uNoise, vWeather.xy * 2.3).b);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.10, 0.05), rust * 0.7);
        rough = mix(rough, 0.85, rust);
        metal = mix(metal, 0.2, rust);`
    });
    this.chainMesh = new THREE.InstancedMesh(this.createLinkGeometry(...this.linkSides), material, links);
    this.chainMesh.layers.enable(SHADOW_LAYER);
    this.chainMesh.frustumCulled = false;
    this.chainMesh.raycast = () =>
    {}; // Focus on the plate, not the gaps between links
    scene.add(this.chainMesh);

    for (const target of this.allTargets)
    {
      target.updateChainLines();
    }
  }

  /**
   * Let bullets hit the chains
   * @param {ImpactDetector} impactDetector
   * @param {Function} onImpact - See checkBulletTargetCollisions
   */
  static registerChains(impactDetector, onImpact)
  {
    this.impactDetector = impactDetector;
    for (const target of this.allTargets)
    {
      if (target.chains.length !== 2) continue;
      for (const chain of target.chains)
      {
        const geometry = new THREE.BoxGeometry(2 * LINK_HALF_WIDTH, chain.links * LINK_PITCH, 2 * LINK_HALF_WIDTH);
        chain.collider = impactDetector.addMeshFromGeometry(geometry,
        {
          type: 'chain',
          plate: target,
          chain,
          soundName: 'chain',
          onImpact
        });
        geometry.dispose();
      }
      target.updateChainLines();
    }
  }

  /** Change how finely chain links are modeled */
  static setLinkSides(sides)
  {
    if (String(sides) === String(this.linkSides)) return;
    this.linkSides = sides;
    if (!this.chainMesh) return;
    this.chainMesh.geometry.dispose();
    this.chainMesh.geometry = this.createLinkGeometry(...sides);
  }

  /** One oval link, LINK_PITCH between the centers of its neighbors, standing along Y */
  static createLinkGeometry(around, sides)
  {
    const positions = [],
      index = [];
    const halfLength = LINK_PITCH / 2 + LINK_WIRE_RADIUS;
    for (let i = 0; i < around; i++)
    {
      const angle = i / around * Math.PI * 2;
      const cx = Math.sign(Math.cos(angle)) * Math.abs(Math.cos(angle)) ** 0.7 * LINK_HALF_WIDTH;
      const cy = Math.sin(angle) * halfLength;
      for (let k = 0; k < sides; k++)
      {
        const phi = k / sides * Math.PI * 2;
        const r = Math.cos(phi) * LINK_WIRE_RADIUS;
        positions.push(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r, Math.sin(phi) * LINK_WIRE_RADIUS);
        const a = i * sides + k,
          b = i * sides + (k + 1) % sides,
          c = (i + 1) % around * sides + k,
          d = (i + 1) % around * sides + (k + 1) % sides;
        index.push(a, c, b, b, c, d);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return geometry;
  }

  /**
   * Update instance matrix for a target (called when target moves)
   * @param {SteelTarget} target
   */
  static updateInstanceAttributes(target)
  {
    const instanceInfo = this.instanceData.get(target);
    if (!instanceInfo) return;

    const
    {
      instanceId,
      isOval
    } = instanceInfo;
    const instancedMesh = isOval ? this.ovalInstancedMesh : this.rectInstancedMesh;
    if (!instancedMesh) return;

    const pos = target.steelTarget.getCenterOfMass();
    const orient = target.steelTarget.getOrientation();
    const dims = target.steelTarget.getDimensions();

    // Update matrix
    this._position.set(pos.x, pos.y, pos.z);
    this._quaternion.set(orient.x, orient.y, orient.z, orient.w);
    this._quaternion.normalize();
    this._scale.set(dims.x * target.size, dims.y * target.size, dims.z);

    this._matrix.compose(this._position, this._quaternion, this._scale);
    instancedMesh.setMatrixAt(instanceId, this._matrix);
    instancedMesh.instanceMatrix.needsUpdate = true;

    pos.delete();
    orient.delete();
    dims.delete();
  }

  /**
   * Copy a target's texture to the texture array
   * @param {SteelTarget} target
   */
  static copyTextureToAtlas(target)
  {
    if (!this.atlasTexture || target.atlasOffset === null) return;

    const srcData = target.steelTarget.getTexture();
    const layerIndex = target.atlasOffset;
    const pixelsPerLayer = ATLAS_TILE_WIDTH * ATLAS_TILE_HEIGHT * 4;
    const layerOffset = layerIndex * pixelsPerLayer;

    this.atlasData.set(srcData, layerOffset);
    this.atlasTexture.addLayerUpdate(layerIndex); // Upload this plate only, not all of them
    this.atlasTexture.needsUpdate = true;
  }

  /**
   * Move target to moving set
   * @param {SteelTarget} target
   * @private
   */
  static _moveToMoving(target)
  {
    this.movingTargets.add(target);
  }

  /**
   * Move target to settled set
   * @param {SteelTarget} target
   * @private
   */
  static _moveToSettled(target)
  {
    this.movingTargets.delete(target);
  }

  /**
   * Delete a target
   * @param {SteelTarget} target
   * @returns {boolean}
   */
  static delete(target)
  {
    if (this.allTargets.delete(target))
    {
      this.movingTargets.delete(target);
      target.dispose();
      return true;
    }
    return false;
  }

  /**
   * Delete all targets and cleanup
   */
  static deleteAll()
  {
    for (const target of this.allTargets)
    {
      target.dispose();
    }
    this.allTargets.clear();
    this.movingTargets.clear();

    if (this.rectInstancedMesh && this.scene)
    {
      this.scene.remove(this.rectInstancedMesh);
      this.rectInstancedMesh.geometry.dispose();
      this.rectInstancedMesh.material.dispose();
      this.rectInstancedMesh = null;
    }

    if (this.ovalInstancedMesh && this.scene)
    {
      this.scene.remove(this.ovalInstancedMesh);
      this.ovalInstancedMesh.geometry.dispose();
      this.ovalInstancedMesh.material.dispose();
      this.ovalInstancedMesh = null;
    }

    if (this.edgeInstancedMesh && this.scene)
    {
      this.scene.remove(this.edgeInstancedMesh);
      this.edgeInstancedMesh.geometry.dispose();
      this.edgeInstancedMesh.material.dispose();
      this.edgeInstancedMesh = null;
    }

    if (this.atlasTexture)
    {
      this.atlasTexture.dispose();
      this.atlasTexture = null;
    }

    if (this.chainMesh && this.chainScene)
    {
      this.chainScene.remove(this.chainMesh);
      this.chainMesh.geometry.dispose();
      this.chainMesh.material.dispose();
      this.chainMesh = null;
    }

    this.atlasData = null;
    this.instanceData.clear();
    this.nextInstanceId = 0;
    this.chainScene = null;
    this.scene = null;
    this.uniforms = null;
    this.impactDetector = null;
  }

  /**
   * Step physics for moving targets
   * @param {number} dt
   */
  static stepPhysics(dt)
  {
    const targetsToProcess = [...this.movingTargets];

    for (const target of targetsToProcess)
    {
      target.stepPhysics(dt);

      if (!target.isMoving())
      {
        this._moveToSettled(target);
      }
    }
  }

  /**
   * Update display for moving targets
   */
  static updateDisplay()
  {
    for (const target of this.movingTargets)
    {
      target.updateMesh();
      target.updateChainLines();
    }
  }

  /**
   * Get all targets
   * @returns {SteelTarget[]}
   */
  static getAll()
  {
    return [...this.allTargets];
  }

  /**
   * Get target count
   * @returns {number}
   */
  static getCount()
  {
    return this.allTargets.size;
  }

  /**
   * Get moving target count
   * @returns {number}
   */
  static getMovingCount()
  {
    return this.movingTargets.size;
  }
}