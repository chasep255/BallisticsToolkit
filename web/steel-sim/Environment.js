import * as THREE from 'three';

/**
 * Environment - sun, sky, haze and the wind map that everything outdoors shares.
 */

// Late afternoon sun, 25 degrees up over the shooter's left shoulder: lights the plate faces,
// throws long shadows and picks out every rise in the ground.
export const SUN_DIRECTION = new THREE.Vector3(-0.78, 0.41, 0.48).normalize();
const SUN_COLOR = new THREE.Color(1.0, 0.85, 0.65);
const SUN_POWER = 6.6; // Light arriving face-on
const SKY_FILL = new THREE.Color(0.56, 0.72, 1.0).multiplyScalar(0.36); // Light from the whole sky
const GROUND_FILL = new THREE.Color(0.42, 0.35, 0.24).multiplyScalar(0.32); // Light bounced off the land

const vec3 = (c) => `vec3(${(c.r ?? c.x).toFixed(4)}, ${(c.g ?? c.y).toFixed(4)}, ${(c.b ?? c.z).toFixed(4)})`;

/** Air between the eye and whatever is being drawn. Distances in meters. */
export const HAZE_GLSL = `
vec3 throughHaze(vec3 color, float distance) {
  float t = 1.0 - exp(-distance / 14000.0);
  return mix(color, vec3(0.53, 0.66, 0.83) * 0.98, t * 0.94);
}
`;

/** Sun and sky light for hand-written materials */
export const LIGHT_GLSL = `
const vec3 SUN_DIR = ${vec3(SUN_DIRECTION)};
const vec3 SUN = ${vec3(SUN_COLOR)} * ${(SUN_POWER / Math.PI).toFixed(4)};
vec3 skyLight(float up) { return mix(${vec3(GROUND_FILL)}, ${vec3(SKY_FILL)}, up * 0.5 + 0.5); }
`;

/** Cloud shade drifting over the land, 1 = full sun. Needs uNoise and uTime. */
export const CLOUD_GLSL = `
float cloudSun(vec2 xz) {
  float n = textureLod(uNoise, xz / 2300.0 + uTime * vec2(0.0019, 0.0007), 1.0).r;
  return mix(1.0, 0.45, smoothstep(0.60, 0.74, n));
}
`;

/** Wind at the ground, m/s crossrange and along Z. Needs uWind. */
export const WIND_GLSL = `
vec2 windAt(vec2 xz) {
  return textureLod(uWind, vec2(xz.x / 480.0 + 0.5, -xz.y / 1760.0), 0.0).rg;
}
float hash12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
`;

// Standard materials get the same haze as everything else through Three's fog hook
THREE.ShaderChunk.fog_pars_fragment = `
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform float fogNear;
  uniform float fogFar;
  varying float vFogDepth;
  ${HAZE_GLSL}
#endif
`;
THREE.ShaderChunk.fog_fragment = `
#ifdef USE_FOG
  gl_FragColor.rgb = throughHaze(gl_FragColor.rgb, vFogDepth);
#endif
`;

const SKY_FRAGMENT = `
precision highp float;
varying vec3 vRay;
uniform sampler2D uNoise;
uniform float uTime;
${LIGHT_GLSL}
float density(vec2 p) {
  float a = texture2D(uNoise, p * 0.043 + uTime * vec2(0.00042, 0.00016)).r;
  float b = texture2D(uNoise, p * 0.17 + uTime * vec2(0.0007, 0.0002) + 0.4).g;
  float c = texture2D(uNoise, p * 0.59 + uTime * vec2(0.0010, 0.0004) + 0.7).b;
  #ifdef FINE_SKY
    return a * 0.55 + b * 0.25 + c * 0.13 + texture2D(uNoise, p * 1.9 + uTime * 0.0014).r * 0.07;
  #else
    return a * 0.57 + b * 0.27 + c * 0.16;
  #endif
}
void main() {
  vec3 d = normalize(vRay);
  float up = max(d.y, 0.0);
  vec3 zenith = vec3(0.085, 0.225, 0.56), horizon = vec3(0.56, 0.70, 0.88);
  vec3 col = mix(horizon, zenith, pow(1.0 - exp(-up * 3.6), 0.8));
  float toSun = max(dot(d, SUN_DIR), 0.0);
  col += vec3(1.0, 0.80, 0.55) * (0.25 * pow(toSun, 6.0) * exp(-up * 2.5) + 0.3 * pow(toSun, 80.0));
  if (d.y > 0.004) {
    vec2 p = d.xz / (d.y + 0.085);
    float n = density(p);
    float a = smoothstep(0.515, 0.66, n);
    #ifdef FINE_SKY
      vec2 s = normalize(SUN_DIR.xz) * 0.17;
      float thick = max(0.0, density(p + s) - 0.50) + max(0.0, density(p + s * 2.4) - 0.50) * 0.7;
    #else
      float thick = max(0.0, n - 0.52) * 1.4;
    #endif
    float lit = exp(-thick * 7.0);
    vec3 cloud = mix(vec3(0.50, 0.57, 0.68), vec3(1.25, 1.19, 1.08), lit);
    float cirrus = smoothstep(0.50, 0.80, texture2D(uNoise, p * vec2(0.035, 0.13) + uTime * 0.0002).g) * 0.35;
    col = mix(col, vec3(1.02, 1.03, 1.05), cirrus * smoothstep(0.02, 0.2, d.y));
    col = mix(col, cloud, a * smoothstep(0.012, 0.14, d.y) * 0.95);
  }
  if (d.y < 0.0) col = mix(horizon, vec3(0.30, 0.26, 0.17), smoothstep(0.0, -0.12, d.y));
  gl_FragColor = vec4(col, 1.0);
}
`;

