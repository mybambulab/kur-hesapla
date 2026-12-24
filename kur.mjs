// Kurları okur ve site/kur.json dosyasına yazar. GitHub Actions'ta çalışır.
// MERKEZ: Merkez Bankası'nın bir önceki iş günü 15:30 döviz satış kuru (bugün geçerli olan).
// 11:00 : Merkez Bankası'nın bugün saat 11:00'de belirlediği kur (alış).
// HAREM : kur.doviz.com/harem sayfasındaki satış kuru ve satırın saati (sayfa görünmez tarayıcıda açılıp canlı rakam beklenir).
import { writeFileSync, readFileSync } from 'node:fs';
const TZ = 'Europe/Istanbul';
const parts = d => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(d).map(p => [p.type, p.value]));
const now = new Date(), P = parts(now), today = `${P.day}.${P.month}.${P.year}`;
const num = v => { v = String(v || '').trim().replace(/\s/g, ''); if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.'); const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' };
// Merkez Bankası dosyası: önce düz bağlantı (3 deneme). Bağlantı kurulamazsa (bazı sunucuları sertifika zincirini eksik gönderiyor;
// Node bunu tamamlayamaz, Chrome tamamlar) aynı dosya görünmez Chrome ile açılır.
let tarayici = null;
async function chromeGet(url) {
  const { chromium } = await import('playwright-core');
  tarayici = tarayici || await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const pg = await tarayici.newPage({ userAgent: UA['user-agent'] });
  try { const r = await pg.goto(url, { timeout: 30000 }); return { status: r ? r.status() : 0, text: r && r.ok() ? await r.text() : '' }; }
  finally { await pg.close(); }
}
async function get(url) {
  let hata = '';
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) }); if (r.ok || r.status === 404) return { status: r.status, text: r.ok ? await r.text() : '' }; hata = 'HTTP ' + r.status; }
    catch (e) { hata = (e.cause && e.cause.code) || e.message; }
    await new Promise(x => setTimeout(x, 1500 * (i + 1)));
  }
  console.log('düz bağlantı olmadı', url, hata, '— Chrome ile deneniyor');
  try { return await chromeGet(url); } catch (e) { console.log('Chrome ile de olmadı', e.message); return { status: 0, text: '' }; }
}
// bir önceki yayından (sayfanın şu anki kur.json'u) bugün için geçerli kayıt: gece bağlanılamazsa
let onceki = null;
async function oncekiKayit() {
  if (onceki) return onceki;
  try { const r = await fetch('https://mybambulab.github.io/kur-hesapla/kur.json?t=' + Date.now(), { signal: AbortSignal.timeout(15000) }); onceki = r.ok ? await r.json() : {}; } catch (e) { onceki = {}; }
  return onceki;
}
const parseM = t => { if (!/CurrencyCode="USD"/.test(t || '')) return null; const sel = c => { const x = t.match(new RegExp(`CurrencyCode="${c}"[\\s\\S]*?<ForexSelling>([\\d.]+)</ForexSelling>`)); return x ? parseFloat(x[1]) : 0; }; const USD = sel('USD'), EUR = sel('EUR'); return USD && EUR ? { USD, EUR } : null; };
const ddmmyyyy = d => `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;

async function merkez() {
  // 1) "bugünün kuru" dosyası (today.xml). İçindeki tarih bugünden önceyse bugün geçerli kur odur.
  //    Bugünün tarihini taşıyorsa (15:30'dan sonra) yarının kurudur: "next" olarak saklanır (gece bağlanılamazsa sayfa onu kullanır).
  const t0 = new Date(Date.UTC(+P.year, +P.month - 1, +P.day, 12));
  let next = null;
  const t = await get('https://www.tcmb.gov.tr/kurlar/today.xml'), tv = parseM(t.text), tm = (t.text || '').match(/Tarih="(\d\d)\.(\d\d)\.(\d{4})"/);
  console.log('MERKEZ today.xml', t.status, tm ? tm[0] : '');
  if (tv && tm) {
    const td = new Date(Date.UTC(+tm[3], +tm[2] - 1, +tm[1], 12));
    if (td < t0) return { ...tv, lbl: today, day: today, kaynak: `${tm[1]}.${tm[2]}.${tm[3]} 15:30` };
    const n = new Date(td); do n.setUTCDate(n.getUTCDate() + 1); while (n.getUTCDay() === 0 || n.getUTCDay() === 6);
    next = { ...tv, lbl: ddmmyyyy(n), day: ddmmyyyy(n) };
  }
  // 2) bir önceki iş günü dosyası. Dosya YOKSA (404: hafta sonu / tatil) bir gün daha geri gidilir; bağlantı hatasında geri GİDİLMEZ.
  if (t.status) {
    const d = new Date(t0);
    for (let i = 0; i < 14; i++) {
      d.setUTCDate(d.getUTCDate() - 1); const w = d.getUTCDay(); if (w === 0 || w === 6) continue;
      const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0'), g = String(d.getUTCDate()).padStart(2, '0');
      const r = await get(`https://www.tcmb.gov.tr/kurlar/${y}${m}/${g}${m}${y}.xml`);
      console.log('MERKEZ', `${g}.${m}.${y}`, r.status);
      if (r.status === 404) continue;
      const v = parseM(r.text); if (v) return { ...v, lbl: today, day: today, kaynak: `${g}.${m}.${y} 15:30`, next };
      break;
    }
  }
  // 3) bağlanılamadı: önceki yayındaki bugünün kuru ya da dün akşam saklanan "yarının kuru"
  const o = (await oncekiKayit()).M || {};
  if (o.USD && o.day === today) { console.log('MERKEZ önceki yayından'); return { ...o, next: o.next || next }; }
  if (o.next && o.next.USD && o.next.day === today) { console.log('MERKEZ dün saklanan yarının kurundan'); return { ...o.next, lbl: today, day: today, next }; }
  return { err: 'Merkez Bankası kuru alınamadı', day: today, next };
}
async function onbir() {
  if (P.weekday === 'Sat' || P.weekday === 'Sun') return { err: 'Hafta sonu 11:00 kuru yok', day: today };
  if (+P.hour < 11) return { err: '11:00 kuru henüz açıklanmadı', day: today };
  const r = await get(`https://www.tcmb.gov.tr/reeskontkur/${P.year}${P.month}/${P.day}${P.month}${P.year}-1100.xml`);
  console.log('11:00', r.status);
  if (!r.text) {
    if (r.status === 404) return { err: '11:00 kuru henüz açıklanmadı', day: today };
    const o = (await oncekiKayit()).A || {}; if (o.USD && o.day === today) return o; // bağlanılamadı: önceki yayındaki bugünün 11:00 kuru
    return { err: '11:00 kuru alınamadı', day: today };
  }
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
// KUR LİSTESİ (gecmis.json): bu ay + önceki ay. Her gün bir kez alınır ve saklanır; saklanan gün bir daha sorulmaz.
// M = o gün 15:30'da açıklanan döviz satış, A = o gün 11:00 alış. null = o gün kur açıklanmadı (tatil).
async function gecmis() {
  let g = { M: {}, A: {} }; try { g = JSON.parse(readFileSync('gecmis.json', 'utf8')); } catch (e) { }
  const iso = d => d.toISOString().slice(0, 10), bugun = `${P.year}-${P.month}-${P.day}`, dk = +P.hour * 60 + +P.minute;
  const bas = new Date(Date.UTC(+P.year, +P.month - 2, 1, 12)); bas.setUTCDate(bas.getUTCDate() - 12); // ayın ilk gününde geçerli olan kur bir önceki aydan gelir
  for (const k of ['M', 'A']) for (const t of Object.keys(g[k])) if (t < iso(bas)) delete g[k][t];
  let hata = 0;
  for (const d = new Date(bas); iso(d) <= bugun && hata < 3; d.setUTCDate(d.getUTCDate() + 1)) {
    const t = iso(d), w = d.getUTCDay(); if (w === 0 || w === 6) continue;
    const [y, m, gg] = t.split('-');
    for (const k of ['M', 'A']) {
      if (k in g && t in g[k]) continue;
      if (t === bugun && dk < (k === 'M' ? 930 : 660)) continue;
      const r = await get(k === 'M' ? `https://www.tcmb.gov.tr/kurlar/${y}${m}/${gg}${m}${y}.xml` : `https://www.tcmb.gov.tr/reeskontkur/${y}${m}/${gg}${m}${y}-1100.xml`);
      if (r.status === 404) { if (t < bugun) g[k][t] = null; continue; }
      let v = null;
      if (k === 'M') v = parseM(r.text);
      else { const sel = c => { const x = (r.text || '').match(new RegExp(`<doviz_cinsi>\\s*${c}\\s*</doviz_cinsi>[\\s\\S]*?<alis>\\s*([\\d.,]+)\\s*</alis>`)); return x ? num(x[1]) : 0; }; const U = sel('USD'), E = sel('EUR'); if (U && E) v = { USD: U, EUR: E }; }
      if (v) g[k][t] = [v.USD, v.EUR]; else hata++; // okunamadı: sonraki çalışmada yeniden denenir
    }
  }
  for (const k of ['M', 'A']) g[k] = Object.fromEntries(Object.entries(g[k]).sort());
  const j = JSON.stringify(g).replace(/("\d{4}-)/g, '\n$1'); writeFileSync('gecmis.json', j); writeFileSync('site/gecmis.json', j);
  console.log('LİSTE', Object.keys(g.M).length, Object.keys(g.A).length, 'hata', hata);
}
try { await gecmis(); } catch (e) { console.log('LİSTE HATA', e.message); try { writeFileSync('site/gecmis.json', readFileSync('gecmis.json')); } catch (x) { } }
if (tarayici) await tarayici.close();
console.log(JSON.stringify(out, null, 1));
writeFileSync('site/kur.json', JSON.stringify(out));
