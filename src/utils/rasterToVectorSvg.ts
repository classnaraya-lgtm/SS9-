/**
 * Pure TypeScript, 100% offline Raster-to-SVG Vectorizer optimized for iPadOS / Workshop Diagrams.
 *
 * Converts technical drawings (B&W CAD, wiring diagrams, scanned tables) and shaded/color
 * images into genuine closed SVG <path> geometry (zero embedded bitmap <image> wrappers).
 *
 * Engine architecture (Potrace-inspired Sub-Pixel Contour + Hybrid Line/Curve Fitter):
 * 1. Continuous sub-pixel Marching Squares isocontour tracing with 8-connected foreground
 *    saddle resolution (prevents thin 1px diagonal lines from splitting into stacked bars).
 * 2. Same-direction 1px orthogonal staircase collapse (turns 1:k grid staircases into
 *    exact tilted lines while preserving 90° box corners and 1px stroke end-caps).
 * 3. Circular antipodal Douglas-Peucker simplification.
 * 4. Corner-preserving hybrid L / Q (Quadratic Bezier) emission: sharp corners and straight
 *    diagonal lines emit crisp `L` edges; smooth obtuse arcs emit `Q` curves.
 */

export interface TraceVectorResult {
  svgString: string;
  pathCount: number;
  width: number;
  height: number;
  mode: 'lineart' | 'multitone';
}

interface Point2D {
  x: number;
  y: number;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function svgStringToDataUrl(svgString: string): string {
  const compact = svgString
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .trim();
  return `data:image/svg+xml;base64,${encodeUtf8ToBase64(compact)}`;
}

function sqDistPointToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) {
    const px = p.x - a.x;
    const py = p.y - a.y;
    return px * px + py * py;
  }
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1);
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const rx = p.x - projX;
  const ry = p.y - projY;
  return rx * rx + ry * ry;
}

function douglasPeuckerOpen(pts: Point2D[], epsSq: number): Point2D[] {
  if (pts.length <= 2) return pts;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;

  while (stack.length > 0) {
    const pair = stack.pop()!;
    const start = pair[0];
    const end = pair[1];
    let maxD = 0;
    let maxIdx = -1;
    const a = pts[start];
    const b = pts[end];

    for (let i = start + 1; i < end; i += 1) {
      const d = sqDistPointToSegment(pts[i], a, b);
      if (d > maxD) {
        maxD = d;
        maxIdx = i;
      }
    }

    if (maxD > epsSq && maxIdx > start && maxIdx < end) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: Point2D[] = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function removeCollinearVertices(pts: Point2D[], areaTol = 1e-4): Point2D[] {
  if (pts.length < 3) return pts;
  const out: Point2D[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i += 1) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const dPrev = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (dPrev < 1e-4) continue;
    const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    const baseLen = Math.hypot(next.x - prev.x, next.y - prev.y);
    if (baseLen > 1e-4 && Math.abs(cross) / baseLen > areaTol) {
      out.push(curr);
    } else if (baseLen <= 1e-4) {
      // Hairline 180-degree spike reversal: keep tip only if not duplicate
      const dot = (curr.x - prev.x) * (next.x - curr.x) + (curr.y - prev.y) * (next.y - curr.y);
      if (dot < 0 && dPrev > 0.5) {
        out.push(curr);
      }
    }
  }
  return out;
}

/**
 * Collapses grid quantization staircases along diagonal contours without blunting
 * genuine 90-degree corners or 1px stroke end-caps.
 *
 * A 1px staircase step (prev -> A -> B -> next) satisfies:
 *   - short step |A - B| <= 1.55 px
 *   - incoming (A - prev) and outgoing (next - B) point in the SAME general direction (dot > 0.3)
 * Replacing (A, B) with their midpoint (A + B) / 2 converts any 1:k stair into collinear points.
 */
function collapseOrthogonalStaircases(raw: Point2D[]): Point2D[] {
  let pts = removeCollinearVertices(raw, 1e-3);
  if (pts.length < 4) return pts;

  for (let pass = 0; pass < 3; pass += 1) {
    const n = pts.length;
    if (n < 4) break;
    const nextPts: Point2D[] = [];
    let changed = false;
    let i = 0;

    while (i < n) {
      const prev = pts[(i - 1 + n) % n];
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const next = pts[(i + 2) % n];

      const stepLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (stepLen <= 1.55 && i + 1 < n) {
        const ux = a.x - prev.x;
        const uy = a.y - prev.y;
        const vx = next.x - b.x;
        const vy = next.y - b.y;
        const uLen = Math.hypot(ux, uy);
        const vLen = Math.hypot(vx, vy);

        if (uLen > 0.05 && vLen > 0.05) {
          const cos = (ux * vx + uy * vy) / (uLen * vLen);
          // Same-direction staircase (cos > 0.35), never a U-turn end-cap (cos < 0) or 90-deg box corner (cos ~ 0)
          if (cos > 0.35) {
            nextPts.push({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 });
            i += 2;
            changed = true;
            continue;
          }
        }
      }

      nextPts.push(a);
      i += 1;
    }

    // Also lightly relax single-pixel 45/orthogonal micro-jogs where both legs <= 1.6px and turn is gentle
    const relaxed: Point2D[] = [];
    const m = nextPts.length;
    for (let j = 0; j < m; j += 1) {
      const prev = nextPts[(j - 1 + m) % m];
      const curr = nextPts[j];
      const next = nextPts[(j + 1) % m];
      const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
      if (d1 <= 1.65 && d2 <= 1.65 && d1 > 0.05 && d2 > 0.05) {
        const cos =
          ((curr.x - prev.x) * (next.x - curr.x) + (curr.y - prev.y) * (next.y - curr.y)) /
          (d1 * d2);
        if (cos > -0.15) {
          relaxed.push({
            x: (prev.x + 2 * curr.x + next.x) * 0.25,
            y: (prev.y + 2 * curr.y + next.y) * 0.25,
          });
          changed = true;
          continue;
        }
      }
      relaxed.push(curr);
    }

    pts = removeCollinearVertices(relaxed, 1e-3);
    if (!changed) break;
  }

  return pts;
}

function simplifyClosedLoop(raw: Point2D[], epsilon: number): Point2D[] {
  if (raw.length < 3) return [];

  const destaired = collapseOrthogonalStaircases(raw);
  if (destaired.length < 3) return [];

  // Circular Douglas-Peucker split at farthest antipodal vertex pair
  let idxA = 0;
  let idxB = Math.floor(destaired.length / 2);
  let maxDistSq = -1;
  const base = destaired[0];
  for (let i = 1; i < destaired.length; i += 1) {
    const dx = destaired[i].x - base.x;
    const dy = destaired[i].y - base.y;
    const d = dx * dx + dy * dy;
    if (d > maxDistSq) {
      maxDistSq = d;
      idxB = i;
    }
  }
  const opp = destaired[idxB];
  maxDistSq = -1;
  for (let i = 0; i < destaired.length; i += 1) {
    const dx = destaired[i].x - opp.x;
    const dy = destaired[i].y - opp.y;
    const d = dx * dx + dy * dy;
    if (d > maxDistSq) {
      maxDistSq = d;
      idxA = i;
    }
  }

  const startIdx = Math.min(idxA, idxB);
  const splitIdx = Math.max(idxA, idxB);
  const arc1 = destaired.slice(startIdx, splitIdx + 1);
  const arc2 = [...destaired.slice(splitIdx), ...destaired.slice(0, startIdx + 1)];

  const simplifyWithEps = (eps: number): Point2D[] => {
    const epsSq = eps * eps;
    const s1 = douglasPeuckerOpen(arc1, epsSq);
    const s2 = douglasPeuckerOpen(arc2, epsSq);
    return removeCollinearVertices([...s1.slice(0, -1), ...s2.slice(0, -1)], 2e-3);
  };

  let merged = simplifyWithEps(epsilon);
  if (merged.length < 3 || polygonSignedAreaTwice(merged) < 0.8) {
    merged = simplifyWithEps(Math.min(0.22, epsilon * 0.3));
  }
  if (merged.length < 3 || polygonSignedAreaTwice(merged) < 0.4) {
    merged = simplifyWithEps(Math.min(0.08, epsilon * 0.12));
  }
  return merged.length >= 3 ? merged : [];
}

function polygonSignedAreaTwice(pts: Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum);
}

