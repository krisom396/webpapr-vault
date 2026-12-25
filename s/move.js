// Moves files over a finished link. Every message is sealed; every piece is sealed again on its own, counted, and checked before it touches the disk.
import { CHUNK, FileLock, H, b64, bytes, cat, hex, leaf, root, same, sign, signed, text, u32, unb64, utf } from './locks.js';
import { homeOnly, road } from './link.js';
import { MAX, cleanName, risky } from './keep.js';
const BLOCK = 16, WINDOW = 48 * 1048576, HIGH = 8 * 1048576, ID = /^[\w-]{16}$/, chunks = (n) => Math.ceil(n / CHUNK), wait = (t) => new Promise((r) => setTimeout(r, t));
const key = (pub, f) => `${hex(pub)}|${f.name}|${f.size}|${f.mod}`;
export const halves = new Map();                                      // files that were cut off, so they can go on after connecting again (while this page stays open)
const receipt = (r) => H('receipt', utf(JSON.stringify([r.name, r.size, r.root, r.from, r.to, r.at])));

export class Line extends EventTarget {
  constructor(l, me, { strict } = {}) {
    super(); Object.assign(this, { l, me, peer: l.peer, pc: l.pc, ch: l.ch, strict, ready: false, mine: false, theirs: false, out: new Map(), inn: new Map(), queue: [], cur: null, now: null, dead: '', sealQ: Promise.resolve(), openQ: Promise.resolve(), held: 0 });
    this.big = Math.min(l.pc.sctp?.maxMessageSize || 65536, 262144); this.ch.bufferedAmountLowThreshold = HIGH / 2;
    this.ch.onmessage = (e) => this.take(e.data); this.ch.onclose = () => this.end('lost'); this.pc.addEventListener('connectionstatechange', () => { if (/failed|closed/.test(this.pc.connectionState)) this.end('lost'); });
    road(this.pc).then((r) => { this.ip = r?.ip; }); this.pc.sctp?.transport?.iceTransport?.addEventListener?.('selectedcandidatepairchange', async () => { try { const r = await homeOnly(this.pc); if (this.strict && this.ip && r?.ip && r.ip !== this.ip) throw new Error('The road between the devices changed during the transfer'); } catch (e) { this.stop(e.message); } });
    for (const b of l.left.splice(0)) this.take(b.slice().buffer);
  }
  say(t, d) { this.dispatchEvent(new CustomEvent(t, { detail: d })); }
  tell(o) { if (this.dead) return this.sealQ; const b = utf(JSON.stringify(o)); return this.sealQ = this.sealQ.then(async () => { const c = await this.l.out.seal(b); if (!this.dead) this.ch.send(cat(Uint8Array.of(9), c)); }).catch(() => this.end('lost')); }
  end(why) { if (this.dead) return; this.dead = why; for (const f of this.inn.values()) if (f.state === 'go') { f.state = 'cut'; halves.set(key(this.peer.pub, f), f); } for (const f of this.out.values()) if (/go|wait/.test(f.state)) f.state = 'cut'; try { this.pc.close(); } catch {} this.wake?.(); this.say('end', why); }
  stop(why) { this.say('alarm', why); this.end(why); }                 // something is wrong: close at once, trust nothing more
  async bye() { await this.tell({ t: 'bye' }); await wait(120); this.end('bye'); }
  async agree() { if (this.mine) return; this.mine = true; await this.tell({ t: 'yes' }); this.check(); }
  check() { if (!this.ready && this.mine && this.theirs) { this.ready = true; this.say('ready'); } }

