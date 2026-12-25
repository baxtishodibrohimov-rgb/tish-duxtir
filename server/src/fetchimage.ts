// Internetdan rasm olish (Claude bergan havola). Faqat https, faqat ochiq internet manzillari: server ichki tarmog'iga
// (baza, boshqa konteynerlar, 127.0.0.1) so'rov yuborib bo'lmaydi — manzil ulanish paytida tekshiriladi.
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { bad } from './errors.js';

const MAX = 5 * 1024 * 1024, TIMEOUT = 15_000, HOPS = 4;
const block = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) block.addSubnet(a, n, 'ipv4');
const v6 = new net.BlockList();
v6.addSubnet('2000::', 3, 'ipv6');                      // faqat ochiq internet (global unicast)
const v6bad = new net.BlockList();
for (const [a, n] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) v6bad.addSubnet(a, n, 'ipv6');

export const publicIp = (ip: string) => (net.isIPv4(ip) ? !block.check(ip, 'ipv4') : net.isIPv6(ip) && v6.check(ip, 'ipv6') && !v6bad.check(ip, 'ipv6'));

const lookup: net.LookupFunction = (host, opts, cb) => {
  dns.lookup(host, { family: opts.family, hints: opts.hints, all: true }, (e, list) => {
    if (e) return cb(e, '', 0);
    if (!list.length || list.some((x) => !publicIp(x.address))) return cb(new Error('ichki manzil'), '', 0);
    if (opts.all) (cb as unknown as (e: null, l: dns.LookupAddress[]) => void)(null, list);
    else cb(null, list[0]!.address, list[0]!.family);
  });
};

export function checkUrl(s: string): URL {
  let u: URL;
  try { u = new URL(s); } catch { throw bad('Havola noto‘g‘ri'); }
  if (u.protocol !== 'https:' || (u.port && u.port !== '443') || u.username || u.password) throw bad('Faqat oddiy https havola mumkin');
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) throw bad('IP manzilli havola mumkin emas');   // IP uchun lookup chaqirilmaydi
  return u;
}

export async function fetchImage(url: string, hop = 0): Promise<Buffer> {
  const u = checkUrl(url);
  const r = await new Promise<{ next?: string; body?: Buffer }>((ok, no) => {
    const err = (m: string) => { clearTimeout(timer); req.destroy(); no(bad(m)); };
    const req = https.get(u, { lookup, agent: false, headers: { accept: 'image/jpeg,image/png,image/webp', 'user-agent': 'Mozilla/5.0 (compatible; image-fetch)' } }, (res) => {
      const st = res.statusCode ?? 0;
      if (st >= 300 && st < 400 && res.headers.location) { clearTimeout(timer); res.destroy(); return ok({ next: new URL(res.headers.location, u).href }); }
      if (st !== 200) return err(`Rasm saytidan javob: ${st}`);
      if (Number(res.headers['content-length'] ?? 0) > MAX) return err('Rasm 5 MB dan katta');
      const parts: Buffer[] = []; let size = 0;
      res.on('data', (d: Buffer) => { size += d.length; if (size > MAX) err('Rasm 5 MB dan katta'); else parts.push(d); });
      res.on('end', () => { clearTimeout(timer); ok({ body: Buffer.concat(parts) }); });
      res.on('error', () => err('Rasm yuklab olinmadi'));
    });
    const timer = setTimeout(() => err('Rasm sayti 15 soniyada javob bermadi'), TIMEOUT);
    req.on('error', (e) => err(e.message === 'ichki manzil' ? 'Bu manzilga ruxsat yo‘q' : 'Rasm yuklab olinmadi (saytga ulanib bo‘lmadi)'));
  });
  if (r.body) return r.body;
  if (hop >= HOPS) throw bad('Havola juda ko‘p marta boshqa manzilga yo‘naltirdi');
  return fetchImage(r.next!, hop + 1);
}
