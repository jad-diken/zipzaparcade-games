// Sidestep Ruins: code-drawn stand-ins for the ten images (docs/CONTRACTS.md section 5).
// Each one is a flat shape in its fallback colour, with a dark outline and one or two marks so the
// corridor still reads (and visibly scrolls) when assets/ is empty. Drawn once into small canvases.
import { ASSET_TABLE } from './assets.js';

const OUTLINE = '#1d150c';

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return [canvas, canvas.getContext('2d')];
}

function rng(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/** Lighten (amount > 0) or darken (amount < 0) a #rrggbb colour. */
function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.max(0, Math.min(255, Math.round(c + 255 * amount)));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

function outline(g, width = 8) {
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.lineWidth = width;
  g.strokeStyle = OUTLINE;
}

const DRAW = {
  floor(color) {
    const [c, g] = makeCanvas(256, 256);
    const r = rng(7);
    g.fillStyle = shade(color, -0.14);
    g.fillRect(0, 0, 256, 256);
    // two courses of two slabs, the second course offset by half a slab
    for (let row = 0; row < 2; row++) {
      for (let col = -1; col < 2; col++) {
        const x = col * 128 + (row ? 64 : 0);
        g.fillStyle = shade(color, (r() - 0.5) * 0.09);
        g.fillRect(x + 4, row * 128 + 4, 120, 120);
        g.fillStyle = shade(color, 0.07);
        g.fillRect(x + 4, row * 128 + 4, 120, 5);
      }
    }
    g.fillStyle = '#4c6b38';
    for (let i = 0; i < 26; i++) {
      const along = r() * 256;
      const size = 3 + r() * 6;
      if (i % 2) g.fillRect(along, (i % 4 < 2 ? 0 : 128) - size / 2, size * 2, size);
      else g.fillRect((i % 4 < 2 ? 64 : 128) - size / 2, along, size, size * 2);
    }
    return c;
  },

  wall(color) {
    const [c, g] = makeCanvas(256, 256);
    const r = rng(11);
    g.fillStyle = shade(color, -0.12);
    g.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 4; row++) {
      for (let col = -1; col < 2; col++) {
        const x = col * 128 + (row % 2 ? 64 : 0);
        g.fillStyle = shade(color, (r() - 0.5) * 0.08 + (row === 0 ? 0.05 : 0));
        g.fillRect(x + 3, row * 64 + 3, 122, 58);
      }
    }
    // a carved band, then two hanging vines
    g.fillStyle = shade(color, -0.07);
    g.fillRect(0, 70, 256, 8);
    g.strokeStyle = '#2f7d3a';
    g.lineWidth = 7;
    g.lineCap = 'round';
    for (const [x, len] of [[52, 150], [181, 105]]) {
      g.beginPath();
      g.moveTo(x, 0);
      g.bezierCurveTo(x + 16, len * 0.3, x - 16, len * 0.65, x + 4, len);
      g.stroke();
    }
    return c;
  },

  backdrop(color) {
    const [c, g] = makeCanvas(512, 288);
    g.fillStyle = color;
    g.fillRect(0, 0, 512, 288);
    const glow = g.createRadialGradient(256, 170, 8, 256, 170, 210);
    glow.addColorStop(0, 'rgba(232, 255, 190, 1)');
    glow.addColorStop(0.25, 'rgba(150, 214, 130, 0.85)');
    glow.addColorStop(0.6, 'rgba(60, 130, 80, 0.35)');
    glow.addColorStop(1, 'rgba(23, 48, 31, 0)');
    g.fillStyle = glow;
    g.fillRect(0, 0, 512, 288);
    return c;
  },

  runner(color) {
    const [c, g] = makeCanvas(192, 256);
    outline(g, 8);
    // legs and boots, mid-stride
    g.fillStyle = '#5a3b22';
    for (const [x, y] of [[66, 196], [104, 206]]) {
      g.beginPath();
      g.rect(x, y, 24, 42);
      g.stroke();
      g.fill();
    }
    // poncho
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(66, 84);
    g.lineTo(126, 84);
    g.lineTo(168, 196);
    g.lineTo(142, 184);
    g.lineTo(120, 204);
    g.lineTo(96, 186);
    g.lineTo(72, 204);
    g.lineTo(50, 184);
    g.lineTo(24, 196);
    g.closePath();
    g.stroke();
    g.fill();
    // red backpack
    g.fillStyle = '#d9382e';
    g.beginPath();
    g.roundRect(64, 98, 64, 70, 14);
    g.stroke();
    g.fill();
    g.fillStyle = '#a32820';
    g.fillRect(70, 126, 52, 7);
    // head from behind
    g.fillStyle = '#5b3a1e';
    g.beginPath();
    g.arc(96, 52, 34, 0, Math.PI * 2);
    g.stroke();
    g.fill();
    return c;
  },

  pillar(color) {
    const [c, g] = makeCanvas(128, 256);
    outline(g, 7);
    g.fillStyle = color;
    g.beginPath();                       // shaft with a broken top
    g.moveTo(28, 236);
    g.lineTo(28, 40);
    g.lineTo(46, 18);
    g.lineTo(60, 44);
    g.lineTo(78, 12);
    g.lineTo(100, 36);
    g.lineTo(100, 236);
    g.closePath();
    g.stroke();
    g.fill();
    g.fillStyle = shade(color, -0.12);
    g.fillRect(48, 50, 6, 176);
    g.fillRect(74, 50, 6, 176);
    g.fillStyle = '#e2582a';             // painted band
    g.fillRect(31, 112, 66, 26);
    g.fillStyle = color;                 // wide base
    g.beginPath();
    g.rect(8, 226, 112, 24);
    g.stroke();
    g.fill();
    return c;
  },

  boulder(color) {
    const [c, g] = makeCanvas(256, 256);
    outline(g, 10);
    g.fillStyle = color;
    g.beginPath();
    g.arc(128, 128, 116, 0, Math.PI * 2);
    g.stroke();
    g.fill();
    g.fillStyle = shade(color, 0.1);
    g.beginPath();
    g.arc(96, 92, 52, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#5d8a4a';             // moss
    g.beginPath();
    g.ellipse(176, 176, 44, 26, 0.6, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.ellipse(70, 190, 26, 15, -0.5, 0, Math.PI * 2);
    g.fill();
    g.lineWidth = 7;                     // crack: this is what shows the spin
    g.beginPath();
    g.moveTo(128, 20);
    g.lineTo(146, 76);
    g.lineTo(116, 118);
    g.lineTo(150, 160);
    g.stroke();
    return c;
  },

  vines(color) {
    const [c, g] = makeCanvas(256, 256);
    g.fillStyle = shade(color, -0.3);
    g.fillRect(0, 0, 256, 256);
    g.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const x = 22 + i * 42;
      const sway = i % 2 ? 18 : -18;
      for (const [width, style] of [[30, OUTLINE], [20, i % 2 ? shade(color, -0.08) : color]]) {
        g.lineWidth = width;
        g.strokeStyle = style;
        g.beginPath();
        g.moveTo(x, -10);
        g.bezierCurveTo(x + sway, 80, x - sway, 170, x + sway * 0.4, 266);
        g.stroke();
      }
    }
    g.fillStyle = '#e23b2e';             // thorns
    const r = rng(5);
    for (let i = 0; i < 16; i++) {
      const x = 14 + r() * 228;
      const y = 14 + r() * 228;
      g.beginPath();
      g.moveTo(x - 7, y + 6);
      g.lineTo(x + 7, y + 6);
      g.lineTo(x, y - 9);
      g.closePath();
      g.fill();
    }
    g.lineWidth = 10;
    g.strokeStyle = OUTLINE;
    g.strokeRect(5, 5, 246, 246);
    return c;
  },

  gate(color) {
    const [c, g] = makeCanvas(192, 288);
    outline(g, 9);
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(8, 8, 176, 274, 20);
    g.stroke();
    g.fill();
    g.fillStyle = shade(color, -0.1);
    g.fillRect(20, 216, 152, 10);
    g.fillRect(20, 44, 152, 8);
    g.fillStyle = '#ff5a1f';             // glowing eyes
    g.fillRect(40, 110, 42, 24);
    g.fillRect(110, 110, 42, 24);
    g.lineWidth = 10;                    // grumpy brows and mouth
    g.beginPath();
    g.moveTo(32, 84);
    g.lineTo(86, 104);
    g.moveTo(160, 84);
    g.lineTo(106, 104);
    g.moveTo(60, 190);
    g.quadraticCurveTo(96, 160, 132, 190);
    g.stroke();
    return c;
  },

  gem(color) {
    const [c, g] = makeCanvas(128, 128);
    g.lineJoin = 'round';
    g.lineWidth = 9;
    g.strokeStyle = '#0b5c73';
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(64, 8);
    g.lineTo(118, 52);
    g.lineTo(64, 120);
    g.lineTo(10, 52);
    g.closePath();
    g.stroke();
    g.fill();
    g.fillStyle = '#c9f8ff';
    g.beginPath();
    g.moveTo(64, 14);
    g.lineTo(104, 50);
    g.lineTo(24, 50);
    g.closePath();
    g.fill();
    return c;
  },

  bump(color) {
    // a low band across the road with dark warning stripes
    const [c, g] = makeCanvas(512, 48);
    g.fillStyle = color;
    g.fillRect(0, 0, 512, 48);
    g.fillStyle = OUTLINE;
    for (let x = -24; x < 512; x += 64) {
      g.beginPath();
      g.moveTo(x, 48);
      g.lineTo(x + 24, 0);
      g.lineTo(x + 52, 0);
      g.lineTo(x + 28, 48);
      g.closePath();
      g.fill();
    }
    g.fillStyle = shade(color, 0.18);
    g.fillRect(0, 0, 512, 5);
    g.fillStyle = OUTLINE;
    g.fillRect(0, 43, 512, 5);
    return c;
  },

  title(color) {
    const [c, g] = makeCanvas(16, 9);
    g.fillStyle = color;
    g.fillRect(0, 0, 16, 9);
    return c;
  },
};

/**
 * @param {string} id      which drawing
 * @param {string} [color] fallback colour, when a theme gives its own
 * @returns {HTMLCanvasElement} placeholder for one of the asset ids
 */
export function drawPlaceholder(id, color) {
  const spec = ASSET_TABLE[id];
  if (!spec || !DRAW[id]) throw new Error(`Unknown asset id: ${id}`);
  return DRAW[id](color || spec.color);
}

/** Soft dark blob for the shadow under the runner. */
export function drawShadow() {
  const [c, g] = makeCanvas(64, 64);
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.6)');
  grad.addColorStop(0.6, 'rgba(0, 0, 0, 0.4)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}