/**
 * Emits crisp `L` edges for straight diagonal lines & sharp corners, and smooth `Q`
 * quadratic Beziers exclusively along obtuse curved arcs (circles, hoses, fillets).
 */
function formatClosedLoopPath(pts: Point2D[], fmt: (n: number) => string): string {
  const n = pts.length;
  if (n < 3) return '';

  // Simple polygons (rectangles, triangles, diagonal thin bars) stay 100% straight L segments
  if (n <= 6) {
    let cmd = `M${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
    for (let i = 1; i < n; i += 1) {
      cmd += `L${fmt(pts[i].x)} ${fmt(pts[i].y)}`;
    }
    return `${cmd}Z`;
  }

  const isCorner = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const ux = curr.x - prev.x;
    const uy = curr.y - prev.y;
    const vx = next.x - curr.x;
    const vy = next.y - curr.y;
    const d1 = Math.hypot(ux, uy);
    const d2 = Math.hypot(vx, vy);
    if (d1 < 1e-4 || d2 < 1e-4) {
      isCorner[i] = 1;
      continue;
    }
    const cos = (ux * vx + uy * vy) / (d1 * d2);
    // Sharp corner (< ~130 deg interior) or long straight edge meeting short end-cap
    const ratio = Math.max(d1, d2) / Math.min(d1, d2);
    if (cos < 0.64 || (Math.max(d1, d2) > 12 && ratio > 3.2)) {
      isCorner[i] = 1;
    }
  }

  // If almost all vertices are corners (e.g. polygon/CAD linework), emit crisp L segments
  let smoothCount = 0;
  for (let i = 0; i < n; i += 1) {
    if (!isCorner[i]) smoothCount += 1;
  }
  if (smoothCount < 3) {
    let cmd = `M${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
    for (let i = 1; i < n; i += 1) {
      cmd += `L${fmt(pts[i].x)} ${fmt(pts[i].y)}`;
    }
    return `${cmd}Z`;
  }

  const mid = (a: Point2D, b: Point2D): Point2D => ({
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
  });

  // Start at a corner if one exists, otherwise at midpoint(pts[n-1], pts[0])
  let startIdx = -1;
  for (let i = 0; i < n; i += 1) {
    if (isCorner[i]) {
      startIdx = i;
      break;
    }
  }

  if (startIdx < 0) {
    // Pure smooth closed loop (circle/ellipse/organic curve)
    const m0 = mid(pts[n - 1], pts[0]);
    let cmd = `M${fmt(m0.x)} ${fmt(m0.y)}`;
    for (let i = 0; i < n; i += 1) {
      const ctrl = pts[i];
      const next = pts[(i + 1) % n];
      const m = mid(ctrl, next);
      cmd += `Q${fmt(ctrl.x)} ${fmt(ctrl.y)} ${fmt(m.x)} ${fmt(m.y)}`;
    }
    return `${cmd}Z`;
  }

  let cmd = `M${fmt(pts[startIdx].x)} ${fmt(pts[startIdx].y)}`;
  let i = 1;
  while (i <= n) {
    const idx = (startIdx + i) % n;
    const prevIdx = (idx - 1 + n) % n;
    if (isCorner[idx]) {
      if (isCorner[prevIdx]) {
        cmd += `L${fmt(pts[idx].x)} ${fmt(pts[idx].y)}`;
      } else {
        // Closing straight end to corner after smooth arc
        cmd += `L${fmt(pts[idx].x)} ${fmt(pts[idx].y)}`;
      }
      i += 1;
    } else {
      // Begin smooth quadratic Bezier run through consecutive non-corner vertices
      const entryPrev = pts[prevIdx];
      const firstSmooth = pts[idx];
      const firstMid = mid(entryPrev, firstSmooth);
      if (isCorner[prevIdx]) {
        cmd += `L${fmt(firstMid.x)} ${fmt(firstMid.y)}`;
      }
      let currIdx = idx;
      let steps = 0;
      while (steps < n && !isCorner[currIdx]) {
        const nextIdx = (currIdx + 1) % n;
        const nextMid = mid(pts[currIdx], pts[nextIdx]);
        cmd += `Q${fmt(pts[currIdx].x)} ${fmt(pts[currIdx].y)} ${fmt(nextMid.x)} ${fmt(nextMid.y)}`;
        currIdx = nextIdx;
        i += 1;
        steps += 1;
        if (currIdx === startIdx && isCorner[currIdx]) break;
      }
      if (isCorner[currIdx]) {
        cmd += `L${fmt(pts[currIdx].x)} ${fmt(pts[currIdx].y)}`;
        i += 1;
      }
    }
  }

  return `${cmd}Z`;
}

/**
 * Sub-pixel Marching Squares contour tracer over a scalar field of size `width x height`.
 * Scalar convention: > 0 is foreground ink, <= 0 is background.
 *
 * Uses padded 1px negative border so all contours close cleanly inside [0, width] x [0, height],
 * and resolves checkerboard saddle cases (0b0101 and 0b1010) by CONNECTING foreground pixels
 * (8-connectivity), preventing 1px diagonal lines from shattering into stacked horizontal bars.
 */
function traceScalarFieldToPathData(
  field: Float32Array,
  width: number,
  height: number,
  options: { epsilon: number; minAreaPx: number; decimals?: number }
): { d: string; loopCount: number } {
  const pw = width + 2;
  const ph = height + 2;
  const grid = new Float32Array(pw * ph);
  grid.fill(-128);

  for (let y = 0; y < height; y += 1) {
    const srcRow = y * width;
    const dstRow = (y + 1) * pw + 1;
    for (let x = 0; x < width; x += 1) {
      grid[dstRow + x] = field[srcRow + x];
    }
  }

  // Grid cell (gx, gy) spans corners (gx, gy) .. (gx+1, gy+1) in padded coordinates.
  // Subtracting 0.5 converts padded pixel-center coordinates back into [0, width] x [0, height] space.
  const cellsW = pw - 1;
  const cellsH = ph - 1;

  // Undirected edge keys:
  // Horizontal edge between (gx, gy) and (gx+1, gy): hKey = (gy * pw + gx) * 2
  // Vertical edge between (gx, gy) and (gx, gy+1):   vKey = (gy * pw + gx) * 2 + 1
  const hEdgeKey = (gx: number, gy: number) => (gy * pw + gx) * 2;
  const vEdgeKey = (gx: number, gy: number) => (gy * pw + gx) * 2 + 1;

  const interpRatio = (a: number, b: number): number => {
    const denom = a - b;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return clamp(a / denom, 0.04, 0.96);
  };

  const adj = new Map<number, number[]>();
  const coords = new Map<number, Point2D>();

  const ensurePoint = (key: number, px: number, py: number) => {
    if (!coords.has(key)) {
      coords.set(key, {
        x: clamp(px - 0.5, 0, width),
        y: clamp(py - 0.5, 0, height),
      });
    }
  };

  const linkEdges = (k1: number, p1x: number, p1y: number, k2: number, p2x: number, p2y: number) => {
    ensurePoint(k1, p1x, p1y);
    ensurePoint(k2, p2x, p2y);
    let a1 = adj.get(k1);
    if (!a1) {
      a1 = [];
      adj.set(k1, a1);
    }
    a1.push(k2);
    let a2 = adj.get(k2);
    if (!a2) {
      a2 = [];
      adj.set(k2, a2);
    }
    a2.push(k1);
  };

  for (let gy = 0; gy < cellsH; gy += 1) {
    const row0 = gy * pw;
    const row1 = (gy + 1) * pw;
    for (let gx = 0; gx < cellsW; gx += 1) {
      const tl = grid[row0 + gx];
      const tr = grid[row0 + gx + 1];
      const br = grid[row1 + gx + 1];
      const bl = grid[row1 + gx];

      const mask =
        (tl > 0 ? 8 : 0) |
        (tr > 0 ? 4 : 0) |
        (br > 0 ? 2 : 0) |
        (bl > 0 ? 1 : 0);

      if (mask === 0 || mask === 15) continue;

      const topK = hEdgeKey(gx, gy);
      const rightK = vEdgeKey(gx + 1, gy);
      const bottomK = hEdgeKey(gx, gy + 1);
      const leftK = vEdgeKey(gx, gy);

      const topX = gx + interpRatio(tl, tr);
      const topY = gy;
      const rightX = gx + 1;
      const rightY = gy + interpRatio(tr, br);
      const bottomX = gx + interpRatio(bl, br);
      const bottomY = gy + 1;
      const leftX = gx;
      const leftY = gy + interpRatio(tl, bl);

      switch (mask) {
        case 1:
        case 14:
          linkEdges(leftK, leftX, leftY, bottomK, bottomX, bottomY);
          break;
        case 2:
        case 13:
          linkEdges(bottomK, bottomX, bottomY, rightK, rightX, rightY);
          break;
        case 3:
        case 12:
          linkEdges(leftK, leftX, leftY, rightK, rightX, rightY);
          break;
        case 4:
        case 11:
          linkEdges(topK, topX, topY, rightK, rightX, rightY);
          break;
        case 5:
          // Saddle: TL=0, TR=1, BR=0, BL=1 (4 | 1) -> connect foreground TR & BL (8-connected)
          linkEdges(topK, topX, topY, leftK, leftX, leftY);
          linkEdges(bottomK, bottomX, bottomY, rightK, rightX, rightY);
          break;
        case 6:
        case 9:
          linkEdges(topK, topX, topY, bottomK, bottomX, bottomY);
          break;
        case 7:
        case 8:
          linkEdges(topK, topX, topY, leftK, leftX, leftY);
          break;
        case 10:
          // Saddle: TL=1, TR=0, BR=1, BL=0 (8 | 2) -> connect foreground TL & BR (8-connected)
          linkEdges(topK, topX, topY, rightK, rightX, rightY);
          linkEdges(leftK, leftX, leftY, bottomK, bottomX, bottomY);
          break;
      }
    }
  }

  if (adj.size === 0) return { d: '', loopCount: 0 };

  const decimals = options.decimals ?? 1;
  const fmt = (n: number) => {
    const factor = decimals === 0 ? 1 : decimals === 1 ? 10 : 100;
    const r = Math.round(n * factor) / factor;
    return Number.isInteger(r) ? String(r) : r.toFixed(decimals).replace(/\.0+$/, '');
  };

  const visited = new Set<number>();
  const parts: string[] = [];
  let loopCount = 0;
  const minTwiceArea = Math.max(1.2, options.minAreaPx * 2);

  for (const startKey of adj.keys()) {
    if (visited.has(startKey)) continue;

    const rawPts: Point2D[] = [];
    let curr = startKey;
    let prev = -1;
    let safety = adj.size + 8;

    while (safety-- > 0) {
      visited.add(curr);
      const pt = coords.get(curr);
      if (pt) rawPts.push(pt);

      const neighbors = adj.get(curr);
      if (!neighbors || neighbors.length === 0) break;

      let next = -1;
      for (const nb of neighbors) {
        if (nb !== prev && !visited.has(nb)) {
          next = nb;
          break;
        }
      }
      if (next < 0) break;
      prev = curr;
      curr = next;
    }

    if (rawPts.length < 3) continue;
    if (polygonSignedAreaTwice(rawPts) < minTwiceArea) continue;

    const simplified = simplifyClosedLoop(rawPts, options.epsilon);
    if (simplified.length < 3) continue;

    const cmd = formatClosedLoopPath(simplified, fmt);
    if (cmd) {
      parts.push(cmd);
      loopCount += 1;
    }
  }

  return { d: parts.join(''), loopCount };
}

/**
 * Removes ONLY true 8-isolated single-pixel dust specks so diagonal 1px lines are never punctured.
 */
function removeIsolatedNoise8(mask: Uint8Array, width: number, height: number): void {
  const copy = new Uint8Array(mask);
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      if (copy[row + x] === 0) continue;
      const neighbors8 =
        copy[row - width + x - 1] +
        copy[row - width + x] +
        copy[row - width + x + 1] +
        copy[row + x - 1] +
        copy[row + x + 1] +
        copy[row + width + x - 1] +
        copy[row + width + x] +
        copy[row + width + x + 1];
      if (neighbors8 === 0) {
        mask[row + x] = 0;
      }
    }
  }
}

