// environment.js - The range itself for the F-Class simulator: land, sky, woods and wind map

import * as THREE from 'three';
import ResourceManager from '../resources/manager.js';
import { CLOUD_GLSL, GRASS_GLSL, HAZE_GLSL, LIGHT_GLSL, SUN_DIRECTION, SkyLight, outdoors } from './light.js';
import { Terrain, noise2, smoothstep } from './terrain.js';
import { Vegetation, placeTrees } from './vegetation.js';

// The wind map the grass and trees bend with, refreshed a few cells at a time
const WIND_COLS = 8;
const WIND_ROWS = 48;
const WIND_WIDTH = 200; // yards, has to match windAt() in light.js
const WIND_REFRESH_S = 0.3; // Once round the whole map
const WIND_GLIDE_S = 0.4; // How long it takes to settle on a new reading
const YARDS_PER_METER = 1.09361;
const CLOUD_HEIGHT = 90; // yards, where the wind that carries the clouds is read

export class EnvironmentRenderer
{
  /**
   * @param {Object} config
   * @param {THREE.Scene} config.scene
   * @param {THREE.WebGLRenderer} config.renderer
   * @param {number} config.rangeDistance - Yards to the targets
   * @param {number} config.rangeWidth - Yards between the two rows of flags
   * @param {number} config.eyeHeight - The shooter's eye above the pit floor, yards
   * @param {Object} config.quality - A preset from graphics-presets.js
   */
  constructor(config)
  {
    this.scene = config.scene;
    this.renderer = config.renderer;
    this.rangeDistance = config.rangeDistance;
    this.rangeWidth = config.rangeWidth;
    this.quality = config.quality;

    this.terrain = new Terrain(config.rangeDistance, config.eyeHeight);
    this.trees = placeTrees(this.terrain);
    this.meshes = [];

    const cells = WIND_COLS * WIND_ROWS;
    this.windData = new Uint16Array(cells * 4); // Half floats, m/s
    this.windNow = new Float32Array(cells * 2); // What is on screen
    this.windGoal = new Float32Array(cells * 2); // Latest readings
    this.windNext = 0;
    this.windReady = false;
    this.windTexture = new THREE.DataTexture(this.windData, WIND_COLS, WIND_ROWS, THREE.RGBAFormat, THREE.HalfFloatType);
    this.windTexture.minFilter = THREE.LinearFilter;
    this.windTexture.magFilter = THREE.LinearFilter;
    this.cloudWind = new THREE.Vector2(); // yards per second

    // Shared by reference with every material that asks for them
    this.uniforms = {
      uTime: { value: 0 },
      uNoise: { value: ResourceManager.textures.getTexture('range_noise') },
      uAloft: { value: 0 }, // 1 when the ground is looked down on
      uDrift: { value: new THREE.Vector2() }, // How far the wind has carried the clouds, yards
      uWind: { value: this.windTexture },
      uWindLength: { value: config.rangeDistance + 200 },
      uHeight: { value: this.terrain.createHeightTexture() },
      uGround: { value: this.terrain.createGroundTexture(SUN_DIRECTION, this.trees) }
    };
  }

  createEnvironment()
  {
    this.light = new SkyLight(this.scene, this.renderer, this.uniforms, this.quality.fineSky);
    this.add(this.terrain.createMesh(this.createGroundMaterial(), this.quality.groundStep));
    this.add(this.terrain.createBerms(this.createGroundMaterial('BERM')));
    this.createHills();
    this.createLanePosts();
    this.vegetation = new Vegetation(this.scene, this.terrain, this.uniforms, this.trees, this.quality);
  }

  add(mesh)
  {
    this.scene.add(mesh);
    this.meshes.push(mesh);
  }

  /** Height of the ground at a point, in yards */
  getTerrainHeight(x, z)
  {
    return this.terrain.heightAt(x, z);
  }

