import * as THREE from 'three';
import
{
  mergeGeometries
}
from 'three/addons/utils/BufferGeometryUtils.js';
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
  DustCloudFactory
}
from './DustCloud.js';
import
{
  STUFF
}
from './Impact.js';

/**
 * What wind flags and wind socks have in common: the pole, the cloth material,
 * how high the wind lifts them, and stepping the cloth at a steady rate.
 * All units are SI unless noted.
 */

export const GRAVITY = 9.81; // m/s²
const MPH = 2.237; // mph in 1 m/s
const STEP = 1 / 90; // Cloth time step in seconds
const MAX_STEPS = 4; // Per frame. Below about 22 fps the cloth slows down instead of the page

/**
 * How far wind lifts the cloth, as an angle from straight down in radians.
 * Concave, so light winds move it most. This is what the shooter reads.
 */
export function liftAngle(speed, config)
{
  const strength = Math.min(speed * MPH / config.flatSpeed, 1) ** config.responseExp;
  return THREE.MathUtils.degToRad(config.minAngle + (config.maxAngle - config.minAngle) * strength);
}

/** Turns uneven frames into even cloth steps, and says how far the picture is between two steps */
export class ClothClock
{
  constructor()
  {
    this.left = 0;
    this.steps = 0;
    this.between = 0;
    this.frame = 0;
  }

  advance(dt)
  {
    this.frame++;
    this.left = Math.min(this.left + dt, STEP * MAX_STEPS);
    this.steps = Math.floor(this.left / STEP + 1e-6);
    this.left -= this.steps * STEP;
    this.between = Math.min(Math.max(this.left / STEP, 0), 1);
  }
}
ClothClock.STEP = STEP;

const toMarker = new THREE.Vector3();

/** Whether any of a marker can be in the camera's picture */
export function inView(camera, position, radius)
{
  if (!camera) return true;
  toMarker.copy(position).applyMatrix4(camera.matrixWorldInverse);
  const depth = -toMarker.z;
  if (depth < -radius) return false;
  const reach = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.max(depth, 0) * 1.1 + radius * 1.5;
  return Math.abs(toMarker.x) < reach && Math.abs(toMarker.y) < reach;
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

/**
 * Thin nylon: small wrinkles, and sunlight glowing through from behind.
 * @param {THREE.Texture} map
 * @param {Object} uniforms - Landscape uniforms
 * @param {number} inside - How much light reaches the back faces, 1 for a flat flag
 */
export function clothMaterial(map, uniforms, inside)
{
  return weather(new THREE.MeshStandardMaterial(
  {
    map,
    roughness: 0.72,
    metalness: 0,
    side: THREE.DoubleSide
  }), uniforms,
  {
    key: `cloth${inside}`,
    surface: '',
    extend: (shader) =>
    {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          float crease = texture2D(uNoise, vMapUv * vec2(0.4, 0.1)).g + 0.25 * texture2D(uNoise, vMapUv * vec2(0.9, 0.35)).g;
          vec3 alongX = dFdx(-vViewPosition), alongY = dFdy(-vViewPosition);
          vec3 r1 = cross(alongY, normal), r2 = cross(normal, alongX);
          float area = dot(alongX, r1);
          vec3 slope = sign(area) * (dFdx(crease) * r1 + dFdy(crease) * r2);
          normal = normalize(abs(area) * normal - 0.03 * slope);`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          #if NUM_DIR_LIGHTS > 0
            float through = max(-dot(normal, directionalLights[0].direction), 0.0);
            reflectedLight.directDiffuse += directionalLights[0].color * BRDF_Lambert(diffuseColor.rgb * diffuseColor.rgb) * through * 0.6;
          #endif
          if (!gl_FrontFacing) {
            reflectedLight.directDiffuse *= ${inside.toFixed(2)};
            reflectedLight.indirectDiffuse *= ${inside.toFixed(2)};
          }`);
    }
  });
}

/** Galvanized poles with a cap and a collar at the ground, one mesh for all */
export function createPoles(scene, bases, height, thickness, uniforms)
{
  const radius = thickness / 2;
  const shaft = new THREE.CylinderGeometry(radius * 0.8, radius, height, 12, 1, true);
  const cap = new THREE.SphereGeometry(radius * 1.35, 12, 8);
  cap.translate(0, height / 2 + radius * 0.6, 0);
  const collar = new THREE.CylinderGeometry(radius * 1.7, radius * 1.9, 0.14, 12);
  collar.translate(0, -height / 2 + 0.05, 0);
  const material = weather(new THREE.MeshStandardMaterial(
  {
    color: 0x8b8f92,
    roughness: 0.45,
    metalness: 0.6
  }), uniforms,
  {
    key: 'windPole',
    surface: `
      float stain = texture2D(uNoise, vec2(vWeather.x * 3.0 + vWeather.z * 3.0, vWeather.y * 0.5)).g;
      diffuseColor.rgb *= 0.72 + 0.45 * stain;
      rough = mix(0.35, 0.7, stain);`
  });
  const mesh = new THREE.InstancedMesh(mergeGeometries([shaft, cap, collar]), material, bases.length);
  const matrix = new THREE.Matrix4();
  bases.forEach((base, i) => mesh.setMatrixAt(i, matrix.makeTranslation(base.x, base.y + height / 2, base.z)));
  mesh.frustumCulled = false;
  scene.add(mesh);
  for (const part of [shaft, cap, collar]) part.dispose();
  return mesh;
}