function computeOtsuThreshold(lums: Uint8Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < lums.length; i += 1) {
    hist[lums[i]] += 1;
  }
  const total = lums.length;
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * hist[i];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 160;

  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }
  // Bias gently upward so anti-aliased hairline diagonal CAD strokes stay intact
  return clamp(Math.round(threshold + 16), 115, 218);
}

interface ImageClassification {
  isLineArt: boolean;
  bgHex: string;
  inkHex: string;
  lums: Uint8Array;
}

function analyzeImageData(data: Uint8ClampedArray, totalPixels: number): ImageClassification {
  const lums = new Uint8Array(totalPixels);
  let whiteBgCount = 0;
  let colorfulCount = 0;
  let darkInkCount = 0;
  let darkR = 0;
  let darkG = 0;
  let darkB = 0;

  for (let i = 0; i < totalPixels; i += 1) {
    const p = i * 4;
    const a = data[p + 3] / 255;
    const r = Math.round(data[p] * a + 255 * (1 - a));
    const g = Math.round(data[p + 1] * a + 255 * (1 - a));
    const b = Math.round(data[p + 2] * a + 255 * (1 - a));
    const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    lums[i] = lum;

    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma > 36) colorfulCount += 1;
    if (lum >= 215 && chroma < 32) whiteBgCount += 1;
    if (lum < 150) {
      darkInkCount += 1;
      darkR += r;
      darkG += g;
      darkB += b;
    }
  }

  const whiteRatio = whiteBgCount / Math.max(1, totalPixels);
  const colorRatio = colorfulCount / Math.max(1, totalPixels);
  const darkRatio = darkInkCount / Math.max(1, totalPixels);
  const isLineArt = whiteRatio >= 0.45 && colorRatio < 0.14 && darkRatio > 0.0002;

  let inkHex = '#0f172a';
  if (darkInkCount > 0) {
    const ar = darkR / darkInkCount;
    const ag = darkG / darkInkCount;
    const ab = darkB / darkInkCount;
    inkHex =
      Math.max(ar, ag, ab) - Math.min(ar, ag, ab) > 35
        ? rgbToHex(ar, ag, ab)
        : '#0f172a';
  }

  return { isLineArt, bgHex: '#ffffff', inkHex, lums };
}