  /**
   * Mown lanes, rough edges and bare dirt
   * @param {string} [part] - 'BERM' brings its own normals, wear and light, 'FIELDS' beyond the woods its own normals
   */
  createGroundMaterial(part)
  {
    const map = (id) => ({ value: ResourceManager.textures.getTexture(id) });
    return new THREE.ShaderMaterial(
    {
      defines: part ? { [part]: '', OWN_NORMALS: '' } : {},
      uniforms:
      {
        ...this.uniforms,
        uGrassColor: map('range_grass_color'),
        uGrassNormal: map('range_grass_normal'),
        uDirtColor: map('range_dirt_color'),
        uDirtNormal: map('range_dirt_normal')
      },
      vertexShader: `
        varying vec3 vWorld;
        varying vec2 vUvG;
        varying float vDepth;
        #ifdef BERM
          attribute vec2 berm;
          varying vec2 vBerm;
        #endif
        #ifdef OWN_NORMALS
          varying vec3 vNormalW;
        #endif
        void main() {
          vWorld = position;
          #ifdef BERM
            vBerm = berm;
          #endif
          #ifdef OWN_NORMALS
            vNormalW = normal;
          #endif
          vUvG = uv;
          vec4 v = viewMatrix * vec4(position, 1.0);
          vDepth = -v.z;
          gl_Position = projectionMatrix * v;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec3 vWorld;
        varying vec2 vUvG;
        varying float vDepth;
        #ifdef BERM
          varying vec2 vBerm;
        #endif
        #ifdef OWN_NORMALS
          varying vec3 vNormalW;
        #endif
        uniform sampler2D uGround, uNoise;
        uniform sampler2D uGrassColor, uGrassNormal, uDirtColor, uDirtNormal;
        uniform vec2 uDrift;
        uniform float uAloft, uWindLength;
        ${LIGHT_GLSL}
        ${HAZE_GLSL}
        ${CLOUD_GLSL}
        ${GRASS_GLSL}
        float smoothFar = 0.0; // From high up, repeats too small to matter would line up into a grid
        // Two rotated scales break up the repeat
        vec3 two(sampler2D s, vec2 uv, float k) {
          vec3 c = mix(texture2D(s, uv).rgb, texture2D(s, mat2(0.8, 0.6, -0.6, 0.8) * uv * 0.23).rgb, k);
          return mix(c, textureLod(s, uv, 12.0).rgb, smoothFar);
        }
        void main() {
          vec2 xz = vWorld.xz;
          vec2 flat2 = xz;
          #ifdef BERM
            flat2 = vec2(xz.x, xz.y * 0.8 + vWorld.y); // Keeps the texture from smearing down the slope
          #endif
          float foot = length(fwidth(flat2));
          smoothFar = uAloft * smoothstep(0.08, 0.5, foot);
          vec3 macro = texture2D(uNoise, xz / 210.0).rgb;
          vec3 mid = mix(texture2D(uNoise, flat2.yx / 37.0 + 0.3).rgb, texture2D(uNoise, mat2(0.74, 0.67, -0.67, 0.74) * flat2 / 127.0).rgb, 0.35 + 0.65 * smoothstep(60.0, 400.0, vDepth));
          float farMix = clamp(0.25 + foot * 6.0, 0.25, 0.7);
          float detail = smoothstep(0.35, 0.02, foot);
          #ifdef BERM
            vec3 n = normalize(vNormalW);
            float light = vBerm.y, wear = vBerm.x, mown = 0.25;
          #elif defined(FIELDS)
            vec3 n = normalize(vNormalW);
            float light = 1.0, wear = 0.0; // The lawn goes on a little way behind the firing line
            float mown = mownAt(xz, textureLod(uNoise, xz / 37.0, 2.0).r) * step(0.0, xz.y) * (1.0 - smoothstep(33.0, 36.0, xz.y));
          #else
            vec4 g = texture2D(uGround, vUvG);
            vec3 n = vec3(g.x * 2.0 - 1.0, 0.0, g.y * 2.0 - 1.0);
            n.y = sqrt(max(0.05, 1.0 - dot(n.xz, n.xz)));
            float light = g.b, wear = g.a, mown = mownAt(xz, textureLod(uNoise, xz / 37.0, 2.0).r);
            mown *= 1.0 - smoothstep(uWindLength - 140.0, uWindLength - 120.0, -xz.y); // Nobody mows behind the backstop
          #endif
          vec3 tint = grassTint(macro, xz, mown);
          #ifdef BERM
            tint = mix(vec3(0.172, 0.215, 0.080), vec3(0.125, 0.178, 0.062), mid.b);
          #endif
          vec3 grass = two(uGrassColor, flat2 / 1.7, farMix) * tint * (0.74 + 0.52 * mid.r);
          vec3 dirt = two(uDirtColor, flat2 / 1.25, farMix) * vec3(0.55, 0.465, 0.36) * (0.74 + 0.52 * mid.r);
          float bare = smoothstep(0.34, 0.60, wear + (mid.g - 0.5) * 0.35 + (texture2D(uNoise, flat2 / 4.3).r - 0.5) * 0.45);
          vec3 col = mix(grass, dirt, bare);
          // Far off, tufts merge into soft mottling
          float clump = texture2D(uNoise, mat2(0.91, 0.41, -0.41, 0.91) * flat2 / 23.0).r * 0.5 + texture2D(uNoise, mat2(0.56, -0.83, 0.83, 0.56) * flat2 / 11.0).g * 0.5;
          clump = mix(clump, texture2D(uNoise, xz / 310.0).b * 0.5 + texture2D(uNoise, mat2(0.56, -0.83, 0.83, 0.56) * xz / 97.0).r * 0.5, smoothFar);
          col *= mix(1.0, 0.70 + 0.55 * smoothstep(0.36, 0.64, clump), (1.0 - bare * 0.7) * mix(0.85, 0.35, mown));
          vec3 bump = mix(texture2D(uGrassNormal, flat2 / 1.7).rgb - 0.5, texture2D(uDirtNormal, flat2 / 1.25).rgb - 0.5, bare) * 1.2;
          n = normalize(n + vec3(bump.x, 0.0, -bump.y) * 0.8 * detail);
          vec3 lit = SUN * max(dot(n, SUN_DIR), 0.0) * light * cloudSun(xz) + skyLight(n.y) * (0.45 + 0.55 * light);
          gl_FragColor = vec4(throughHaze(col * lit, vDepth), 1.0);
        }
      `
    });
  }