  // ---- everything that arrives, strictly in order
  take(d) {
    if (this.dead) return; if (!(d instanceof ArrayBuffer) || d.byteLength > 262144 || d.byteLength < 2) return this.stop('A message had the wrong shape'); const b = new Uint8Array(d);
    if (b[0] === 9) { const box = b.subarray(1); if (box.length > 90000) return this.stop('A message was too long'); this.openQ = this.openQ.then(async () => { if (this.dead) return; let m; try { m = JSON.parse(text(await this.l.inn.open(box))); } catch { return this.stop('A message was changed on the way'); } try { await this.hear(m); } catch (e) { this.stop(e.message || 'A message made no sense'); } }); }
    else if (b[0] === 8) { this.held += b.length; if (this.held > WINDOW * 2) return this.stop('More data than allowed'); this.openQ = this.openQ.then(() => this.dead ? 0 : this.piece(b)).catch((e) => this.stop(e.message)); }
    else this.stop('A message had the wrong shape');
  }
  async hear(m) {
    if (m.t === 'bye') return this.end('bye'); if (m.t === 'yes') { if (this.theirs) throw new Error('A message came twice'); this.theirs = true; return this.check(); }
    if (!this.theirs || !this.mine) throw new Error('The other device skipped the check of the numbers');
    if (m.t === 'offer') {
      if (!Array.isArray(m.f) || !m.f.length || m.f.length > 200) throw new Error('A strange offer'); if ([...this.inn.values()].filter((f) => f.state === 'ask').length > 400) throw new Error('Too many offers');
      const l = m.f.map((x) => { if (!ID.test(x.id) || this.inn.has(x.id) || !Number.isSafeInteger(x.size) || x.size < 0) throw new Error('A strange offer'); const name = cleanName(x.name); return { id: x.id, name, size: x.size, mod: Number(x.mod) || 0, risk: risky(name), renamed: name !== x.name, state: 'ask', dir: 'in', got: 0 }; });
      if (l.some((f) => f.size > MAX)) { this.tell({ t: 'no', ids: l.map((f) => f.id), why: 'big' }); return this.say('note', 'A file above 10 GB was refused'); }
      for (const f of l) this.inn.set(f.id, f); return this.say('offer', l);
    }
    if (m.t === 'no') { for (const id of m.ids || []) { const f = this.out.get(id); if (f && f.state !== 'done') { f.state = f.state === 'go' ? 'stopped' : 'no'; f.why = m.why === 'big' ? 'Above 10 GB' : ''; } } this.wake?.(); return this.say('list'); }
    if (m.t === 'take') { for (const x of m.f) { const f = this.out.get(x.id); if (!f) throw new Error('A strange answer'); if (f.state !== 'ask') continue; const n = chunks(f.size); if (!Number.isInteger(x.from) || x.from < 0 || x.from > n || x.from > (f.leaves?.length || 0)) throw new Error('A strange answer'); f.from = x.from; f.state = 'wait'; this.queue.push(f); } this.say('list'); return void this.pump(); }
    if (m.t === 'start') { const f = this.inn.get(m.id); if (!f || !f.ok || !/yes|stopped/.test(f.state) || this.now) throw new Error('A file came without permission'); const sid = unb64(m.sid); if (sid.length !== 16 || (f.state === 'yes' && m.from !== f.leaves.length)) throw new Error('A strange start'); if (f.state === 'stopped') { this.now = f; return; } f.lock = await FileLock.make(this.l.files, sid, !this.l.host, f.size); f.state = 'go'; f.t0 = performance.now(); f.at0 = f.got; f.next = m.from; this.now = f; return this.say('list'); }
    if (m.t === 'ack') { const f = this.cur; if (f && f.id === m.id) { if (!Number.isInteger(m.n) || m.n < f.acked || m.n > f.sent) throw new Error('A strange answer'); f.acked = m.n; f.got = Math.min(f.size, m.n * CHUNK); this.wake?.(); this.say('move', f); } return; }
    if (m.t === 'end') return this.finish(m);
    if (m.t === 'halt') { const f = this.inn.get(m.id); if (!f || f.state === 'done') return; if (this.now === f) this.now = null; if (f.state !== 'stopped') { f.state = 'stopped'; f.why = m.why === 'changed' ? 'The file changed on the other device while it was sent' : ''; } await f.sink?.drop(); f.sink = null; f.leaves = null; return this.say('list'); }
    if (m.t === 'got') { const f = this.out.get(m.id), r = m.r; if (!f || f.state !== 'check') return; const mine = { name: f.name, size: f.size, root: hex(f.root), from: b64(this.me.pub), to: b64(this.peer.pub), at: r?.at }; if (typeof r?.at !== 'number' || !await signed(this.peer.pub, await receipt(mine), unb64(m.s))) throw new Error('The receipt does not fit the file'); f.state = 'done'; f.leaves = null; const s = await sign(this.me, await receipt(mine)); this.tell({ t: 'sig', id: f.id, s: b64(s) }); this.say('receipt', { ...mine, dir: 'out', who: this.peer.name, sFrom: b64(s), sTo: m.s, quantum: this.l.quantum }); this.say('list'); return this.over?.(); }
    if (m.t === 'sig') { const f = this.inn.get(m.id); if (!f?.rec) return; const r = f.rec; f.rec = null; if (!await signed(this.peer.pub, await receipt(r), unb64(m.s))) throw new Error('The receipt does not fit the file'); return this.say('receipt', { ...r, dir: 'in', who: this.peer.name, sFrom: m.s, sTo: f.mySig, quantum: this.l.quantum }); }
    throw new Error('An unknown message');
  }

