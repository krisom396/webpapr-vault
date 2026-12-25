// Where arriving files go. Pieces are written to disk as they come, never collected in memory.
export const MAX = 10 * 1024 ** 3;
const RISK = /\.(exe|msi|msix|bat|cmd|com|scr|pif|ps1|vbs|vbe|js|jse|wsf|hta|lnk|url|reg|jar|dmg|pkg|app|command|sh|apk|ipa|deb|rpm|iso|img|docm|xlsm|pptm|crx|mobileconfig)$/i;
export function cleanName(n) {
  n = String(n ?? '').normalize('NFC').replace(/[\p{C}\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, '').replace(/[\\/:*?"<>|]/g, '_').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  if (n.length > 150) { const e = (n.match(/\.[^.]{1,12}$/) || [''])[0]; n = n.slice(0, 150 - e.length) + e; } return n || 'file';
}
export const risky = (n) => RISK.test(n);
export const size = (b) => { const u = ['bytes', 'KB', 'MB', 'GB']; let i = 0; while (b >= 1000 && i < 3) { b /= 1000; i++; } return (i && b < 100 ? b.toFixed(1) : Math.round(b)) + ' ' + u[i]; };

const free = async (dir, name) => { const [, a, e] = name.match(/^(.*?)(\.[^.]*)?$/s); for (let i = 1; i < 500; i++) { const n = i === 1 ? name : `${a} (${i})${e || ''}`; try { await dir.getFileHandle(n); } catch (x) { if (x.name === 'NotFoundError') return n; } } throw new Error('Too many files with that name'); };
class Disk { constructor(h, w) { this.h = h; this.w = w; } write(at, b) { return this.w.write({ type: 'write', position: at, data: b }); } async done() { await this.w.close(); return null; } async drop() { try { await this.w.abort(); } catch {} } }
class Phone {                                                         // phones: the browser's own private storage, then one tap to save
  constructor(name) { this.name = name; this.id = 0; this.wait = new Map(); this.k = new Worker(new URL('./disk.js', import.meta.url)); this.k.onmessage = (e) => { const p = this.wait.get(e.data.id); this.wait.delete(e.data.id); if (e.data.err) p.j(new Error(e.data.err)); else p.r(e.data.v); }; }
  ask(m, move = []) { return new Promise((r, j) => { const id = ++this.id; this.wait.set(id, { r, j }); this.k.postMessage({ ...m, id }, move); }); }
  open(n) { return this.ask({ do: 'open', name: this.name, size: n }); }
  write(at, b) { return this.ask({ do: 'write', at, b }, [b.buffer]); }
  async done() { await this.ask({ do: 'close' }); this.k.terminate(); keepList([...keepList(), this.name]); return this.name; }
  async drop() { try { await this.ask({ do: 'drop' }); } catch {} this.k.terminate(); }
}
export const keepList = (l) => { if (l) localStorage.setItem('vault.kept', JSON.stringify(l)); try { return JSON.parse(localStorage.getItem('vault.kept') || '[]'); } catch { return []; } };
const store = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('vault', { create: true });
export const kept = async (n) => (await (await store()).getFileHandle(n)).getFile();
export async function forget(n) { keepList(keepList().filter((x) => x !== n)); try { await (await store()).removeEntry(n); } catch {} }
export async function tidy() { try { const s = await store(), k = new Set(keepList()); for await (const n of s.keys()) if (!k.has(n)) try { await s.removeEntry(n); } catch {} } catch {} }   // only halves that never finished

// must be called from a click. Gives back open(file) -> writer
export async function place(files) {
  if (window.showSaveFilePicker && files.length === 1) { const h = await showSaveFilePicker({ suggestedName: files[0].name, id: 'vault' }); return async () => new Disk(h, await h.createWritable()); }
  if (window.showDirectoryPicker && files.length > 1) { const d = await showDirectoryPicker({ mode: 'readwrite', id: 'vault' }); return async (f) => { const h = await d.getFileHandle(await free(d, f.name), { create: true }); return new Disk(h, await h.createWritable()); }; }
  const need = files.reduce((n, f) => n + f.size, 0), e = await navigator.storage?.estimate?.() || {}; if (e.quota && e.quota - e.usage < need) throw new Error(`Not enough free space in this browser: ${size(need)} needed, ${size(Math.max(0, e.quota - e.usage))} free`);
  try { await navigator.storage.persist?.(); } catch {}
  return async (f) => { const p = new Phone(await free(await store(), f.name)); await p.open(f.size); return p; };
}
