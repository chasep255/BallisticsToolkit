/**
 * Impact - what a bullet has left when it lands, and how much it does with it.
 *
 * Steel is moved by momentum. Dirt, lead and flesh are thrown about by energy, and as the
 * volume moved goes with the energy, its size goes with the cube root. The sizes here are
 * shares of a 6.5 mm match bullet landing at about 300 yards. SI units.
 */

const TYPICAL = {
  energy: 2200, // J
  momentum: 6.3, // N s
  diameter: 0.0067 // m
};

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * @param {Object} bullet - {mass, diameter} in kg and m
 * @param {number} speed - When it lands, m/s
 * @returns {Object} energy (J), momentum (N s), size of what it throws up, hole it leaves, and how loud it is
 */
export function strikeOf(bullet, speed)
{
  const energy = 0.5 * bullet.mass * speed * speed,
    momentum = bullet.mass * speed;
  return {
    energy,
    momentum,
    diameter: bullet.diameter,
    size: clamp(Math.cbrt(energy / TYPICAL.energy), 0.3, 2.8),
    hole: clamp(bullet.diameter / TYPICAL.diameter, 0.6, 3),
    loud: clamp((momentum / TYPICAL.momentum) ** 0.4, 0.35, 2.2)
  };
}

/** Energy to put a hole of a width through mild steel of a thickness, J. The Army's formula. */
const holeCost = (width, thickness) => 1.4e9 * (width * thickness) ** 1.5;

/** The same for a bullet and target steel, which is tougher. The bullet flattens as it digs in. */
const plateCost = (diameter, thickness) => 1.5 * holeCost(1.6 * diameter, thickness);

/**
 * How a hit compares with what it takes to go through a plate: above 1 it does.
 * @param {Object} strike - From strikeOf()
 * @param {number} thickness - Of the plate, m
 * @param {number} [square] - Cosine of the angle from square on
 */
export function punchOf(strike, thickness, square = 1)
{
  return strike.energy * square ** 2 / plateCost(strike.diameter, thickness) * (0.93 + 0.14 * Math.random());
}

/** What is left of a bullet that went through a plate, as glance() */
export function throughPlate(bullet, velocity, punch)
{
  const share = Math.sqrt(1 - 1 / punch);
  const left = velocity.length() * share;
  return left < SLOWEST ? null :
  {
    velocity: scatter(velocity.clone().normalize(), 0.12 * (1 - share)).multiplyScalar(left),
    bc: upsetBc(bullet, 1)
  };
}

/**
 * What a hit does to the steel itself, beyond moving it. A light plate is jerked hard enough to tear
 * its mount. One that is nearly or wholly punched through may crack, and it only breaks when the
 * cracks get to its edges. So a big plate is left with a hole at worst.
 * @param {Object} strike - From strikeOf(), with punch and push (N s it gives the plate) where known
 * @param {Object} plate - {mass, width, height, thickness} in kg and m
 * @returns {Object|null} {kind: 'shatter' or 'rip', reach: how far past the edge the cracks would run, 1 = just there}
 */
export function damageOf(strike, { mass, width, height, thickness })
{
  const { punch = punchOf(strike, thickness), push = strike.momentum } = strike;
  // Energy beyond what it takes to dent it drives the cracks, m. Thin steel bends and tears where thick
  // steel cracks, and however hard the hit, what goes through the hole is lost to the plate.
  const spare = Math.max(0, punch - 0.7) * plateCost(strike.diameter, thickness);
  const far = 0.003 * spare * thickness;
  const cracks = far / (1 + far / 0.4);
  const reach = cracks / (Math.min(width, height) / 2);
  const jerk = push ** 2 / (2 * Math.max(mass, 2)); // J the plate takes off with
  const shatter = clamp((reach - 0.6) / 0.8, 0, 0.85),
    rip = clamp((jerk - 30) / 250, 0, Math.max(0.3, strike.momentum / 150));
  const luck = Math.random();
  const kind = luck < shatter ? 'shatter' : luck < shatter + rip ? 'rip' : null;
  return kind && {
    kind,
    reach
  };
}

/** Whether a hit cuts a chain of 9 mm wire. A .22 never does, a 6.5 usually does, and some only clip the edge of a link. */
export function cutsChain(strike)
{
  return Math.random() < clamp((strike.energy - 400) / 2600, 0, 0.95);
}

/** How strong a wake a bullet leaves, as shares of the typical one. Below the speed of sound there is no shock, only churned air. */
export function wakeOf(bullet, mach)
{
  const wide = clamp(bullet.diameter / TYPICAL.diameter, 0.6, 3);
  const shock = clamp((mach - 1) / 0.15, 0, 1);
  return {
    wide: wide ** 0.6,
    strong: Math.min(1.35, wide ** 0.5 * (0.2 + 0.8 * shock * shock * (3 - 2 * shock)))
  };
}

