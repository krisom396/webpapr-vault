// The direct line between two devices. No server of any kind: iceServers stays empty and only addresses of the local network are used.
import { H, bytes, cat, unb64, b64, same, sealReply, openReply, wayBack, greet, text, utf } from './locks.js';
export const FIND = 60000;                                            // after the reply is read, this long to find each other
export const LIFE = 180000;                                           // an invitation lives three minutes and works once
const VER = 1, B64S = /^[A-Za-z0-9+/]{4,64}$/, UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const local4 = (a) => a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] < 32) || (a[0] === 192 && a[1] === 168) || (a[0] === 169 && a[1] === 254) || a[0] === 127;
export const isLocal = (ip) => { if (/^\d+(\.\d+){3}$/.test(ip)) return local4(ip.split('.').map(Number)); return /^(f[cd]|fe[89ab])/i.test(ip) || ip === '::1' || /\.local$/.test(ip); };

// ---- network facts of one side, small enough for a QR code
function facts(sdp) {
  const one = (r) => (sdp.match(r) || [])[1] || '', fp = Uint8Array.from(one(/a=fingerprint:sha-256 ([0-9A-F:]+)/i).split(':'), (x) => parseInt(x, 16)), c = [];
  for (const m of sdp.matchAll(/a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gi)) { const h = m[1], p = +m[2]; if (/^\d+(\.\d+){3}$/.test(h)) { const a = h.split('.').map(Number); if (local4(a) && a[0] !== 127) c.push({ h, b: cat(Uint8Array.of(4, ...a), Uint8Array.of(p >> 8, p & 255)) }); } else if (h.endsWith('.local') && UUID.test(h.slice(0, -6))) c.push({ h, b: cat(Uint8Array.of(1), Uint8Array.from(h.slice(0, -6).replace(/-/g, '').match(/../g), (x) => parseInt(x, 16)), Uint8Array.of(p >> 8, p & 255)) }); }
  return { u: one(/a=ice-ufrag:(\S+)/), p: one(/a=ice-pwd:(\S+)/), fp, c: c.slice(0, 5) };
}
const pack = (f) => cat(f.fp, Uint8Array.of(f.u.length), utf(f.u), Uint8Array.of(f.p.length), utf(f.p), Uint8Array.of(f.c.length), ...f.c.map((x) => x.b));
class Rd { constructor(b) { this.b = b; this.i = 0; } take(n) { if (this.i + n > this.b.length) throw new Error('This code is not complete'); return this.b.subarray(this.i, this.i += n); } n() { return this.take(1)[0]; } }
function unpack(r) {
  const fp = r.take(32), u = text(r.take(r.n())), p = text(r.take(r.n())), n = r.n(), c = []; if (!B64S.test(u) || !B64S.test(p) || p.length < 22 || n > 5) throw new Error('This code is damaged');
  for (let i = 0; i < n; i++) { const t = r.n(); let h; if (t === 4) { const a = [...r.take(4)]; if (!local4(a) || a[0] === 127) throw new Error('This code points outside your network'); h = a.join('.'); } else if (t === 1) { const x = [...r.take(16)].map((y) => y.toString(16).padStart(2, '0')).join(''); h = `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}.local`; } else throw new Error('This code is damaged'); const q = r.take(2), port = q[0] << 8 | q[1]; if (port < 1024) throw new Error('This code is damaged'); c.push({ h, port }); }
  return { fp, u, p, c };
}
const sdp = (f, setup) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', ...f.c.map((x, i) => `a=candidate:${i + 1} 1 udp ${2122260223 - i * 256} ${x.h} ${x.port} typ host`), `a=ice-ufrag:${f.u}`, `a=ice-pwd:${f.p}`, `a=fingerprint:sha-256 ${[...f.fp].map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase()}`, `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', ''].join('\r\n');
const gathered = (pc) => new Promise((r) => { if (pc.iceGatheringState === 'complete') return r(); const t = setTimeout(r, 2500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); r(); } }); });
// Reading a code takes a person half a minute, and a browser stops looking after 15 seconds. So look again until the line is open or the time is over.
function knock(pc, ch, list) { let n = 0; const t = setInterval(() => { if (ch.readyState !== 'connecting' || pc.signalingState === 'closed') return clearInterval(t); if (!/failed|disconnected/.test(pc.connectionState + pc.iceConnectionState)) return; n++; list.forEach((x, i) => pc.addIceCandidate({ sdpMid: '0', candidate: `candidate:${n * 10 + i} 1 udp ${2122260223 - n * 10 - i} ${x.h} ${x.port} typ host` }).catch(() => {})); }, 2000); }
const make = (cert) => { const pc = new RTCPeerConnection({ iceServers: [], ...(cert ? { certificates: [cert] } : {}) }), ch = pc.createDataChannel('v', { negotiated: true, id: 0, ordered: true }); ch.binaryType = 'arraybuffer'; return { pc, ch }; };

