// OCR accuracy benchmark: synthetic subtitle frames (4 languages, outline,
// shadow and box styles over dark, noisy, bright and busy scenes, plus empty
// frames) read through the real ocr.js and Tesseract. Needs Playwright and
// network for the Tesseract models (jsDelivr). Fonts: WenQuanYi Zen Hei,
// Liberation Sans, DejaVu Sans, IPAGothic.
// node tools/ocr-bench/run.js [ocr.js path] [id regex]   (MS=3000 per frame)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const REPO = path.resolve(__dirname, '..', '..');
const OCR = process.argv[2] || path.join(REPO, 'ocr.js');
const FILTER = process.argv[3] || '';
const MS = +(process.env.MS || 3200);
const ZH = ['我们明天一起去看电影吧', '你说的这些话我都记住了', '请问附近有没有地铁站', '他用盾牌挡住了攻击', '这件事情没有那么简单', '谢谢你一直以来的帮助', '国家的语言和文化', '好'];
const EN = ['I never said that to anyone.', 'Where were you last night?', "We don't have much time left.", 'The meeting starts at 9:30.', 'Call me when you get home', 'Right'];
const EL = ['Δεν ξέρω τι να πω.', 'Πού ήσουν χθες το βράδυ;', 'Θα τα πούμε αύριο το πρωί.', 'Ευχαριστώ πολύ για όλα.'];
const JA = ['だから言ったでしょう', 'ちょっと待ってください', '今日はいい天気ですね', 'がんばってね'];
const FONTS = { chi_sim: '"WenQuanYi Zen Hei"', eng: '"Liberation Sans", sans-serif', ell: '"DejaVu Sans", sans-serif', jpn: '"IPAGothic"' };
const cases = [];
let seed = 1;
const styles = [
  { name: 'outline', outline: 5 },
  { name: 'shadow', shadow: 6 },
  { name: 'box', box: true },
];
function add(lang, texts, opts) {
  texts.forEach((t, i) => {
    const st = styles[i % styles.length];
    const bg = (i + (opts.bgShift || 0)) % 4;
    const px = opts.px || [42, 34, 52][i % 3];
    cases.push({ id: `${lang}-${i}-${st.name}-bg${bg}-${px}`, lang, bg, seed: seed++, style: st,
      lines: [{ text: t, px, font: FONTS[lang], color: i % 4 === 3 ? '#ffe14a' : '#fff', weight: 500 }], want: [t] });
  });
}
add('chi_sim', ZH, {});
add('eng', EN, { bgShift: 1 });
add('ell', EL, { bgShift: 2 });
add('jpn', JA, { bgShift: 3 });
// Two lines, two colours (bilingual fan subs): Chinese white over English yellow.
[[ZH[0], EN[1]], [ZH[4], EN[2]]].forEach(([a, b], i) => cases.push({ id: `zh2-${i}`, lang: 'chi_sim', bg: i + 1, seed: seed++, style: { outline: 5 },
  lines: [{ text: a, px: 40, font: FONTS.chi_sim, color: '#fff' }, { text: b, px: 30, font: FONTS.eng, color: '#ffe14a' }], want: [a] }));
// Two lines of one language.
cases.push({ id: 'en2', lang: 'eng', bg: 1, seed: seed++, style: { outline: 5 }, lines: [{ text: EN[0], px: 38, font: FONTS.eng }, { text: EN[1], px: 38, font: FONTS.eng }], want: [EN[0], EN[1]] });
cases.push({ id: 'zh2same', lang: 'chi_sim', bg: 3, seed: seed++, style: { outline: 5 }, lines: [{ text: ZH[1], px: 40, font: FONTS.chi_sim }, { text: ZH[2], px: 40, font: FONTS.chi_sim }], want: [ZH[1], ZH[2]] });
// Small and bold text.
cases.push({ id: 'zh-small', lang: 'chi_sim', bg: 1, seed: seed++, style: { outline: 4 }, lines: [{ text: ZH[5], px: 26, font: FONTS.chi_sim }], want: [ZH[5]] });
cases.push({ id: 'en-small', lang: 'eng', bg: 3, seed: seed++, style: { outline: 3 }, lines: [{ text: EN[3], px: 24, font: FONTS.eng }], want: [EN[3]] });
cases.push({ id: 'zh-bold', lang: 'chi_sim', bg: 0, seed: seed++, style: { outline: 8 }, lines: [{ text: ZH[6], px: 64, font: FONTS.chi_sim, weight: 900 }], want: [ZH[6]] });
cases.push({ id: 'el-bold', lang: 'ell', bg: 2, seed: seed++, style: { outline: 7 }, lines: [{ text: EL[1], px: 60, font: FONTS.ell, weight: 700 }], want: [EL[1]] });

// No text at all: anything read is a false reading.
['chi_sim', 'eng'].forEach((lang) => [0, 1, 2, 3].forEach((bg) => cases.push({ id: `none-${lang}-bg${bg}`, lang, bg, seed: seed++, style: {}, lines: [], want: [] })));

const norm = (s) => String(s || '').normalize('NFC').replace(/[\s\u3000]+/g, '').replace(/[，,。.！!？?；;：:、"“”'’‘…]/g, '');
function lev(a, b) {
  a = [...a]; b = [...b];
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return d[a.length][b.length];
}
// CER of the wanted lines against the best matching part of the reading.
function cer(got, want) {
  const W = norm(want.join(''));
  let G = norm(got);
  // For a bilingual frame only the wanted line counts: drop Latin from a Chinese reading.
  return Math.min(1, lev(G, W) / Math.max(1, [...W].length));
}
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1300, height: 760 } });
  await p.route('http://bench.local/**', (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/') return route.fulfill({ body: fs.readFileSync(path.join(__dirname, 'bench.html')), contentType: 'text/html' });
    if (u.pathname === '/ocr.js') return route.fulfill({ body: fs.readFileSync(OCR), contentType: 'text/javascript' });
    if (u.pathname.startsWith('/repo/')) {
      const f = path.join(REPO, u.pathname.slice(6));
      return route.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  p.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await p.goto('http://bench.local/');
  if (process.env.PARAMS) await p.evaluate((x) => bench.setParams(JSON.parse(x)), process.env.PARAMS);
  for (const l of ['chi_sim', 'eng', 'ell', 'jpn']) await p.evaluate((l) => bench.workerFor(l), l);
  const res = [];
  for (const cs of cases) {
    if (FILTER && !new RegExp(FILTER).test(cs.id)) continue;
    const r = await p.evaluate(([c, ms]) => bench.runCase(c, ms), [cs, MS]);
    const e = cer(r.text, cs.want);
    res.push({ id: cs.id, lang: cs.lang, e });
    console.log(`${cs.id.padEnd(34)} cer=${e.toFixed(2)} reads=${r.reads}  got=${JSON.stringify(r.text)}`);
  }
  const by = {};
  for (const r of res) (by[r.lang] = by[r.lang] || []).push(r.e);
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  for (const [l, a] of Object.entries(by)) console.log(`${l}: mean CER ${avg(a).toFixed(3)}  exact ${a.filter(x => x === 0).length}/${a.length}`);
  console.log(`ALL: mean CER ${avg(res.map(r => r.e)).toFixed(3)}  exact ${res.filter(r => r.e === 0).length}/${res.length}`);
  await b.close();
})();
