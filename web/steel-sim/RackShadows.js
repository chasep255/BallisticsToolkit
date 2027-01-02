import * as THREE from 'three';
import
{
  SUN_DIRECTION,
  SHADOW_GRID,
  SHADOW_ATLAS_SIZE
}
from './Environment.js';

/**
 * RackShadows - sun shadows for the target racks.
 *
 * One shadow map over a mile of range would be a blur through a 40x scope, so
 * each rack gets its own tile in a shared atlas. Tiles are only redrawn while
 * something on that rack is moving.
 */

/** Camera layer for everything that casts a rack shadow */
export const SHADOW_LAYER = 3;

const ATLAS_SIZE = SHADOW_ATLAS_SIZE;
const GRID = SHADOW_GRID;
const MAX_RACKS = GRID * GRID;
const MAX_TILES_PER_FRAME = 2;

export class RackShadows
{
  constructor(renderer, scene)
  {
    this.renderer = renderer;
    this.scene = scene;
    this.enabled = true;
    this.tiles = [];
    this.next = 0;
    const depthTexture = new THREE.DepthTexture(ATLAS_SIZE, ATLAS_SIZE);
    // Compared in hardware, which blends the four nearest texels for soft edges
    depthTexture.compareFunction = THREE.LessEqualCompare;
    depthTexture.minFilter = THREE.LinearFilter;
    depthTexture.magFilter = THREE.LinearFilter;
    this.target = new THREE.WebGLRenderTarget(ATLAS_SIZE, ATLAS_SIZE,
    {
      depthTexture,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter
    });
    // Every material samples the map, even with shadows off. Until it exists on the graphics
    // card the browser refuses to draw any of them.
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.setRenderTarget(before);
    this.material = new THREE.MeshBasicMaterial(
    {
      colorWrite: false,
      side: THREE.DoubleSide
    });
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.camera.layers.set(SHADOW_LAYER);
    this.camera.up.set(0, 1, 0);

    // World axes to the sun's right, up and depth
    const forward = SUN_DIRECTION.clone().negate();
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, forward);
    const racks = [];
    for (let i = 0; i < MAX_RACKS; i++) racks.push(new THREE.Vector4(0, 0, 0, 0));
    this.uniforms = {
      uShadowMap:
      {
        value: this.target.depthTexture
      },
      uShadowRack:
      {
        value: racks
      },
      uShadowBasis:
      {
        value: new THREE.Matrix3().set(right.x, right.y, right.z, up.x, up.y, up.z, forward.x, forward.y, forward.z)
      }
    };
  }

  /** Give a rack a tile. Center is the middle of the rack in world meters. */
  addRack(rack)
  {
    if (this.tiles.length >= MAX_RACKS) return;
    const half = Math.max(rack.width * 0.62 + 0.75, rack.height * 0.75 + 0.8);
    this.tiles.push(
    {
      rack,
      center: new THREE.Vector3(rack.center.x + 0.3, rack.center.y - 0.1, rack.center.z - 0.6),
      half,
      dirty: true
    });
  }

  /**
   * A shadow for something that stands still. Comes second where a tile added before covers the same place.
   * @returns {function()} Takes it away again. The last one added has to go first.
   */
  addPlace({ center, half })
  {
    if (this.tiles.length >= MAX_RACKS) return () =>
    {};
    const i = this.tiles.push(
    {
      rack: null,
      center,
      half,
      dirty: true
    }) - 1;
    this.uniforms.uShadowRack.value[i].set(center.x, center.y, center.z, this.enabled ? half : 0);
    return () =>
    {
      this.tiles.length = i;
      this.uniforms.uShadowRack.value[i].w = 0;
    };
  }

  setEnabled(enabled)
  {
    this.enabled = enabled;
    this.tiles.forEach((tile, i) =>
    {
      this.uniforms.uShadowRack.value[i].set(tile.center.x, tile.center.y, tile.center.z, enabled ? tile.half : 0);
      tile.dirty = true;
    });
  }

  /** Redraw them all now, after things were moved around */
  redraw()
  {
    for (const tile of this.tiles) tile.dirty = true;
    this.update(Infinity);
  }

  /** Redraw the tiles whose rack has a moving plate */
  update(budget = MAX_TILES_PER_FRAME)
  {
    if (!this.enabled) return;
    const renderer = this.renderer;
    let started = false;
    let last = this.next - 1;
    let oldTarget, oldAutoClear, oldFog, oldEnvironment;
    // Take turns when several racks are moving at once. A tile stays dirty until it has been
    // drawn, so the resting shadow is always left in place.
    for (let k = 0; k < this.tiles.length; k++)
    {
      const i = (this.next + k) % this.tiles.length;
      const tile = this.tiles[i];
      if (tile.rack?.getTargets().some(t => t.isMoving())) tile.dirty = true;
      if (!tile.dirty || budget === 0) continue;
      tile.dirty = false;
      budget--;
      last = i;
      if (!started)
      {
        started = true;
        oldTarget = renderer.getRenderTarget();
        oldAutoClear = renderer.autoClear;
        oldFog = this.scene.fog;
        oldEnvironment = this.scene.environment;
        renderer.autoClear = false;
        this.scene.overrideMaterial = this.material;
        this.scene.fog = null;
        this.scene.environment = null;
        this.target.scissorTest = true;
      }
      const size = ATLAS_SIZE / GRID;
      this.target.viewport.set((i % GRID) * size, Math.floor(i / GRID) * size, size, size);
      this.target.scissor.copy(this.target.viewport);
      renderer.setRenderTarget(this.target);
      renderer.clear(true, true, false);
      const camera = this.camera;
      camera.left = -tile.half;
      camera.right = tile.half;
      camera.top = tile.half;
      camera.bottom = -tile.half;
      camera.near = 0;
      camera.far = tile.half * 4;
      camera.position.copy(SUN_DIRECTION).multiplyScalar(tile.half * 2).add(tile.center);
      camera.lookAt(tile.center);
      camera.updateProjectionMatrix();
      renderer.render(this.scene, camera);
    }
    this.next = last + 1;
    if (!started) return;
    this.scene.overrideMaterial = null;
    this.scene.fog = oldFog;
    this.scene.environment = oldEnvironment;
    renderer.autoClear = oldAutoClear;
    renderer.setRenderTarget(oldTarget);
  }

  dispose()
  {
    this.target.depthTexture.dispose();
    this.target.dispose();
    this.material.dispose();
    this.tiles = [];
  }
}