// ---- the device that shows the first code. back = { fp, pub } of a remembered device that may come in without a reply code
export async function invite({ me, back, onlink, onfail, life = LIFE }) {
  const { pc, ch } = make(); await pc.setLocalDescription(await pc.createOffer()); await gathered(pc);
  const f = facts(pc.localDescription.sdp); if (!f.c.length) { pc.close(); throw new Error('This device is not on a Wi-Fi or cable network. Join the same Wi-Fi first.'); }
  const secret = bytes(32), hint = back ? (await H('hint', back.pub)).subarray(0, 8) : new Uint8Array(0), code = cat(Uint8Array.of(VER, back ? 1 : 0), secret, pack(f), hint);
  let state = 'open', wrong = 0; const end = (why) => { if (state === 'done') return; state = 'done'; clearTimeout(timer); pc.close(); secret.fill(0); onfail?.(why); };
  const timer = setTimeout(() => end('late'), life);
  const run = async (fpB, wait) => { try { const bind = await H('link', code, f.fp, fpB), l = await shake({ pc, ch, host: true, me, secret, bind, wait }); if (back && !same(l.peer.pub, back.pub)) throw new Error('A different device answered'); state = 'done'; clearTimeout(timer); l.fp = fpB; secret.fill(0); onlink(l); } catch (e) { end(e.message); } };
  if (back) { const w = await wayBack(secret, code); await pc.setRemoteDescription({ type: 'answer', sdp: sdp({ ...w, fp: back.fp, c: [] }, 'active') }); state = 'taken'; run(back.fp); }
  return { code: b64(code), until: Date.now() + life, cancel: () => end('cancelled'),
    async answer(str) {
      if (state !== 'open') throw new Error('This invitation is already used');
      let a, raw; try { raw = unb64(strip(str)); if (raw[0] !== VER || raw[1] !== 2) throw 0; } catch { throw new Error('That is not a reply code'); }
      try { a = unpack(new Rd(await openReply(secret, code, raw.subarray(2)))); } catch { if (++wrong >= 5) end('Too many wrong codes. Make a new invitation.'); throw new Error('This reply belongs to a different invitation'); }
      if (state !== 'open') throw new Error('This invitation is already used'); state = 'taken'; clearTimeout(timer); await pc.setRemoteDescription({ type: 'answer', sdp: sdp(a, 'active') }); knock(pc, ch, a.c); run(a.fp, FIND);
    } };
}
export const strip = (s) => { s = String(s).trim(); const i = s.indexOf('#'); return (i >= 0 ? s.slice(i + 1) : s).replace(/\s+/g, ''); };
export const kindOf = (s) => { try { const b = unb64(strip(s)); return b[0] !== VER || b.length < 60 || b.length > 900 ? '' : b[1] === 2 ? 'reply' : b[1] < 2 ? 'invite' : ''; } catch { return ''; } };

