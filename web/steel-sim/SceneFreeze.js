/**
 * SceneFreeze - remembers how everything in a scene stood at one moment, and can put it back.
 *
 * It keeps each object's place and the arrays that are rewritten as things move. Objects that
 * have since been taken away are shown again, and newer ones are left out.
 */

import * as THREE from 'three';

export class SceneFreeze
{
  /**
   * @param {THREE.Scene} scene
   * @param {function(): THREE.Object3D[]} getFixed - Big things at the top of the scene that never need this
   */
  constructor(scene, getFixed)
  {
    this.scene = scene;
    this.getFixed = getFixed;
    this.arrays = new Map(); // attribute -> {array, version}. Kept between uses: most of them never change.
    this.clear();
  }

  clear()
  {
    this.top = null;
    this.objects = [];
    this.values = [];
    this.arrays.clear();
  }

  /** @param {Object[]} uniforms - Uniforms to keep the values of */
  capture(uniforms)
  {
    const fixed = new Set(this.getFixed());
    this.top = this.scene.children.filter(child => !fixed.has(child));
    this.objects = [];
    const used = new Set();
    const copy = (attribute) =>
    {
      if (!attribute || used.has(attribute)) return;
      used.add(attribute);
      const old = this.arrays.get(attribute);
      if (old?.version === attribute.version) return;
      if (old?.array.length === attribute.array.length)
      {
        old.array.set(attribute.array);
        old.version = attribute.version;
      }
      else this.arrays.set(attribute,
      {
        array: attribute.array.slice(),
        version: attribute.version
      });
    };
    const visit = (object) =>
    {
      const geometry = object.geometry;
      this.objects.push(
      {
        object,
        children: object.children.length > 0 ? [...object.children] : null,
        geometry,
        material: object.material,
        color: object.material?.color?.clone(),
        opacity: object.material?.opacity,
        visible: object.visible,
        position: object.position.clone(),
        quaternion: object.quaternion.clone(),
        scale: object.scale.clone(),
        matrix: object.matrixAutoUpdate ? null : object.matrix.clone(),
        count: object.count,
        first: geometry?.drawRange.start,
        drawn: geometry?.drawRange.count,
        instances: geometry?.instanceCount
      });
      copy(object.instanceMatrix);
      copy(object.instanceColor);
      if (geometry)
      {
        for (const attribute of Object.values(geometry.attributes))
          if (attribute.usage === THREE.DynamicDrawUsage || attribute.isInstancedBufferAttribute) copy(attribute);
      }
      object.children.forEach(visit);
    };
    this.top.forEach(visit);
    for (const attribute of this.arrays.keys())
      if (!used.has(attribute)) this.arrays.delete(attribute);

    this.values = uniforms.map(uniform => ({
      uniform,
      value: cloneValue(uniform.value)
    }));
  }

  apply()
  {
    const fixed = this.getFixed();
    this.scene.children = [...fixed.filter(object => object.parent === this.scene), ...this.top];
    for (const state of this.objects)
    {
      const
      {
        object
      } = state;
      if (state.children) object.children = [...state.children];
      if (state.geometry) object.geometry = state.geometry;
      if (state.material)
      {
        object.material = state.material;
        if (state.color) object.material.color.copy(state.color);
        if (state.opacity !== undefined) object.material.opacity = state.opacity;
      }
      object.visible = state.visible;
      object.position.copy(state.position);
      object.quaternion.copy(state.quaternion);
      object.scale.copy(state.scale);
      if (state.matrix)
      {
        object.matrix.copy(state.matrix);
        object.matrixWorldNeedsUpdate = true;
      }
      if (state.count !== undefined) object.count = state.count;
      if (object.geometry) object.geometry.setDrawRange(state.first, state.drawn);
      if (state.instances !== undefined) object.geometry.instanceCount = state.instances;
    }
    for (const [attribute, saved] of this.arrays)
    {
      if (attribute.version === saved.version) continue; // Not touched since
      attribute.array.set(saved.array);
      attribute.clearUpdateRanges();
      attribute.needsUpdate = true;
      saved.version = attribute.version;
    }
    for (const
      {
        uniform,
        value
      }
      of this.values) uniform.value = cloneValue(value);
  }
}

function cloneValue(value)
{
  if (Array.isArray(value)) return value.map(cloneValue);
  return value?.clone && !value.isTexture ? value.clone() : value;
}
