const puppeteer = require('/workspace/k-dich-test/node_modules/puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHAPTER = 'https://allporncomic.com/porncomic/eliana-the-elf-sedesdis/1-eliana-the-elf/';
const KEY = fs.readFileSync('/workspace/secrets/gemini_key.txt', 'utf8').trim();
if (!KEY || KEY.length < 20) throw new Error('missing gemini key file');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto('http://127.0.0.1:8765/', { waitUntil: 'domcontentloaded' });
  console.log('page errors on load:', JSON.stringify(errors));

  // 1) extract: webtoons + allporncomic (offline HTML)
  const wt = fs.readFileSync('/workspace/k-dich-test/wt.html', 'utf8');
  const apc = fs.readFileSync('/tmp/apc.html', 'utf8');
  const ex = await page.evaluate((wt, apc) => {
    const w = KD.extractComicImages(wt, 'https://www.webtoons.com/en/fantasy/tower-of-god/season-1-ep-1/viewer?title_no=95&episode_no=1');
    const a = KD.extractComicImages(apc, 'https://allporncomic.com/porncomic/eliana-the-elf-sedesdis/1-eliana-the-elf/');
    return {
      webtoons: w.length,
      apc: a.length,
      first: a[0],
      second: a[1],
      last: a[a.length - 1],
      thumbs: a.filter(u => /tower_\d+\.jpg$/.test(u)).length
    };
  }, wt, apc);
  console.log('EXTRACT', JSON.stringify(ex));

  // 2) migrate saved 3.8-flash / 3.6-flash
  const mig = await page.evaluate(() => {
    const out = {};
    localStorage.setItem('kdich.settings.v1', JSON.stringify({ provider: 'gemini', key: 'SECRET', model: 'gemini-3.8-flash', stt: '', base: '' }));
    let s = KD.loadSettings();
    out.after38 = s.model;
    out.stored38 = JSON.parse(localStorage.getItem('kdich.settings.v1')).model;
    out.keyKept = JSON.parse(localStorage.getItem('kdich.settings.v1')).key === 'SECRET';
    localStorage.setItem('kdich.settings.v1', JSON.stringify({ provider: 'gemini', key: 'SECRET', model: 'gemini-3.6-flash', stt: '', base: '' }));
    s = KD.loadSettings();
    out.after36 = s.model;
    out.stored36 = JSON.parse(localStorage.getItem('kdich.settings.v1')).model;
    localStorage.setItem('kdich.settings.v1', JSON.stringify({ provider: 'gemini', key: 'SECRET', model: 'gemini-3.5-flash-lite', stt: '', base: '' }));
    s = KD.loadSettings();
    out.liteKept = s.model;
    return out;
  });
  console.log('MIGRATE', JSON.stringify(mig));

  // 3) 503 on preferred model -> retry flash-lite
  const fb = await page.evaluate(async () => {
    const calls = [];
    const orig = window.fetch;
    window.fetch = async (url, o) => {
      calls.push(String(url));
      if (/gemini-3\.8-flash:generateContent/.test(url)) {
        return new Response(JSON.stringify({ error: { message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' } }), { status: 503 });
      }
      if (/gemini-3\.5-flash-lite:generateContent/.test(url)) {
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '[{"box_2d":[10,20,30,40],"text":"Hi","vi":"Chào"}]' }] }, finishReason: 'STOP' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { message: 'unexpected ' + url } }), { status: 500 });
    };
    try {
      const jpg = new Blob([new Uint8Array(3000)], { type: 'image/jpeg' });
      const r = await KD.translateComicImage({ provider: 'gemini', key: 'K', model: 'gemini-3.8-flash', base: KD.PRESETS.gemini.base }, jpg);
      return { ok: true, r, models: calls.map(u => (u.match(/models\/([^:]+)/) || [])[1]) };
    } catch (e) {
      return { ok: false, err: KD.aiFriendly(e), models: calls.map(u => (u.match(/models\/([^:]+)/) || [])[1]) };
    } finally { window.fetch = orig; }
  });
  console.log('FALLBACK', JSON.stringify(fb));

  // 4) live: fetch chapter through app proxies, grab 2nd page (narration), Gemini, overlay
  const live = await page.evaluate(async (chapter, key) => {
    const out = { steps: [] };
    try {
      const html = await KD.fetchText(chapter, function (t) { return /<img|data-src|wp-manga-chapter-img/i.test(t); });
      out.htmlLen = html.length;
      const imgs = KD.extractComicImages(html, chapter);
      out.count = imgs.length;
      out.first = imgs[0];
      out.second = imgs[1];
      out.steps.push('extracted');
      const target = imgs[1] || imgs[0];
      out.target = target;
      const blob = await KD.fetchBlobSmart(target, { kind: 'image', timeout: 45000 });
      out.blobSize = blob.size;
      out.blobType = blob.type;
      out.steps.push('fetched-image');
      const s = { provider: 'gemini', key: key, model: 'gemini-3.5-flash-lite', stt: '', base: KD.PRESETS.gemini.base };
      let items, refused = false, err = null, usedModel = s.model;
      try {
        items = await KD.translateComicImage(s, blob);
        usedModel = s.model;
      } catch (e) {
        err = KD.aiFriendly(e);
        refused = !!(e && e.aiKind === 'refusal');
        out.steps.push('gemini-error');
        return { ...out, refused, err, usedModel };
      }
      out.items = (items || []).length;
      out.sample = (items || []).slice(0, 3).map(it => ({ text: it.text, vi: it.vi, box: it.box_2d }));
      out.refused = false;
      out.usedModel = usedModel;
      out.steps.push('gemini-ok');
      // load image and render
      const url = URL.createObjectURL(blob);
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('img load'));
        im.src = url;
      });
      out.wh = [img.naturalWidth, img.naturalHeight];
      const boxes = KD.boxesToPixels(items, img.naturalWidth, img.naturalHeight, 0);
      const c = document.createElement('canvas');
      KD.renderOverlay(c, img, boxes);
      out.png = c.toDataURL('image/png');
      out.boxCount = boxes.length;
      out.steps.push('rendered');
      return out;
    } catch (e) {
      out.err = (e && e.friendly) ? e.message : String(e && e.message || e);
      out.steps.push('fail');
      return out;
    }
  }, CHAPTER, KEY);

  if (live.png) {
    fs.writeFileSync('/workspace/k-dich-real-test.png', Buffer.from(live.png.split(',')[1], 'base64'));
    delete live.png;
    live.saved = '/workspace/k-dich-real-test.png';
    live.savedBytes = fs.statSync('/workspace/k-dich-real-test.png').size;
  }
  // never dump key; target URLs are public image URLs — ok to print
  console.log('LIVE', JSON.stringify(live, null, 2));
  await browser.close();
})().catch(e => { console.error('TEST_FAIL', e); process.exit(1); });
