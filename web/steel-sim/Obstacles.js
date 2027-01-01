import
{
  Config
}
from './config.js';
import
{
  bermShape
}
from './Terrain.js';

/**
 * What things on foot have to walk around: each rack together with the berm behind it, as one
 * box on the ground, {x0, x1, z0, z1} in meters. Downrange is -z.
 * @param {number} room - Meters to keep clear of them
 */
export function rackBoxes(room)
{
  return Config.TARGET_RACKS_CONFIG.map(rack =>
  {
    const box = {
      x0: rack.x - rack.rackWidth / 2 - 1.5,
      x1: rack.x + rack.rackWidth / 2 + 1.5,
      z0: rack.z - 1,
      z1: rack.z + 1.5
    };
    const berm = bermShape(rack);
    if (berm)
    {
      const half = berm.width / 2 + berm.side * 0.8;
      box.x0 = Math.min(box.x0, berm.x - half);
      box.x1 = Math.max(box.x1, berm.x + half);
      box.z0 = berm.foot - berm.front - berm.depth - berm.back;
      for (const heap of berm.heaps)
      {
        box.x0 = Math.min(box.x0, heap.x - heap.run);
        box.x1 = Math.max(box.x1, heap.x + heap.run);
      }
    }
    return {
      x0: box.x0 - room,
      x1: box.x1 + room,
      z0: box.z0 - room,
      z1: box.z1 + room
    };
  });
}

/** Put something that cut a corner back at the edge of the box it is in, so it slides along the side */
export function keepOut(position, boxes)
{
  for (const { x0, x1, z0, z1 } of boxes)
  {
    const { x, z } = position;
    if (x <= x0 || x >= x1 || z <= z0 || z >= z1) continue;
    const out = Math.min(x - x0, x1 - x, z - z0, z1 - z);
    if (out === x - x0) position.x = x0;
    else if (out === x1 - x) position.x = x1;
    else if (out === z - z0) position.z = z0;
    else position.z = z1;
  }
}