const WIND_COLS = 24;
const WIND_ROWS = 64;
const WIND_GLIDE = 0.35; // Seconds the wind map takes to settle on a new reading

export class Environment
{
  constructor(scene, renderer, textures, quality)
  {
    this.scene = scene;
    this.renderer = renderer;
    this.windData = new Uint16Array(WIND_COLS * WIND_ROWS * 4); // Half floats, m/s
    this.windNow = new Float32Array(WIND_COLS * WIND_ROWS * 2); // What is on screen
    this.windGoal = new Float32Array(WIND_COLS * WIND_ROWS * 2); // Latest readings
    this.windTime = 0;
    this.windNext = 0;
    this.windTexture = new THREE.DataTexture(this.windData, WIND_COLS, WIND_ROWS, THREE.RGBAFormat, THREE.HalfFloatType);
    this.windTexture.minFilter = THREE.LinearFilter;
    this.windTexture.magFilter = THREE.LinearFilter;
    this.windTexture.needsUpdate = true;

    // Shared by reference with every material that asks for them
    this.uniforms = {
      uTime:
      {
        value: 0
      },
      uNoise:
      {
        value: textures.getTexture('range_noise')
      },
      uWind:
      {
        value: this.windTexture
      }
    };

    this.createSky(quality);

    this.sun = new THREE.DirectionalLight(SUN_COLOR, SUN_POWER);
    this.sun.position.copy(SUN_DIRECTION).multiplyScalar(1000);
    scene.add(this.sun);

    // Reflections and fill light for standard materials come from the sky itself
    const pmrem = new THREE.PMREMGenerator(renderer);
    const skyScene = new THREE.Scene();
    skyScene.add(this.createSkyMesh(this.sky.material));
    this.environmentTarget = pmrem.fromScene(skyScene, 0, 0.1, 100);
    pmrem.dispose();
    skyScene.children[0].geometry.dispose();
    scene.environment = this.environmentTarget.texture;
    scene.environmentIntensity = 0.7;
    scene.background = null;
    scene.fog = new THREE.Fog(0x87a8d3, 1, 10000); // Values unused: see fog_fragment above
  }

  createSkyMesh(material)
  {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1; // After the solid world, so only bare sky is shaded
    mesh.raycast = () =>
    {};
    return mesh;
  }

  createSky(quality)
  {
    const material = new THREE.ShaderMaterial(
    {
      uniforms: this.uniforms,
      vertexShader: `
        varying vec3 vRay;
        void main() {
          vec4 view = inverse(projectionMatrix) * vec4(position.xy, 1.0, 1.0);
          vRay = mat3(inverse(viewMatrix)) * (view.xyz / view.w);
          gl_Position = vec4(position.xy, 1.0, 1.0);
        }
      `,
      fragmentShader: SKY_FRAGMENT,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false
    });
    this.sky = this.createSkyMesh(material);
    this.sky.name = 'Sky';
    this.scene.add(this.sky);
    this.setQuality(quality);
  }

  setQuality(quality)
  {
    this.sky.material.defines = quality.fineSky ?
    {
      FINE_SKY: ''
    } :
    {};
    this.sky.material.needsUpdate = true;
  }

