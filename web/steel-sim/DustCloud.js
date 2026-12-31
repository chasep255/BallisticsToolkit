/**
 * DustCloud - puffs, clods and lead splash.
 *
 * Every puff is a soft sprite that starts with the energy of the impact and is then
 * handed over to the wind, so dust drifting off a miss shows the wind at the target.
 */

import * as THREE from 'three';
import
{
  LIGHT_GLSL,
  HAZE_GLSL,
  SUN_DIRECTION
}
from './Environment.js';

const MAX_PUFFS = 320;

const VERTEX = `
  attribute vec4 aPlace; // x, y, z, size
  attribute vec4 aColor; // color, alpha
  attribute vec3 aLook; // seed, age 0..1, hardness
  varying vec2 vUv;
  varying vec4 vColor;
  varying vec3 vLook;
  varying float vDepth;
  void main() {
    vUv = position.xy;
    vColor = aColor;
    vLook = aLook;
    vec4 v = viewMatrix * vec4(aPlace.xyz, 1.0);
    v.xy += position.xy * aPlace.w;
    vDepth = -v.z;
    gl_Position = projectionMatrix * v;
  }
`;

const FRAGMENT = `
  precision highp float;
  uniform sampler2D uNoise;
  varying vec2 vUv;
  varying vec4 vColor;
  varying vec3 vLook;
  varying float vDepth;
  ${LIGHT_GLSL}
  ${HAZE_GLSL}
  void main() {
    float n = texture2D(uNoise, vUv * 0.22 + vLook.x * 7.0).r * 0.62 + texture2D(uNoise, vUv * 0.71 + vLook.x * 3.0).g * 0.38;
    float a = smoothstep(1.0, mix(0.1, 0.7, vLook.z), length(vUv) + (n - 0.5) * 1.5 * (1.0 - vLook.z * 0.6));
    a *= vColor.a * (1.0 - vLook.y) * (1.0 - vLook.y);
    if (a < 0.004) discard;
    // Lit from the sun side, like a small cloud
    float lit = 0.55 + 0.45 * clamp(dot(normalize(vec3(vUv, 0.7)), normalize(vec3(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z))) + (n - 0.5), 0.0, 1.0);
    vec3 col = vColor.rgb * (SUN * lit * 0.8 + skyLight(0.6));
    gl_FragColor = vec4(throughHaze(col, vDepth), a);
  }
`;

const between = (lo, hi) => lo + (hi - lo) * Math.random();
const bell = () => (Math.random() + Math.random() + Math.random()) * 2 - 3; // About normal, -3..3

export class DustCloudFactory
{
  static puffs = [];
  static mesh = null;
  static scene = null;

