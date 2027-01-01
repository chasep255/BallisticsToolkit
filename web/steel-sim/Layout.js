/**
 * Where everything sits on the page, for any shape of page.
 *
 * Y runs -1 (bottom) to +1 (top), X runs -aspect to +aspect. On a wide page the scope is in
 * the middle with the readouts on its left and the dial on its right. On a squarer page they
 * share one column. On a tall page, such as a phone held upright, they go below the scope.
 */

const EDGE = 0.06; // Space around things
const RIM = 1.055; // The eyepiece is this much wider than the scope
const BUTTON = 0.18; // Height the button under the card takes, with the space around it
export const CARD_SHAPE = 0.62; // Height of the readout card over its width

/**
 * @param {number} aspect - Page width / height
 * @returns {{scope, card, dial, button}} Centers x, y with a diameter, or a width for the card. The button only has a center.
 */
export function pageLayout(aspect)
{
  if (aspect < 1.1) return tall(aspect);
  const full = (2 - EDGE) / RIM;
  const beside = aspect - 1 - EDGE; // Free width on each side of a centered scope
  if (beside > 0.55) return centered(aspect, full, beside);
  return column(aspect, full);
}

/** Under the readout card, `gap` from its edge to the middle of the button */
function underCard(card, gap = 0.15)
{
  return {
    x: card.x,
    y: card.y - card.width * CARD_SHAPE / 2 - gap
  };
}

function centered(aspect, diameter, beside)
{
  const card = Math.min(beside, 0.78);
  const dial = Math.min(beside, 0.82);
  // Beside the scope, not out at the far edges of a very wide page
  const x = 1 + EDGE / 2 + Math.max(card, dial) / 2 + Math.min((beside - Math.max(card, dial)) / 2, 0.25);
  const readout = {
    x: -x,
    y: 1 - EDGE - card * CARD_SHAPE / 2,
    width: card
  };
  return {
    scope:
    {
      x: 0,
      y: 0,
      diameter
    },
    card: readout,
    button: underCard(readout),
    dial:
    {
      x,
      y: -1 + EDGE + dial / 2,
      diameter: dial
    }
  };
}

function column(aspect, full)
{
  const width = Math.max(2 * aspect - full * RIM - 3 * EDGE, 0.5);
  const diameter = Math.min(full, (2 * aspect - width - 3 * EDGE) / RIM);
  const card = Math.min(width, 0.78),
    dial = Math.min(width, 0.82);
  const x = -aspect + EDGE + width / 2;
  const readout = {
    x,
    y: 1 - EDGE - card * CARD_SHAPE / 2,
    width: card
  };
  return {
    scope:
    {
      x: aspect - EDGE / 2 - diameter * RIM / 2,
      y: 0,
      diameter
    },
    card: readout,
    button: underCard(readout),
    dial:
    {
      x,
      y: -1 + EDGE + dial / 2,
      diameter: dial
    }
  };
}

function tall(aspect)
{
  const edge = 0.04;
  const wide = 2 * aspect - 3 * edge;
  // Leave at least a quarter of the height below the scope
  const diameter = Math.min((2 * aspect - edge) / RIM, (1.5 - 2 * edge) / RIM);
  const rest = 2 - diameter * RIM - 2.5 * edge;
  const dial = Math.min(rest, wide * 0.46);
  // The button goes under the card, and the two are centered together
  const card = Math.min(wide - dial, (rest - BUTTON) / CARD_SHAPE, 0.8);
  const y = -1 + edge + rest / 2;
  const readout = {
    x: -aspect + edge + (wide - dial) / 2,
    y: y + BUTTON / 2,
    width: card
  };
  return {
    scope:
    {
      x: 0,
      y: 1 - edge / 2 - diameter * RIM / 2,
      diameter
    },
    card: readout,
    button: underCard(readout, BUTTON * 0.6),
    dial:
    {
      x: aspect - edge - dial / 2,
      y,
      diameter: dial
    }
  };
}