/**
 * The rifle going off. Volume, pitch, weight and length all follow the energy at the muzzle,
 * so a .22 is a light pop and a .50 a heavy boom.
 * @returns {Object} volume, playback rate, boom (dB added below 220 Hz), ring (s it takes to die off)
 */
export function reportOf(bullet, speed)
{
  const share = 0.5 * bullet.mass * speed * speed / 3300; // 1 = 6.5 Creedmoor
  return {
    volume: clamp(0.7 * share ** 0.45, 0.12, 2.2),
    rate: clamp(share ** -0.11, 0.7, 1.45),
    boom: clamp(9 * Math.log10(share), -16, 11),
    ring: clamp(0.6 * share ** 0.5, 0.08, 2.4)
  };
}

/**
 * What bullets meet that is not a target. density in kg/m^3, strength in Pa (what it takes to push
 * the stuff aside), drag for the shape the bullet takes in it, skip = steepest angle in radians at
 * which a rifle bullet glances off, most = how often it does at the flattest angles. wander = how far
 * it strays to the side as it does, rad. turn = how hard the surface shoves a bullet that goes in
 * toward the side it faces, and stray = how much of its turn is down to chance.
 *
 * Forensic tests put the skip angle at 5 to 9 degrees on hard things and more on wood. On loose
 * ground it falls as the bullet gets faster, and the bullet leaves steeper than it came.
 */
export const STUFF = {
  soil:
  {
    density: 1700,
    strength: 1e7,
    drag: 2.4, // Opened up or sideways
    skip: 0.12,
    most: 0.25, // Turf mostly swallows them
    lift: 1.6,
    wander: 0.09, // Stones and lumps
    turn: 0.25,
    stray: 0.2,
    firm: 250 // kg behind each m^2 of bullet it takes to keep from being caught. A .22 has 100.
  },
  wood:
  {
    density: 550,
    strength: 4.5e7,
    drag: 0.5,
    skip: 0.2,
    most: 0.9,
    lift: 1.1,
    wander: 0.07, // Follows the grain
    turn: 0.3,
    stray: 0.1
  },
  cloth:
  {
    density: 1100,
    strength: 2e8,
    drag: 1,
    skip: 0,
    most: 0,
    lift: 1,
    wander: 0,
    turn: 0.3,
    stray: 0.3
  },
  steel: // Tube
  {
    wall: 0.003, // m
    skip: 0.17,
    most: 0.95,
    lift: 0.35, // Slides off along the metal
    wander: 0.02, // Smooth and hard
    turn: 0.9,
    stray: 0.1
  }
};

const SLOWEST = 60; // m/s, below this a bullet is done

/**
 * Which way a round bar faces at a point on it. Its collider has flat sides.
 * @param {THREE.Vector3} point
 * @param {Object} bar - {axis, middle} its direction and a point on its middle line
 */
export function roundNormal(point, { axis, middle })
{
  const out = point.clone().sub(middle);
  return out.addScaledVector(axis, -out.dot(axis)).normalize();
}

/** A random number around 0, mostly within 1 */
const stray = () => (Math.random() + Math.random() + Math.random() - 1.5) * 2;

/** Turn a direction by random angles of about so many radians, both ways */
function scatter(way, angle)
{
  const side = Math.hypot(way.x, way.z) || 1;
  const a = stray() * angle,
    b = stray() * angle;
  const { x, y, z } = way;
  way.x += -z / side * a - x * y / side * b;
  way.y += side * b;
  way.z += x / side * a - z * y / side * b;
  return way.normalize();
}

/**
 * Share of its BC a bullet keeps once it no longer flies point first
 * @param {Object} bullet - {diameter, length}
 * @param {number} upset - 0 = flies true, 1 = tumbles end over end
 */
export function upsetBc(bullet, upset)
{
  // A tumbling rod shows the air a quarter of its whole surface on average, and is about
  // four times as blunt as a pointed bullet. So long, slim bullets lose the most.
  const broad = 4 * (bullet.length / bullet.diameter + 0.5);
  return 1 / (1 + upset * (broad - 1));
}

/** Speed left after so many meters of something: pushing it aside costs more the faster it goes */
function slowed(bullet, speed, stuff, path)
{
  const load = bullet.mass / (Math.PI / 4 * bullet.diameter ** 2); // kg behind each m^2
  const a = stuff.density * stuff.drag / load,
    b = 2 * stuff.strength / load;
  return Math.sqrt(Math.max(0, (speed * speed + b / a) * Math.exp(-a * path) - b / a));
}