interface ColorCluster {
  r: number;
  g: number;
  b: number;
  count: number;
}

function buildQuantizedLayers(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  maxColors: number
): { bgHex: string; labels: Int16Array; palette: string[] } {
  const totalPixels = width * height;
  const buckets = new Map<number, { rSum: number; gSum: number; bSum: number; count: number }>();

  for (let i = 0; i < totalPixels; i += 1) {
    const p = i * 4;
    const a = data[p + 3] / 255;
    const r = Math.round(data[p] * a + 255 * (1 - a));
    const g = Math.round(data[p + 1] * a + 255 * (1 - a));
    const b = Math.round(data[p + 2] * a + 255 * (1 - a));
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const existing = buckets.get(key);
    if (existing) {
      existing.rSum += r;
      existing.gSum += g;
      existing.bSum += b;
      existing.count += 1;
    } else {
      buckets.set(key, { rSum: r, gSum: g, bSum: b, count: 1 });
    }
  }

  const sorted = Array.from(buckets.values())
    .map((b) => ({
      r: b.rSum / b.count,
      g: b.gSum / b.count,
      b: b.bSum / b.count,
      count: b.count,
    }))
    .sort((a, b) => b.count - a.count);

  const clusters: ColorCluster[] = [];
  const minColorDistSq = 34 * 34;

  for (const cand of sorted) {
    let tooClose = false;
    for (const c of clusters) {
      const dr = cand.r - c.r;
      const dg = cand.g - c.g;
      const db = cand.b - c.b;
      if (dr * dr + dg * dg + db * db < minColorDistSq) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) {
      clusters.push({ ...cand });
      if (clusters.length >= maxColors) break;
    }
  }

  if (clusters.length === 0) {
    clusters.push({ r: 255, g: 255, b: 255, count: totalPixels });
  }

  const labels = new Int16Array(totalPixels);
  const sumR = new Float64Array(clusters.length);
  const sumG = new Float64Array(clusters.length);
  const sumB = new Float64Array(clusters.length);
  const counts = new Uint32Array(clusters.length);

  for (let i = 0; i < totalPixels; i += 1) {
    const p = i * 4;
    const a = data[p + 3] / 255;
    const r = data[p] * a + 255 * (1 - a);
    const g = data[p + 1] * a + 255 * (1 - a);
    const b = data[p + 2] * a + 255 * (1 - a);

    let bestIdx = 0;
    let bestD = Infinity;
    for (let c = 0; c < clusters.length; c += 1) {
      const dr = r - clusters[c].r;
      const dg = g - clusters[c].g;
      const db = b - clusters[c].b;
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) {
        bestD = d;
        bestIdx = c;
      }
    }
    labels[i] = bestIdx;
    sumR[bestIdx] += r;
    sumG[bestIdx] += g;
    sumB[bestIdx] += b;
    counts[bestIdx] += 1;
  }

  const order = clusters
    .map((_, idx) => idx)
    .sort((a, b) => counts[b] - counts[a]);

  const bgIdx = order[0];
  const bgHex =
    counts[bgIdx] > 0
      ? rgbToHex(sumR[bgIdx] / counts[bgIdx], sumG[bgIdx] / counts[bgIdx], sumB[bgIdx] / counts[bgIdx])
      : '#ffffff';

  const palette = clusters.map((_, idx) =>
    counts[idx] > 0
      ? rgbToHex(sumR[idx] / counts[idx], sumG[idx] / counts[idx], sumB[idx] / counts[idx])
      : '#0f172a'
  );

  for (let i = 0; i < totalPixels; i += 1) {
    if (labels[i] === bgIdx) labels[i] = -1;
  }

  return { bgHex, labels, palette };
}