  /**
   * Refresh part of the wind map each frame from the same field the bullets fly through.
   * The map glides toward each new reading, so nothing that bends with it ever steps.
   */
  update(time, windGenerator)
  {
    this.uniforms.uTime.value = time;
    if (!windGenerator) return;
    const cells = WIND_COLS * WIND_ROWS;
    const first = this.windNext === 0 && !this.windReady;
    // Once round the whole map every quarter second, whatever the frame rate
    const share = Math.ceil(cells * Math.max(time - this.windTime, 0) / 0.25);
    const count = first ? cells : Math.min(share, 128);
    for (let k = 0; k < count; k++)
    {
      const i = this.windNext;
      const x = ((i % WIND_COLS + 0.5) / WIND_COLS - 0.5) * 480;
      const z = -(Math.floor(i / WIND_COLS) + 0.5) / WIND_ROWS * 1760;
      const w = windGenerator.sample(x, 2, z);
      this.windGoal[i * 2] = w.x;
      this.windGoal[i * 2 + 1] = w.z;
      w.delete();
      this.windNext = (i + 1) % cells;
    }
    const blend = first ? 1 : 1 - Math.exp(-Math.max(time - this.windTime, 0) / WIND_GLIDE);
    this.windTime = time;
    for (let i = 0; i < cells; i++)
    {
      for (let k = 0; k < 2; k++)
      {
        const j = i * 2 + k;
        this.windNow[j] += (this.windGoal[j] - this.windNow[j]) * blend;
        this.windData[i * 4 + k] = THREE.DataUtils.toHalfFloat(this.windNow[j]);
      }
    }
    this.windReady = true;
    this.windTexture.needsUpdate = true;
  }

  dispose()
  {
    this.scene.remove(this.sky, this.sun);
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.environmentTarget.dispose();
    this.windTexture.dispose();
    this.scene.environment = null;
  }
}

/**
 * Ground material: dry grass, bare soil and rock, lit by the baked slope and shade.
 * With berm = true it shades pushed-up dirt from the mesh's own normals instead.
 */
