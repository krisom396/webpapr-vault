// Reads a QR code out of a camera picture. Chrome's own reader is used where it exists (Mac, Android); this one is for the others (Windows).
const EXP = new Uint8Array(512), LOG = new Uint8Array(256); for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 285; }
const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0, inv = (a) => EXP[255 - LOG[a]];
const val = (p, x) => { let r = 0; for (const c of p) r = mul(r, x) ^ c; return r; };            // highest power first
function mend(w, ec) {                                                                                // Reed-Solomon: Berlekamp-Massey, Chien, Forney
  const S = Array.from({ length: ec }, (_, i) => val(w, EXP[i])); if (S.every((s) => !s)) return w;
  let C = [1], B = [1], L = 0, m = 1, b = 1;                                                          // lowest power first
  for (let n = 0; n < ec; n++) { let d = S[n]; for (let i = 1; i <= L; i++) d ^= mul(C[i] || 0, S[n - i]); if (!d) { m++; continue; } const T = C.slice(), k = mul(d, inv(b)); for (let i = 0; i < B.length; i++) C[i + m] = (C[i + m] || 0) ^ mul(k, B[i]); C = Array.from(C, (v) => v || 0); if (2 * L <= n) { L = n + 1 - L; B = T; b = d; m = 1; } else m++; }
  if (L * 2 > ec) return null; const low = (p, x) => { let r = 0; for (let i = p.length - 1; i >= 0; i--) r = mul(r, x) ^ p[i]; return r; };
  const O = Array(ec).fill(0); for (let i = 0; i < ec; i++) for (let j = 0; j <= i && j < C.length; j++) O[i] ^= mul(C[j], S[i - j]);
  const out = Uint8Array.from(w); let hit = 0;
  for (let i = 0; i < w.length; i++) { const X = EXP[(w.length - 1 - i) % 255], Xi = inv(X); if (low(C, Xi)) continue; let d = 0; for (let j = 1; j < C.length; j += 2) d ^= mul(C[j], j === 1 ? 1 : EXP[(LOG[Xi] * (j - 1)) % 255]); if (!d) return null; out[i] ^= mul(X, mul(low(O, Xi), inv(d))); hit++; }
  return hit === L && Array.from({ length: ec }, (_, i) => val(out, EXP[i])).every((s) => !s) ? out : null;
}
// level L M Q H for each size: [correction bytes in a block, blocks]
const EC = [[7,10,13,17],[10,16,22,28],[15,26,18,22],[20,18,26,16],[26,24,18,22],[18,16,24,28],[20,18,18,26],[24,22,22,26],[30,22,20,24],[18,26,24,28],[20,30,28,24],[24,22,26,28],[26,22,24,22],[30,24,20,24],[22,24,30,24],[24,28,24,30],[28,28,28,28],[30,26,28,28],[28,26,26,26],[28,26,30,28],[28,26,28,30],[28,28,30,24],[30,28,30,30],[30,28,30,30],[26,28,30,30]];
const NB = [[1,1,1,1],[1,1,1,1],[1,1,2,2],[1,2,2,4],[1,2,4,4],[2,4,4,4],[2,4,6,5],[2,4,6,6],[2,5,8,8],[4,5,8,8],[4,5,8,11],[4,8,10,11],[4,9,12,16],[4,9,16,16],[6,10,12,18],[6,10,17,16],[6,11,16,19],[6,13,18,21],[7,14,21,25],[8,16,20,25],[8,17,23,25],[9,17,23,34],[9,18,25,30],[10,20,27,32],[12,21,29,35]];
const marks = (v) => { if (v === 1) return []; const n = Math.floor(v / 7) + 2, s = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2, r = [6]; for (let p = v * 4 + 10; r.length < n; p -= s) r.splice(1, 0, p); return r; };
const MASK = [(r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + (c / 3 | 0)) % 2, (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];
export function decode(g, n) {                                                                        // g(row, col) -> 1 for dark
  const v = (n - 17) / 4; if (v !== (v | 0) || v < 1 || v > 25) return null;
  let f = 0; for (const [r, c] of [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]]) f = f << 1 | g(r, c);
  let f2 = 0; for (let i = 0; i < 7; i++) f2 = f2 << 1 | g(n - 1 - i, 8); for (let i = 0; i < 8; i++) f2 = f2 << 1 | g(8, n - 8 + i);
  let best = [9]; for (let d = 0; d < 32; d++) { let x = d << 10; for (let i = 14; i >= 10; i--) if (x >> i & 1) x ^= 0x537 << (i - 10); const w = (d << 10 | x) ^ 0x5412; for (const y of [f, f2]) { let k = 0, z = w ^ y; while (z) { k++; z &= z - 1; } if (k < best[0]) best = [k, d]; } }
  if (best[0] > 3) return null; const lv = [1, 0, 3, 2][best[1] >> 3], mask = MASK[best[1] & 7], al = marks(v);
  const fixed = (r, c) => r === 6 || c === 6 || (r < 9 && (c < 9 || c >= n - 8)) || (r >= n - 8 && c < 9) || (v > 6 && ((r < 6 && c >= n - 11) || (c < 6 && r >= n - 11))) || al.some((a, i) => al.some((b, j) => !((i === 0 && (j === 0 || j === al.length - 1)) || (j === 0 && i === al.length - 1)) && Math.abs(r - a) < 3 && Math.abs(c - b) < 3));
  const raw = []; let acc = 0, nb = 0, up = true; for (let c = n - 1; c > 0; c -= 2) { if (c === 6) c--; for (let i = 0; i < n; i++) { const r = up ? n - 1 - i : i; for (const x of [c, c - 1]) if (!fixed(r, x)) { acc = acc << 1 | (g(r, x) ^ (mask(r, x) ? 0 : 1)); if (++nb === 8) { raw.push(acc & 255); acc = nb = 0; } } } up = !up; }
  const ec = EC[v - 1][lv], k = NB[v - 1][lv], tot = raw.length, short = Math.floor(tot / k), long = tot % k, bl = Array.from({ length: k }, () => []), ds = short - ec; let p = 0;
  for (let i = 0; i <= ds; i++) for (let j = 0; j < k; j++) if (i < ds || j >= k - long) bl[j].push(raw[p++]); for (let i = 0; i < ec; i++) for (let j = 0; j < k; j++) bl[j].push(raw[p++]);
  const data = []; for (const b of bl) { const m = mend(b, ec); if (!m) return null; for (let i = 0; i < m.length - ec; i++) data.push(m[i]); }
  let pos = 0; const bits = (q) => { let x = 0; while (q--) { x = x << 1 | (data[pos >> 3] >> (7 - (pos & 7)) & 1); pos++; } return x; }; let out = '';
  while (pos + 4 <= data.length * 8) { const m = bits(4); if (!m) break; if (m === 4) { let q = bits(v < 10 ? 8 : 16); if (pos + q * 8 > data.length * 8) return null; while (q--) out += String.fromCharCode(bits(8)); } else return null; }   // our codes only use plain bytes
  return out;
}
const warp = (a, b, c, d) => { const [x0, y0] = a, [x1, y1] = b, [x2, y2] = c, [x3, y3] = d, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3, dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, q = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / q, h = (dx1 * sy - sx * dy1) / q; return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h]; };
export function find(img) {                                                                           // ImageData -> text or null
  const { data: d, width: W, height: Q } = img, lum = new Uint8Array(W * Q); for (let i = 0; i < lum.length; i++) lum[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  const sum = new Float64Array((W + 1) * (Q + 1)); for (let y = 0; y < Q; y++) { let r = 0; for (let x = 0; x < W; x++) { r += lum[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + r; } }
  for (const R of [W >> 4, W >> 3, W >> 5]) {
    const bw = new Uint8Array(W * Q); for (let y = 0; y < Q; y++) for (let x = 0; x < W; x++) { const a = Math.max(0, x - R), b = Math.min(W, x + R + 1), c = Math.max(0, y - R), e = Math.min(Q, y + R + 1), m = (sum[e * (W + 1) + b] - sum[c * (W + 1) + b] - sum[e * (W + 1) + a] + sum[c * (W + 1) + a]) / ((b - a) * (e - c)); bw[y * W + x] = lum[y * W + x] < m - 6 ? 1 : 0; }
    const px = (x, y) => x >= 0 && y >= 0 && x < W && y < Q ? bw[(y | 0) * W + (x | 0)] : 0;
    const line = (x, y, dx, dy) => { const c = [0, 0, 0, 0, 0]; let a = x, b = y; while (px(a, b) && c[2] < W) { c[2]++; a -= dx; b -= dy; } const go = (i, s, want) => { while (a >= 0 && b >= 0 && a < W && b < Q && px(a, b) === want && c[i] < W) { c[i]++; a += dx * s; b += dy * s; } }; go(1, -1, 0); go(0, -1, 1); a = x + dx; b = y + dy; let k = 0; while (px(a, b)) { k++; c[2]++; a += dx; b += dy; } go(3, 1, 0); go(4, 1, 1); const t = c.reduce((p, q) => p + q), u = t / 7; return c.every((z, i) => Math.abs(z - (i === 2 ? 3 : 1) * u) < u * (i === 2 ? 1.3 : .75)) ? { u, mid: k - (c[2] - 1) / 2 } : null; };
    const eyes = []; for (let y = 1; y < Q; y += 2) { let run = [0, 0, 0, 0, 0], cur = 0, n = 0; for (let x = 0; x <= W; x++) { const v = x < W ? bw[y * W + x] : 2; if (v === cur) { n++; continue; } run = [...run.slice(1), n]; const t = run[0] + run[1] + run[2] + run[3] + run[4], u = t / 7; if (cur === 1 && u > 1 && run.every((z, i) => Math.abs(z - (i === 2 ? 3 : 1) * u) < u * (i === 2 ? 1.3 : .75))) { let cx = Math.round(x - run[4] - run[3] - run[2] / 2), cy = y; const vv = line(cx, cy, 0, 1); if (vv) { const fy = cy + vv.mid, hh = line(cx, Math.round(fy), 1, 0); if (hh) { const fx = cx + hh.mid, e = eyes.find((q) => Math.hypot(q.x - fx, q.y - fy) < q.u * 2); if (e) { e.x = (e.x * e.n + fx) / (e.n + 1); e.y = (e.y * e.n + fy) / (e.n + 1); e.u = (e.u * e.n + (hh.u + vv.u) / 2) / (e.n + 1); e.n++; } else eyes.push({ x: fx, y: fy, u: (hh.u + vv.u) / 2, n: 1 }); } } } cur = v; n = 1; } }
    const E = eyes.sort((a, b) => b.n - a.n).slice(0, 8);
    for (let i = 0; i < E.length; i++) for (let j = i + 1; j < E.length; j++) for (let k = j + 1; k < E.length; k++) {
      const t = [E[i], E[j], E[k]], D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), s = [D(t[1], t[2]), D(t[0], t[2]), D(t[0], t[1])], m = s.indexOf(Math.max(...s)), A = t[m]; let [B, C] = t.filter((_, z) => z !== m); if ((B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x) < 0) [B, C] = [C, B];
      const us = t.map((q) => q.u), ab = D(A, B), ac = D(A, C); if (Math.max(...us) > Math.min(...us) * 1.8 || Math.max(ab, ac) > Math.min(ab, ac) * 1.8) continue;
      const u = (us[0] + us[1] + us[2]) / 3, n0 = Math.round(((ab + ac) / 2 / u + 7 - 17) / 4) * 4 + 17;
      for (const n of [n0, n0 + 4, n0 - 4, n0 + 8, n0 - 8]) { if (n < 21 || n > 117) continue; const far = n - 7, guess = [B.x + C.x - A.x, B.y + C.y - A.y], tries = [];
        if (n > 21) { const q = 1 - 3 / far, gx = A.x + q * (guess[0] - A.x), gy = A.y + q * (guess[1] - A.y), rr = Math.round(u * 6); let bs = [];
          const M = warp([A.x, A.y], [B.x, B.y], guess, [C.x, C.y]), ex = [(B.x - A.x) / far, (B.y - A.y) / far], ey = [(C.x - A.x) / far, (C.y - A.y) / far];
          for (let y = -rr; y <= rr; y += Math.max(1, u / 4)) for (let x = -rr; x <= rr; x += Math.max(1, u / 4)) { let ok = 0; for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) { const w = Math.max(Math.abs(r), Math.abs(c)) === 1 ? 0 : 1; if (px(gx + x + c * ex[0] + r * ey[0], gy + y + c * ex[1] + r * ey[1]) === w) ok++; } if (ok >= 22) bs.push([ok - Math.hypot(x, y) / rr, gx + x, gy + y]); }
          bs.sort((a, b) => b[0] - a[0]); if (bs.length) { const top = bs.filter((z) => z[0] > bs[0][0] - 1 && Math.hypot(z[1] - bs[0][1], z[2] - bs[0][2]) < u * 1.2), ax = top.reduce((p, z) => p + z[1], 0) / top.length, ay = top.reduce((p, z) => p + z[2], 0) / top.length; tries.push([[ax, ay], n - 10]); } void M; }
        tries.push([guess, far]);
        for (const [P, at] of tries) { // corners in cell units: three eye centres and the small mark (or the guessed fourth corner)
          const src = [[0, 0], [far, 0], [at, at], [0, far]], dst = [[A.x, A.y], [B.x, B.y], P, [C.x, C.y]], m1 = warp(...dst), m2 = warp(...src);
          const [a, b, c, dd, e, f, g, h] = m2, det = [e - f * h, c * h - b, b * f - c * e, f * g - dd, a - c * g, c * dd - a * f, dd * h - e * g, b * g - a * h, a * e - b * dd];
          const to = (x, y) => { const z = det[6] * x + det[7] * y + det[8], s1 = (det[0] * x + det[1] * y + det[2]) / z, t1 = (det[3] * x + det[4] * y + det[5]) / z, w = m1[6] * s1 + m1[7] * t1 + 1; return [(m1[0] * s1 + m1[1] * t1 + m1[2]) / w, (m1[3] * s1 + m1[4] * t1 + m1[5]) / w]; };
          const G = new Uint8Array(n * n); for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) { const [x, y] = to(q - 3, r - 3); G[r * n + q] = px(Math.round(x), Math.round(y)); }
          const o = decode((r, q) => G[r * n + q], n); if (o) return o; } } }
  }
  return null;
}
