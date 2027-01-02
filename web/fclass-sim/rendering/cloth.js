// cloth.js - What wind flags and wind socks have in common: reading the wind, the cloth
// material and the pole. Units are yards unless noted.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { sampleWindAtThreeJsPosition } from '../core/btk.js';
import * as Range from '../core/range-constants.js';
import { stepWindMarker } from '../core/wind-marker-response.js';
import { outdoors } from './light.js';

// How wind lifts a marker, the same for flags and socks:
//   frac = clamp(v_h / FLAT_SPEED, 0, 1) ^ EXP,  angle = MIN + (MAX-MIN) * frac
// EXP < 1 makes the curve steep at the bottom, so the lightest winds move the marker the most
// (high-power "angle / 4" lore, see the ssusa.org wind-reading guide). Angles are in degrees
// from straight down.
const RESPONSE = {
  maxAngle: 90,
  flatSpeed: 20, // mph at which the marker reads horizontal
  responseExp: 0.7,
  angleSpeed: 30, // degrees per second
  directionSpeed: 1.0 // radians per second
};

const STEP = 1 / 90; // Cloth time step in seconds
const MAX_STEPS = 4; // Per frame. Below about 22 fps the cloth slows down instead of the page
const SPEED_EASE_S = 0.5; // How long the flutter takes to follow a change in wind

/** Turns uneven frames into even cloth steps, and says how far the picture is between two steps */
export class ClothClock
{
  static STEP = STEP;

  constructor()
  {
    this.left = 0;
    this.steps = 0;
    this.between = 0;
  }

  advance(dt)
  {
    this.left = Math.min(this.left + dt, STEP * MAX_STEPS);
    this.steps = Math.floor(this.left / STEP + 1e-6);
    this.left -= this.steps * STEP;
    this.between = Math.min(Math.max(this.left / STEP, 0), 1);
  }
}

/** What one marker shows: the angle and heading a shooter reads, following the wind where it flies */
export class WindReading
{
  constructor(position, minAngle)
  {
    this.position = position;
    this.minAngle = minAngle;
    this.angle = minAngle; // degrees from straight down
    this.direction = 0; // radians, 0 = blowing right, positive = blowing away
    this.speed = 0; // mph
  }

  update(windGenerator, deltaTime)
  {
    const { x, y, z } = this.position;
    const wind = sampleWindAtThreeJsPosition(windGenerator, x, y, z);
    const next = stepWindMarker(
    {
      ...RESPONSE,
      minAngle: this.minAngle,
      windX_mph: wind.x,
      windZ_mph: wind.z,
      currentAngle: this.angle,
      currentDirection: this.direction,
      deltaTime
    });
    this.angle = next.angle;
    this.direction = next.direction;
    this.speed += (next.windHoriz_mph - this.speed) * (1 - Math.exp(-deltaTime / SPEED_EASE_S));
  }

  /** How far the wind lifts the marker, 0 = hanging, 1 = flat out */
  get strength()
  {
    return Math.min(this.angle / RESPONSE.maxAngle, 1);
  }
}

/** One mesh for the cloth of every marker. Its points are written each frame. */
export function createClothMesh(uvs, index, material)
{
  const geometry = new THREE.BufferGeometry();
  for (const name of ['position', 'normal'])
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(uvs.length / 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

/** Triangles for a grid of points stored column by column */
export function gridIndex(index, first, columns, rows)
{
  for (let i = 0; i < columns - 1; i++)
  {
    for (let j = 0; j < rows - 1; j++)
    {
      const a = first + i * rows + j,
        b = a + rows;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
}

/** Normals for a grid of points, from its neighbors. A closed grid wraps around across its rows. */
export function gridNormals(positions, normals, first, columns, rows, closed)
{
  for (let i = 0; i < columns; i++)
  {
    const before = Math.max(i - 1, 0),
      after = Math.min(i + 1, columns - 1);
    for (let j = 0; j < rows; j++)
    {
      // A closed grid repeats its first row as its last
      const below = j > 0 ? j - 1 : closed ? rows - 2 : 0;
      const above = j < rows - 1 ? j + 1 : closed ? 1 : j;
      const a = (first + before * rows + j) * 3,
        b = (first + after * rows + j) * 3,
        c = (first + i * rows + below) * 3,
        d = (first + i * rows + above) * 3;
      const ux = positions[b] - positions[a],
        uy = positions[b + 1] - positions[a + 1],
        uz = positions[b + 2] - positions[a + 2];
      const vx = positions[d] - positions[c],
        vy = positions[d + 1] - positions[c + 1],
        vz = positions[d + 2] - positions[c + 2];
      const x = uy * vz - uz * vy,
        y = uz * vx - ux * vz,
        z = ux * vy - uy * vx;
      const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
      const n = (first + i * rows + j) * 3;
      normals[n] = x * scale;
      normals[n + 1] = y * scale;
      normals[n + 2] = z * scale;
    }
  }
}

/**
 * Thin nylon: sunlight glows through it from behind.
 * @param {number} inside - How much light reaches the back faces, 1 for a flat flag
 */
export function clothMaterial(map, uniforms, inside)
{
  return outdoors(new THREE.MeshStandardMaterial(
  {
    map,
    roughness: 0.85,
    metalness: 0,
    side: THREE.DoubleSide
  }), uniforms,
  {
    key: `cloth${inside}`,
    extend: (shader) =>
    {
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        float through = max(-dot(normal, directionalLights[0].direction), 0.0);
        reflectedLight.directDiffuse += directionalLights[0].color * BRDF_Lambert(diffuseColor.rgb) * through * 0.55;
        if (!gl_FrontFacing) {
          reflectedLight.directDiffuse *= ${inside.toFixed(2)};
          reflectedLight.indirectDiffuse *= ${inside.toFixed(2)};
        }`);
    }
  });
}

/** Painted steel poles with a cap, one mesh for all */
export function createPoles(bases, uniforms)
{
  const radius = Range.POLE_THICKNESS / 2,
    height = Range.POLE_HEIGHT;
  const shaft = new THREE.CylinderGeometry(radius * 0.85, radius, height, 10, 1, true);
  const cap = new THREE.SphereGeometry(radius * 1.5, 10, 8);
  cap.translate(0, height / 2 + radius, 0);
  const collar = new THREE.CylinderGeometry(radius * 2.2, radius * 2.4, 0.5, 10);
  collar.translate(0, -height / 2 + 0.05, 0);
  const material = outdoors(new THREE.MeshStandardMaterial(
  {
    color: 0xd4d6d4,
    roughness: 0.55,
    metalness: 0.1
  }), uniforms,
  {
    key: 'pole',
    surface: 'diffuseColor.rgb *= 0.78 + 0.35 * texture2D(uNoise, vec2((vPlace.x + vPlace.z) * 3.0, vPlace.y * 0.3)).g;'
  });
  const mesh = new THREE.InstancedMesh(mergeGeometries([shaft, cap, collar]), material, bases.length);
  const matrix = new THREE.Matrix4();
  bases.forEach(([x, z], i) => mesh.setMatrixAt(i, matrix.makeTranslation(x, height / 2, z)));
  mesh.frustumCulled = false;
  for (const part of [shaft, cap, collar]) part.dispose();
  return mesh;
}

/** The parts a row of markers is drawn with, whatever flies from the poles */
export class MarkerRow
{
  constructor(scene, clothMesh, bases, uniforms)
  {
    this.scene = scene;
    this.meshes = [clothMesh, createPoles(bases, uniforms)];
    scene.add(...this.meshes);
  }

  dispose()
  {
    for (const mesh of this.meshes)
    {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
  }
}