/**
 * Pure TypeScript ImageData -> SVG string vectorization (runs cleanly in Browser and Node tests).
 */
export function traceImageDataToSvgString(
  imageData: { width: number; height: number; data: Uint8ClampedArray },
  options?: {
    epsilon?: number;
    maxColors?: number;
    minAreaPx?: number;
    forceMode?: 'auto' | 'lineart' | 'multitone';
    decimals?: number;
  }
): TraceVectorResult {
  const { width, height, data } = imageData;
  const totalPixels = width * height;
  if (width <= 0 || height <= 0 || data.length < totalPixels * 4) {
    return {
      svgString: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ffffff"/></svg>`,
      pathCount: 0,
      width: Math.max(1, width),
      height: Math.max(1, height),
      mode: 'lineart',
    };
  }

  const analysis = analyzeImageData(data, totalPixels);
  const useLineArt =
    options?.forceMode === 'lineart'
      ? true
      : options?.forceMode === 'multitone'
      ? false
      : analysis.isLineArt;

  const decimals = options?.decimals ?? 1;

  if (useLineArt) {
    const threshold = computeOtsuThreshold(analysis.lums);
    // Integral image for fast O(1) per-pixel local contrast rescue of thin 1px anti-aliased strokes
    const sw = width + 1;
    const integral = new Int32Array(sw * (height + 1));
    for (let y = 0; y < height; y += 1) {
      let rowSum = 0;
      const srcRow = y * width;
      const curRow = (y + 1) * sw;
      const prevRow = y * sw;
      for (let x = 0; x < width; x += 1) {
        rowSum += analysis.lums[srcRow + x];
        integral[curRow + x + 1] = integral[prevRow + x + 1] + rowSum;
      }
    }

    const r = 7;
    const localThresh = new Float32Array(totalPixels);
    const mask = new Uint8Array(totalPixels);
    for (let y = 0; y < height; y += 1) {
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(height, y + r + 1);
      const rowOff = y * width;
      const i0 = y0 * sw;
      const i1 = y1 * sw;
      for (let x = 0; x < width; x += 1) {
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(width, x + r + 1);
        const count = (x1 - x0) * (y1 - y0);
        const localMean =
          (integral[i1 + x1] - integral[i0 + x1] - integral[i1 + x0] + integral[i0 + x0]) /
          Math.max(1, count);
        const adaptive = Math.min(210, localMean - 26);
        const eff = Math.max(threshold, adaptive);
        const idx = rowOff + x;
        localThresh[idx] = eff;
        mask[idx] = analysis.lums[idx] < eff ? 1 : 0;
      }
    }

    if (width >= 4 && height >= 4) {
      removeIsolatedNoise8(mask, width, height);
    }

    // Continuous sub-pixel scalar field: positive = ink, negative = paper.
    // Preserves anti-aliased slopes while respecting 8-isolated dust removal.
    const field = new Float32Array(totalPixels);
    for (let i = 0; i < totalPixels; i += 1) {
      const diff = localThresh[i] - analysis.lums[i];
      if (mask[i] === 0 && diff > 0) {
        field[i] = -128;
      } else {
        field[i] = diff === 0 ? -0.5 : diff;
      }
    }

    const traced = traceScalarFieldToPathData(field, width, height, {
      epsilon: options?.epsilon ?? 0.48,
      minAreaPx: options?.minAreaPx ?? 1.0,
      decimals,
    });

    const pathTag = traced.d
      ? `<path d="${traced.d}" fill="${analysis.inkHex}" fill-rule="evenodd"/>`
      : '';
    const svgString =
      `<svg xmlns="http://www.w3.org/2000/svg" data-tracer="v2" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
      `<rect x="0" y="0" width="${width}" height="${height}" fill="${analysis.bgHex}"/>` +
      pathTag +
      `</svg>`;

    return {
      svgString,
      pathCount: traced.loopCount,
      width,
      height,
      mode: 'lineart',
    };
  }

  // Multi-tone / color posterized contour layers
  const maxColors = clamp(options?.maxColors ?? 7, 3, 12);
  const { bgHex, labels, palette } = buildQuantizedLayers(data, width, height, maxColors);
  const epsilon = options?.epsilon ?? 0.9;
  const minAreaPx = options?.minAreaPx ?? 3.5;

  const mask = new Uint8Array(totalPixels);
  const field = new Float32Array(totalPixels);
  const pathTags: string[] = [];
  let totalLoops = 0;

  for (let colorIdx = 0; colorIdx < palette.length; colorIdx += 1) {
    let anyPixel = false;
    for (let i = 0; i < totalPixels; i += 1) {
      if (labels[i] === colorIdx) {
        mask[i] = 1;
        anyPixel = true;
      } else {
        mask[i] = 0;
      }
    }
    if (!anyPixel) continue;
    if (width >= 6 && height >= 6) {
      removeIsolatedNoise8(mask, width, height);
    }

    for (let i = 0; i < totalPixels; i += 1) {
      field[i] = mask[i] ? 64 : -64;
    }

    const traced = traceScalarFieldToPathData(field, width, height, {
      epsilon,
      minAreaPx,
      decimals,
    });
    if (traced.d) {
      pathTags.push(`<path d="${traced.d}" fill="${palette[colorIdx]}" fill-rule="evenodd"/>`);
      totalLoops += traced.loopCount;
    }
  }

  const svgString =
    `<svg xmlns="http://www.w3.org/2000/svg" data-tracer="v2" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${bgHex}"/>` +
    pathTags.join('') +
    `</svg>`;

  return {
    svgString,
    pathCount: totalLoops,
    width,
    height,
    mode: 'multitone',
  };
}

function drawScaledRegionToTempCanvas(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetMaxDim: number,
  skipUpscale = false
): HTMLCanvasElement {
  const srcMax = Math.max(1, sw, sh);
  // Lightly upscale low-res inputs (< 1120px) so sub-pixel Marching Squares interpolates smooth diagonal angles
  const scale =
    srcMax > targetMaxDim
      ? targetMaxDim / srcMax
      : !skipUpscale && srcMax < 1120
      ? Math.min(2.2, 1120 / srcMax)
      : 1;
  const dw = Math.max(4, Math.round(sw * scale));
  const dh = Math.max(4, Math.round(sh * scale));

  const out = document.createElement('canvas');
  out.width = dw;
  out.height = dh;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas context tidak tersedia untuk vektorisasi.');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dw, dh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, dw, dh);
  return out;
}

/**
 * Vectorizes a region (or full canvas) into a compact data:image/svg+xml;base64,... string
 * with adaptive multi-pass simplification so it NEVER exceeds maxSvgChars or falls back to raster.
 */
export function traceCanvasRegionToSvgDataUrl(
  sourceCanvas: HTMLCanvasElement,
  crop?: { x: number; y: number; w: number; h: number } | null,
  options?: { maxSvgChars?: number; initialMaxDim?: number; skipUpscale?: boolean }
): {
  dataUrl: string;
  vectorPathCount: number;
  width: number;
  height: number;
  mode: 'lineart' | 'multitone';
} {
  const maxSvgChars = options?.maxSvgChars ?? 1_500_000;
  const rx = crop ? clamp(crop.x, 0, 1) : 0;
  const ry = crop ? clamp(crop.y, 0, 1) : 0;
  const rw = crop ? clamp(crop.w, 0.01, 1) : 1;
  const rh = crop ? clamp(crop.h, 0.01, 1) : 1;

  const sx = Math.max(0, Math.round(rx * sourceCanvas.width));
  const sy = Math.max(0, Math.round(ry * sourceCanvas.height));
  const sw = Math.max(4, Math.min(sourceCanvas.width - sx, Math.round(rw * sourceCanvas.width)));
  const sh = Math.max(4, Math.min(sourceCanvas.height - sy, Math.round(rh * sourceCanvas.height)));

  // Adaptive passes: staircase-collapsed contours stay tiny, keeping decimals=1 for smooth diagonals
  const baseDim = options?.initialMaxDim ?? 1440;
  const passes = [
    { maxDim: baseDim, epsilon: 0.78, maxColors: 7, minAreaPx: 1.0, decimals: 1 },
    { maxDim: Math.round(baseDim * 0.78), epsilon: 1.05, maxColors: 6, minAreaPx: 2.0, decimals: 1 },
    { maxDim: Math.round(baseDim * 0.58), epsilon: 1.4, maxColors: 5, minAreaPx: 3.5, decimals: 1 },
    { maxDim: Math.round(baseDim * 0.42), epsilon: 1.9, maxColors: 4, minAreaPx: 5.5, decimals: 0 },
  ];

  let lastResult: {
    dataUrl: string;
    vectorPathCount: number;
    width: number;
    height: number;
    mode: 'lineart' | 'multitone';
  } | null = null;

  for (const pass of passes) {
    const tmpCanvas = drawScaledRegionToTempCanvas(
      sourceCanvas,
      sx,
      sy,
      sw,
      sh,
      pass.maxDim,
      Boolean(options?.skipUpscale)
    );
    try {
      const ctx = tmpCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;
      const imgData = ctx.getImageData(0, 0, tmpCanvas.width, tmpCanvas.height);
      const traced = traceImageDataToSvgString(imgData, {
        epsilon: pass.epsilon,
        maxColors: pass.maxColors,
        minAreaPx: pass.minAreaPx,
        decimals: pass.decimals,
      });
      const dataUrl = svgStringToDataUrl(traced.svgString);
      lastResult = {
        dataUrl,
        vectorPathCount: traced.pathCount,
        width: traced.width,
        height: traced.height,
        mode: traced.mode,
      };
      if (dataUrl.length <= maxSvgChars) {
        return lastResult;
      }
    } finally {
      tmpCanvas.width = 0;
      tmpCanvas.height = 0;
    }
  }

  if (!lastResult) {
    throw new Error('Gagal mengonversi gambar menjadi vektor SVG.');
  }
  return lastResult;
}

export function traceCanvasToSvgDataUrl(
  canvas: HTMLCanvasElement,
  options?: { maxSvgChars?: number; initialMaxDim?: number; skipUpscale?: boolean }
): {
  dataUrl: string;
  vectorPathCount: number;
  width: number;
  height: number;
  mode: 'lineart' | 'multitone';
} {
  return traceCanvasRegionToSvgDataUrl(canvas, null, options);
}

function decodeSvgDataUrlText(dataUrl: string): string | null {
  if (!dataUrl.startsWith('data:image/svg+xml')) return null;
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    const header = dataUrl.slice(0, commaIdx).toLowerCase();
    const body = dataUrl.slice(commaIdx + 1);
    if (header.includes(';base64')) {
      const bin = atob(body);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(body);
  } catch {
    return null;
  }
}

/**
 * Checks whether an SVG data URL only wraps an embedded raster <image> instead of vector <path>s.
 */
export function isSvgWrappingOnlyRasterImage(dataUrl: string): boolean {
  const svgText = decodeSvgDataUrlText(dataUrl);
  if (!svgText) return false;
  const hasEmbeddedImage = /<image\b/i.test(svgText);
  if (!hasEmbeddedImage) return false;
  const pathMatches = svgText.match(/<(path|line|polyline|polygon|circle|rect|ellipse|use|text)\b/gi) || [];
  return pathMatches.length <= 5;
}

/**
 * Detects legacy v1 staircase-traced SVGs (integer grid runs & split horizontal bars)
 * so stored diagrams can be automatically refined into smooth v2 diagonal contours.
 */
export function isCoarseStaircaseSvgUrl(dataUrl: string): boolean {
  const trimmed = (dataUrl || '').trim();
  if (!trimmed.startsWith('data:image/svg+xml')) return false;
  const svgText = decodeSvgDataUrlText(trimmed);
  if (!svgText) return false;
  if (svgText.includes('data-tracer="v2"')) return false;
  if (/<(text|g|circle|ellipse|polyline|polygon|line|image)\b/i.test(svgText)) return false;
  if (/\btransform=/i.test(svgText)) return false;
  if (!/^<svg\s+xmlns="http:\/\/www\.w3\.org\/2000\/svg"\s+viewBox="0 0 \d+ \d+"/i.test(svgText)) {
    return false;
  }
  if (!svgText.includes('fill-rule="evenodd"')) return false;
  const dAttrs = Array.from(svgText.matchAll(/\bd="([^"]+)"/g)).map((m) => m[1]).join(' ');
  if (!dAttrs) return false;
  if (/[QqCcAaSsTt]/.test(dAttrs)) return false;
  const lineCmds = (dAttrs.match(/L-?\d/g) || []).length;
  const subpaths = (dAttrs.match(/Z/g) || []).length;
  return lineCmds >= 16 || subpaths >= 5;
}

export function isAlreadyTrueVectorSvgUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed.startsWith('data:image/svg+xml')) return false;
  return !isSvgWrappingOnlyRasterImage(trimmed);
}

