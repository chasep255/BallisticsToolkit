// light.js - Sun, sky, haze and exposure shared by everything drawn on the range.
//
// The scene is lit in linear light and may go brighter than 1. finishPicture() turns a
// rendered view into what goes on screen. Units are yards.

import * as THREE from 'three';

// Mid-morning sun over the shooter's left shoulder. It lights the target faces and the side of
// a flag that faces the shooter. A flag blowing toward or away shows a lit and a shaded side.
export const SUN_DIRECTION = new THREE.Vector3(-0.60, 0.52, 0.61).normalize();
const SUN_COLOR = new THREE.Color(1.0, 0.91, 0.78);
const SUN_POWER = 6.2; // Light arriving face-on
const SKY_FILL = new THREE.Color(0.58, 0.74, 1.0).multiplyScalar(0.42); // Light from the whole sky
const GROUND_FILL = new THREE.Color(0.30, 0.36, 0.18).multiplyScalar(0.30); // Light bounced off the grass

const vec3 = (c) => `vec3(${(c.r ?? c.x).toFixed(4)}, ${(c.g ?? c.y).toFixed(4)}, ${(c.b ?? c.z).toFixed(4)})`;

// Air between the eye and whatever is being drawn
export const HAZE_GLSL = `
vec3 throughHaze(vec3 color, float distance) {
  // Hardly any as far as the targets, so black stays black in a scope
  float t = 1.0 - exp(-pow(distance / 6500.0, 1.6));
  return mix(color, vec3(0.55, 0.68, 0.84), t * 0.94);
}
`;

// Sun and sky light for hand-written materials
export const LIGHT_GLSL = `
const vec3 SUN_DIR = ${vec3(SUN_DIRECTION)};
const vec3 SUN = ${vec3(SUN_COLOR)} * ${(SUN_POWER / Math.PI).toFixed(4)};
vec3 skyLight(float up) { return mix(${vec3(GROUND_FILL)}, ${vec3(SKY_FILL)}, up * 0.5 + 0.5); }
`;

// Cloud shade moving over the land with the clouds, 1 = full sun. Needs uNoise and uDrift.
export const CLOUD_GLSL = `
float cloudSun(vec2 xz) {
  float n = textureLod(uNoise, (xz - uDrift) / 2600.0, 1.0).r;
  return mix(1.0, 0.55, smoothstep(0.60, 0.74, n));
}
`;

// Wind near the ground, m/s crossrange and along Z. Needs uWind and uWindLength.
export const WIND_GLSL = `
vec2 windAt(vec2 xz) {
  return textureLod(uWind, vec2(xz.x / 200.0 + 0.5, -xz.y / uWindLength), 0.0).rg;
}
float hash12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
`;

