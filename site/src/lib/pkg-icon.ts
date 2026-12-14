export type PackagePalette = 'sky' | 'indigo' | 'emerald' | 'amber' | 'rose' | 'teal';

export interface PackageIconSpec {
  palette: PackagePalette;
  motif: number;
  monogram: string;
}

const PALETTES: readonly PackagePalette[] = ['sky', 'indigo', 'emerald', 'amber', 'rose', 'teal'];

const CATEGORY_PALETTE_BIAS: Record<string, PackagePalette> = {
  story: 'indigo',
  theme: 'amber',
  media: 'rose',
  i18n: 'teal',
  gameplay: 'emerald',
  command: 'sky',
  codec: 'teal',
  editor: 'amber',
  utility: 'sky',
  bundle: 'indigo',
};

function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function getPackageIconSpec(id: string, kind: string, category: string): PackageIconSpec {
  const h = hashSeed(`${id}:${kind}:${category}`);
  const preferred = CATEGORY_PALETTE_BIAS[category];
  const palette = preferred && (h & 1) === 0 ? preferred : PALETTES[h % PALETTES.length];
  const motif = (h >>> 4) % 6;

  const parts = String(id).split(/[.-]+/).filter(Boolean);
  const tail = parts[parts.length - 1] ?? id;
  const head = parts[0] ?? id;
  const c1 = (tail[0] ?? 'W').toUpperCase().replace(/[^A-Z0-9]/g, 'W');
  const c2 = (head[0] ?? 'X').toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const monogram = `${c1}${c2}`;

  return { palette, motif, monogram };
}

interface SvgShape {
  tag: 'path' | 'rect' | 'circle' | 'polygon';
  attrs: Record<string, string>;
}

const MOTIF_SHAPES: readonly (readonly SvgShape[])[] = [
  // 0: Layered Folio Pages (narrative / story)
  [
    { tag: 'rect', attrs: { x: '14', y: '12', width: '28', height: '38', rx: '5', class: 'pkg-svg-fill-soft' } },
    { tag: 'rect', attrs: { x: '22', y: '16', width: '28', height: '38', rx: '5', class: 'pkg-svg-stroke' } },
    { tag: 'path', attrs: { d: 'M29 27h14M29 34h14M29 41h9', class: 'pkg-svg-stroke' } },
  ],
  // 1: Octagonal Jewel / Lens (theme / skin)
  [
    { tag: 'polygon', attrs: { points: '32,11 49,21 49,43 32,53 15,43 15,21', class: 'pkg-svg-fill-soft' } },
    { tag: 'polygon', attrs: { points: '32,14 46,22 46,42 32,50 18,42 18,22', class: 'pkg-svg-stroke' } },
    { tag: 'circle', attrs: { cx: '32', cy: '32', r: '7', class: 'pkg-svg-stroke' } },
  ],
  // 2: Interlocked Hex Modules (plugin / codec)
  [
    { tag: 'rect', attrs: { x: '13', y: '18', width: '20', height: '20', rx: '5', class: 'pkg-svg-fill-soft' } },
    { tag: 'rect', attrs: { x: '31', y: '26', width: '20', height: '20', rx: '5', class: 'pkg-svg-stroke' } },
    { tag: 'path', attrs: { d: 'M23 18v-4h18v12M41 46v4H23V38', class: 'pkg-svg-stroke' } },
  ],
  // 3: Compass Star (expedition / gameplay)
  [
    { tag: 'circle', attrs: { cx: '32', cy: '32', r: '18', class: 'pkg-svg-fill-soft' } },
    { tag: 'polygon', attrs: { points: '32,14 37,27 50,32 37,37 32,50 27,37 14,32 27,27', class: 'pkg-svg-stroke' } },
    { tag: 'circle', attrs: { cx: '32', cy: '32', r: '3.5', class: 'pkg-svg-fill-solid' } },
  ],
  // 4: Wave Ribbon / Audio-Visual Stage (media / rig)
  [
    { tag: 'rect', attrs: { x: '12', y: '16', width: '40', height: '32', rx: '7', class: 'pkg-svg-fill-soft' } },
    { tag: 'path', attrs: { d: 'M18 36c4-9 8-9 12 0s8 9 14-8', class: 'pkg-svg-stroke' } },
    { tag: 'circle', attrs: { cx: '44', cy: '25', r: '3', class: 'pkg-svg-fill-solid' } },
  ],
  // 5: Precision Workbench Cube (mod / bundle / bridge)
  [
    { tag: 'polygon', attrs: { points: '32,13 50,23 50,41 32,51 14,41 14,23', class: 'pkg-svg-fill-soft' } },
    { tag: 'path', attrs: { d: 'M32 13v38M14 23l18 10 18-10', class: 'pkg-svg-stroke' } },
  ],
];

