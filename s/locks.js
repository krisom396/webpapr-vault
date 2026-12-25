// The locks. Only standard, reviewed building blocks from the browser itself: X25519, ML-KEM-768, Ed25519, HKDF-SHA-256, AES-256-GCM.
// The order of the messages is written down in SECURITY.md. There is one suite and no choice of weaker ones.
const C = crypto.subtle, te = new TextEncoder(), td = new TextDecoder('utf-8', { fatal: true }), NAME = 'webpapr-vault-1';
export const bytes = (n) => crypto.getRandomValues(new Uint8Array(n));
export const utf = (s) => te.encode(s);
export const text = (b) => td.decode(b);
export const cat = (...l) => { const o = new Uint8Array(l.reduce((n, b) => n + b.length, 0)); let i = 0; for (const b of l) { o.set(b, i); i += b.length; } return o; };
export const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; };
export const b64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
export const unb64 = (s) => { if (typeof s !== 'string' || !/^[\w-]*$/.test(s)) throw new Error('not a code'); return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)); };
export const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
export const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n)); return b; };
export const sha = async (b) => new Uint8Array(await C.digest('SHA-256', b));
// every hash says what it is for, and every part carries its length, so two different things can never hash alike
export const H = (label, ...parts) => sha(cat(utf(`${NAME}|${label}\0`), ...parts.flatMap((p) => [u32(p.length), p])));

const GCM = { name: 'AES-GCM', length: 256 };
const kdf = (ikm) => C.importKey('raw', ikm, 'HKDF', false, ['deriveKey', 'deriveBits']);
const how = async (salt, label, ctx) => ({ name: 'HKDF', hash: 'SHA-256', salt, info: await H(label, ctx) });
const aes = async (base, salt, label, ctx, use) => C.deriveKey(await how(salt, label, ctx), base, GCM, false, use);
const none = new Uint8Array(0);

// ---- what travels in the reply code: sealed with the secret of the invitation, so nobody else can answer it or read it
export async function sealReply(secret, invite, plain) { const iv = bytes(12), k = await aes(await kdf(secret), none, 'reply', invite, ['encrypt']); return cat(iv, new Uint8Array(await C.encrypt({ name: 'AES-GCM', iv, additionalData: invite }, k, plain))); }
export async function openReply(secret, invite, box) { const k = await aes(await kdf(secret), none, 'reply', invite, ['decrypt']); return new Uint8Array(await C.decrypt({ name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: invite }, k, box.subarray(12))); }
export async function wayBack(secret, invite) { const b = new Uint8Array(await C.deriveBits(await how(none, 'return', invite), await kdf(secret), 256)); return { u: b64(b.subarray(0, 6)).replace(/[-_]/g, 'a'), p: b64(b.subarray(6)).replace(/[-_]/g, 'b').slice(0, 32) }; }

// ---- who this device is. The private half can be used but never read out, not even by our own code
export async function newIdentity() { const k = await C.generateKey('Ed25519', false, ['sign', 'verify']); return { key: k.privateKey, pub: new Uint8Array(await C.exportKey('raw', k.publicKey)) }; }
export const sign = async (id, h) => new Uint8Array(await C.sign('Ed25519', id.key, h));
export const signed = async (pub, h, sig) => { try { return await C.verify('Ed25519', await C.importKey('raw', pub, 'Ed25519', false, ['verify']), sig, h); } catch { return false; } };
export const tag = async (pub) => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', h = await H('tag', pub); return [...h.subarray(0, 12)].map((x) => A[x & 31]).join('').replace(/(.{4})(?=.)/g, '$1-'); };

// ---- one direction of sealed messages. The number of each message is part of its lock: none can be repeated, dropped or swapped
class Way {
  constructor(key) { this.k = key; this.n = 0; }
  iv() { if (this.n >= 2 ** 40) throw new Error('used up'); return cat(new Uint8Array(4), u64(this.n++)); }
  async seal(p) { return new Uint8Array(await C.encrypt({ name: 'AES-GCM', iv: this.iv(), additionalData: utf(NAME) }, this.k, p)); }
  async open(p) { return new Uint8Array(await C.decrypt({ name: 'AES-GCM', iv: this.iv(), additionalData: utf(NAME) }, this.k, p)); }
}

const KEM = { name: 'ML-KEM-768' }, PK = 1184, CT = 1088;
let kemOk; export const hasKem = () => kemOk ??= (async () => { try { const k = await C.generateKey(KEM, false, ['encapsulateBits', 'decapsulateBits']), r = await C.encapsulateBits(KEM, k.publicKey), s = await C.decapsulateBits(KEM, k.privateKey, r.ciphertext); return same(new Uint8Array(s), new Uint8Array(r.sharedKey)); } catch { return false; } })();

