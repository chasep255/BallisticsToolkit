/**
 * Shooter - the man behind the rifle, for the shot analysis.
 *
 * He lies on top of a shipping container, which is about as high as the muzzle sits above the
 * ground. The model is frozen in place, in meters, with its muzzle at the origin. His clothes are
 * patterns worked out from `_rest`, the place of a point on the body standing upright, halved.
 */

import * as THREE from 'three';
import
{
  GLTFLoader
}
from 'three/addons/loaders/GLTFLoader.js';
import
{
  mergeGeometries
}
from 'three/addons/utils/BufferGeometryUtils.js';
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

const MODEL = '../models/steel_shooter.glb';
const LYING = 0.289; // m from the board he lies on up to the bore
// The container, meters from the muzzle. 20 feet long, 8 wide.
const FRONT = 0.22,
  BACK = FRONT + 6.06,
  HALF_WIDE = 1.22;
const BOARD = {
  thick: 0.018,
  left: -0.72,
  right: 0.55,
  front: 0.34,
  back: 3.35
};
const SUNK = 0.06; // How far the container reaches into the ground

const PATTERN_GLSL = `
  varying vec3 vRest;
  varying float vArm;
  varying vec4 vTint;
  float bump = 0.0; // Height of the cloth, meters
  float hash3(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  float noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  // 1 within w of the middle
  float band(float v, float w, float soft) { return smoothstep(w + soft, w - soft, abs(v)); }
  // Same as in Three's bump mapping
  vec3 bumped(vec3 n, float height, vec3 view, float facing) {
    vec3 sx = dFdx(view), sy = dFdy(view);
    vec3 a = cross(sy, n), b = cross(n, sx);
    float det = dot(sx, a) * facing;
    vec3 slope = sign(det) * (dFdx(height) * a + dFdy(height) * b);
    return normalize(abs(det) * n - slope);
  }
`;