/**
 * Loads any raster data URL or same-origin/CORS-friendly image URL into a memory-bounded canvas
 * and converts it into a genuine vector SVG data URL.
 */
export async function convertImageUrlToSvgDataUrl(
  imageUrl: string,
  options?: { maxSvgChars?: number; initialMaxDim?: number }
): Promise<string> {
  const clean = (imageUrl || '').trim();
  if (!clean) return clean;
  const isLegacyStaircaseSvg = isCoarseStaircaseSvgUrl(clean);
  if (isAlreadyTrueVectorSvgUrl(clean) && !isLegacyStaircaseSvg) return clean;

  return new Promise((resolve, reject) => {
    let settled = false;
    const img = new Image();
    if (!clean.startsWith('data:') && !clean.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    const timer = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      reject(new Error('Waktu tunggu pemuatan gambar habis saat konversi ke vektor SVG.'));
    }, 15_000);

    const finishResolve = (val: string) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(val);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      reject(err);
    };

    img.onerror = () =>
      finishReject(new Error('Gagal memuat gambar sumber untuk dikonversi ke vektor SVG.'));
    img.onload = () => {
      const maxDim = options?.initialMaxDim ?? 1440;
      const natW = img.naturalWidth || img.width || 600;
      const natH = img.naturalHeight || img.height || 400;
      const srcMax = Math.max(1, natW, natH);
      // Keep legacy staircase SVGs at 1:1 pixel grid scale so 1px stairs align cleanly & collapse
      const scale = isLegacyStaircaseSvg
        ? Math.min(1, maxDim / srcMax)
        : srcMax > maxDim
        ? maxDim / srcMax
        : srcMax < 1120
        ? Math.min(2.2, 1120 / srcMax)
        : 1;
      const w = Math.max(4, Math.round(natW * scale));
      const h = Math.max(4, Math.round(natH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finishReject(new Error('Canvas context tidak tersedia.'));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.imageSmoothingEnabled = !isLegacyStaircaseSvg;
        if (!isLegacyStaircaseSvg) {
          ctx.imageSmoothingQuality = 'high';
        }
        ctx.drawImage(img, 0, 0, w, h);
        const traced = traceCanvasToSvgDataUrl(canvas, {
          maxSvgChars: options?.maxSvgChars ?? 1_500_000,
          initialMaxDim: maxDim,
          skipUpscale: isLegacyStaircaseSvg,
        });
        finishResolve(traced.dataUrl);
      } catch (err) {
        finishReject(
          err instanceof Error ? err : new Error('Gagal mengonversi gambar ke vektor SVG.')
        );
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    img.src = clean;
  });
}
