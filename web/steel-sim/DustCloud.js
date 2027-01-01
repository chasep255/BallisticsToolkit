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

const MAX_PUFFS = 900;
const SHUTTER = 0.006; // s, how much of its path a flying fragment is smeared over

const VERTEX = `
  attribute vec4 aPlace; // x, y, z, size
  attribute vec4 aColor; // color, alpha
  attribute vec4 aLook; // seed, age 0..1, hardness, glow
  attribute vec3 aStreak; // Smear along the path, m
  varying vec2 vUv;
  varying vec4 vColor;
  varying vec4 vLook;
  varying float vDepth;
  void main() {
    vUv = position.xy;
    vColor = aColor;
    vLook = aLook;
    vec4 v = viewMatrix * vec4(aPlace.xyz, 1.0);
    vec3 streak = mat3(viewMatrix) * aStreak;
    float smear = length(streak.xy);
    vec2 along = smear > 1e-5 ? streak.xy / smear : vec2(1.0, 0.0);
    v.xyz += streak * 0.5 * position.x;
    v.xy += (along * position.x + vec2(-along.y, along.x) * position.y) * aPlace.w;
    vDepth = -v.z;
    gl_Position = projectionMatrix * v;
  }
`;

const FRAGMENT = `
  precision highp float;
  uniform sampler2D uNoise;
  varying vec2 vUv;
  varying vec4 vColor;
  varying vec4 vLook;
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
    vec3 col = vColor.rgb * (SUN * lit * 0.8 + skyLight(0.6) + vLook.w);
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
  static heightAt = null;

  /** @param {Function} heightAt - Ground height (m) at x, z */
  static initialize(scene, uniforms, heightAt)
  {
    if (DustCloudFactory.mesh) return; // Already initialized
    DustCloudFactory.scene = scene;
    DustCloudFactory.heightAt = heightAt;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    for (const [name, size] of [['aPlace', 4], ['aColor', 4], ['aLook', 4], ['aStreak', 3]])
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
   * @param {string} options.kind - 'dirt', 'splash' (lead on steel), 'chips', 'mist' or 'gore'
   * @param {number} options.size - Scale, 1 = a rifle bullet into dry ground
   * @param {number} [options.amount] - How much there is of it, 1 = as from a rifle bullet
   * @param {THREE.Vector3} [options.normal] - Surface normal, up by default. For gore and mist, the way the bullet was going
   * @param {Object} [options.paint] - Paint knocked off by a splash, {r, g, b} 0-255
   */
  static create(options)
  {
    const
    {
      position,
      color,
      kind = 'dirt',
      size = 1,
      amount = 1,
      normal = null,
      paint = null
    } = options;
    if (!DustCloudFactory.mesh) throw new Error('DustCloudFactory.initialize() must be called before creating clouds');
    const rgb = new THREE.Color().setRGB(color.r / 255, color.g / 255, color.b / 255, THREE.SRGBColorSpace);
    const n = normal ? normal.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const emit = DustCloudFactory.emit;
    const count = n => Math.round(n * THREE.MathUtils.clamp(amount, 0.5, 1.8));
    if (kind === 'dirt')
    {
      // A tall jet along the surface normal, a low skirt round it, and clods that fall back
      const jet = count(11);
      for (let i = 0; i < jet; i++)
      {
        const k = i / (jet - 1);
        const v = new THREE.Vector3(bell() * 0.35, 0.8 + 3.0 * k, bell() * 0.35 + 0.35).addScaledVector(n, 1.2 * (1 - k)).multiplyScalar(size);
        emit(position, v, between(0.07, 0.15) * size, between(0.30, 0.62) * size, between(1.3, 3.2), rgb, between(0.45, 0.72), 0, 0);
      }
      for (let i = 0; i < count(5); i++)
      {
        const a = Math.random() * 6.283;
        emit(position, new THREE.Vector3(Math.cos(a) * 1.8, 0.5, Math.sin(a) * 1.8).multiplyScalar(size), 0.10 * size, 0.55 * size, between(0.9, 2.0), rgb, 0.42, 0, 0);
      }
      const dark = rgb.clone().multiplyScalar(0.45);
      for (let i = 0; i < count(12); i++)
      {
        const v = new THREE.Vector3(bell() * 0.8, between(1.8, 6.0), bell() * 0.8 + 0.5).multiplyScalar(size);
        emit(position, v, between(0.010, 0.026) * size, 0, between(0.5, 1.1), dark, 1, 1, 1);
      }
    }
    else if (kind === 'splash')
    {
      DustCloudFactory.splash(position, n, rgb, size, paint, count);
    }
    else if (kind === 'chips')
    {
      for (let i = 0; i < count(9); i++)
      {
        const v = new THREE.Vector3(bell(), bell() + 1.2, bell()).multiplyScalar(0.8).addScaledVector(n, between(0.6, 2.4));
        emit(position, v, between(0.006, 0.018) * size, 0, between(0.3, 0.8), rgb, 1, 1, 1);
      }
      for (let i = 0; i < count(4); i++) emit(position, n.clone().multiplyScalar(between(0.4, 1.4)), 0.035 * size, 0.26 * size, between(0.4, 1.0), rgb, 0.4, 0, 0);
    }
    else if (kind === 'gore')
    {
      // Most leaves with the bullet, some comes back, and it all rains down
      const dark = rgb.clone().multiplyScalar(0.35);
      for (let i = 0; i < count(14); i++)
      {
        const v = new THREE.Vector3(bell() * 0.7, bell() * 0.6 + 0.9, bell() * 0.7).addScaledVector(n, between(-1.2, 3.5)).multiplyScalar(size);
        emit(position, v, between(0.05, 0.11) * size, between(0.25, 0.55) * size, between(0.35, 1.0), rgb, 0.75, 0.25, 0.25,
        {
          glow: 0.15
        });
      }
      for (let i = 0; i < count(46); i++)
      {
        const v = new THREE.Vector3(bell() * 1.3, bell() * 1.1 + 2.2, bell() * 1.3).addScaledVector(n, between(-2, 7)).multiplyScalar(0.6 + 0.4 * size);
        emit(position, v, between(0.010, 0.034) * size, 0, between(0.5, 1.2), i % 3 ? rgb : dark, 1, 1, 1,
        {
          drag: 0.8,
          smear: 1.5,
          glow: i % 3 ? 0.25 : 0
        });
      }
    }
    else
    {
      for (let i = 0; i < count(10); i++)
      {
        const v = new THREE.Vector3(bell() * 0.5, bell() * 0.4 + 0.5, bell() * 0.5).multiplyScalar(size);
        if (normal) v.addScaledVector(n, between(-0.3, 2.2) * size); // Most goes out with the bullet
        emit(position, v, between(0.04, 0.09) * size, between(0.2, 0.45) * size, between(0.3, 0.9), rgb, 0.7, 0, 0);
      }
    }
  }

  /**
   * A bullet breaking up on steel. The lead leaves as a thin, very fast sheet along the plate that
   * the air stops within a meter. What flies down knocks dust off the ground under the target.
   */
  static splash(position, n, lead, size, paint, count)
  {
    const emit = DustCloudFactory.emit;
    const u = new THREE.Vector3(0, 1, 0).cross(n);
    if (u.lengthSq() < 1e-4) u.set(1, 0, 0);
    u.normalize();
    const w = new THREE.Vector3().crossVectors(n, u);
    const from = position.clone().addScaledVector(n, 0.012);
    const fan = (speed, off) =>
    {
      const a = Math.random() * 6.283;
      return u.clone().multiplyScalar(Math.cos(a) * speed).addScaledVector(w, Math.sin(a) * speed).addScaledVector(n, off);
    };
    const dark = lead.clone().multiplyScalar(0.38);

    // The bullet's last energy: a flash gone within a few frames
    emit(from, new THREE.Vector3(), 0.035 * size, 0.6, 0.040, new THREE.Color(1.0, 0.74, 0.44), 0.7, 0, 0,
    {
      glow: 1.5
    });
    // Fragments too fast to see as anything but lines
    for (let i = 0; i < count(26); i++)
    {
      const speed = between(14, 52) * size;
      emit(from, fan(speed, speed * between(0.02, 0.16)), between(0.0018, 0.0042), 0, between(0.07, 0.20), i % 6 ? dark : lead, 0.8, 0, 0.8,
      {
        drag: between(16, 30),
        smear: 1,
        glow: i % 6 ? 0 : 0.3
      });
    }
    // Lead dust carried along by the sheet
    for (let i = 0; i < count(24); i++)
    {
      const speed = between(4, 20) * size;
      emit(from, fan(speed, speed * 0.1), between(0.014, 0.035) * size, between(0.25, 0.6) * size, between(0.16, 0.48), lead, between(0.40, 0.68), 0, 0,
      {
        drag: between(20, 30),
        smear: 1
      });
    }
    // A thin wisp is all that is left to drift off
    for (let i = 0; i < 4; i++)
    {
      emit(from, fan(between(0.2, 1.2), between(0.3, 1.0)), 0.04 * size, between(0.14, 0.30) * size, between(0.7, 1.7), lead, between(0.16, 0.28), 0, 0);
    }
    if (paint)
    {
      const flake = new THREE.Color().setRGB(paint.r / 255, paint.g / 255, paint.b / 255, THREE.SRGBColorSpace);
      for (let i = 0; i < count(9); i++)
      {
        emit(from, fan(between(0.8, 4.5), between(0.5, 2.5)), between(0.002, 0.005), 0, between(0.3, 0.8), flake, 1, 1, 1);
      }
    }
    DustCloudFactory.shrapnel(position, n, u, dark, size);
  }

  /** Fragments that fly down dig into the dirt under the plate, each with its own spurt */
  static shrapnel(position, n, u, lead, size)
  {
    const emit = DustCloudFactory.emit;
    const reach = 3.2; // m, from higher up they are too few and too slow to see
    const drop = position.y - DustCloudFactory.heightAt(position.x, position.z);
    if (drop < 0.05 || drop > reach) return;
    const strength = (1 - drop / reach) * size;
    const soil = new THREE.Color().setRGB(0.66, 0.57, 0.44, THREE.SRGBColorSpace);
    const clod = soil.clone().multiplyScalar(0.42);
    const count = Math.round(5 + 11 * strength);
    for (let i = 0; i < count; i++)
    {
      // Along the plate it spreads wide, toward the shooter only a little
      const side = bell() * 0.58 * drop;
      const out = between(0.03, 0.22) * drop;
      const at = new THREE.Vector3(position.x + u.x * side + n.x * out, 0, position.z + u.z * side + n.z * out);
      at.y = DustCloudFactory.heightAt(at.x, at.z);
      const path = at.clone().sub(position);
      const speed = between(22, 38);
      const wait = path.length() / speed; // s, until it lands
      // Drawn a little past the ground, which hides the rest
      emit(position, path.normalize().multiplyScalar(speed), between(0.002, 0.004), 0, wait * 2, lead, 0.95, 0, 0.8,
      {
        drag: 0,
        smear: 1.6
      });
      const hard = between(0.75, 1.9) * (0.55 + 0.45 * strength);
      // A narrow spurt, the low puff it leaves, and a few crumbs
      const up = new THREE.Vector3(u.x * side * 0.8 + bell() * 0.12, between(1.6, 3.2), u.z * side * 0.8 + 0.25).multiplyScalar(hard);
      for (let k = 0; k < 2; k++)
      {
        emit(at, up.clone().multiplyScalar(1 - 0.45 * k), 0.014 * hard, between(0.16, 0.26) * hard, between(0.28, 0.55), soil, 0.75, 0, 0.1,
        {
          wait,
          smear: 2.5
        });
      }
      emit(at, new THREE.Vector3(bell() * 0.2, 0.35, bell() * 0.2), 0.03 * hard, between(0.12, 0.24) * hard, between(0.6, 1.4), soil, 0.34, 0, 0,
      {
        wait
      });
      for (let k = 0; k < 2; k++)
      {
        emit(at, new THREE.Vector3(bell() * 0.4, between(1.0, 2.6), bell() * 0.4).multiplyScalar(hard), between(0.003, 0.007), 0, between(0.25, 0.5), clod, 1, 1, 1,
        {
          wait
        });
      }
    }
  }

  /**
   * Add one puff. Fall is the share of gravity it feels; the wind takes the rest.
   * Extra: drag (1/s), smear (1 = drawn as a line along its path), glow (light of its own), wait (s).
   */
  static emit(position, velocity, size, growth, life, color, alpha, fall, hardness, extra = {})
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
      drag: extra.drag ?? 4.5,
      smear: extra.smear ?? 0,
      glow: extra.glow ?? 0,
      seed: Math.random(),
      age: -(extra.wait ?? 0)
    });
  }

  static updateAll(dt, windGenerator)
  {
    const mesh = DustCloudFactory.mesh;
    if (!mesh) return;
    DustCloudFactory.puffs = DustCloudFactory.puffs.filter(q => (q.age += dt) < q.life);
    const place = mesh.geometry.attributes.aPlace,
      color = mesh.geometry.attributes.aColor,
      look = mesh.geometry.attributes.aLook,
      streak = mesh.geometry.attributes.aStreak;
    // Puffs from one impact share the wind where it happened closely enough to sample a few
    let wx = 0,
      wy = 0,
      wz = 0,
      near = null;
    DustCloudFactory.puffs.forEach((q, i) =>
    {
      if (q.age < 0)
      {
        place.setXYZW(i, q.p.x, q.p.y, q.p.z, 0); // Not there yet
        streak.setXYZ(i, 0, 0, 0);
        return;
      }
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
        const k = 1 - Math.exp(-dt * q.drag);
        q.v.x += (wx - q.v.x) * k;
        q.v.y += (wy + 0.12 - q.v.y) * k;
        q.v.z += (wz - q.v.z) * k;
      }
      q.p.addScaledVector(q.v, dt);
      q.size += q.growth * dt;
      place.setXYZW(i, q.p.x, q.p.y, q.p.z, q.size);
      color.setXYZW(i, q.color.r, q.color.g, q.color.b, q.alpha);
      look.setXYZW(i, q.seed, q.age / q.life, q.hardness, q.glow);
      const smear = q.smear * SHUTTER;
      streak.setXYZ(i, q.v.x * smear, q.v.y * smear, q.v.z * smear);
    });
    mesh.geometry.instanceCount = DustCloudFactory.puffs.length;
    mesh.visible = DustCloudFactory.puffs.length > 0;
    if (mesh.visible) place.needsUpdate = color.needsUpdate = look.needsUpdate = streak.needsUpdate = true;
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
    DustCloudFactory.heightAt = null;
  }

  static getCount()
  {
    return DustCloudFactory.puffs.length;
  }
}