  // ---- receiving
  async accept(list, open) {
    const f2 = []; for (const f of list) { const h = halves.get(key(this.peer.pub, f)); if (h?.disk) await h.disk.catch(() => {}); if (h && h.sink && h.leaves) { halves.delete(key(this.peer.pub, f)); f.sink = h.sink; f.leaves = h.leaves; f.got = Math.min(f.size, h.leaves.length * CHUNK); } else { f.leaves = []; f.open = open; } f.ok = true; f.state = 'yes'; f2.push({ id: f.id, from: f.leaves.length }); }
    this.tell({ t: 'take', f: f2 }); this.say('list');
  }
  known(list) { return list.every((f) => halves.get(key(this.peer.pub, f))?.sink); }
  refuse(list) { for (const f of list) f.state = 'no'; this.tell({ t: 'no', ids: list.map((f) => f.id) }); this.say('list'); }
  async piece(b) {
    this.held -= b.length; const f = this.now; if (!f) throw new Error('Data came without a file'); if (f.state === 'stopped') return; const i = new DataView(b.buffer, b.byteOffset).getUint32(1), n = chunks(f.size); if (i !== f.next || i >= n) throw new Error('A piece is missing or came twice'); f.next++;
    const want = Math.min(CHUNK, f.size - i * CHUNK); if (b.length !== want + 21) throw new Error('A piece has the wrong length');
    const p = f.lock.open(i, b.subarray(5)).then(async (x) => [x, await leaf(x)]); p.catch(() => {}); (f.pack ||= []).push(p); if (f.pack.length >= BLOCK || i === n - 1) { const l = f.pack; f.pack = []; const prev = f.disk || Promise.resolve(); f.disk = prev.then(() => this.store(f, l, i + 1)); f.disk.catch((e) => { if (!this.dead && f.state === 'go') this.broken(f, e); }); if ((f.wq = (f.wq || 0) + 1) > 6) await f.disk.catch(() => {}); }
  }
  async store(f, l, upto) {
    let r; try { r = await Promise.all(l); } catch { await f.sink?.drop(); f.sink = null; throw new Error('CHANGED'); } if (f.state === 'stopped') return;
    f.sink ||= await f.open(f); const at = f.leaves.length * CHUNK, buf = r.length === 1 ? r[0][0] : cat(...r.map((x) => x[0])); await f.sink.write(at, buf); for (const x of r) f.leaves.push(x[1]); f.got = Math.min(f.size, upto * CHUNK); f.wq--; if (!this.dead) this.tell({ t: 'ack', id: f.id, n: upto }); this.say('move', f);
  }
  broken(f, e) { if (e.message === 'CHANGED') return this.stop('A piece of the file was changed on the way. Nothing of it was kept.'); f.why = /quota|space|full/i.test(e.name + e.message) ? 'No space left on this device' : 'Could not write the file'; this.cancel(f); }
  async finish(m) {
    const f = this.inn.get(m.id); if (!f) throw new Error('A strange ending'); if (f.state === 'stopped') { if (this.now === f) this.now = null; return; } if (this.now !== f || f.next !== chunks(f.size)) throw new Error('A file ended too early'); this.now = null; try { await f.disk; } catch { return; } if (f.state !== 'go') return;
    f.state = 'check'; this.say('list'); const mine = await root(f.leaves, f.size); let sent; try { sent = unb64(m.root); } catch { sent = bytes(1); }
    if (!same(mine, sent)) { await f.sink?.drop(); f.state = 'stopped'; return this.stop('The whole file does not fit its seal. It was thrown away.'); }
    try { f.sink ||= await f.open(f); f.saved = await f.sink.done(); } catch (e) { f.state = 'stopped'; f.why = 'Could not save the file: ' + e.message; this.tell({ t: 'no', ids: [f.id] }); return this.say('list'); }
    f.sink = null; f.leaves = null; f.state = 'done'; f.secs = (performance.now() - f.t0) / 1000; const r = { name: f.name, size: f.size, root: hex(mine), from: b64(this.peer.pub), to: b64(this.me.pub), at: Date.now() }; f.rec = r; f.mySig = b64(await sign(this.me, await receipt(r))); this.tell({ t: 'got', id: f.id, r: { at: r.at }, s: f.mySig }); this.say('list');
  }