const SVG_NS = 'http://www.w3.org/2000/svg';

export function getPackageMotifShapes(motif: number): readonly SvgShape[] {
  return MOTIF_SHAPES[Math.abs(motif) % MOTIF_SHAPES.length];
}

export function createPackageIconElement(
  id: string,
  kind: string,
  category: string,
  sizeClass = '',
): HTMLElement {
  const spec = getPackageIconSpec(id, kind, category);
  const wrap = document.createElement('div');
  wrap.className = ['pkg-icon', `pkg-icon--${spec.palette}`, sizeClass].filter(Boolean).join(' ');
  wrap.setAttribute('aria-hidden', 'true');

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('fill', 'none');
  svg.classList.add('pkg-icon-svg');

  for (const shape of getPackageMotifShapes(spec.motif)) {
    const el = document.createElementNS(SVG_NS, shape.tag);
    for (const [k, v] of Object.entries(shape.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }

  const badge = document.createElement('span');
  badge.className = 'pkg-icon-mono';
  badge.textContent = spec.monogram;

  wrap.append(svg, badge);
  return wrap;
}

export function renderPackageIconSvgInner(spec: PackageIconSpec): string {
  return getPackageMotifShapes(spec.motif)
    .map(shape => {
      const attrStr = Object.entries(shape.attrs)
        .map(([k, v]) => `${k}="${v}"`)
        .join(' ');
      return `<${shape.tag} ${attrStr}></${shape.tag}>`;
    })
    .join('');
}

export const CATEGORY_ICON_PATHS: Record<string, readonly string[]> = {
  story: ['M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21V5.5Z', 'M8 7h8M8 11h6'],
  theme: ['M12 3a9 9 0 1 0 0 18 2.5 2.5 0 0 0 2.5-2.5c0-1.1-.7-1.9-.7-2.8 0-.9.8-1.7 2.2-1.7H18a3 3 0 0 0 3-3A8 8 0 0 0 12 3Z', 'M7.5 10.5h.01M10.5 7.5h.01M14.5 7.5h.01'],
  media: ['M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z', 'M8 15l3-3 3 3 2-2 2 2', 'M9 9h.01'],
  i18n: ['M4 6h10M9 4v2m0 0c0 4.5-2.2 7.5-5 9.5M6 10c1.4 2 3.3 3.6 5.5 4.5', 'M13.5 19l3-7 3 7m-5-2h4'],
  gameplay: ['M6.5 9h11a3.5 3.5 0 0 1 3.4 4.2l-.7 3.2A2.5 2.5 0 0 1 17.8 18H16l-1.5-2h-5L8 18H6.2a2.5 2.5 0 0 1-2.4-1.6l-.7-3.2A3.5 3.5 0 0 1 6.5 9Z', 'M8 13h2m-1-1v2m6-.5h.01m2-1h.01'],
  command: ['M7 8l4 4-4 4', 'M13 16h4', 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5Z'],
  codec: ['M9 4h6v4h4v6h-4v4H9v-4H5V8h4V4Z', 'M10 10h4v4h-4z'],
  editor: ['M12 20h8M15.5 4.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 10.5-10.5Z'],
  utility: ['M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.3 2.3-2-2 2.3-2.3Z'],
  bundle: ['M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3Z', 'M12 12l8-4.5M12 12v9M12 12L4 7.5'],
};

export const KIND_ICON_PATHS: Record<string, readonly string[]> = {
  all: ['M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'],
  datapack: ['M5 4h10l4 4v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z', 'M8 12h8M8 16h5'],
  resourcepack: ['M12 3l8 4.5-8 4.5-8-4.5L12 3Z', 'M4 12l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5'],
  plugin: ['M9 3v3H6a2 2 0 0 0-2 2v3h2.5a2 2 0 1 1 0 4H4v3a2 2 0 0 0 2 2h3v-2.5a2 2 0 1 1 4 0V20h3a2 2 0 0 0 2-2v-3h-2.5a2 2 0 1 1 0-4H18V8a2 2 0 0 0-2-2h-3V3H9Z'],
  mod: ['M12 3l7 4v10l-7 4-7-4V7l7-4Z', 'M12 8v8M8 12h8'],
  bundle: ['M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v3H4V7Z', 'M5 10h14v8a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-8Z', 'M10 14h4'],
};

export const ENV_ICON_PATHS: Record<string, readonly string[]> = {
  browser: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M3.6 9h16.8M3.6 15h16.8M12 3c2.4 2.6 3.6 5.6 3.6 9s-1.2 6.4-3.6 9M12 3c-2.4 2.6-3.6 5.6-3.6 9s1.2 6.4 3.6 9'],
  desktop: ['M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5Z', 'M8 21h8M12 17v4'],
};

export function createSmallIconSvg(paths: readonly string[], className = 'inline-icon'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add(className);
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}