/**
 * Let bullets hit the poles
 * @returns {number[]} Collider handles, to remove them again
 */
export function registerPoles(impactDetector, mesh, bases, height, thickness, name)
{
  const pole = new THREE.CylinderGeometry(thickness / 2, thickness / 2, height, 16);
  const handles = bases.map((base, i) =>
  {
    const geometry = pole.clone();
    geometry.translate(base.x, base.y + height / 2, base.z);
    return impactDetector.addMeshFromGeometry(geometry,
    {
      name: `${name}_${i}`,
      soundName: 'tube',
      stuff: STUFF.steel,
      deep: thickness,
      bar:
      {
        axis: new THREE.Vector3(0, 1, 0),
        middle: new THREE.Vector3(base.x, base.y + height / 2, base.z)
      },
      mesh,
      onImpact: (impactPosition, normal, velocity, strike) =>
      {
        const dust = Config.METAL_FRAME_DUST_CONFIG;
        DustCloudFactory.create(
        {
          position: new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z),
          color: dust.color,
          kind: dust.kind,
          size: dust.size * strike.size,
          amount: strike.size,
          normal
        });
      }
    });
  });
  pole.dispose();
  return handles;
}

const ray = new THREE.Ray(),
  corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
  nearest = new THREE.Vector3();

/**
 * Where a bullet goes through cloth, if it does
 * @param {THREE.Mesh} mesh - Holds all the cloth
 * @param {Array} markers - {center, firstVertex, columns, rows, cloth: {now, before}} each
 * @param {number} reach - Farthest any cloth is from its center, meters
 * @param {THREE.Vector3} from
 * @param {THREE.Vector3} to
 * @returns {Object|null} {point, normal, share (of the way), marker}
 */
export function findCloth(mesh, markers, reach, from, to)
{
  const positions = mesh.geometry.attributes.position;
  ray.origin.copy(from);
  ray.direction.subVectors(to, from);
  const length = ray.direction.length();
  if (length < 1e-6) return null;
  ray.direction.divideScalar(length);
  let found = null;
  for (const marker of markers)
  {
    const along = Math.min(Math.max(nearest.subVectors(marker.center, from).dot(ray.direction), 0), length);
    if (nearest.copy(from).addScaledVector(ray.direction, along).distanceTo(marker.center) > reach) continue;
    const { firstVertex, columns, rows } = marker;
    for (let i = 0; i < columns - 1; i++)
      for (let j = 0; j < rows - 1; j++)
        for (let half = 0; half < 2; half++)
        {
          const a = firstVertex + i * rows + j;
          const at = half ? [a + 1, a + rows, a + rows + 1] : [a, a + rows, a + 1];
          at.forEach((v, k) => corners[k].fromBufferAttribute(positions, v));
          const point = ray.intersectTriangle(...corners, false, nearest);
          if (!point) continue;
          const share = point.distanceTo(from) / length;
          if (share > 1 || (found && share >= found.share)) continue;
          const normal = corners[1].sub(corners[0]).cross(corners[2].sub(corners[0])).normalize();
          if (normal.dot(ray.direction) > 0) normal.negate();
          found = {
            point: point.clone(),
            normal: normal.clone(),
            share,
            marker
          };
        }
  }
  return found;
}

/** The tug a bullet gives the cloth on its way through */
export function tugCloth({ point, marker }, way)
{
  const { now, before } = marker.cloth;
  for (let i = 0; i < now.length; i += 3)
  {
    const gap = Math.hypot(marker.center.x + now[i] - point.x, marker.center.y + now[i + 1] - point.y, marker.center.z + now[i + 2] - point.z);
    const pull = 1.5 * STEP * Math.exp(-((gap / 0.12) ** 2)); // m in one step
    before[i] -= way.x * pull;
    before[i + 1] -= way.y * pull;
    before[i + 2] -= way.z * pull;
  }
}

/** Remove a marker mesh and everything it owns */
export function removeMesh(mesh)
{
  if (!mesh) return;
  mesh.removeFromParent();
  mesh.geometry.dispose();
  mesh.material.map?.dispose();
  mesh.material.dispose();
  mesh.dispose?.();
}
