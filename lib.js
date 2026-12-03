/* K.Dịch – pure helpers: comic image extraction, overlay renderer, SRT/VTT, JSON parsing, audio */
(function () {
  var KD = window.KD = window.KD || {};

  // ---------- JSON from model output ----------
  KD.parseJsonLoose = function (text) {
    var t = String(text || '').trim();
    t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    try { return JSON.parse(t); } catch (e) {}
    var a = t.indexOf('['), b = t.lastIndexOf(']');
    var o = t.indexOf('{'), c = t.lastIndexOf('}');
    var cands = [];
    if (a >= 0 && b > a) cands.push(t.slice(a, b + 1));
    if (o >= 0 && c > o) cands.push(t.slice(o, c + 1));
    for (var i = 0; i < cands.length; i++) { try { return JSON.parse(cands[i]); } catch (e2) {} }
    throw new Error('JSON parse failed');
  };

  // ---------- SRT / VTT ----------
  function pad(n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; }
  function stamp(sec, sep) {
    sec = Math.max(0, sec);
    var ms = Math.round(sec * 1000);
    var h = Math.floor(ms / 3600000); ms -= h * 3600000;
    var m = Math.floor(ms / 60000); ms -= m * 60000;
    var s = Math.floor(ms / 1000); ms -= s * 1000;
    return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(s, 2) + sep + pad(ms, 3);
  }
  KD.cleanCues = function (cues) {
    var out = (cues || []).filter(function (c) { return c && c.text && isFinite(c.start); }).map(function (c) {
      var st = Number(c.start), en = Number(c.end);
      if (!isFinite(en) || en <= st) en = st + 2;
      return { start: st, end: en, text: String(c.text).replace(/\s+\n/g, '\n').trim() };
    }).sort(function (a, b) { return a.start - b.start; });
    for (var i = 0; i < out.length - 1; i++) { if (out[i].end > out[i + 1].start) out[i].end = Math.max(out[i].start + 0.3, out[i + 1].start - 0.01); }
    return out;
  };
  KD.toSrt = function (cues) {
    return cues.map(function (c, i) { return (i + 1) + '\n' + stamp(c.start, ',') + ' --> ' + stamp(c.end, ',') + '\n' + c.text + '\n'; }).join('\n');
  };
  KD.toVtt = function (cues) {
    return 'WEBVTT\n\n' + cues.map(function (c, i) { return (i + 1) + '\n' + stamp(c.start, '.') + ' --> ' + stamp(c.end, '.') + '\n' + c.text + '\n'; }).join('\n');
  };
  KD.parseTimeLoose = function (v) {
    if (typeof v === 'number') return v;
    var s = String(v || '').trim();
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    var p = s.replace(',', '.').split(':').map(parseFloat);
    if (p.some(isNaN)) return NaN;
    return p.reduce(function (a, x) { return a * 60 + x; }, 0);
  };
  // Group word timestamps ([{text,start,end}]) into subtitle-sized segments.
  KD.wordsToSegments = function (words) {
    var segs = [], cur = null;
    (words || []).forEach(function (w) {
      var t = String(w.text || '').trim();
      if (!t) return;
      if (cur && (w.start - cur.end > 0.8 || (w.end - cur.start) > 6.5 || cur.text.length > 70 || /[.!?。！？]$/.test(cur.text) && cur.text.length > 25)) { segs.push(cur); cur = null; }
      if (!cur) cur = { start: w.start, end: w.end, text: t };
      else { cur.text += ' ' + t; cur.end = w.end; }
    });
    if (cur) segs.push(cur);
    return segs;
  };

  // ---------- audio: decode -> 16 kHz mono -> WAV chunks ----------
  KD.decodeAudio = async function (arrayBuffer) {
    var AC = window.AudioContext || window.webkitAudioContext;
    var ctx = new AC();
    var buf = await new Promise(function (res, rej) {
      var p = ctx.decodeAudioData(arrayBuffer, res, rej);
      if (p && p.then) p.then(res, rej);
    });
    try { ctx.close(); } catch (e) {}
    return buf;
  };
  KD.toMono16k = async function (buf) {
    var rate = 16000;
    var len = Math.ceil(buf.duration * rate);
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var off = new OAC(1, len, rate);
    var src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start(0);
    var rendered = await new Promise(function (res, rej) {
      var p = off.startRendering(res);
      if (p && p.then) p.then(res, rej);
    });
    return rendered.getChannelData(0);
  };
  KD.wavBlob = function (samples, rate) {
    var n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function w(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) { var s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    return new Blob([buf], { type: 'audio/wav' });
  };
  KD.blobToBase64 = function (blob) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(String(fr.result).split(',')[1]); };
      fr.onerror = function () { rej(fr.error); };
      fr.readAsDataURL(blob);
    });
  };

  // ---------- comic image extraction ----------
  var BAD_SRC = /(^data:image\/(gif|svg))|logo|favicon|sprite|avatar|emoji|icon|banner|advert|\/ads?[\/_\-.]|adserver|doubleclick|googlesyndication|pixel|spinner|loading|placeholder|blank\.|button|thumb-?nail|\/thumbs?\/|gravatar|facebook\.com\/tr|\.svg(\?|$)|\.gif(\?|$)/i;

  function bestFromSrcset(ss) {
    var best = '', bw = -1;
    String(ss || '').split(',').forEach(function (part) {
      var p = part.trim().split(/\s+/);
      if (!p[0]) return;
      var w = p[1] ? parseFloat(p[1]) : 1;
      if (w > bw) { bw = w; best = p[0]; }
    });
    return best;
  }
  var LAZY = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy', 'data-url', 'data-echo', 'data-cfsrc', 'data-mdr-src', 'data-pagespeed-lazy-src', 'src'];

  function imgUrl(el, base) {
    var cand = '';
    for (var i = 0; i < LAZY.length && !cand; i++) {
      var v = (el.getAttribute(LAZY[i]) || '').trim();
      if (v && !/^data:image\/(gif|svg)/i.test(v) && !/^data:/.test(v)) cand = v;
    }
    var ss = el.getAttribute('data-srcset') || el.getAttribute('srcset');
    var fromSet = bestFromSrcset(ss);
    if (fromSet && (!cand || /\d+w|\dx/.test(ss))) cand = fromSet;
    if (!cand) return '';
    try { return new URL(cand, base).toString(); } catch (e) { return ''; }
  }

  // html: string, baseUrl: page URL. Returns ordered, de-duplicated image URLs of the reader area.
  KD.extractComicImages = function (html, baseUrl) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var baseEl = doc.querySelector('base[href]');
    var base = baseUrl;
    if (baseEl) { try { base = new URL(baseEl.getAttribute('href'), baseUrl).toString(); } catch (e) {} }
    // images inside <noscript> are often the real ones on lazy-load sites
    var extra = [];
    doc.querySelectorAll('noscript').forEach(function (ns) {
      var inner = new DOMParser().parseFromString(ns.textContent || '', 'text/html');
      inner.querySelectorAll('img').forEach(function (im) { extra.push(im); });
    });
    var madara = Array.prototype.slice.call(doc.querySelectorAll('.reading-content img, .page-break img, img.wp-manga-chapter-img, img.wp-manga-chapterimg'));
    var imgs = (madara.length ? madara : Array.prototype.slice.call(doc.querySelectorAll('img'))).concat(extra);
    var items = [];
    imgs.forEach(function (el, order) {
      var url = imgUrl(el, base);
      if (!url || !/^https?:/i.test(url) || BAD_SRC.test(url)) return;
      var madaraImg = /wp-manga-chapter-img|wp-manga-chapterimg/.test(el.className || '') || (el.closest && el.closest('.reading-content, .page-break'));
      var w = parseInt(el.getAttribute('width'), 10), h = parseInt(el.getAttribute('height'), 10);
      if (!madaraImg && ((w && w < 200) || (h && h < 200))) return;
      var cls = ((el.className || '') + ' ' + (el.id || '')).toLowerCase();
      if (/logo|icon|avatar|banner|\bad\b|ads/.test(cls) && !madaraImg) return;
      items.push({ el: el, url: url, order: order, madara: !!madaraImg });
    });
    var madaraItems = items.filter(function (it) { return it.madara; });
    if (madaraItems.length) items = madaraItems;
    // group by parent chain: choose the ancestor that holds the most candidate images (the reader)
    var score = new Map();
    items.forEach(function (it) {
      var p = it.el.parentElement, depth = 0;
      while (p && depth < 4) {
        score.set(p, (score.get(p) || 0) + 1);
        p = p.parentElement; depth++;
      }
    });
    var bestEl = null, bestScore = 0;
    score.forEach(function (n, el) {
      if (el.tagName === 'BODY' || el.tagName === 'HTML') return;
      if (n > bestScore || (n === bestScore && bestEl && bestEl.contains(el))) { bestScore = n; bestEl = el; }
    });
    var chosen = items;
    if (bestEl && bestScore >= 2) chosen = items.filter(function (it) { return bestEl.contains(it.el); });
    var seen = {}, out = [];
    chosen.forEach(function (it) { if (!seen[it.url]) { seen[it.url] = 1; out.push(it.url); } });
    return out;
  };

  // ---------- overlay renderer ----------
  // boxes: [{x,y,w,h,text}] in source-image pixels. Returns the canvas (drawn at scale).
  function dominantColor(ctx, x, y, w, h) {
    x = Math.max(0, Math.floor(x)); y = Math.max(0, Math.floor(y));
    w = Math.max(1, Math.floor(w)); h = Math.max(1, Math.floor(h));
    var d;
    try { d = ctx.getImageData(x, y, w, h).data; } catch (e) { return { r: 255, g: 255, b: 255 }; }
    var step = Math.max(1, Math.floor(Math.sqrt((w * h) / 20000)));
    var buckets = {};
    for (var yy = 0; yy < h; yy += step) {
      for (var xx = 0; xx < w; xx += step) {
        var i = (yy * w + xx) * 4;
        var k = (d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4);
        var b = buckets[k] || (buckets[k] = { n: 0, r: 0, g: 0, b: 0 });
        b.n++; b.r += d[i]; b.g += d[i + 1]; b.b += d[i + 2];
      }
    }
    var best = null;
    for (var key in buckets) if (!best || buckets[key].n > best.n) best = buckets[key];
    if (!best) return { r: 255, g: 255, b: 255 };
    return { r: Math.round(best.r / best.n), g: Math.round(best.g / best.n), b: Math.round(best.b / best.n) };
  }

  function wrapLines(ctx, text, maxW) {
    var words = String(text).replace(/\s+/g, ' ').trim().split(' '), lines = [], cur = '';
    for (var i = 0; i < words.length; i++) {
      var t = cur ? cur + ' ' + words[i] : words[i];
      if (ctx.measureText(t).width <= maxW || !cur) cur = t;
      else { lines.push(cur); cur = words[i]; }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  var FONT = '"Segoe UI", -apple-system, "SF Pro Text", "Helvetica Neue", Arial, "DejaVu Sans", sans-serif';

  KD.renderOverlay = function (canvas, img, boxes, opts) {
    opts = opts || {};
    var sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
    var scale = Math.min(1, Math.sqrt(14e6 / (sw * sh)));
    var W = Math.round(sw * scale), H = Math.round(sh * scale);
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, W, H);
    // Decide fills first (all sampled from the untouched picture), then paint.
    var jobs = (boxes || []).filter(function (b) { return b && b.text && b.w > 2 && b.h > 2; }).map(function (b) {
      var padX = Math.max(2, b.w * 0.03) * scale, padY = Math.max(2, b.h * 0.03) * scale;
      var x = b.x * scale - padX, y = b.y * scale - padY, w = b.w * scale + padX * 2, h = b.h * scale + padY * 2;
      x = Math.max(0, x); y = Math.max(0, y); w = Math.min(W - x, w); h = Math.min(H - y, h);
      return { x: x, y: y, w: w, h: h, text: b.text, bg: dominantColor(ctx, x, y, w, h) };
    });
    jobs.forEach(function (j) {
      var c = 'rgb(' + j.bg.r + ',' + j.bg.g + ',' + j.bg.b + ')';
      var lum = 0.299 * j.bg.r + 0.587 * j.bg.g + 0.114 * j.bg.b;
      var ink = lum > 140 ? '#111' : '#fff';
      // fit text; if needed grow the box a little (up to +50% height) so Vietnamese (longer than English) fits
      var fit = null;
      for (var grow = 0; grow < 3 && !fit; grow++) {
        var gy = j.h * (grow * 0.25), gx = j.w * (grow * 0.1);
        var bx = Math.max(0, j.x - gx / 2), by = Math.max(0, j.y - gy / 2);
        var bw = Math.min(W - bx, j.w + gx), bh = Math.min(H - by, j.h + gy);
        var inW = bw * 0.94, inH = bh * 0.92;
        var maxFs = Math.max(8, Math.min(bh * 0.9, bw * 0.25, 72 * (W / 800 > 1 ? W / 800 : 1)));
        for (var fs = Math.floor(maxFs); fs >= 8; fs--) {
          ctx.font = '600 ' + fs + 'px ' + FONT;
          var lines = wrapLines(ctx, j.text, inW);
          var lh = fs * 1.18;
          var widest = Math.max.apply(null, lines.map(function (l) { return ctx.measureText(l).width; }));
          if (lines.length * lh <= inH && widest <= inW + 1) { fit = { fs: fs, lines: lines, lh: lh, bx: bx, by: by, bw: bw, bh: bh }; break; }
        }
        if (!fit && grow === 2) {
          ctx.font = '600 8px ' + FONT;
          fit = { fs: 8, lines: wrapLines(ctx, j.text, inW), lh: 9.4, bx: bx, by: by, bw: bw, bh: bh };
        }
      }
      ctx.fillStyle = c;
      ctx.fillRect(fit.bx, fit.by, fit.bw, fit.bh);
      ctx.fillStyle = ink;
      ctx.font = '600 ' + fit.fs + 'px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var total = fit.lines.length * fit.lh;
      var y0 = fit.by + (fit.bh - total) / 2 + fit.lh / 2;
      fit.lines.forEach(function (l, i) { ctx.fillText(l, fit.bx + fit.bw / 2, y0 + i * fit.lh); });
      j.fit = fit;
    });
    return { canvas: canvas, jobs: jobs };
  };

  // Convert model boxes ([ymin,xmin,ymax,xmax] in 0..1000) to pixel boxes of a region (offsetY..offsetY+h of the full image)
  KD.boxesToPixels = function (items, regionW, regionH, offsetY) {
    var out = [];
    (items || []).forEach(function (it) {
      var b = it && (it.box_2d || it.box || it.bbox);
      var text = it && (it.vi || it.text_vi || it.translation || it.vietnamese);
      if (!b || b.length < 4 || !text) return;
      var y0 = +b[0], x0 = +b[1], y1 = +b[2], x1 = +b[3];
      if ([y0, x0, y1, x1].some(isNaN)) return;
      if (y1 < y0) { var t = y0; y0 = y1; y1 = t; }
      if (x1 < x0) { var t2 = x0; x0 = x1; x1 = t2; }
      out.push({ x: x0 / 1000 * regionW, y: (offsetY || 0) + y0 / 1000 * regionH, w: (x1 - x0) / 1000 * regionW, h: (y1 - y0) / 1000 * regionH, text: String(text) });
    });
    return out;
  };
})();