  /** Wooded ridges beyond the end of the property */
  createHills()
  {
    const cols = 180,
      wings = 24, // More columns to each side, sloping down. Only a free camera sees them
      wide = cols + 2 * wings,
      rows = 48;
    const near = 2380,
      far = 10500;
    const positions = new Float32Array(wide * rows * 3);
    const index = [];
    for (let r = 0; r < rows; r++)
    {
      const d = near * (far / near) ** (r / (rows - 1));
      for (let c = 0; c < wide; c++)
      {
        const across = (c - wings) / (cols - 1) * 2 - 1,
          past = Math.max(0, Math.abs(across) - 1) * (cols - 1) / 2 / wings; // 0 to 1 along the wing
        const x = Math.sign(across) * (Math.min(Math.abs(across), 1) * 0.42 + past * 1.1) * d;
        const hills = smoothstep(2600, 4400, d) * (1 - Math.abs(noise2(x / 1100 + 3, d / 1300))) ** 2 * 120;
        const spurs = Math.abs(noise2(x / 800, d / 950 + 5)) * 0.35 + Math.abs(noise2(x / 300, d / 340)) * 0.12;
        const ridge = smoothstep(4300, 8600, d) * Math.max(0, 1.1 - Math.abs(noise2(x / 2600 + 7.2, d / 2900)) * 0.9 - spurs) ** 1.4 * (390 + 90 * noise2(x / 3300, 4));
        const i = r * wide + c;
        const start = past > 0 ? this.terrain.shapedHeight(x, -near) : this.terrain.heightAt(x, -near);
        const level = smoothstep(near, 3300, d);
        positions.set([x, start * (1 - level) + 30 * level + (hills + ridge) * (1 - smoothstep(0, 1, past)) - (r === 0 ? 3 : 0) - 20 * smoothstep(0.7, 1, past), -d], i * 3);
        if (r < rows - 1 && c < wide - 1) index.push(i, i + 1, i + wide, i + 1, i + wide + 1, i + wide);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial(
    {
      uniforms: this.uniforms,
      vertexShader: `
        varying vec3 vWorld, vN;
        varying float vDepth;
        void main() {
          vWorld = position;
          vN = normal;
          vec4 v = viewMatrix * vec4(position, 1.0);
          vDepth = -v.z;
          gl_Position = projectionMatrix * v;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec3 vWorld, vN;
        varying float vDepth;
        uniform sampler2D uNoise;
        uniform vec2 uDrift;
        ${LIGHT_GLSL}
        ${HAZE_GLSL}
        ${CLOUD_GLSL}
        void main() {
          vec3 a = texture2D(uNoise, vWorld.xz / 1500.0).rgb, b = texture2D(uNoise, vWorld.xz / 330.0 + 0.2).rgb;
          vec3 fine = texture2D(uNoise, (vWorld.xz + vWorld.y * 0.7) / 85.0).rgb;
          vec3 n = normalize(vN + vec3(b.r - 0.5, 0.0, b.g - 0.5) * 1.1 + vec3(fine.r - 0.5, 0.0, fine.g - 0.5) * 0.7);
          vec3 col = mix(vec3(0.20, 0.215, 0.075), vec3(0.17, 0.19, 0.08), b.b);
          float forest = smoothstep(0.30, 0.46, a.r * 0.6 + b.r * 0.4);
          col = mix(col, vec3(0.045, 0.072, 0.032) * (0.7 + fine.b * 0.8), forest * 0.92);
          vec3 light = SUN * max(dot(n, SUN_DIR), 0.0) * cloudSun(vWorld.xz) + skyLight(n.y);
          gl_FragColor = vec4(throughHaze(col * light, vDepth), 1.0);
        }
      `
    }));
    mesh.frustumCulled = false;
    this.add(mesh);
  }

  /** Short white posts marking the lanes at each firing point: something for the mirage to bend */
  createLanePosts()
  {
    const spots = [];
    for (const d of this.terrain.yardLines)
      for (let x = -this.rangeWidth / 2 + 2.5; x < this.rangeWidth / 2; x += 5) spots.push([x, -d]);
    if (spots.length === 0) return;
    const height = 0.5;
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.09, height, 0.09), outdoors(new THREE.MeshStandardMaterial(
    {
      color: 0xe9e7df,
      roughness: 0.8
    }), this.uniforms, { key: 'plain' }), spots.length);
    const matrix = new THREE.Matrix4();
    spots.forEach(([x, z], i) => posts.setMatrixAt(i, matrix.makeTranslation(x, this.getTerrainHeight(x, z) + height / 2 - 0.03, z)));
    posts.frustumCulled = false;
    this.add(posts);
  }

  /** Per-frame work: clouds carried by the wind, and the wind in the grass and trees */
  update(deltaTime, windGenerator, currentTime)
  {
    this.uniforms.uTime.value = currentTime;
    if (!windGenerator) return;
    const sample = (x, y, z) =>
    {
      const wind = windGenerator.sample(x / YARDS_PER_METER, y / YARDS_PER_METER, z / YARDS_PER_METER);
      const reading = [wind.x, wind.z];
      wind.delete();
      return reading;
    };

    const [x, z] = sample(0, CLOUD_HEIGHT, -this.rangeDistance / 2);
    const ease = this.windReady ? 1 - Math.exp(-deltaTime / 4) : 1;
    this.cloudWind.x += (x * YARDS_PER_METER - this.cloudWind.x) * ease;
    this.cloudWind.y += (z * YARDS_PER_METER - this.cloudWind.y) * ease;
    this.uniforms.uDrift.value.addScaledVector(this.cloudWind, deltaTime);

    const cells = WIND_COLS * WIND_ROWS;
    const count = this.windReady ? Math.min(cells, Math.ceil(cells * deltaTime / WIND_REFRESH_S)) : cells;
    for (let k = 0; k < count; k++)
    {
      const i = this.windNext;
      const reading = sample(((i % WIND_COLS + 0.5) / WIND_COLS - 0.5) * WIND_WIDTH, 3, -(Math.floor(i / WIND_COLS) + 0.5) / WIND_ROWS * this.uniforms.uWindLength.value);
      this.windGoal.set(reading, i * 2);
      this.windNext = (i + 1) % cells;
    }
    const blend = this.windReady ? 1 - Math.exp(-deltaTime / WIND_GLIDE_S) : 1;
    for (let i = 0; i < cells * 2; i++)
    {
      this.windNow[i] += (this.windGoal[i] - this.windNow[i]) * blend;
      this.windData[(i >> 1) * 4 + (i & 1)] = THREE.DataUtils.toHalfFloat(this.windNow[i]);
    }
    this.windReady = true;
    this.windTexture.needsUpdate = true;
  }

  /** The land only a free camera gets to see */
  showSurroundings(shown)
  {
    if (shown && !this.surroundings)
    {
      this.surroundings = this.terrain.createSurroundings(this.createGroundMaterial('FIELDS'));
      this.add(this.surroundings);
    }
    if (this.surroundings) this.surroundings.visible = shown;
    this.uniforms.uAloft.value = shown ? 1 : 0;
  }

  /** The same as prepareView() for a camera that can be anywhere and look any way */
  prepareRound(camera)
  {
    this.vegetation.prepareRound(camera);
  }

  /** Call before drawing the scene with a camera, so the plants it can see are there */
  prepareView(name, camera)
  {
    this.vegetation.prepareView(name, camera);
  }

  dispose()
  {
    for (const mesh of this.meshes)
    {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.meshes = [];
    this.vegetation?.dispose();
    this.light?.dispose();
    for (const name of ['uWind', 'uHeight', 'uGround']) this.uniforms[name].value.dispose();
  }
}