// Color of the grass, shared by the ground and the blades growing out of it. The lanes are
// mown in stripes, the edges are left rough.
export const GRASS_GLSL = `
float mownAt(vec2 xz, float wander) {
  return 1.0 - smoothstep(26.5, 29.0, abs(xz.x) + (wander - 0.5) * 2.5);
}
vec3 grassTint(vec3 macro, vec2 xz, float mown) {
  vec3 rough = mix(vec3(0.285, 0.275, 0.105), vec3(0.175, 0.215, 0.070), smoothstep(0.30, 0.68, macro.r));
  float stripe = smoothstep(-0.12, 0.12, sin(xz.x * 3.14159265 / 4.5));
  vec3 lawn = mix(vec3(0.122, 0.200, 0.054), vec3(0.162, 0.220, 0.076), smoothstep(0.35, 0.68, macro.g)) * mix(0.86, 1.13, stripe);
  return mix(rough, lawn, mown);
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
uniform vec2 uDrift;
${LIGHT_GLSL}
float density(vec2 p) {
  float a = texture2D(uNoise, p * 0.043).r;
  float b = texture2D(uNoise, p * 0.17 + uTime * 0.00012 + 0.4).g;
  float c = texture2D(uNoise, p * 0.59 - uTime * 0.0003 + 0.7).b;
  #ifdef FINE_SKY
    return a * 0.55 + b * 0.25 + c * 0.13 + texture2D(uNoise, p * 1.9 + uTime * 0.0006).r * 0.07;
  #else
    return a * 0.57 + b * 0.27 + c * 0.16;
  #endif
}
void main() {
  vec3 d = normalize(vRay);
  float up = max(d.y, 0.0);
  vec3 zenith = vec3(0.085, 0.235, 0.58), horizon = vec3(0.56, 0.71, 0.89);
  vec3 col = mix(horizon, zenith, pow(1.0 - exp(-up * 3.4), 0.8));
  float toSun = max(dot(d, SUN_DIR), 0.0);
  col += vec3(1.0, 0.86, 0.66) * (0.25 * pow(toSun, 6.0) * exp(-up * 2.5) + 0.3 * pow(toSun, 80.0));
  if (d.y > 0.004) {
    // The clouds are carried by the wind up there
    vec2 p = d.xz / (d.y + 0.085) - uDrift / 420.0;
    float n = density(p);
    float a = smoothstep(0.505, 0.635, n);
    #ifdef FINE_SKY
      vec2 s = normalize(SUN_DIR.xz) * 0.17;
      float thick = max(0.0, density(p + s) - 0.50) + max(0.0, density(p + s * 2.4) - 0.50) * 0.7;
    #else
      float thick = max(0.0, n - 0.52) * 1.4;
    #endif
    vec3 cloud = mix(vec3(0.52, 0.59, 0.69), vec3(1.22, 1.19, 1.12), exp(-thick * 7.0));
    float cirrus = smoothstep(0.50, 0.80, texture2D(uNoise, p * vec2(0.035, 0.13)).g) * 0.30;
    col = mix(col, vec3(1.02, 1.03, 1.05), cirrus * smoothstep(0.02, 0.2, d.y));
    col = mix(col, cloud, a * smoothstep(0.012, 0.14, d.y) * 0.95);
  }
  if (d.y < 0.0) col = mix(horizon, vec3(0.16, 0.19, 0.08), smoothstep(0.0, -0.12, d.y));
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Fills whatever the solid world leaves open */
function createSkyMesh(material)
{
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1; // After the solid world, so only bare sky is shaded
  return mesh;
}

/** Sky, sun and reflections for a scene */
export class SkyLight
{
  constructor(scene, renderer, uniforms, fine)
  {
    this.scene = scene;
    this.sky = createSkyMesh(new THREE.ShaderMaterial(
    {
      defines: fine ? { FINE_SKY: '' } : {},
      uniforms,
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
      depthWrite: false
    }));
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(SUN_COLOR, SUN_POWER);
    this.sun.position.copy(SUN_DIRECTION).multiplyScalar(1000);
    scene.add(this.sun);

    // Fill light and reflections for standard materials come from the sky itself
    const pmrem = new THREE.PMREMGenerator(renderer);
    const skyScene = new THREE.Scene();
    const dome = createSkyMesh(this.sky.material);
    skyScene.add(dome);
    this.environmentTarget = pmrem.fromScene(skyScene, 0, 0.1, 100);
    pmrem.dispose();
    dome.geometry.dispose();
    scene.environment = this.environmentTarget.texture;
    scene.environmentIntensity = 0.75;
    scene.background = null;
    scene.fog = new THREE.Fog(0x8fb0d6, 1, 10000); // Values unused: see fog_fragment above
  }

  dispose()
  {
    this.scene.remove(this.sky, this.sun);
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.environmentTarget.dispose();
    this.scene.environment = null;
    this.scene.fog = null;
  }
}

/**
 * Put a standard material outdoors: cloud shade, and weathering that changes its color.
 * @param {THREE.MeshStandardMaterial} material
 * @param {Object} uniforms - From EnvironmentRenderer
 * @param {Object} options
 * @param {string} options.key - Unique name, so Three.js keeps the compiled variants apart
 * @param {string} [options.surface] - GLSL that may change diffuseColor. Has vPlace (world position) and uNoise
 * @param {function(Object)} [options.extend] - Further shader edits
 */
export function outdoors(material, uniforms, { key, surface = '', extend })
{
  material.onBeforeCompile = (shader) =>
  {
    for (const name of ['uNoise', 'uDrift']) shader.uniforms[name] = uniforms[name];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        vec4 placeAt = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          placeAt = instanceMatrix * placeAt;
        #endif
        vPlace = (modelMatrix * placeAt).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vPlace;
        uniform sampler2D uNoise;
        uniform vec2 uDrift;
        ${CLOUD_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${surface}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        float open = cloudSun(vPlace.xz);
        reflectedLight.directDiffuse *= open;
        reflectedLight.directSpecular *= open;`);
    if (extend) extend(shader);
  };
  material.customProgramCacheKey = () => `outdoors-${key}`;
  return material;
}

// From the light in the scene to the finished picture
const TONE_GLSL = `
  // Filmic curve: keeps highlights from clipping and gives the darks some weight
  vec3 film(vec3 x) {
    x *= 0.90;
    return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }
  // A little more contrast. Greens get duller while paint and flags, already vivid, are left alone.
  vec3 grade(vec3 c) {
    c = sqrt(c); // About how bright it looks to the eye
    float l = dot(c, vec3(0.30, 0.59, 0.11));
    float green = smoothstep(0.02, 0.12, c.g - max(c.r, c.b));
    c = clamp(mix(vec3(l), c, 1.06 - 0.22 * green), 0.0, 1.0);
    c = mix(c, c * c * (3.0 - 2.0 * c), 0.28);
    return c * c;
  }
`;

/**
 * Give the material that shows a rendered view its exposure and color
 * @param {THREE.MeshBasicMaterial} material
 * @param {boolean} eyepiece - Darken toward the rim, as looking through a scope does
 */
export function finishPicture(material, eyepiece = false)
{
  material.onBeforeCompile = (shader) =>
  {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TONE_GLSL}`)
      .replace('#include <colorspace_fragment>', `
        ${eyepiece ? 'gl_FragColor.rgb *= 1.0 - 0.45 * smoothstep(0.72, 1.0, length(vMapUv - 0.5) * 2.0);' : ''}
        gl_FragColor.rgb = grade(film(gl_FragColor.rgb));
        #include <colorspace_fragment>`);
  };
  material.customProgramCacheKey = () => `finish-${eyepiece}`;
  return material;
}
