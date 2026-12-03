const puppeteer = require('puppeteer-core');
const fs = require('fs');
(async () => {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--allow-file-access-from-files'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto('file:///workspace/k-dich/index.html');
  for (const f of ['net', 'lib', 'ai', 'app']) { /* already loaded by index */ }
  console.log('page errors on load:', JSON.stringify(errors));
  // 1. comic extraction on real webtoons viewer HTML
  const html = fs.readFileSync('/workspace/k-dich-test/wt.html', 'utf8');
  const ex = await page.evaluate((h) => { const u = KD.extractComicImages(h, 'https://www.webtoons.com/en/fantasy/tower-of-god/season-1-ep-1/viewer?title_no=95&episode_no=1'); return u; }, html);
  console.log('EXTRACT count=', ex.length, 'first=', ex[0], 'last=', ex[ex.length - 1]);
  console.log('webtoon _images in html =', (html.match(/class="_images"/g) || []).length, '; <img> tags =', (html.match(/<img/g) || []).length, '; thumbnails leaked =', ex.filter(u => /tower_\d+\.jpg$/.test(u)).length);
  // 2. overlay renderer on generated sample with mock JSON
  const box = JSON.parse(fs.readFileSync('/workspace/k-dich-test/box.json'));
  const b64 = fs.readFileSync('/workspace/k-dich-demo-before.png').toString('base64');
  const out = await page.evaluate(async (b64, box) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const mock = [{ box_2d: box, text: 'It is year 37 of the New Era. Orcs and their allies control the Southern Coast. People are helpless. Elves come to help.', vi: 'Năm thứ 37 của Kỷ Nguyên Mới. Lũ Orc và đồng minh kiểm soát Bờ Biển Phía Nam. Con người bất lực. Tộc Tiên đến giúp đỡ.' }];
    const boxes = KD.boxesToPixels(mock, img.naturalWidth, img.naturalHeight, 0);
    const c = document.createElement('canvas');
    const r = KD.renderOverlay(c, img, boxes);
    return { png: c.toDataURL('image/png'), boxes, fit: r.jobs.map(j => ({ bg: j.bg, fs: j.fit.fs, lines: j.fit.lines })) };
  }, b64, box);
  fs.writeFileSync('/workspace/k-dich-demo.png', Buffer.from(out.png.split(',')[1], 'base64'));
  console.log('OVERLAY', JSON.stringify(out.boxes), JSON.stringify(out.fit));
  // 3. request-format checks with mocked fetch
  const req = await page.evaluate(async () => {
    const calls = [];
    const mk = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200 });
    window.fetch = async (url, o) => { calls.push({ url, headers: o.headers, body: o.body instanceof FormData ? 'FormData:' + Array.from(o.body.keys()).join(',') : JSON.parse(o.body) }); return window.__next(url); };
    const jpg = new Blob([new Uint8Array(3000)], { type: 'image/jpeg' });
    const wav = KD.wavBlob(new Float32Array(16000), 16000);
    const res = {};
    window.__next = () => mk({ candidates: [{ content: { parts: [{ text: '[{"box_2d":[10,20,30,40],"text":"Hi","vi":"Chào"}]' }] }, finishReason: 'STOP' }] });
    res.gemImg = await KD.translateComicImage({ provider: 'gemini', key: 'K', model: 'gemini-3.8-flash', base: KD.PRESETS.gemini.base }, jpg);
    window.__next = () => mk({ candidates: [{ content: { parts: [{ text: '[{"start":0,"end":2,"text":"Xin chào"}]' }] } }] });
    res.gemAudio = await KD.subtitleChunk({ provider: 'gemini', key: 'K', model: 'gemini-3.8-flash', base: KD.PRESETS.gemini.base }, wav, 300);
    window.__next = (u) => /audio/.test(u) ? mk({ segments: [{ start: 0, end: 2, text: 'Hello' }] }) : mk({ choices: [{ message: { content: '```json\n[{"i":0,"vi":"Xin chào"}]\n```' } }] });
    res.oaiAudio = await KD.subtitleChunk({ provider: 'openai', key: 'K', model: 'gpt-6-luna', stt: 'whisper-1', base: KD.PRESETS.openai.base }, wav, 0);
    window.__next = (u) => /stt/.test(u) ? mk({ text: 'Hello there', duration: 2, words: [{ text: 'Hello', start: 0, end: 0.5 }, { text: 'there.', start: 0.5, end: 1 }] }) : mk({ choices: [{ message: { content: '[{"i":0,"vi":"Chào bạn"}]' } }] });
    res.xaiAudio = await KD.subtitleChunk({ provider: 'xai', key: 'K', model: 'grok-4.7', stt: 'grok-voice-transcribe-2.0', base: KD.PRESETS.xai.base }, wav, 0);
    window.__next = () => mk({ choices: [{ message: { content: '[]' } }] });
    res.xaiImg = await KD.translateComicImage({ provider: 'xai', key: 'K', model: 'grok-4.7', base: KD.PRESETS.xai.base }, jpg);
    // error mapping
    const errs = {};
    const tryErr = async (name, fn) => { try { await fn(); errs[name] = 'NO ERROR'; } catch (e) { errs[name] = KD.aiFriendly(e); } };
    const g = { provider: 'gemini', key: 'K', model: 'm', base: KD.PRESETS.gemini.base };
    window.__next = () => mk({ error: { message: 'Quota exceeded' } }, 429);
    await tryErr('429', () => KD.translateComicImage(g, jpg));
    window.__next = () => mk({ error: { message: 'API key not valid' } }, 400);
    await tryErr('badkey', () => KD.translateComicImage(g, jpg));
    window.__next = () => mk({ promptFeedback: { blockReason: 'OTHER' } });
    await tryErr('refusal-gemini', () => KD.translateComicImage(g, jpg));
    window.__next = () => mk({ choices: [{ message: { refusal: 'I cannot help' }, finish_reason: 'stop' }] });
    await tryErr('refusal-openai', () => KD.translateComicImage({ provider: 'openai', key: 'K', model: 'm', base: KD.PRESETS.openai.base }, jpg));
    window.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await tryErr('cors', () => KD.translateComicImage(g, jpg));
    await tryErr('nokey', () => KD.translateComicImage({ provider: 'gemini', key: '', model: 'm', base: g.base }, jpg));
    res.errs = errs;
    // srt
    res.srt = KD.toSrt(KD.cleanCues([{ start: 0, end: 2.5, text: 'Xin chào' }, { start: 3, end: 5, text: 'Tạm biệt' }]));
    // truncate calls for report
    res.calls = calls.map(c => ({ url: c.url, headers: Object.keys(c.headers), body: typeof c.body === 'string' ? c.body : { keys: Object.keys(c.body), model: c.body.model, gen: c.body.generationConfig && Object.keys(c.body.generationConfig), safety: c.body.safetySettings && c.body.safetySettings.length, parts: c.body.contents && c.body.contents[0].parts.map(p => Object.keys(p)[0]), content: c.body.messages && c.body.messages[0].content.map ? c.body.messages[0].content.map(p => p.type) : undefined } }));
    return res;
  });
  console.log(JSON.stringify(req, null, 1));
  await browser.close();
})();