export function createGroundMaterial(uniforms, textures, options = {})
{
  const map = (id) => (
  {
    value: textures.getTexture(id)
  });
  return new THREE.ShaderMaterial(
  {
    defines: options.berm ?
    {
      BERM: ''
    } :
    {},
    uniforms:
    {
      ...uniforms,
      uGrassColor: map('range_grass_color'),
      uGrassNormal: map('range_grass_normal'),
      uDirtColor: map('range_dirt_color'),
      uDirtNormal: map('range_dirt_normal'),
      uRockColor: map('range_rock_color')
    },
    vertexShader: `
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec2 vUvG;
      varying float vDepth;
      #ifdef BERM
        attribute float shade;
        varying float vShade;
      #endif
      void main() {
        #ifdef BERM
          vShade = shade;
        #endif
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        #ifdef BERM
          vNormalW = normalize(mat3(modelMatrix) * normal);
        #else
          vNormalW = vec3(0.0, 1.0, 0.0);
        #endif
        vUvG = uv;
        vec4 v = viewMatrix * w;
        vDepth = -v.z;
        gl_Position = projectionMatrix * v;
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec2 vUvG;
      varying float vDepth;
      #ifdef BERM
        varying float vShade;
      #endif
      uniform sampler2D uGround, uNoise;
      uniform sampler2D uGrassColor, uGrassNormal, uDirtColor, uDirtNormal, uRockColor;
      uniform float uTime;
      ${LIGHT_GLSL}
      ${HAZE_GLSL}
      ${CLOUD_GLSL}
      ${RACK_SHADOW_GLSL}
      ${GRASS_TINT_GLSL}
      // Two rotated scales break up the repeat
      vec3 two(sampler2D s, vec2 uv, float k) {
        return mix(texture2D(s, uv).rgb, texture2D(s, mat2(0.8, 0.6, -0.6, 0.8) * uv * 0.23).rgb, k);
      }
      void main() {
        vec2 xz = vWorld.xz;
        float foot = length(fwidth(xz));
        vec3 macro = texture2D(uNoise, xz / 210.0).rgb;
        // Two scales that never line up, so no repeat shows across the valley
        vec3 mid = mix(texture2D(uNoise, xz.yx / 37.0 + 0.3).rgb, texture2D(uNoise, mat2(0.74, 0.67, -0.67, 0.74) * xz / 127.0).rgb, 0.35 + 0.65 * smoothstep(60.0, 400.0, vDepth));
        float farMix = clamp(0.25 + foot * 6.0, 0.25, 0.7);
        float detail = smoothstep(0.35, 0.02, foot);
        #ifdef BERM
          vec3 n = normalize(vNormalW);
          vec4 g = vec4(0.0, 0.0, vShade, 1.0);
          float wear = 1.2 - 1.15 * vUvG.x;
          // Side-on projection keeps the texture from smearing down the slope
          vec2 duv = mix(xz, vWorld.xy, step(0.72, abs(n.z))) / 1.25;
        #else
          vec4 g = texture2D(uGround, vUvG);
          vec3 n = vec3(g.x * 2.0 - 1.0, 0.0, g.y * 2.0 - 1.0);
          n.y = sqrt(max(0.05, 1.0 - dot(n.xz, n.xz)));
          float wear = g.a;
          vec2 duv = xz / 1.25;
        #endif
        vec3 grass = two(uGrassColor, xz / 1.7, farMix) * grassTint(macro, xz) * (0.72 + 0.56 * mid.r);
        vec3 grassN = texture2D(uGrassNormal, xz / 1.7).rgb * 2.0 - 1.0;
        vec3 dirt = two(uDirtColor, duv, farMix) * vec3(0.86, 0.75, 0.60) * (0.74 + 0.52 * mid.r);
        #ifdef BERM
          dirt *= mix(vec3(1.10, 1.04, 0.95), vec3(0.66, 0.57, 0.51), vUvG.y);
        #endif
        vec3 dirtN = texture2D(uDirtNormal, duv).rgb * 2.0 - 1.0;
        float bare = max(wear, smoothstep(0.66, 0.84, macro.b) * 0.6);
        bare = smoothstep(0.32, 0.62, bare + (mid.g - 0.5) * 0.45 + (texture2D(uNoise, xz / 4.3).r - 0.5) * 0.45);
        vec3 col = mix(grass, dirt, bare);
        vec3 bump = mix(grassN * 0.7, dirtN * 0.55, bare);
        #ifndef BERM
          float steep = smoothstep(0.86, 0.72, n.y + (mid.b - 0.5) * 0.2);
          if (steep > 0.01) {
            vec3 rock = mix(texture2D(uRockColor, vWorld.xy / 7.0).rgb, texture2D(uRockColor, vWorld.zy / 7.0).rgb, step(abs(n.z), abs(n.x)));
            col = mix(col, rock * vec3(0.72, 0.66, 0.58), steep);
          }
          // Far off, tufts merge into soft mottling
          float clump = texture2D(uNoise, mat2(0.91, 0.41, -0.41, 0.91) * xz / 53.0).r * 0.5 + texture2D(uNoise, mat2(0.56, -0.83, 0.83, 0.56) * xz / 31.0).g * 0.5;
          float tufts = smoothstep(0.38, 0.62, clump);
          col *= mix(1.0, 0.66 + 0.55 * tufts, smoothstep(20.0, 130.0, vDepth) * (1.0 - bare * 0.7));
        #endif
        n = normalize(n + vec3(bump.x, 0.0, -bump.y) * 0.8 * detail);
        float sun = g.b * cloudSun(xz) * rackShadow(vWorld, vDepth);
        vec3 light = SUN * max(dot(n, SUN_DIR), 0.0) * sun + skyLight(n.y) * (0.45 + 0.55 * g.b);
        gl_FragColor = vec4(throughHaze(col * light, vDepth), 1.0);
      }
    `
  });
}

/** Loose rocks: the color of the dirt they came out of, a little greyer */
export function createRockMaterial(uniforms)
{
  return new THREE.ShaderMaterial(
  {
    uniforms,
    vertexShader: `
      attribute float aSun;
      varying vec3 vWorld, vNormalW, vTone;
      varying float vDepth, vUp;
      uniform float uTime;
      uniform sampler2D uNoise;
      ${CLOUD_GLSL}
      varying float vCloud;
      void main() {
        vec4 w = instanceMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vNormalW = normalize(mat3(instanceMatrix) * normal);
        vUp = position.y;
        float r = fract(instanceMatrix[3].x * 7.31 + instanceMatrix[3].z * 3.17);
        vTone = mix(vec3(0.27, 0.205, 0.14), vec3(0.25, 0.22, 0.18), r) * (0.75 + 0.5 * fract(r * 13.0));
        vCloud = cloudSun(instanceMatrix[3].xz) * aSun;
        vec4 v = viewMatrix * w;
        vDepth = -v.z;
        gl_Position = projectionMatrix * v;
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec3 vWorld, vNormalW, vTone;
      varying float vDepth, vUp, vCloud;
      ${LIGHT_GLSL}
      ${HAZE_GLSL}
      ${RACK_SHADOW_GLSL}
      void main() {
        vec3 n = normalize(vNormalW);
        float buried = smoothstep(-0.6, 0.5, vUp); // Dark where it sits in the dirt
        vec3 light = SUN * max(dot(n, SUN_DIR), 0.0) * vCloud * rackShadow(vWorld, vDepth) + (skyLight(n.y) + SUN * (0.02 + 0.05 * vCloud)) * (0.4 + 0.8 * buried); // The sunlit dirt around it shines back
        gl_FragColor = vec4(throughHaze(vTone * light, vDepth), 1.0);
      }
    `
  });
}