// ---- the device that read the code. Gives back the reply to show, or none when the other side already knows this device
export async function join(str, { me, cert, onlink, onfail }) {
  const code = unb64(strip(str)); if (kindOf(str) !== 'invite') throw new Error('That is not an invitation');
  const r = new Rd(code); r.take(2); const secret = r.take(32).slice(), a = unpack(r), hint = code[1] === 1 ? r.take(8) : null; if (r.i !== code.length) throw new Error('This code is damaged');
  const known = hint && same(hint, (await H('hint', me.pub)).subarray(0, 8)); if (hint && !known) throw new Error('This code was made for another device. Ask for a new invitation.');
  const { pc, ch } = make(cert); let done = 0; const end = (why) => { if (done) return; done = 1; clearTimeout(timer); pc.close(); secret.fill(0); onfail?.(why); }, timer = setTimeout(() => end('late'), LIFE + 5000);
  await pc.setRemoteDescription({ type: 'offer', sdp: sdp(a, 'actpass') }); let ans = await pc.createAnswer();
  if (known) { const w = await wayBack(secret, code); ans = { type: 'answer', sdp: ans.sdp.replace(/a=ice-ufrag:.*/, 'a=ice-ufrag:' + w.u).replace(/a=ice-pwd:.*/, 'a=ice-pwd:' + w.p) }; try { await pc.setLocalDescription(ans); } catch { pc.close(); clearTimeout(timer); throw new Error('This browser cannot use the one-scan way. Ask for a normal invitation.'); } } else await pc.setLocalDescription(ans);
  knock(pc, ch, a.c); await gathered(pc); const f = facts(pc.localDescription.sdp);
  (async () => { try { const bind = await H('link', code, a.fp, f.fp), l = await shake({ pc, ch, host: false, me, secret, bind, wait: known ? 15000 : LIFE }); if (done) return; done = 1; clearTimeout(timer); l.fp = a.fp; secret.fill(0); onlink(l); } catch (e) { end(e.message); } })();
  return { known, reply: known ? '' : b64(cat(Uint8Array.of(VER, 2), await sealReply(secret, code, pack(f)))), cancel: () => end('cancelled') };
}

async function shake({ pc, ch, host, me, secret, bind, wait = LIFE }) {
  const q = [], w = []; let dead = null; const fail = (e) => { dead ??= new Error(e); while (w.length) w.shift().j(dead); };
  ch.onmessage = (e) => { if (!(e.data instanceof ArrayBuffer)) return fail('Unexpected message'); const b = new Uint8Array(e.data); if (w.length) w.shift().r(b); else if (q.push(b) > 8) fail('Too many messages'); };
  const gone = () => fail('The other device went away'); ch.addEventListener('close', gone); pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'closed' || (pc.connectionState === 'failed' && ch.readyState !== 'connecting')) gone(); });
  await new Promise((r, j) => { if (ch.readyState === 'open') return r(); const t = setTimeout(() => j(new Error('nofind')), wait); ch.addEventListener('open', () => { clearTimeout(t); r(); }); w.push({ r, j: (e) => { clearTimeout(t); j(e); } }); });
  w.length = 0; await homeOnly(pc);
  const next = () => dead ? Promise.reject(dead) : q.length ? Promise.resolve(q.shift()) : new Promise((r, j) => { const t = setTimeout(() => j(new Error('The other device did not answer')), 15000); w.push({ r: (b) => { clearTimeout(t); r(b); }, j: (e) => { clearTimeout(t); j(e); } }); });
  const g = await greet({ host, me, secret, bind, io: { next, send: (b) => ch.send(b) } });
  return { ...g, pc, ch, host, left: q };
}
// the road between the two devices must stay inside this network
export async function road(pc) { const s = await pc.getStats(); let pair; s.forEach((x) => { if (x.type === 'transport' && x.selectedCandidatePairId) pair = s.get(x.selectedCandidatePairId); }); if (!pair) s.forEach((x) => { if (x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded') pair = x; }); const r = pair && s.get(pair.remoteCandidateId); const l = pair && s.get(pair.localCandidateId); return r ? { ip: r.address || r.ip || '', kind: r.candidateType, own: l?.address || l?.ip || '' } : null; }
// Many homes give each device a public IPv6 address. Two of them are in one home when the first half (the /64) is the same.
const half = (ip) => { if (!/^[0-9a-f:]+$/i.test(ip) || !ip.includes(':')) return ''; const [a, b] = ip.split('::'), x = a ? a.split(':') : [], y = b ? b.split(':') : []; return (b === undefined ? x : [...x, ...Array(Math.max(0, 8 - x.length - y.length)).fill('0'), ...y]).slice(0, 4).map((v) => parseInt(v, 16)).join(':'); };
// A browser may hide its own address. The codes carry only home addresses, so then the road began inside the home and a direct IPv6 one is accepted.
export const sameHome = (r) => !!half(r.ip) && (r.own && !isLocal(r.own) ? half(r.own) === half(r.ip) : r.kind === 'host' || r.kind === 'prflx');
export async function homeOnly(pc) { const r = await road(pc); if (r && (r.kind === 'relay' || (r.ip && !isLocal(r.ip) && !sameHome(r)))) throw new Error('The link leaves your local network, so it was closed'); return r; }
