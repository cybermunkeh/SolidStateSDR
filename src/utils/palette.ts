import { PaletteName } from '../types';

interface PaletteStop {
  position: number;
  rgb: [number, number, number];
}

const PALETTES: Record<PaletteName, PaletteStop[]> = {
 fosphor: [
  { position: 0.00, rgb: [1, 2, 8] },

  // Rauschboden und schwächste Signale
  { position: 0.05, rgb: [0, 8, 35] },
  { position: 0.12, rgb: [0, 25, 90] },
  { position: 0.20, rgb: [0, 65, 165] },

  // Schwache bis mittlere Signale
  { position: 0.30, rgb: [0, 145, 225] },
  { position: 0.40, rgb: [0, 220, 225] },
  { position: 0.50, rgb: [20, 245, 155] },

  // Deutlich sichtbare Signale
  { position: 0.59, rgb: [105, 255, 75] },
  { position: 0.67, rgb: [225, 255, 35] },

  // Starke Signale
  { position: 0.75, rgb: [255, 205, 20] },
  { position: 0.83, rgb: [255, 115, 20] },
  { position: 0.90, rgb: [255, 35, 25] },

  // Sehr starke Signale und Übersteuerung
  { position: 0.96, rgb: [255, 20, 130] },
  { position: 1.00, rgb: [255, 255, 255] }
],
  inferno: [
    { position: 0.0, rgb: [0, 0, 4] },
    { position: 0.15, rgb: [31, 12, 72] },
    { position: 0.35, rgb: [85, 15, 109] },
    { position: 0.55, rgb: [136, 34, 106] },
    { position: 0.72, rgb: [186, 74, 72] },
    { position: 0.86, rgb: [227, 132, 46] },
    { position: 1.0, rgb: [252, 255, 164] }
  ],
  icefire: [
    { position: 0.0, rgb: [0, 6, 18] },
    { position: 0.16, rgb: [0, 38, 102] },
    { position: 0.34, rgb: [0, 126, 178] },
    { position: 0.5, rgb: [55, 206, 212] },
    { position: 0.68, rgb: [230, 230, 230] },
    { position: 0.84, rgb: [255, 134, 45] },
    { position: 1.0, rgb: [255, 40, 20] }
  ]
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function buildPaletteTexture(name: PaletteName, size = 256): Uint8Array {
  const stops = PALETTES[name];
  const out = new Uint8Array(size * 3);

  for (let i = 0; i < size; i += 1) {
    const x = i / (size - 1);
    let left = stops[0];
    let right = stops[stops.length - 1];

    for (let j = 1; j < stops.length; j += 1) {
      if (x <= stops[j].position) {
        left = stops[j - 1];
        right = stops[j];
        break;
      }
    }

    const span = Math.max(1e-6, right.position - left.position);
    const t = (x - left.position) / span;

    out[i * 3 + 0] = Math.round(lerp(left.rgb[0], right.rgb[0], t));
    out[i * 3 + 1] = Math.round(lerp(left.rgb[1], right.rgb[1], t));
    out[i * 3 + 2] = Math.round(lerp(left.rgb[2], right.rgb[2], t));
  }

  return out;
}
