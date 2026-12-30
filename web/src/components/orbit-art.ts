// Fixed seeds keep the same planets and sky when a session is selected or filtered.
// Callers draw these canvases onto their own surfaces. Only six textures are cached.
const palettes = [
  ['091030', '163990', '377afa', '7fe5ff', 'e1faff'],
  ['052333', '076460', '20b095', '86f8cf', 'eefffc'],
  ['361524', 'a1422c', 'ee8650', 'ffd38d', 'fff8e0'],
  ['1f1049', '5b39ab', '9c76f9', 'efbbff', 'fff2ff'],
  ['361830', '932663', 'e56088', 'ffc0bb', 'ffe9de'],
  ['0b2145', '145586', '42b5d5', '9cedff', 'f2fdff'],
];

const planets = new Map<number, HTMLCanvasElement>();
let sky: HTMLCanvasElement | undefined;

function random(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function turbulence(rand: () => number) {
  const grid = Float64Array.from({ length: 65536 }, rand);
  function noise(x: number, y: number) {
    const u = Math.floor(x), v = Math.floor(y);
    let a = x - u, b = y - v;
    a = a * a * (3 - 2 * a);
    b = b * b * (3 - 2 * b);
    const k = (v * 256 + u) & 65535;
    return (grid[k]! * (1 - a) + grid[(k + 1) & 65535]! * a) * (1 - b)
      + (grid[(k + 256) & 65535]! * (1 - a) + grid[(k + 257) & 65535]! * a) * b;
  }

  return (x: number, y: number) => {
    let sum = 0;
    for (let i = 0, weight = 0.53; i < 6; i++, weight *= 0.5) {
      sum += noise(x, y) * weight;
      const next = 1.62 * x - 1.31 * y;
      y = 1.31 * x + 1.62 * y;
      x = next;
    }
    return sum;
  };
}

export function globe(index: number): HTMLCanvasElement {
  const variant = index % palettes.length;
  const cached = planets.get(variant);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  const size = 224;
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return canvas;
  const image = context.createImageData(size, size);
  const rand = random(404 + variant);
  const noise = turbulence(rand);
  const colors = palettes[variant]!.map(hex =>
    [0, 2, 4].map(start => parseInt(hex.slice(start, start + 2), 16)),
  );

  for (let i = 0; i < size * size; i++) {
    const x = ((i % size) + 0.5) * 2 / size - 1;
    const y = (Math.floor(i / size) + 0.5) * 2 / size - 1;
    const depth = 1 - x * x - y * y;
    if (depth < 0) continue;
    const z = Math.sqrt(depth);
    // Project the sphere, then warp the bands with two layers of turbulence.
    const u = (x + y * 0.3) / (z + 0.89) * 3;
    const v = (y - x * 0.3) / (z + 0.89) * 3;
    const t = noise(u, v);
    const m = noise(1.43 * u + 3 * t, 2 * v + 3.7 * t);
    const g = noise(u * 2 + 2 * m, v * (variant % 2 ? 7 : 3) + 4 * m + 2 * t);
    const texture = (m * 0.48 + g * 0.67 + t * 0.14 - 0.59) * 1.6
      + Math.sin((v + m + g * 0.2) * 24) * 0.028;
    const light = Math.max(0, Math.min(1, -0.53 * x - 0.7 * y + 0.39 * z + 0.18));
    const rim = (1 - z) ** 3;
    const value = 4 * Math.max(0, Math.min(0.999, light * (0.54 + texture * 0.91)
      + 0.07 + rim * (0.36 + 0.44 * light) + (rand() - 0.5) * 0.045));
    const stop = Math.floor(value);
    const blend = value - stop;
    for (let c = 0; c < 3; c++) {
      image.data[i * 4 + c] = colors[stop]![c]! * (1 - blend) + colors[stop + 1]![c]! * blend;
    }
    image.data[i * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  planets.set(variant, canvas);
  return canvas;
}

export function space(): HTMLCanvasElement {
  if (sky) return sky;
  const canvas = document.createElement('canvas');
  canvas.width = 1800;
  canvas.height = 960;
  const context = canvas.getContext('2d');
  if (!context) return canvas;
  const rand = random(8707);
  for (let i = 0; i < 22000; i++) {
    const x = rand() * 1800;
    const y = i < 18500
      ? 650 - x * 0.21 + 130 * Math.sin(x / 260 + 1) + (rand() + rand() + rand() - 1.5) * 330
      : rand() * 960;
    const radius = rand() ** 9 * 1.35 + 0.32;
    const color = rand() < 0.3 ? '192,180,255' : '173,219,255';
    context.fillStyle = `rgba(${color},${rand() ** 3 * (i < 18500 ? 0.33 : 0.92) + 0.06})`;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
  for (let i = 0; i < 33; i++) {
    const x = rand() * 1800, y = rand() * 960, r = rand() * 7 + 3;
    context.fillStyle = '#cee6ff92';
    context.fillRect(x - 0.65, y - r, 0.95, 2 * r);
    context.fillRect(x - r, y - 0.65, 2 * r, 0.95);
    context.fillStyle = 'white';
    context.fillRect(x - 1, y - 1, 2, 2);
  }
  sky = canvas;
  return canvas;
}