// What each part is made of. Each sets diffuseColor.rgb, and may set rough and bump.
const LOOKS = {
  // Black T-shirt, belt and camouflage trousers with knee pads and a holster strap
  clothes: `
    float y = vRest.y, body = step(vArm, 0.5);
    float pants = smoothstep(-0.002, 0.002, 0.985 - y) * body, belt = band(y - 0.985, 0.021, 0.001) * body;
    vec3 q = vRest * vec3(13.0, 24.0, 13.0);
    float a = noise3(q) + 0.5 * noise3(q * 2.1), b = noise3(q * 1.3 + 7.0) + 0.5 * noise3(q * 2.7 + 3.0), c = noise3(q * 1.8 + 19.0) + 0.3 * noise3(q * 4.0 + 5.0);
    vec3 camo = mix(vec3(0.235, 0.185, 0.110), vec3(0.095, 0.115, 0.050), smoothstep(0.72, 0.80, a));
    camo = mix(camo, vec3(0.085, 0.050, 0.028), smoothstep(0.90, 0.95, b));
    camo = mix(camo, vec3(0.40, 0.34, 0.23), smoothstep(0.93, 0.96, c));
    vec3 cloth = mix(vec3(0.020, 0.022, 0.021), camo, pants) * (0.85 + 0.3 * noise3(vRest * 650.0));
    cloth = mix(cloth, vec3(0.10, 0.078, 0.045), belt);
    cloth = mix(cloth, vec3(0.045, 0.040, 0.030), 0.85 * smoothstep(0.0, 0.003, 0.062 - abs(y - 0.50)) * step(0.05, vRest.z));
    float strap = step(vRest.x, -0.03) * max(band(y - 0.755, 0.013, 0.001), band(y - 0.845, 0.013, 0.001));
    diffuseColor.rgb = mix(cloth, vec3(0.02), strap);
    bump = (belt + strap) * 0.003 + noise3(vRest * 55.0) * 0.0018;
  `,
  // Plate carrier: rows of webbing, pull tabs on the pouches and a patch
  vest: `
    float y = vRest.y, side = abs(vRest.x), front = step(0.0, vRest.z);
    float webbed = step(side, 0.135) * step(y, 1.40);
    float web = smoothstep(0.34, 0.30, abs(fract((y - 1.105) / 0.038) - 0.5));
    float stitch = band(fract(side / 0.0195) - 0.5, 0.06, 0.03) * web * webbed;
    vec3 nylon = vec3(0.165, 0.120, 0.066) * (0.82 + 0.36 * noise3(vRest * 620.0)) * (0.85 + 0.3 * noise3(vRest * 9.0));
    nylon *= mix(1.0, mix(0.72, 1.12, web), webbed) * (1.0 - 0.35 * stitch);
    float tab = max(band(side - 0.088, 0.008, 0.001), band(side, 0.008, 0.001)) * front * step(y, 1.265) * step(side, 0.130);
    nylon = mix(nylon, vec3(0.03, 0.028, 0.024), tab);
    vec2 at = vec2(vRest.x / 0.132, (y - 1.332) / 0.056) + 0.5;
    vec2 in2 = step(vec2(0.0), at) * step(at, vec2(1.0));
    diffuseColor.rgb = mix(nylon, texture2D(uPatch, at).rgb, in2.x * in2.y * front);
    bump = web * webbed * 0.0028 - stitch * 0.0015 + tab * 0.002;
  `,
  // Ink from the sleeves down to the gloves
  skin: `
    vec3 w = vRest * 26.0 + 2.2 * vec3(noise3(vRest * 17.0), noise3(vRest * 17.0 + 9.0), noise3(vRest * 17.0 + 21.0));
    float ink = max(smoothstep(0.045, 0.028, abs(noise3(w) - 0.5)), 0.75 * smoothstep(0.030, 0.016, abs(noise3(w * 1.9 + 4.0) - 0.5)));
    ink = max(ink, 0.85 * smoothstep(0.60, 0.64, noise3(vRest * 30.0 + 11.0)));
    float elbow = length(vRest - vec3(sign(vRest.x) * 0.330, 1.175, -0.02));
    ink = max(ink, max(band(elbow - 0.115, 0.006, 0.001), band(elbow - 0.135, 0.003, 0.001)));
    ink *= smoothstep(0.55, 0.9, vArm) * smoothstep(1.46, 1.43, vRest.y) * (vRest.x > 0.0 ? 1.0 : smoothstep(1.13, 1.15, vRest.y));
    diffuseColor.rgb = mix(vTint.rgb * vTint.rgb, vec3(0.030, 0.040, 0.046), ink * 0.86);
    rough = 0.55;
  `,
  whiskers: `
    float hair = noise3(vec3(vRest.x * 520.0, vRest.y * 60.0, vRest.z * 520.0));
    diffuseColor.rgb = mix(vec3(0.050, 0.024, 0.011), vec3(0.120, 0.055, 0.022), noise3(vRest * vec3(70.0, 18.0, 70.0))) * (0.45 + 0.95 * hair);
    bump = hair * 0.003 + noise3(vRest * vec3(190.0, 40.0, 190.0)) * 0.005;
    rough = 0.7;
  `,
  // Worn backwards, so the strap is over the forehead
  cap: `
    float strap = step(0.05, vRest.z) * step(abs(vRest.y - 1.713), 0.0085) * step(abs(vRest.x), 0.050);
    float seam = band(fract(atan(vRest.x, vRest.z + 0.002) / 1.0472) - 0.5, 0.006, 0.006) * step(1.72, vRest.y);
    diffuseColor.rgb = mix(vec3(0.135, 0.100, 0.055) * (0.85 + 0.3 * noise3(vRest * 800.0)), vec3(0.016), strap);
    bump = -0.0012 * seam;
  `,
  hands: `
    diffuseColor.rgb = vec3(0.026, 0.026, 0.027) * (0.8 + 0.4 * noise3(vRest * 500.0));
    bump = noise3(vRest * 90.0) * 0.0012;
    rough = 0.82;
  `,
  boots: 'diffuseColor.rgb = mix(vec3(0.190, 0.130, 0.070) * (0.65 + 0.7 * noise3(vRest * 26.0)), vec3(0.03, 0.026, 0.02), step(vRest.y, 0.024));'
};