/** Color of the grass cover, shared by the ground and the plants growing out of it */
export const GRASS_TINT_GLSL = `
vec3 grassTint(vec3 macro, vec2 xz) {
  vec3 dry = mix(vec3(0.58, 0.47, 0.27), vec3(0.42, 0.36, 0.20), smoothstep(0.35, 0.65, macro.r));
  // Greener down the middle of the valley where the water goes
  float green = smoothstep(0.42, 0.66, macro.g) * 0.55 + 0.42 * exp(-xz.x * xz.x / 2800.0);
  return mix(dry, vec3(0.215, 0.245, 0.115), clamp(green, 0.0, 0.9));
}
`;

/** Rack shadows share one square map, split into this many tiles each way (see RackShadows.js) */
export const SHADOW_GRID = 5;
export const SHADOW_ATLAS_SIZE = 2560;

/**
 * Shadows of the racks, plates and chains. Each rack owns one tile of a shared
 * shadow map (see RackShadows.js), which stays sharp at any range.
 */
export const RACK_SHADOW_GLSL = `
uniform highp sampler2DShadow uShadowMap;
uniform vec4 uShadowRack[${SHADOW_GRID * SHADOW_GRID}]; // center x, y, z, half size; half size 0 = unused
uniform mat3 uShadowBasis; // world to right, up, depth
float rackShadow(vec3 p, float viewDepth) {
  for (int i = 0; i < ${SHADOW_GRID * SHADOW_GRID}; i++) {
    vec4 rack = uShadowRack[i];
    if (abs(p.z - rack.z) > rack.w * 1.6 || abs(p.x - rack.x) > rack.w * 1.6) continue;
    vec3 q = (uShadowBasis * (p - rack.xyz)) / rack.w;
    if (max(abs(q.x), abs(q.y)) > 0.98) continue;
    vec2 cell = vec2(float(i % ${SHADOW_GRID}), float(i / ${SHADOW_GRID}));
    vec2 uv = (cell + q.xy * 0.5 + 0.5) / ${SHADOW_GRID.toFixed(1)};
    float depth = q.z * 0.25 + 0.5 - 0.0025;
    float lit = 0.0;
    for (int k = 0; k < 9; k++) {
      vec2 o = vec2(float(k % 3) - 1.0, float(k / 3) - 1.0) * 0.9 / ${SHADOW_ATLAS_SIZE.toFixed(1)};
      lit += texture(uShadowMap, vec3(uv + o, depth));
    }
    float edge = smoothstep(0.98, 0.85, max(abs(q.x), abs(q.y)));
    return mix(1.0, lit / 9.0, edge);
  }
  return 1.0;
}
`;

/**
 * Give a standard material weathering, cloud shade and rack shadows.
 * @param {THREE.MeshStandardMaterial} material
 * @param {Object} uniforms - Landscape uniforms
 * @param {Object} options
 * @param {string} options.key - Unique name, so Three.js keeps the compiled variants apart
 * @param {string} options.surface - GLSL run after the base color is known. May change
 *   diffuseColor and set `rough` and `metal`. Has vWeather (world position) and uNoise.
 * @param {function(Object)} [options.extend] - Further shader edits
 */
export function weather(material, uniforms, options)
{
  material.onBeforeCompile = (shader) =>
  {
    for (const name of ['uNoise', 'uTime', 'uShadowMap', 'uShadowRack', 'uShadowBasis']) shader.uniforms[name] = uniforms[name];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWeather;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        vec4 weatherAt = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          weatherAt = instanceMatrix * weatherAt;
        #endif
        vWeather = (modelMatrix * weatherAt).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWeather;
        uniform sampler2D uNoise;
        uniform float uTime;
        ${CLOUD_GLSL}
        ${RACK_SHADOW_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float rough = roughness, metal = metalness;
        ${options.surface}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metal;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        float open = cloudSun(vWeather.xz) * rackShadow(vWeather, vFogDepth);
        reflectedLight.directDiffuse *= open;
        reflectedLight.directSpecular *= open;`);
    if (options.extend) options.extend(shader);
  };
  material.customProgramCacheKey = () => options.key;
  return material;
}
