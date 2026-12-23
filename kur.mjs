// Kurları okur ve site/kur.json dosyasına yazar. GitHub Actions'ta çalışır.
// MERKEZ: Merkez Bankası'nın bir önceki iş günü 15:30 döviz satış kuru (bugün geçerli olan).
// 11:00 : Merkez Bankası'nın bugün saat 11:00'de belirlediği kur (alış).
// HAREM : kur.doviz.com/harem sayfasındaki satış kuru ve satırın saati (sayfa görünmez tarayıcıda açılıp canlı rakam beklenir).
import { writeFileSync } from 'node:fs';
const TZ = 'Europe/Istanbul';
const parts = d => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(d).map(p => [p.type, p.value]));
const now = new Date(), P = parts(now), today = `${P.day}.${P.month}.${P.year}`;
const num = v => { v = String(v || '').trim().replace(/\s/g, ''); if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.'); const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' };
async function get(url) { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) }); return { status: r.status, text: r.ok ? await r.text() : '' }; }

async function merkez() {
  const d = new Date(Date.UTC(+P.year, +P.month - 1, +P.day, 12));
  for (let i = 0; i < 14; i++) {
    d.setUTCDate(d.getUTCDate() - 1); const w = d.getUTCDay(); if (w === 0 || w === 6) continue;
    const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0'), g = String(d.getUTCDate()).padStart(2, '0');
    const r = await get(`https://www.tcmb.gov.tr/kurlar/${y}${m}/${g}${m}${y}.xml`);
    console.log('MERKEZ', `${g}.${m}.${y}`, r.status);
    if (!/CurrencyCode="USD"/.test(r.text)) continue;
    const sel = c => { const x = r.text.match(new RegExp(`CurrencyCode="${c}"[\\s\\S]*?<ForexSelling>([\\d.]+)</ForexSelling>`)); return x ? parseFloat(x[1]) : 0; };
    const USD = sel('USD'), EUR = sel('EUR');
    if (USD && EUR) return { USD, EUR, lbl: today, day: today, kaynak: `${g}.${m}.${y} 15:30` };
  }
  return { err: 'Merkez Bankası kuru alınamadı', day: today };
}
async function onbir() {
  if (P.weekday === 'Sat' || P.weekday === 'Sun') return { err: 'Hafta sonu 11:00 kuru yok', day: today };
  if (+P.hour < 11) return { err: '11:00 kuru henüz açıklanmadı', day: today };
  const r = await get(`https://www.tcmb.gov.tr/reeskontkur/${P.year}${P.month}/${P.day}${P.month}${P.year}-1100.xml`);
  console.log('11:00', r.status);
  if (!r.text) return { err: r.status === 404 ? '11:00 kuru henüz açıklanmadı' : '11:00 kuru alınamadı', day: today };
  const sel = c => { const x = r.text.match(new RegExp(`<doviz_cinsi>\\s*${c}\\s*</doviz_cinsi>[\\s\\S]*?<alis>\\s*([\\d.,]+)\\s*</alis>`)); return x ? num(x[1]) : 0; };
  const USD = sel('USD'), EUR = sel('EUR');
  return USD && EUR ? { USD, EUR, lbl: today, day: today } : { err: '11:00 kuru alınamadı', day: today };
}
async function harem() {
  const { chromium } = await import('playwright-core');
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  try {
    const pg = await b.newPage({ userAgent: UA['user-agent'], locale: 'tr-TR', timezoneId: TZ });
    await pg.goto('https://kur.doviz.com/harem', { waitUntil: 'domcontentloaded', timeout: 45000 });
    const oku = () => pg.evaluate(() => [...document.querySelectorAll('tr')].map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, ' ').trim())));
    const bul = rows => {
      const row = c => { for (const x of rows) { const j = x.join(' '); if (new RegExp('\\b' + c + '\\b').test(j) && /harem/i.test(j)) { const n = x.filter(v => /^\d{1,3}(\.\d{3})*,\d+$|^\d+,\d+$/.test(v)), t = x.find(v => /^\d{1,2}:\d{2}$/.test(v)); if (n.length >= 2) return { v: num(n[1]), t }; } } return null; };
      return { u: row('USD'), e: row('EUR') };
    };
    let ilk = null, son = null;
    for (let i = 0; i < 20; i++) { // canlı rakamlar sayfaya sonradan gelir: en geç ~20 sn bekle
      const r = bul(await oku()); if (r.u && r.e) { if (!ilk) ilk = r; son = r; if (i >= 6 && (son.u.t !== ilk.u.t || son.u.v !== ilk.u.v)) break; }
      await pg.waitForTimeout(1000);
    }
    console.log('HAREM ilk', JSON.stringify(ilk), 'son', JSON.stringify(son));
    if (!son) { const rows = await oku(); console.log('HAREM satırlar', JSON.stringify(rows.slice(0, 12))); return { err: 'Harem kuru alınamadı', day: today }; }
    const t = [son.u.t, son.e.t].filter(Boolean).sort().pop() || `${P.hour}:${P.minute}`;
    return { USD: son.u.v, EUR: son.e.v, lbl: `Harem ${today} ${t}`, day: today };
  } finally { await b.close(); }
}
const safe = async (f, e) => { try { return await f(); } catch (x) { console.log('HATA', e, x.message); return { err: e + ' kuru alınamadı', day: today }; } };
const out = { M: await safe(merkez, 'Merkez Bankası'), A: await safe(onbir, '11:00'), H: await safe(harem, 'Harem'), at: now.toISOString() };
console.log(JSON.stringify(out, null, 1));
writeFileSync('site/kur.json', JSON.stringify(out));