/**
 * Whether a bullet goes to pieces on steel it cannot get into. Above about 335 m/s square on, lead
 * splashes. Below about 285 it only flattens and bounces off.
 */
export function splatters(velocity, normal)
{
  const t = clamp((Math.abs(velocity.dot(normal)) - 285) / 50, 0, 1);
  return Math.random() < t * t * (3 - 2 * t);
}

/** How a flattened bullet comes back off steel: most of its speed went into its shape */
export function bounceOff(velocity, normal)
{
  const into = velocity.dot(normal);
  const back = velocity.clone().addScaledVector(normal, -into).multiplyScalar(0.55);
  const speed = Math.abs(into) * (0.03 + 0.06 * Math.random());
  back.addScaledVector(normal, into > 0 ? -speed : speed);
  for (const axis of ['x', 'y', 'z']) back[axis] += stray() * 0.35 * speed;
  return back;
}

/**
 * Whether a bullet glances off a surface
 * @param {Object} bullet - {mass, diameter}
 * @param {THREE.Vector3} velocity - m/s
 * @param {THREE.Vector3} normal - Of the surface
 * @param {Object} stuff - One of STUFF
 * @param {boolean} [sure] - It cannot get in, so at anything short of a square hit it slides off
 * @returns {Object|null} The velocity it leaves with, and the share of its first BC it keeps
 */
export function glance(bullet, velocity, normal, stuff, sure = false)
{
  const speed = velocity.length(),
    way = velocity.clone().divideScalar(speed);
  const into = -way.dot(normal);
  if (into <= 0 || stuff.skip === 0) return null;
  const angle = Math.asin(Math.min(1, into));
  const limit = sure ? 0.6 : Math.min(0.35, stuff.skip * (700 / speed) ** 0.4);
  const share = angle / limit;
  const caught = stuff.firm ? Math.min(1, bullet.mass / (Math.PI / 4 * bullet.diameter ** 2) / stuff.firm) : 1;
  if (share >= 1 || (!sure && Math.random() > stuff.most * caught * (1 - share ** 2))) return null;

  const along = way.addScaledVector(normal, into).normalize();
  const up = Math.min(0.5, angle * stuff.lift * (0.6 + 0.8 * Math.random()) + 0.004);
  // It climbs off to the side it spins toward, more the harder it digs in
  const aside = (0.3 + stray()) * stuff.wander * (0.3 + share);
  const right = along.clone().cross(normal);
  along.addScaledVector(right, aside).normalize().multiplyScalar(Math.cos(up)).addScaledVector(normal, Math.sin(up));
  const left = speed * (1 - 0.05 - 0.45 * share - 0.1 * Math.random());
  return left < SLOWEST ? null :
  {
    velocity: along.multiplyScalar(left),
    bc: upsetBc(bullet, (0.05 + 0.35 * share) * (0.6 + 0.8 * Math.random())) // The harder the knock, the more it wobbles
  };
}

/**
 * Whether a bullet comes out the other side
 * @param {Object} bullet - {mass, diameter}
 * @param {THREE.Vector3} velocity - m/s
 * @param {THREE.Vector3} normal - Of the surface it goes in by
 * @param {Object} stuff - One of STUFF
 * @param {number} path - Meters of it to get through. For steel, the cosine of the angle from square on.
 * @returns {Object|null} As glance(), and whether it still flies point first
 */
export function pierce(bullet, velocity, normal, stuff, path)
{
  const speed = velocity.length();
  let left;
  if (stuff.wall)
  {
    // For a lead core that flattens on it, twice
    const wall = holeCost(1.6 * bullet.diameter, stuff.wall / Math.max(path, 0.2));
    left = Math.sqrt(Math.max(0, speed * speed - 4 * wall / bullet.mass));
  }
  else left = slowed(bullet, speed, stuff, path);
  if (left < SLOWEST) return null;

  // What it goes in by pushes it toward the side it faces, so a hit right of the middle of a post
  // leaves to the right. The more speed it costs, the bigger the turn.
  const lost = 1 - left / speed;
  const way = velocity.clone().divideScalar(speed);
  const shove = normal.clone().addScaledVector(way, -normal.dot(way));
  way.addScaledVector(shove, Math.min(0.35, stuff.turn * lost)).normalize();
  const straight = stuff === STUFF.wood || stuff === STUFF.cloth;
  return {
    velocity: scatter(way, Math.min(0.3, stuff.stray * lost)).multiplyScalar(left),
    bc: straight ? Math.max(0.3, 1 - 5 * lost) : upsetBc(bullet, Math.min(1, (0.1 + lost) * (0.6 + 0.8 * Math.random()))),
    straight: straight && lost < 0.1
  };
}
