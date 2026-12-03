/* K.Dịch – UI and flows (video subtitles + comic translation) */
(function () {
  var KD = window.KD;
  var $ = function (id) { return document.getElementById(id); };
  var statusEl = $('status'), prog = $('prog'), goBtn = $('go'), urlBox = $('url');
  var mode = 'auto';
  var cancelled = false, busy = false;

  KD.status = function (msg, err) { statusEl.textContent = msg || ''; statusEl.className = err ? 'err' : ''; };
  function progress(v) { if (v == null) { prog.hidden = true; } else { prog.hidden = false; prog.value = v; } }
  function setBusy(b) { busy = b; goBtn.disabled = b; $('stopRow').hidden = !b; if (!b) progress(null); }

  // ---------- settings ----------
  var cfg = KD.loadSettings();
  function fillSettings() {
    var pre = KD.PRESETS[cfg.provider];
    $('provider').value = cfg.provider;
    $('apikey').value = cfg.key;
    $('model').value = cfg.model;
    $('stt').value = cfg.stt;
    $('base').value = cfg.base;
    $('baseRow').hidden = cfg.provider !== 'custom';
    $('sttRow').hidden = cfg.provider === 'gemini';
    var dl = $('modelList'); dl.innerHTML = '';
    pre.models.forEach(function (m) { var o = document.createElement('option'); o.value = m; dl.appendChild(o); });
    var hints = {
      gemini: 'Gemini nhận thẳng âm thanh và ảnh, có bản miễn phí (giới hạn lượt). Lấy khoá miễn phí tại aistudio.google.com/apikey.',
      openai: 'Video: nghe bằng whisper-1 rồi dịch bằng mô hình chat; truyện: mô hình chat đọc ảnh. Khoá tại platform.openai.com/api-keys (trả phí).',
      xai: 'Video: nghe bằng grok-voice-transcribe-2.0 rồi Grok dịch; truyện: Grok đọc ảnh. Khoá tại console.x.ai (trả phí theo lượt dùng).',
      custom: 'Dịch vụ tương thích OpenAI: cần /chat/completions có nhận ảnh (cho truyện) và /audio/transcriptions kiểu Whisper (cho video).'
    };
    $('provhint').textContent = hints[cfg.provider];
    $('setsum').textContent = cfg.key ? '· ' + KD.PRESETS[cfg.provider].label.split(' (')[0] + ' · ' + cfg.model : '· chưa có khoá';
  }
  function readSettings() {
    cfg.provider = $('provider').value;
    cfg.key = $('apikey').value.trim();
    cfg.model = $('model').value.trim() || KD.PRESETS[cfg.provider].model;
    cfg.stt = $('stt').value.trim() || KD.PRESETS[cfg.provider].stt;
    cfg.base = cfg.provider === 'custom' ? $('base').value.trim() : KD.PRESETS[cfg.provider].base;
  }
  $('provider').addEventListener('change', function () {
    var keep = $('apikey').value.trim();
    var p = $('provider').value, pre = KD.PRESETS[p];
    cfg = { provider: p, key: keep, model: pre.model, stt: pre.stt, base: p === 'custom' ? $('base').value.trim() : pre.base };
    fillSettings();
  });
  $('saveKey').addEventListener('click', function () {
    readSettings(); KD.saveSettings(cfg); fillSettings();
    KD.status('Đã lưu cài đặt.');
  });
  $('clearKey').addEventListener('click', function () {
    cfg.key = ''; KD.saveSettings(cfg); fillSettings(); KD.status('Đã xoá khoá API khỏi máy này.');
  });
  fillSettings();
  if (!cfg.key) $('settings').open = true;

  function activeSettings() {
    readSettings(); KD.saveSettings(cfg);
    if (!cfg.key) { $('settings').open = true; var e = new Error('nokey'); e.aiKind = 'nokey'; e.friendly = true; throw e; }
    if (cfg.provider === 'custom' && !cfg.base) { throw KD.fail('Chưa nhập địa chỉ API (base URL) trong Cài đặt.'); }
    return { provider: cfg.provider, key: cfg.key, model: cfg.model, stt: cfg.stt, base: cfg.base };
  }
  function showErr(e) {
    var msg = (e && e.aiKind) ? KD.aiFriendly(e) : (e && e.friendly ? e.message : KD.aiFriendly(e));
    if (e && e.aiKind === 'nokey') $('settings').open = true;
    KD.status(msg, true);
  }
  $('stop').addEventListener('click', function () { cancelled = true; KD.status('Đang dừng…'); });

  // mode switch
  $('seg').addEventListener('click', function (ev) {
    var b = ev.target.closest('button'); if (!b) return;
    mode = b.dataset.m;
    Array.prototype.forEach.call($('seg').children, function (x) { x.classList.toggle('on', x === b); });
  });

  // ---------- helpers ----------
  function download(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }
  function fmt(t) { var m = Math.floor(t / 60), s = Math.floor(t % 60); return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s; }
  function loadImage(blob) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(blob), im = new Image();
      im.onload = function () { res({ img: im, url: u }); };
      im.onerror = function () { URL.revokeObjectURL(u); rej(KD.fail('Không đọc được file ảnh này.')); };
      im.src = u;
    });
  }
  function canvasBlob(c, type, q) {
    return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('toBlob')); }, type, q); });
  }

  // ---------- VIDEO ----------
  var CHUNK = 300; // seconds per AI request
  var curUrls = [];

  function setTrack(cues) {
    var player = $('player');
    var old = player.querySelector('track'); if (old) old.remove();
    curUrls.forEach(function (u) { URL.revokeObjectURL(u); }); curUrls = [];
    var vtt = URL.createObjectURL(new Blob([KD.toVtt(cues)], { type: 'text/vtt' }));
    var srt = URL.createObjectURL(new Blob([KD.toSrt(cues)], { type: 'application/x-subrip' }));
    curUrls.push(vtt, srt);
    var tr = document.createElement('track');
    tr.kind = 'subtitles'; tr.label = 'Tiếng Việt'; tr.srclang = 'vi'; tr.src = vtt; tr.default = true;
    player.appendChild(tr);
    var apply = function () { for (var i = 0; i < player.textTracks.length; i++) player.textTracks[i].mode = 'showing'; };
    tr.addEventListener('load', apply); apply();
    $('dlSrt').href = srt; $('dlVtt').href = vtt;
    $('cues').innerHTML = '';
    cues.forEach(function (c) {
      var p = document.createElement('p');
      var b = document.createElement('b'); b.textContent = fmt(c.start);
      p.appendChild(b); p.appendChild(document.createTextNode(c.text));
      $('cues').appendChild(p);
    });
  }

  async function subtitleBlob(blob) {
    var s = activeSettings();
    var player = $('player');
    $('videoOut').hidden = false; $('comicOut').hidden = true;
    player.src = URL.createObjectURL(blob);
    $('cues').innerHTML = ''; $('dlSrt').removeAttribute('href'); $('dlVtt').removeAttribute('href');
    KD.status('Đang đọc âm thanh của video…');
    var buf;
    try {
      buf = await KD.decodeAudio(await blob.arrayBuffer());
    } catch (e) {
      throw KD.fail('Không đọc được âm thanh của video này trên trình duyệt (định dạng lạ, không có tiếng hoặc file quá nặng). Thử file mp4 khác hoặc video ngắn hơn.');
    }
    if (buf.duration > 20 * 60) throw KD.fail('Video dài ' + Math.round(buf.duration / 60) + ' phút, quá dài cho điện thoại. Hãy cắt còn dưới 20 phút rồi thử lại.');
    var mono = await KD.toMono16k(buf);
    buf = null;
    var per = CHUNK * 16000, n = Math.max(1, Math.ceil(mono.length / per));
    var all = [];
    for (var i = 0; i < n; i++) {
      if (cancelled) break;
      KD.status('Đang nghe và dịch phần ' + (i + 1) + '/' + n + '…');
      progress(i / n);
      var wav = KD.wavBlob(mono.subarray(i * per, Math.min(mono.length, (i + 1) * per)), 16000);
      var cues = await KD.subtitleChunk(s, wav, i * CHUNK);
      all = all.concat(cues);
      var clean = KD.cleanCues(all);
      if (clean.length) setTrack(clean);
    }
    var final = KD.cleanCues(all);
    if (!final.length) { KD.status('Không nghe thấy lời nói nào trong video này nên chưa có phụ đề.', true); return; }
    setTrack(final);
    KD.status((cancelled ? 'Đã dừng. ' : 'Xong. ') + final.length + ' dòng phụ đề. Bấm phát video, hoặc tải .srt.');
    $('videoOut').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  var VIDEO_FAIL = 'Không tải được file video này về trình duyệt (trang chặn hoặc máy chủ trung gian đang bận). Hãy lưu video vào máy rồi bấm "Chọn file video" để dịch.';

  async function runVideoUrl(url) {
    activeSettings();
    var href = url;
    if (!/\.(mp4|mov|webm|m4v|mp3|m4a)(\?|#|$)/i.test(url) || KD.kind(url) !== 'other') {
      KD.status('Đang lấy video…');
      var info = await KD.resolve(url);
      var v = info.items.filter(function (i) { return i.type === 'video'; })[0];
      if (!v) throw KD.fail('Link này không có video để dịch (chỉ có ảnh).');
      href = v.href;
    }
    KD.status('Đang tải video về…');
    var blob;
    try { blob = await KD.fetchBlobSmart(href, { kind: 'video', maxBytes: 300 * 1048576, timeout: 90000 }); }
    catch (e) { if (e.friendly) throw e; throw KD.fail(VIDEO_FAIL); }
    await subtitleBlob(blob);
  }

  // ---------- COMIC ----------
  var MAX_SIDE = 1600;

  function prepTiles(img) {
    var w = img.naturalWidth, h = img.naturalHeight, tiles = [];
    var tileH = h > w * 2.2 ? Math.round(w * 1.6) : h;
    var y = 0;
    while (y < h) {
      var th = Math.min(tileH, h - y);
      if (h - y - th > 0 && h - y - th < w * 0.3) th = h - y; // avoid a tiny last tile
      tiles.push({ y: y, h: th });
      y += th;
    }
    return tiles;
  }
  async function tileJpeg(img, t) {
    var w = img.naturalWidth;
    var sc = Math.min(1, MAX_SIDE / Math.max(w, t.h));
    var c = document.createElement('canvas');
    c.width = Math.max(8, Math.round(w * sc)); c.height = Math.max(8, Math.round(t.h * sc));
    c.getContext('2d').drawImage(img, 0, t.y, w, t.h, 0, 0, c.width, c.height);
    return canvasBlob(c, 'image/jpeg', 0.88);
  }

  async function translatePage(s, loaded, card) {
    var img = loaded.img, boxes = [];
    var tiles = prepTiles(img);
    for (var i = 0; i < tiles.length; i++) {
      if (cancelled) throw KD.fail('Đã dừng.');
      var jpg = await tileJpeg(img, tiles[i]);
      var items = await KD.translateComicImage(s, jpg);
      boxes = boxes.concat(KD.boxesToPixels(items, img.naturalWidth, tiles[i].h, tiles[i].y));
    }
    var canvas = document.createElement('canvas');
    KD.renderOverlay(canvas, img, boxes);
    return { canvas: canvas, count: boxes.length };
  }

  function makePage(idx, total) {
    var div = document.createElement('div'); div.className = 'page';
    var cap = document.createElement('div'); cap.className = 'cap';
    var left = document.createElement('span'); left.textContent = 'Trang ' + (idx + 1) + '/' + total + ' · đang chờ…';
    cap.appendChild(left);
    div.appendChild(cap);
    $('pages').appendChild(div);
    return { div: div, cap: cap, left: left };
  }

  var FATAL = { nokey: 1, badkey: 1, quota: 1, busy: 1, model: 1, cors: 1 };

  async function processPages(sources) {
    // sources: [{ get: async () => Blob, name }]
    var s = activeSettings();
    $('videoOut').hidden = true; $('comicOut').hidden = false; $('pages').innerHTML = '';
    var total = sources.length, done = 0, fatal = null;
    var cards = sources.map(function (_, i) { return makePage(i, total); });
    for (var i = 0; i < total; i++) {
      if (cancelled) break;
      var card = cards[i];
      KD.status('Đang dịch trang ' + (i + 1) + '/' + total + '…');
      progress(i / total);
      card.left.textContent = 'Trang ' + (i + 1) + '/' + total + ' · đang dịch…';
      var loaded = null;
      try {
        var blob;
        try { blob = await sources[i].get(); } catch (e) { throw e.friendly ? e : KD.fail('Không tải được ảnh trang này (trang chặn hoặc proxy bận). Chọn ảnh từ máy để dịch.'); }
        loaded = await loadImage(blob);
        var res = await translatePage(s, loaded, card);
        card.div.insertBefore(res.canvas, card.cap);
        card.left.textContent = 'Trang ' + (i + 1) + '/' + total + ' · ' + res.count + ' khung chữ';
        (function (cv, n) {
          var b = document.createElement('button'); b.textContent = 'Tải trang';
          b.onclick = async function () { download(await canvasBlob(cv, 'image/png'), 'k-dich-' + (n + 1) + '.png'); };
          card.cap.appendChild(b);
        })(res.canvas, i);
        done++;
      } catch (e) {
        if (loaded) { var im = document.createElement('img'); im.src = loaded.url; card.div.insertBefore(im, card.cap); }
        card.left.textContent = 'Trang ' + (i + 1) + '/' + total + ' · ';
        var span = document.createElement('span'); span.className = 'e'; span.textContent = KD.aiFriendly(e);
        card.left.appendChild(span);
        if (e.aiKind && FATAL[e.aiKind]) { fatal = e; break; }
        if (cancelled) break;
      }
    }
    progress(1);
    if (fatal) { showErr(fatal); return; }
    KD.status((cancelled ? 'Đã dừng. ' : 'Xong. ') + 'Đã dịch ' + done + '/' + total + ' trang.', done === 0);
  }

  function withStyleList(url) {
    try {
      var u = new URL(url);
      if (u.searchParams.get('style') === 'list') return url;
      u.searchParams.set('style', 'list');
      return u.toString();
    } catch (e) { return /[?&]style=list/.test(url) ? url : url + (url.indexOf('?') >= 0 ? '&' : '?') + 'style=list'; }
  }

  async function runComicUrl(url) {
    activeSettings();
    KD.status('Đang đọc trang truyện…');
    var looksComic = function (t) { return /<img|data-src|wp-manga-chapter-img|reading-content/i.test(t); };
    var html;
    try { html = await KD.fetchText(url, looksComic); }
    catch (e) { throw KD.fail('Không đọc được trang này (trang chặn máy chủ trung gian hoặc Cloudflare đang bận). Lưu từng trang ảnh vào máy rồi bấm "Chọn ảnh truyện" để dịch.'); }
    var imgs = KD.extractComicImages(html, url);
    if (!imgs.length && /wp-manga|madara|reading-content|wp-manga-chapter-img/i.test(html)) {
      var listed = withStyleList(url);
      if (listed !== url) {
        KD.status('Đang thử kiểu đọc danh sách…');
        try {
          html = await KD.fetchText(listed, looksComic);
          imgs = KD.extractComicImages(html, listed);
        } catch (e2) {}
      }
    }
    if (!imgs.length) throw KD.fail('Không tìm thấy ảnh truyện trong trang này (có thể trang tải ảnh bằng JavaScript hoặc cần đăng nhập). Lưu từng trang ảnh vào máy rồi bấm "Chọn ảnh truyện" để dịch.');
    KD.status('Tìm thấy ' + imgs.length + ' ảnh. Bắt đầu dịch…');
    await processPages(imgs.map(function (u) {
      return { get: function () { return KD.fetchBlobSmart(u, { kind: 'image', timeout: 45000 }); } };
    }));
  }

  // ---------- run ----------
  var VIDEO_HOST = /tiktok|douyin|instagram|youtube|youtu\.be|facebook|fb\.watch|fb\.com|fb\.me|twitter|x\.com|t\.me|telegram|vimeo|reddit|bilibili|dailymotion|\.(mp4|mov|webm|m4v)(\?|#|$)/i;

  async function guarded(fn) {
    if (busy) return;
    cancelled = false; setBusy(true);
    try { await fn(); } catch (e) { showErr(e); } finally { setBusy(false); }
  }

  function run(raw) {
    var url = KD.extractUrl(raw);
    if (!url) { KD.status('Dán hoặc share một link video / trang truyện trước.', true); return; }
    urlBox.value = url;
    var m = mode === 'auto' ? (VIDEO_HOST.test(url) ? 'video' : 'comic') : mode;
    guarded(function () { return m === 'video' ? runVideoUrl(url) : runComicUrl(url); });
  }

  $('form').addEventListener('submit', function (e) { e.preventDefault(); run(urlBox.value); });

  $('fvideo').addEventListener('change', function () {
    var f = this.files && this.files[0]; this.value = '';
    if (f) guarded(function () { return subtitleBlob(f); });
  });
  $('fimg').addEventListener('change', function () {
    var fs = Array.prototype.slice.call(this.files || []); this.value = '';
    fs.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); });
    if (fs.length) guarded(function () { return processPages(fs.map(function (f) { return { get: async function () { return f; } }; })); });
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});

  var incoming = KD.inputFromLocation();
  if (incoming) { urlBox.value = KD.extractUrl(incoming) || incoming; run(incoming); }
})();