  // ---- sending
  offer(files, old = []) {
    const l = []; for (const f of files) { if (f.size > MAX) { this.say('note', `${f.name} is above 10 GB`); continue; } const o = old.find((x) => x.file === f), it = { id: b64(bytes(12)), file: f, name: cleanName(f.name), size: f.size, mod: f.lastModified || 0, state: 'ask', dir: 'out', got: 0, leaves: o?.leaves || [] }; this.out.set(it.id, it); l.push(it); }
    for (let i = 0; i < l.length; i += 100) this.tell({ t: 'offer', f: l.slice(i, i + 100).map((f) => ({ id: f.id, name: f.name, size: f.size, mod: f.mod })) }); this.say('list'); return l;
  }
  cancel(f) { if (/done|stopped|no|check|cut/.test(f.state)) return; const was = f.state; f.state = 'stopped'; if (f.dir === 'in') { this.tell({ t: 'no', ids: [f.id] }); f.sink?.drop(); f.sink = null; } else if (was !== 'go') this.tell({ t: 'halt', id: f.id }); this.wake?.(); this.say('list'); }
  async pump() { if (this.cur) return; let f; while (!this.dead && (f = this.queue.shift())) { if (f.state !== 'wait') continue; this.cur = f; try { await this.push(f); } catch (e) { if (!this.dead) { f.state = 'stopped'; f.why = e.message; this.tell({ t: 'halt', id: f.id, why: e.changed ? 'changed' : '' }); this.say('list'); } } this.cur = null; } }
  async push(f) {
    const n = chunks(f.size), sid = bytes(16), lock = await FileLock.make(this.l.files, sid, this.l.host, f.size); f.leaves.length = f.from; f.sent = f.acked = f.from; f.state = 'go'; f.t0 = performance.now(); f.at0 = f.got = Math.min(f.size, f.from * CHUNK); await this.tell({ t: 'start', id: f.id, sid: b64(sid), from: f.from }); this.say('list');
    const prep = async (a) => { const z = Math.min(n, a + BLOCK); let buf; try { buf = new Uint8Array(await f.file.slice(a * CHUNK, Math.min(f.size, z * CHUNK)).arrayBuffer()); } catch { throw Object.assign(new Error('The file changed or was moved while it was sent'), { changed: 1 }); } if (buf.length !== Math.min(f.size, z * CHUNK) - a * CHUNK) throw Object.assign(new Error('The file changed while it was sent'), { changed: 1 });
      return Promise.all(Array.from({ length: z - a }, async (_, j) => { const p = buf.subarray(j * CHUNK, (j + 1) * CHUNK), [c, h] = await Promise.all([lock.seal(a + j, p), leaf(p)]); return [cat(Uint8Array.of(8), u32(a + j), c), h]; })); };
    const ahead = []; let nx = f.from; const fill = () => { while (ahead.length < 3 && nx < n) { const p = prep(nx); p.catch(() => {}); ahead.push(p); nx += BLOCK; } }; fill();
    const room = (ok) => new Promise((r) => { const t = () => { if (this.dead || f.state !== 'go' || ok()) { this.wake = null; this.ch.removeEventListener('bufferedamountlow', t); r(); } }; this.wake = t; this.ch.addEventListener('bufferedamountlow', t); t(); });
    while (ahead.length) { const l = await ahead.shift(); fill(); if ((f.sent - f.acked) * CHUNK > WINDOW) await room(() => (f.sent - f.acked) * CHUNK <= WINDOW); if (this.ch.bufferedAmount > HIGH) await room(() => this.ch.bufferedAmount <= HIGH / 2); if (this.dead) return; if (f.state !== 'go') return void this.tell({ t: 'halt', id: f.id }); await this.sealQ; for (const [b, h] of l) { this.ch.send(b); f.leaves.push(h); f.sent++; } }
    f.root = await root(f.leaves, f.size); if (f.state !== 'go') return void this.tell({ t: 'halt', id: f.id }); f.state = 'check'; await this.tell({ t: 'end', id: f.id, root: b64(f.root) }); this.say('list'); await new Promise((r) => { this.over = r; this.addEventListener('end', r, { once: true }); this.wake = () => { if (f.state !== 'check') r(); }; });
  }
}
