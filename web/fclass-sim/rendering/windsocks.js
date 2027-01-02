// windsocks.js - Wind socks for the F-Class simulator.
//
// A wind sock is a tapered open-ended tube that hangs from the top of a pole on strings. In calm
// air it droops straight down; as the wind picks up it lifts toward horizontal and points
// downwind. Has the same interface as FlagRenderer, so the simulator can use either.

import * as THREE from 'three';
import ResourceManager from '../resources/manager.js';
import * as Range from '../core/range-constants.js';
import { MarkerRow, WindReading, clothMaterial, createClothMesh, gridIndex, gridNormals } from './cloth.js';

const BANDS = 5;
const DEG = Math.PI / 180;

export class WindSockRenderer
{
  static SOCK_LENGTH = 4.5;
  static SOCK_MOUTH_RADIUS = 0.7; // Wide end, held by the strings
  static SOCK_TAIL_RADIUS = 0.32;
  static STRING_LENGTH = 0.6; // From the top of the pole to the mouth
  static SOCK_MIN_ANGLE = 2; // degrees from vertical in still air
  static SAG = 16; // degrees between the mouth and the tail in light wind. The middle reads true

  /**
   * @param {Object} config
   * @param {THREE.Scene} config.scene
   * @param {Object} config.uniforms - From EnvironmentRenderer, for light and shadow
   * @param {Object} config.quality - A preset from graphics-presets.js
   */
  constructor(config)
  {
    this.scene = config.scene;
    this.uniforms = config.uniforms;
    this.quality = config.quality;
    [this.columns, this.rows] = this.quality.fineCloth ? [17, 17] : [9, 9]; // Along, and around with the first repeated
    this.bases = [];
    this.socks = []; // {position, reading, phase}
    this.row = null;
    this.strings = null;
  }

  addFlag(x, z)
  {
    const position = new THREE.Vector3(x, Range.POLE_HEIGHT, z);
    this.bases.push([x, z]);
    this.socks.push(
    {
      position,
      reading: new WindReading(position, WindSockRenderer.SOCK_MIN_ANGLE),
      phase: Math.random() * 100
    });
  }

  /** Build the meshes, once every sock has been added */
  finalize()
  {
    const uvs = [],
      index = [];
    this.socks.forEach((sock, n) =>
    {
      gridIndex(index, n * this.columns * this.rows, this.columns, this.rows);
      for (let i = 0; i < this.columns; i++)
        for (let j = 0; j < this.rows; j++) uvs.push(i / (this.columns - 1), j / (this.rows - 1));
    });
    this.mesh = createClothMesh(uvs, index, clothMaterial(WindSockRenderer.createTexture(), this.uniforms, 0.5));
    this.row = new MarkerRow(this.scene, this.mesh, this.bases, this.uniforms);

    // Two strings each, from the pole to either side of the mouth
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.socks.length * 12), 3).setUsage(THREE.DynamicDrawUsage));
    this.strings = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x333333 }));
    this.strings.frustumCulled = false;
    this.scene.add(this.strings);
    this.draw();
  }

  /** Orange and white bands */
  static createTexture()
  {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 16;
    const ctx = canvas.getContext('2d');
    const width = canvas.width / BANDS;
    for (let i = 0; i < BANDS; i++)
    {
      ctx.fillStyle = i % 2 ? '#f4f2ec' : '#ff5a00';
      ctx.fillRect(Math.round(i * width), 0, Math.ceil(width), 16);
      ctx.fillStyle = 'rgba(40, 20, 0, 0.18)'; // Seam
      ctx.fillRect(Math.round(i * width), 0, 4, 16);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  /** Move every sock with the wind where it flies */
  updateFlags(windGenerator)
  {
    const deltaTime = ResourceManager.time.getDeltaTime();
    for (const sock of this.socks)
    {
      sock.reading.update(windGenerator, deltaTime);
      sock.phase += 2 * Math.PI * (0.25 + 0.05 * sock.reading.speed) * deltaTime;
    }
    this.draw();
  }

  /** How every sock stands right now, for draw() */
  getPose()
  {
    return this.socks.map(({ reading, phase }) => (
    {
      reading: { angle: reading.angle, direction: reading.direction, strength: reading.strength },
      phase
    }));
  }

  /**
   * Write every sock's surface into the mesh: rings along a gently curved and swaying line
   * @param {Object[]} [pose] - Draw the socks as they stood at getPose() in place of now
   */
  draw(pose = null)
  {
    const { position: positions, normal: normals } = this.mesh.geometry.attributes;
    const strings = this.strings.geometry.attributes.position;
    const { columns, rows } = this;
    const { SOCK_LENGTH, SOCK_MOUTH_RADIUS, SOCK_TAIL_RADIUS, STRING_LENGTH, SAG } = WindSockRenderer;
    this.socks.forEach((sock, n) =>
    {
      const { position } = sock;
      const { reading, phase } = pose ? pose[n] : sock;
      const first = n * columns * rows;
      const strength = reading.strength;
      const sag = SAG * 4 * strength * (1 - strength);
      let x = position.x,
        y = position.y,
        z = position.z;
      for (let i = 0; i < columns; i++)
      {
        const t = i / (columns - 1);
        // Waves run from the mouth to the tail and grow on the way
        const sway = strength * (0.4 + 0.6 * t) * Math.sin(phase - t * 3.2);
        const angle = (reading.angle + sag * (0.5 - t) + 2 * sway) * DEG;
        const heading = reading.direction + 5 * DEG * sway;
        const sin = Math.sin(angle),
          cos = Math.cos(angle);
        const dirX = Math.cos(heading),
          dirZ = -Math.sin(heading);
        const step = i === 0 ? STRING_LENGTH : SOCK_LENGTH / (columns - 1);
        x += sin * dirX * step;
        y -= cos * step;
        z += sin * dirZ * step;
        // A part-filled sock goes slack toward the tail, and flattens sideways
        const slack = (1 - strength) * 0.35 * t;
        const radius = (SOCK_MOUTH_RADIUS + (SOCK_TAIL_RADIUS - SOCK_MOUTH_RADIUS) * t) * (1 + 0.03 * strength * Math.sin(phase * 1.7 - t * 9));
        for (let j = 0; j < rows; j++)
        {
          const around = j / (rows - 1) * 2 * Math.PI;
          const up = Math.cos(around) * radius,
            out = Math.sin(around) * radius * (1 - slack);
          const p = (first + i * rows + j) * 3;
          positions.array[p] = x + cos * dirX * up - dirZ * out;
          positions.array[p + 1] = y + sin * up;
          positions.array[p + 2] = z + cos * dirZ * up + dirX * out;
        }
      }
      gridNormals(positions.array, normals.array, first, columns, rows, true);
      [0, (rows - 1) / 2].forEach((j, k) =>
      {
        const to = n * 12 + k * 6,
          from = (first + j) * 3;
        strings.array.set([position.x, position.y, position.z, positions.array[from], positions.array[from + 1], positions.array[from + 2]], to);
      });
    });
    positions.needsUpdate = true;
    normals.needsUpdate = true;
    strings.needsUpdate = true;
  }

  dispose()
  {
    this.row?.dispose();
    this.row = null;
    if (this.strings)
    {
      this.scene.remove(this.strings);
      this.strings.geometry.dispose();
      this.strings.material.dispose();
      this.strings = null;
    }
    this.socks = [];
    this.bases = [];
  }
}