// ---- the greeting. host = the device that showed the invitation. io = { send(bytes), next() -> bytes }.
// bind = everything both sides already know about this link (invitation, both network certificates).
export async function greet({ host, io, secret, bind, me, kem }) {
  const pq = kem ?? await hasKem(), eph = await C.generateKey('X25519', false, ['deriveBits']), pub = new Uint8Array(await C.exportKey('raw', eph.publicKey)), hello = cat(pub, bytes(32));
  let m1, m2, m3, ct = none, ss = none, theirs, kk;
  const len = (b, ok) => { if (!ok(b.length)) throw new Error('The greeting has the wrong shape'); return b; };
  if (host) {
    if (pq) kk = await C.generateKey(KEM, false, ['encapsulateBits', 'decapsulateBits']);
    m3 = cat(hello, kk ? new Uint8Array(await C.exportKey('raw-public', kk.publicKey)) : none);
    m1 = await H('promise', m3); io.send(m1);                       // a promise first: the other side answers before it sees our numbers
    m2 = len(await io.next(), (n) => n === 64); io.send(m3); theirs = m2.subarray(0, 32);
  } else {
    m1 = len(await io.next(), (n) => n === 32); m2 = hello; io.send(m2);
    m3 = len(await io.next(), (n) => n === 64 || n === 64 + PK);
    if (!same(m1, await H('promise', m3))) throw new Error('The other side changed its promise');
    theirs = m3.subarray(0, 32);
    if (m3.length > 64 && pq) { const r = await C.encapsulateBits(KEM, await C.importKey('raw-public', m3.subarray(64), KEM, false, ['encapsulateBits'])); ct = new Uint8Array(r.ciphertext); ss = new Uint8Array(r.sharedKey); }
  }
  const early = await H('numbers', bind, m1, m2, m3);                // the six numbers come from here: fixed before anyone can search for a match
  const first = host ? await io.next() : null;
  if (host) { len(first, (n) => n > 20 && n < 4096); const big = first[0] === 1; if (big && (!kk || first.length < 1 + CT)) throw new Error('The greeting has the wrong shape'); if (big) { ct = first.slice(1, 1 + CT); ss = new Uint8Array(await C.decapsulateBits(KEM, kk.privateKey, ct)); } }
  const dh = new Uint8Array(await C.deriveBits({ name: 'X25519', public: await C.importKey('raw', theirs, 'X25519', false, []) }, eph.privateKey, 256));
  const all = await H('keys', early, ct), ikm = cat(dh, ss), base = await kdf(ikm); dh.fill(0); ss.fill(0); ikm.fill(0);
  const hostOut = await aes(base, secret, 'host to guest', all, host ? ['encrypt'] : ['decrypt']), guestOut = await aes(base, secret, 'guest to host', all, host ? ['decrypt'] : ['encrypt']);
  const out = new Way(host ? hostOut : guestOut), inn = new Way(host ? guestOut : hostOut);
  const raw = new Uint8Array(await C.deriveBits(await how(secret, 'files', all), base, 256)), files = await kdf(raw); raw.fill(0);
  const say = async () => out.seal(utf(JSON.stringify({ n: me.name, k: me.kind, p: b64(me.pub), s: b64(await sign(me, await H('identity', utf(host ? 'host' : 'guest'), me.pub, all))) })));
  const hear = async (box) => {
    let j; try { j = JSON.parse(text(await inn.open(box))); } catch { throw new Error('The keys do not match'); }
    const p = unb64(j.p), s = unb64(j.s); if (p.length !== 32 || s.length !== 64 || !await signed(p, await H('identity', utf(host ? 'guest' : 'host'), p, all), s)) throw new Error('That device could not prove who it is');
    if (same(p, me.pub)) throw new Error('This is the same device');
    return { pub: p, name: String(j.n || 'Device').replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, 40) || 'Device', kind: /^(mac|windows|linux|iphone|android)$/.test(j.k) ? j.k : 'computer' };
  };
  let peer;
  if (host) { peer = await hear(first.subarray(ct.length ? 1 + CT : 1)); io.send(await say()); }
  else { io.send(cat(Uint8Array.of(ct.length ? 1 : 0), ct, await say())); peer = await hear(await io.next()); }
  const n = new DataView((await H('six', early)).buffer);
  return { peer, out, inn, files, quantum: ct.length > 0, six: String(Number(n.getBigUint64(0) % 1000000n)).padStart(6, '0') };
}

// ---- one file. A fresh key for every try, so no number is ever used twice with one key
export const CHUNK = 131072, OVER = 21;
export class FileLock {
  static async make(files, sid, fromHost, size) { const f = new FileLock(); f.k = await aes(files, sid, fromHost ? 'file from host' : 'file from guest', u64(size), ['encrypt', 'decrypt']); f.ad = cat(sid, u64(size)); return f; }
  at(i) { return { name: 'AES-GCM', iv: cat(new Uint8Array(8), u32(i)), additionalData: cat(this.ad, u32(i)) }; }
  async seal(i, p) { return new Uint8Array(await C.encrypt(this.at(i), this.k, p)); }
  async open(i, c) { return new Uint8Array(await C.decrypt(this.at(i), this.k, c)); }
}
export const leaf = (p) => sha(cat(Uint8Array.of(0), p));
export async function root(leaves, size) {
  let l = leaves; while (l.length > 1) { const up = []; for (let i = 0; i < l.length; i += 4096) up.push(...await Promise.all(Array.from({ length: Math.ceil(Math.min(4096, l.length - i) / 2) }, (_, j) => { const a = l[i + 2 * j], b = l[i + 2 * j + 1]; return b ? sha(cat(Uint8Array.of(1), a, b)) : a; }))); l = up; }
  return H('file', u64(size), u32(CHUNK), l[0] || none);
}
