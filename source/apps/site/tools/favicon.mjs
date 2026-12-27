// The favicon: the orb seen straight on, as a still dot matrix. One dot in the middle, a ring of 6 and
// a ring of 12, smaller towards the edge as on a sphere. The Honey stops run from top left to bottom right.
const STOPS = [[255, 181, 74], [255, 122, 89], [194, 53, 111]];
// Few, large, evenly spaced dots: at 16 px a finer matrix washes out on a grey or dark tab strip.
const RINGS = [{ n: 1, at: 0, r: 3.1 }, { n: 6, at: 7.1, r: 2.9 }, { n: 12, at: 13.3, r: 2.3 }];

export function faviconSvg() {
  const C = 16;
  const dots = RINGS.flatMap(({ n, at, r }) => Array.from({ length: n }, (_, k) => {
    const turn = (2 * Math.PI * k) / n + Math.PI / 12;
    const x = at * Math.cos(turn), y = at * Math.sin(turn);
    const m = Math.min(1, Math.max(0, (x + y) / 36 + 0.5));
    const [a, b] = m < 0.5 ? [STOPS[0], STOPS[1]] : [STOPS[1], STOPS[2]];
    const u = m < 0.5 ? m * 2 : (m - 0.5) * 2;
    const hex = a.map((v, i) => Math.round(v + (b[i] - v) * u).toString(16).padStart(2, '0')).join('');
    return `<circle cx="${(C + x).toFixed(1)}" cy="${(C + y).toFixed(1)}" r="${r}" fill="#${hex}"/>`;
  }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${dots.join('')}</svg>`;
}

export function faviconDataUri() {
  const svg = faviconSvg();
  return 'data:image/svg+xml,' + encodeURIComponent(svg).replace(/%20/g, ' ').replace(/%3D/g, '=').replace(/%3A/g, ':').replace(/%2F/g, '/').replace(/%22/g, "'");
}
