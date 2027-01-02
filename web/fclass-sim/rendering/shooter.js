// shooter.js - The shooter behind the rifle, for the shot analysis.
//
// He lies on a low firing pad of grass, which puts the muzzle where the path of the bullet begins.
// The model is frozen in place, with its muzzle at the origin. Its clothes are patterns worked
// out from `_rest`, the place of a point on the body standing upright, in meters halved.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MODEL = '../models/fclass_shooter.glb';
const LYING = 0.328; // yards from the pad up to the bore
// Top of the pad, and how far its slopes run out. Yards from the muzzle.
const TOP = { left: -1.15, right: 0.95, front: -0.35, back: 3.3 };
const SLOPE = 1.9;
const SINK = 0.04; // The edge goes this far into the ground
const STEP = 0.15;

const CLOTH_GLSL = `
  varying vec3 vRest;
  varying float vArm;
  varying vec4 vTint;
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
  float line(float v, float w) { return smoothstep(w * 1.5, w * 0.5, abs(v)); }
`;

// What each part is made of. Each sets diffuseColor.rgb.
const LOOKS = {
  // Overalls over a checked flannel shirt
  clothes: `
    float side = abs(vRest.x), y = vRest.y, front = step(0.0, vRest.z), sleeve = step(0.5, vArm);
    float yoke = step(1.385 + 0.02 * front, y) * (1.0 - sleeve);
    float around = mix(mix(atan(vRest.x, vRest.z) * 0.36, vRest.x, yoke), atan(vRest.z, y - 1.27 + 0.45 * (side - 0.585)) * 0.115, sleeve);
    float along = mix(mix(y, vRest.z, yoke), side, sleeve);
    vec2 check = smoothstep(0.47, 0.53, abs(fract(vec2(around, along) / 0.088) - 0.5) * 2.0);
    vec3 shirt = mix(vec3(0.045, 0.150, 0.060), vec3(0.010, 0.012, 0.011), (check.x + check.y) * 0.5);
    vec3 denim = mix(vec3(0.034, 0.056, 0.105), vec3(0.078, 0.118, 0.190), smoothstep(0.25, 0.8, noise3(vRest * 5.0) * 0.5 + noise3(vRest * 13.0) * 0.5));
    float strap = side - 0.165 - 0.10 * (y - 1.37) * front + 0.30 * clamp(1.46 - y, 0.0, 1.0) * (1.0 - front);
    float bib = smoothstep(-0.0035, 0.0035, 1.045 + 0.03 * front - y);
    bib = max(bib, smoothstep(-0.0035, 0.0035, 0.195 - side) * smoothstep(-0.0035, 0.0035, 1.375 - y) * front);
    bib = max(bib, smoothstep(0.0035, -0.0035, abs(strap) - 0.024) * step(1.03, y)) * (1.0 - sleeve);
    float seam = max(line(side - 0.187, 0.0015) * step(1.05, y) * front, max(line(y - 1.062, 0.0015) * front, line(abs(strap) - 0.019, 0.0013) * step(1.37, y)));
    denim = mix(denim, vec3(0.55, 0.30, 0.08), seam * 0.8);
    diffuseColor.rgb = mix(shirt, denim, bib) * (0.9 + 0.2 * noise3(vRest * 300.0));
  `,
  skin: 'diffuseColor.rgb = vTint.rgb * vTint.rgb;',
  whiskers: 'diffuseColor.rgb = vec3(0.386, 0.376, 0.356) * (0.55 + 0.75 * noise3(vRest * vec3(520.0, 60.0, 520.0)));',
  cap: `
    vec2 mark = abs(vec2(vRest.x, vRest.y - 1.780));
    float x = smoothstep(0.0075, 0.0060, abs(mark.x - mark.y * 0.8)) * step(mark.y, 0.024) * step(0.03, vRest.z);
    diffuseColor.rgb = mix(vec3(0.352, 0.254, 0.107), vec3(0.02), x);
  `,
  boots: 'diffuseColor.rgb = mix(vec3(0.105, 0.050, 0.022) * (0.6 + 0.8 * noise3(vRest * 26.0)), vec3(0.02), step(vRest.y, 0.020));'
};

function createClothMaterial(name)
{
  const material = new THREE.MeshStandardMaterial({ roughness: LOOKS[name] === LOOKS.skin ? 0.6 : 0.9 });
  material.onBeforeCompile = (shader) =>
  {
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
      .replace('#include <common>', `#include <common>\n${CLOTH_GLSL}`)
      .replace('#include <color_fragment>', `${LOOKS[name]}\ndiffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.1, 0.9, vTint.a));`)
      .replace('#include <aomap_fragment>', `
        reflectedLight.indirectDiffuse *= vTint.a;
        reflectedLight.indirectSpecular *= vTint.a;`);
  };
  material.customProgramCacheKey = () => `shooter-${name}`;
  return material;
}

const smooth = THREE.MathUtils.smoothstep;

LOOKS.hands = LOOKS.skin;

/** A grassy pad, flat on top, with the shade he casts on it. Its points are places in the world. */
function createPad(muzzle, groundAt, material)
{
  const across = Math.round((TOP.right - TOP.left + SLOPE * 2) / STEP),
    down = Math.round((TOP.back - TOP.front + SLOPE * 2) / STEP);
  const geometry = new THREE.PlaneGeometry(1, 1, across, down);
  const { position, uv } = geometry.attributes;
  const berm = new Float32Array(position.count * 2);
  const top = muzzle.y - LYING;
  for (let i = 0; i < position.count; i++)
  {
    const x = TOP.left - SLOPE + uv.getX(i) * (TOP.right - TOP.left + SLOPE * 2),
      z = TOP.front - SLOPE + (1 - uv.getY(i)) * (TOP.back - TOP.front + SLOPE * 2);
    const out = Math.hypot(Math.max(TOP.left - x, x - TOP.right, 0), Math.max(TOP.front - z, z - TOP.back, 0));
    const ground = groundAt(muzzle.x + x, muzzle.z + z) - SINK;
    position.setXYZ(i, muzzle.x + x, ground + (top - ground) * (1 - smooth(out, 0, SLOPE)), muzzle.z + z);
    // Worn where people lie. The sun is behind his left shoulder, so the shade falls to the front right.
    const shade = Math.hypot((x - 0.18) / 0.85, (z - 1.5) / 1.25);
    berm[i * 2] = 0.42 * (1 - smooth(Math.hypot(x, (z - 1.4) / 1.6), 0.5, 1.2));
    berm[i * 2 + 1] = 0.25 + 0.75 * smooth(shade, 0.55, 1.15);
  }
  geometry.setAttribute('berm', new THREE.BufferAttribute(berm, 2));
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, material);
}

let model = null; // The file, asked for once

/**
 * The shooter on his pad
 * @param {Object} options
 * @param {{x: number, y: number, z: number}} options.muzzle - Where the path begins, yards
 * @param {function(number, number): number} options.groundAt - Height of the land
 * @param {THREE.Material} options.ground - Grass for the pad
 * @returns {Promise<THREE.Group>} Its geometries and materials are the caller's to dispose of
 */
export async function createShooter({ muzzle, groundAt, ground })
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
  for (const part of file.scene.children)
  {
    const mesh = new THREE.Mesh(part.geometry.clone(), LOOKS[part.name] ? createClothMaterial(part.name) : part.material.clone());
    mesh.position.copy(muzzle);
    group.add(mesh);
  }
  group.add(createPad(muzzle, groundAt, ground));
  return group;
}