/** Words on a canvas */
function paint(width, height, draw)
{
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  draw(g);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

let signs = null; // Kept for next time

function getSigns()
{
  signs ??= {
    patch: paint(512, 216, (g) =>
    {
      g.fillStyle = '#15150f';
      g.fillRect(0, 0, 512, 216);
      g.strokeStyle = '#b9a477';
      g.lineWidth = 12;
      g.strokeRect(12, 12, 488, 192);
      g.fillStyle = '#d9c79a';
      g.font = '900 104px Impact, "Arial Black", sans-serif';
      g.fillText('SEND IT', 256, 114);
    }),
    // Only how much paint there is matters
    name: paint(1024, 256, (g) =>
    {
      g.fillStyle = '#000';
      g.fillRect(0, 0, 1024, 256);
      g.fillStyle = '#fff';
      g.font = '900 118px Impact, "Arial Black", sans-serif';
      g.fillText('BALLISTICS', 512, 72, 980);
      g.fillText('TOOLKIT', 512, 190, 980);
    })
  };
  return signs;
}

/** The shadow map is coarse. Looking it up a little off the surface keeps things from shading themselves. */
function liftShadow(shader, meters)
{
  shader.fragmentShader = shader.fragmentShader.replace('rackShadow(vWeather,', `rackShadow(vWeather + inverseTransformDirection(normal, viewMatrix) * ${meters.toFixed(3)},`);
}

function createClothMaterial(name, uniforms)
{
  return weather(new THREE.MeshStandardMaterial(
  {
    roughness: 0.92
  }), uniforms,
  {
    key: `shooter-${name}`,
    surface: `${LOOKS[name]}\ndiffuseColor.rgb *= mix(0.5, 1.0, smoothstep(0.1, 0.9, vTint.a));`,
    extend: (shader) =>
    {
      shader.uniforms.uPatch = {
        value: getSigns().patch
      };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec4 _rest, _tint;
          varying vec3 vRest;
          varying float vArm;
          varying vec4 vTint;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vRest = _rest.xyz * 2.0;
          vArm = _rest.w;
          vTint = _tint;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform sampler2D uPatch;\n${PATTERN_GLSL}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          normal = bumped(normal, bump, -vViewPosition, faceDirection);`)
        .replace('#include <aomap_fragment>', `
          reflectedLight.indirectDiffuse *= vTint.a;
          reflectedLight.indirectSpecular *= vTint.a;`);
      liftShadow(shader, 0.025);
    }
  });
}

function createGearMaterial(name, from, uniforms)
{
  const material = from.clone();
  // The shades mirror the sky
  if (name === 'lens')
  {
    material.color.setRGB(0.50, 0.17, 0.05);
    material.metalness = 1;
    material.roughness = 0.08;
    material.side = THREE.DoubleSide;
  }
  return weather(material, uniforms,
  {
    key: 'shooter-gear',
    surface: '',
    extend: (shader) => liftShadow(shader, 0.025)
  });
}

/** A steel wall with upright ribs, from a to b seen from above, outside on the right */
function createWall(a, b, low, high)
{
  const along = new THREE.Vector2().subVectors(b, a),
    long = along.length();
  along.normalize();
  const count = Math.round(long / 0.278),
    period = long / count;
  const line = []; // [along, inward]
  for (let i = 0; i < count; i++)
  {
    for (const [share, deep] of [[0, 0], [0.26, 0], [0.5, 0.036], [0.76, 0.036]]) line.push([(i + share) * period, deep]);
  }
  line.push([long, 0]);
  const positions = [];
  for (let i = 1; i < line.length; i++)
  {
    const [p, q] = [line[i - 1], line[i]].map(([s, deep]) => [a.x + along.x * s + along.y * deep, a.y + along.y * s - along.x * deep]);
    positions.push(p[0], low, p[1], p[0], high, p[1], q[0], high, q[1], p[0], low, p[1], q[0], high, q[1], q[0], low, q[1]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function createBox(x0, x1, y0, y1, z0, z1)
{
  const geometry = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).toNonIndexed();
  geometry.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  geometry.deleteAttribute('uv');
  return geometry;
}

/** The container and the plywood on its roof. Places are meters from the muzzle, `floor` is where the ground is. */
function createContainer(muzzle, floor, uniforms)
{
  const roof = -LYING - BOARD.thick,
    wide = HALF_WIDE,
    post = 0.10;
  const steel = [];
  const corner = (x, z) => new THREE.Vector2(x, z);
  const inset = 0.02;
  steel.push(createWall(corner(-wide + inset, BACK - post), corner(-wide + inset, FRONT + post), floor, roof - 0.05));
  steel.push(createWall(corner(wide - inset, FRONT + post), corner(wide - inset, BACK - post), floor, roof - 0.05));
  steel.push(createWall(corner(-wide + post, FRONT + inset), corner(wide - post, FRONT + inset), floor, roof - 0.05));
  for (const x of [-wide, wide - post])
  {
    for (const z of [FRONT, BACK - post]) steel.push(createBox(x, x + post, floor, roof, z, z + post));
    steel.push(createBox(x, x + post, roof - 0.09, roof - 0.004, FRONT + post, BACK - post)); // Rails along the sides
  }
  for (const z of [FRONT, BACK - post]) steel.push(createBox(-wide + post, wide - post, roof - 0.11, roof - 0.004, z, z + post));
  steel.push(createBox(-wide + 0.02, wide - 0.02, roof - 0.03, roof - 0.012, FRONT + 0.02, BACK - 0.02));
  // Castings that cranes take hold of
  for (const x of [-wide - 0.004, wide - 0.158])
  {
    for (const z of [FRONT - 0.004, BACK - 0.174]) steel.push(createBox(x, x + 0.162, roof - 0.118, roof + 0.006, z, z + 0.178));
  }
  // Two doors with their lock rods at the back
  for (const side of [-1, 1])
  {
    const [x0, x1] = side < 0 ? [-wide + post, -0.006] : [0.006, wide - post];
    steel.push(createBox(x0, x1, floor, roof - 0.11, BACK - 0.06, BACK - 0.03));
    for (const at of [0.28, 0.72])
    {
      const x = x0 + (x1 - x0) * at;
      const rod = new THREE.CylinderGeometry(0.017, 0.017, roof - 0.13 - floor, 10).toNonIndexed();
      rod.translate(x, (roof - 0.13 + floor) / 2, BACK - 0.008);
      rod.deleteAttribute('uv');
      steel.push(rod, createBox(x - 0.02, x + 0.30 * -side, roof - 1.42, roof - 1.38, BACK - 0.012, BACK + 0.008));
    }
  }
  const paint = weather(new THREE.MeshStandardMaterial(
  {
    roughness: 0.7,
    metalness: 0
  }), uniforms,
  {
    key: 'shooterContainer',
    surface: `
      vec3 at = vWeather - uMuzzle;
      // The name on both sides, read from left to right
      vec2 uv = vec2((at.x > 0.0 ? -1.0 : 1.0) * (at.z - ${((FRONT + BACK) / 2).toFixed(2)}) / 3.6, (at.y + 1.42) / 0.9) + 0.5;
      vec2 on = step(vec2(0.0), uv) * step(uv, vec2(1.0));
      float name = texture2D(uName, uv).r * on.x * on.y * step(${(HALF_WIDE - 0.07).toFixed(2)}, abs(at.x));
      vec2 wall = vec2(at.x + at.z, at.y);
      float worn = texture2D(uNoise, wall * 0.23).r * 0.6 + texture2D(uNoise, wall * 1.1 + 0.3).g * 0.4;
      float runs = texture2D(uNoise, vec2(wall.x * 1.7, wall.y * 0.09)).b; // Rain
      vec3 color = mix(vec3(0.090, 0.105, 0.062), vec3(0.130, 0.140, 0.092), worn);
      color = mix(color, vec3(0.46, 0.44, 0.38), name * 0.85 * smoothstep(0.30, 0.42, worn));
      float rust = smoothstep(0.60, 0.72, worn * 0.55 + runs * 0.45);
      color = mix(color, vec3(0.140, 0.058, 0.026), rust * 0.8) * (0.8 + 0.4 * runs);
      // Dirt thrown up from the ground
      color = mix(color, vec3(0.23, 0.18, 0.12), 0.55 * smoothstep(0.6, 0.0, at.y - ${floor.toFixed(3)} + 0.25 * worn - 0.1));
      diffuseColor.rgb = color;
      rough = mix(0.86, 0.97, rust);`,
    extend: (shader) =>
    {
      shader.uniforms.uMuzzle = {
        value: new THREE.Vector3(muzzle.x, muzzle.y, muzzle.z)
      };
      shader.uniforms.uName = {
        value: getSigns().name
      };
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uMuzzle;\nuniform sampler2D uName;');
      liftShadow(shader, 0.1);
    }
  });
  // The height of the floor is written into it
  paint.customProgramCacheKey = () => `shooterContainer${floor.toFixed(3)}`;
  const board = weather(new THREE.MeshStandardMaterial(
  {
    roughness: 0.95
  }), uniforms,
  {
    key: 'shooterBoard',
    surface: `
      float grain = texture2D(uNoise, vec2(vWeather.x * 4.3, vWeather.z * 0.27)).r;
      float fine = texture2D(uNoise, vec2(vWeather.x * 15.0, vWeather.z * 0.8)).g;
      diffuseColor.rgb = mix(vec3(0.20, 0.145, 0.088), vec3(0.37, 0.29, 0.19), smoothstep(0.3, 0.7, grain * 0.6 + fine * 0.4));`,
    extend: (shader) => liftShadow(shader, 0.025)
  });
  return [
    new THREE.Mesh(mergeGeometries(steel), paint),
    new THREE.Mesh(createBox(BOARD.left, BOARD.right, roof, -LYING, BOARD.front, BOARD.back), board)
  ];
}

let model = null; // The file, asked for once

/**
 * The shooter on his container
 * @param {Object} options
 * @param {{x: number, y: number, z: number}} options.muzzle - Where the path begins, meters
 * @param {function(number, number): number} options.groundAt - Height of the land
 * @param {Object} options.uniforms - Landscape uniforms, for clouds and shadows
 * @returns {Promise<THREE.Group>} Its geometries and materials are the caller's to dispose of.
 *   `userData.shade` are the places that need a shadow, the finest first.
 */
export async function createShooter({ muzzle, groundAt, uniforms })
{
  model ??= new GLTFLoader().loadAsync(MODEL);
  let file;
  try
  {
    file = await model;
  }
  catch (error)
  {
    model = null; // Try again next time
    throw error;
  }
  const group = new THREE.Group();
  group.position.set(muzzle.x, muzzle.y, muzzle.z);
  for (const part of file.scene.children)
  {
    const material = LOOKS[part.name] ? createClothMaterial(part.name, uniforms) : createGearMaterial(part.name, part.material, uniforms);
    group.add(new THREE.Mesh(part.geometry.clone(), material));
  }
  const ground = [-HALF_WIDE, HALF_WIDE].flatMap(x => [FRONT, (FRONT + BACK) / 2, BACK].map(z => groundAt(muzzle.x + x, muzzle.z + z)));
  const floor = Math.min(...ground) - SUNK - muzzle.y;
  group.add(...createContainer(muzzle, floor, uniforms));
  for (const mesh of group.children) mesh.layers.enable(SHADOW_LAYER);
  group.userData.shade = [
  {
    center: new THREE.Vector3(0, -0.1, 1.45).add(group.position),
    half: 1.75
  },
  {
    center: new THREE.Vector3(0, floor / 2, (FRONT + BACK) / 2).add(group.position),
    half: 5
  }];
  return group;
}