  static initialize(scene, uniforms)
  {
    if (DustCloudFactory.mesh) return; // Already initialized
    DustCloudFactory.scene = scene;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    for (const [name, size] of [['aPlace', 4], ['aColor', 4], ['aLook', 3]])
    {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * size), size);
      attribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
    }
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial(
    {
      uniforms:
      {
        uNoise: uniforms.uNoise
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2; // After decals
    mesh.raycast = () =>
    {};
    mesh.name = 'Dust';
    scene.add(mesh);
    DustCloudFactory.mesh = mesh;
  }

  /**
   * Throw up an impact
   * @param {Object} options
   * @param {THREE.Vector3} options.position - World position in meters
   * @param {Object} options.color - {r, g, b} 0-255
   * @param {string} options.kind - 'dirt', 'splash' (lead on steel), 'chips' or 'mist'
   * @param {number} options.size - Scale, 1 = a rifle bullet into dry ground
   * @param {THREE.Vector3} [options.normal] - Surface normal, up by default
   */
  static create(options)
  {
    const
    {
      position,
      color,
      kind = 'dirt',
      size = 1,
      normal = null
    } = options;
    if (!DustCloudFactory.mesh) throw new Error('DustCloudFactory.initialize() must be called before creating clouds');
    const rgb = new THREE.Color().setRGB(color.r / 255, color.g / 255, color.b / 255, THREE.SRGBColorSpace);
    const n = normal ? normal.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const emit = DustCloudFactory.emit;
    if (kind === 'dirt')
    {
      // A tall jet along the surface normal, a low skirt round it, and clods that fall back
      for (let i = 0; i < 11; i++)
      {
        const k = i / 10;
        const v = new THREE.Vector3(bell() * 0.35, 0.8 + 3.0 * k, bell() * 0.35 + 0.35).addScaledVector(n, 1.2 * (1 - k)).multiplyScalar(size);
        emit(position, v, between(0.07, 0.15) * size, between(0.30, 0.62) * size, between(1.3, 3.2), rgb, between(0.45, 0.72), 0, 0);
      }
      for (let i = 0; i < 5; i++)
      {
        const a = Math.random() * 6.283;
        emit(position, new THREE.Vector3(Math.cos(a) * 1.8, 0.5, Math.sin(a) * 1.8).multiplyScalar(size), 0.10 * size, 0.55 * size, between(0.9, 2.0), rgb, 0.42, 0, 0);
      }
      const dark = rgb.clone().multiplyScalar(0.45);
      for (let i = 0; i < 12; i++)
      {
        const v = new THREE.Vector3(bell() * 0.8, between(1.8, 6.0), bell() * 0.8 + 0.5).multiplyScalar(size);
        emit(position, v, between(0.010, 0.026) * size, 0, between(0.5, 1.1), dark, 1, 1, 1);
      }
    }
    else if (kind === 'splash')
    {
      // Lead sprays out flat along the plate, then a grey wisp hangs in the wind
      const u = new THREE.Vector3(0, 1, 0).cross(n).normalize();
      const w = new THREE.Vector3().crossVectors(n, u);
      for (let i = 0; i < 14; i++)
      {
        const a = Math.random() * 6.283;
        const v = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(w, Math.sin(a)).multiplyScalar(between(3, 11)).addScaledVector(n, between(0.2, 1.8));
        emit(position, v, between(0.018, 0.04) * size, 0.42 * size, between(0.14, 0.42), rgb, 0.85, 0, 0.25);
      }
      for (let i = 0; i < 4; i++) emit(position, n.clone().multiplyScalar(between(0.4, 1.3)), 0.05 * size, between(0.16, 0.34) * size, between(0.7, 1.5), rgb, 0.42, 0, 0);
    }
    else if (kind === 'chips')
    {
      for (let i = 0; i < 9; i++)
      {
        const v = new THREE.Vector3(bell(), bell() + 1.2, bell()).multiplyScalar(0.8).addScaledVector(n, between(0.6, 2.4));
        emit(position, v, between(0.006, 0.018) * size, 0, between(0.3, 0.8), rgb, 1, 1, 1);
      }
      for (let i = 0; i < 4; i++) emit(position, n.clone().multiplyScalar(between(0.4, 1.4)), 0.035 * size, 0.26 * size, between(0.4, 1.0), rgb, 0.4, 0, 0);
    }
    else
    {
      for (let i = 0; i < 10; i++)
      {
        const v = new THREE.Vector3(bell() * 0.5, bell() * 0.4 + 0.5, bell() * 0.5);
        emit(position, v, between(0.04, 0.09) * size, between(0.2, 0.45) * size, between(0.3, 0.9), rgb, 0.7, 0, 0);
      }
    }
  }

  /** Add one puff. Fall is the share of gravity it feels; the wind takes the rest. */
  static emit(position, velocity, size, growth, life, color, alpha, fall, hardness)
  {
    if (DustCloudFactory.puffs.length >= MAX_PUFFS) DustCloudFactory.puffs.shift();
    DustCloudFactory.puffs.push(
    {
      p: position.clone(),
      v: velocity.clone ? velocity.clone() : velocity,
      size,
      growth,
      life,
      color,
      alpha,
      fall,
      hardness,
      seed: Math.random(),
      age: 0
    });
  }

  static updateAll(dt, windGenerator)
  {
    const mesh = DustCloudFactory.mesh;
    if (!mesh) return;
    DustCloudFactory.puffs = DustCloudFactory.puffs.filter(q => (q.age += dt) < q.life);
    const place = mesh.geometry.attributes.aPlace,
      color = mesh.geometry.attributes.aColor,
      look = mesh.geometry.attributes.aLook;
    // Puffs from one impact share the wind where it happened closely enough to sample a few
    let wx = 0,
      wy = 0,
      wz = 0,
      near = null;
    DustCloudFactory.puffs.forEach((q, i) =>
    {
      if (!near || near.distanceToSquared(q.p) > 1)
      {
        const w = windGenerator.sample(q.p.x, q.p.y, q.p.z);
        wx = w.x;
        wy = w.y;
        wz = w.z;
        w.delete();
        near = q.p.clone();
      }
      if (q.fall > 0)
      {
        q.v.y -= 9.8 * q.fall * dt;
      }
      else
      {
        // Drag hands the dust over to the wind
        const k = 1 - Math.exp(-dt * 4.5);
        q.v.x += (wx - q.v.x) * k;
        q.v.y += (wy + 0.12 - q.v.y) * k;
        q.v.z += (wz - q.v.z) * k;
      }
      q.p.addScaledVector(q.v, dt);
      q.size += q.growth * dt;
      place.setXYZW(i, q.p.x, q.p.y, q.p.z, q.size);
      color.setXYZW(i, q.color.r, q.color.g, q.color.b, q.alpha);
      look.setXYZ(i, q.seed, q.age / q.life, q.hardness);
    });
    mesh.geometry.instanceCount = DustCloudFactory.puffs.length;
    mesh.visible = DustCloudFactory.puffs.length > 0;
    if (mesh.visible) place.needsUpdate = color.needsUpdate = look.needsUpdate = true;
  }

  /** Remove every puff */
  static deleteAll()
  {
    DustCloudFactory.puffs = [];
  }

  /** Dispose GPU resources so the factory can be initialized again */
  static dispose()
  {
    DustCloudFactory.deleteAll();
    if (DustCloudFactory.mesh)
    {
      DustCloudFactory.scene.remove(DustCloudFactory.mesh);
      DustCloudFactory.mesh.geometry.dispose();
      DustCloudFactory.mesh.material.dispose();
      DustCloudFactory.mesh = null;
    }
    DustCloudFactory.scene = null;
  }

  static getCount()
  {
    return DustCloudFactory.puffs.length;
  }
}
