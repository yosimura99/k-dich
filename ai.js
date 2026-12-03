/* K.Dịch – AI providers: Gemini, OpenAI, xAI Grok, custom OpenAI-compatible */
(function () {
  var KD = window.KD = window.KD || {};

  KD.PRESETS = {
    gemini: { label: 'Google Gemini (có bản miễn phí)', base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.5-flash-lite', stt: '', models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash'], keyUrl: 'https://aistudio.google.com/apikey', audio: true },
    openai: { label: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-6-luna', stt: 'whisper-1', models: ['gpt-6-luna', 'gpt-6.2-sol'], keyUrl: 'https://platform.openai.com/api-keys', audio: true },
    xai: { label: 'xAI Grok', base: 'https://api.x.ai/v1', model: 'grok-4.7', stt: 'grok-voice-transcribe-2.0', models: ['grok-4.7', 'grok-4.5', 'grok-4.3'], keyUrl: 'https://console.x.ai', audio: true },
    custom: { label: 'Tự nhập (tương thích OpenAI)', base: '', model: '', stt: 'whisper-1', models: [], keyUrl: '', audio: true }
  };

  var STORE = 'kdich.settings.v1';
  var BUSY_GEMINI = /^gemini-3\.(8|6)-flash$/;
  var GEMINI_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'];

  KD.loadSettings = function () {
    var s = {};
    try { s = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch (e) {}
    var p = KD.PRESETS[s.provider] ? s.provider : 'gemini';
    var pre = KD.PRESETS[p];
    var model = s.model || pre.model;
    if (p === 'gemini' && BUSY_GEMINI.test(model)) {
      model = pre.model; // gemini-3.5-flash-lite
      try {
        s.provider = p; s.model = model;
        localStorage.setItem(STORE, JSON.stringify({ provider: p, key: s.key || '', model: model, stt: s.stt || pre.stt, base: pre.base }));
      } catch (e2) {}
    }
    return {
      provider: p,
      key: s.key || '',
      model: model,
      stt: s.stt || pre.stt,
      base: p === 'custom' ? (s.base || '') : pre.base
    };
  };
  KD.saveSettings = function (s) {
    try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) {}
  };

  function AIError(kind, msg, status) { var e = new Error(msg || kind); e.aiKind = kind; e.status = status; e.friendly = true; return e; }

  var MSG = {
    nokey: 'Chưa có khoá API. Mở phần Cài đặt ở trên, chọn nhà cung cấp và dán khoá vào.',
    badkey: 'Khoá API không đúng hoặc không có quyền. Kiểm tra lại khoá trong Cài đặt.',
    quota: 'Hết lượt dùng miễn phí hoặc gọi quá nhanh (lỗi 429). Đợi khoảng một phút rồi thử lại, hoặc dùng khoá/gói khác.',
    busy: 'Máy chủ AI đang quá tải (lỗi 503). Thử lại sau ít phút, hoặc đổi mô hình trong Cài đặt.',
    refusal: 'Mô hình AI từ chối xử lý nội dung này (phía nhà cung cấp trả về từ chối). Thử nhà cung cấp khác trong Cài đặt hoặc thử trang/đoạn khác.',
    cors: 'Trình duyệt không kết nối được tới máy chủ AI (mạng, CORS hoặc sai địa chỉ). Kiểm tra mạng và địa chỉ API trong Cài đặt.',
    badjson: 'AI trả kết quả sai định dạng. Thử lại, hoặc đổi mô hình mạnh hơn trong Cài đặt.',
    model: 'Tên mô hình không đúng hoặc khoá của bạn chưa dùng được mô hình này. Đổi tên mô hình trong Cài đặt.',
    toobig: 'Dữ liệu gửi lên quá lớn cho nhà cung cấp này. Thử video ngắn hơn hoặc trang nhỏ hơn.',
    server: 'Máy chủ AI đang lỗi hoặc quá tải. Thử lại sau ít phút.'
  };

  KD.aiFriendly = function (e) {
    if (e && e.aiKind) return MSG[e.aiKind] + (e.detail ? ' (' + e.detail + ')' : '');
    if (e && e.friendly) return e.message;
    var m = String((e && e.message) || e || '');
    if (/Failed to fetch|Load failed|NetworkError|network|abort/i.test(m)) return MSG.cors;
    return 'Có lỗi: ' + m;
  };

  function httpError(status, bodyText) {
    var detail = '';
    try { var j = JSON.parse(bodyText); detail = (j.error && (j.error.message || j.error)) || j.message || ''; if (typeof detail !== 'string') detail = JSON.stringify(detail); } catch (e) { detail = String(bodyText || '').slice(0, 160); }
    detail = detail.slice(0, 200);
    var kind = 'server';
    if (status === 429) kind = 'quota';
    else if (status === 503 || status === 502 || status === 504) kind = 'busy';
    else if (status === 401 || status === 403 || /api key not valid|invalid api key|incorrect api key/i.test(detail)) kind = 'badkey';
    else if (status === 404 || /model.*(not found|does not exist|not supported)/i.test(detail)) kind = 'model';
    else if (status === 413) kind = 'toobig';
    else if (status === 400) { kind = /api key/i.test(detail) ? 'badkey' : (/safety|policy|blocked|refus/i.test(detail) ? 'refusal' : 'server'); }
    var e = AIError(kind, '', status); e.detail = kind === 'server' || kind === 'model' ? detail : ''; return e;
  }

  async function post(url, headers, body, isForm) {
    var r;
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 60000) : null;
    try {
      r = await fetch(url, { method: 'POST', headers: headers, body: isForm ? body : JSON.stringify(body), signal: ctl ? ctl.signal : undefined });
    } catch (e) {
      var m = String((e && e.name) || '') + ' ' + String((e && e.message) || e || '');
      if (/AbortError|abort|timeout/i.test(m)) { var te = AIError('busy'); te.detail = 'hết thời gian chờ'; throw te; }
      throw AIError('cors');
    } finally { if (timer) clearTimeout(timer); }
    var t = await r.text();
    if (!r.ok) throw httpError(r.status, t);
    try { return JSON.parse(t); } catch (e2) { throw AIError('badjson'); }
  }

  function isRetryable(e) {
    if (!e) return false;
    if (e.aiKind === 'quota' || e.aiKind === 'busy' || e.aiKind === 'cors') return true;
    if (e.status === 429 || e.status === 502 || e.status === 503 || e.status === 504) return true;
    return /abort|timeout|Failed to fetch|Load failed|NetworkError|high demand|overloaded|unavailable|UNAVAILABLE/i.test(String((e && e.message) || ''));
  }

  function geminiModelList(preferred) {
    var list = [];
    function add(m) { if (m && list.indexOf(m) < 0) list.push(m); }
    add(preferred);
    GEMINI_FALLBACKS.forEach(add);
    return list;
  }

  function needKey(s) { if (!s.key) throw AIError('nokey'); }

  // ---------- Gemini ----------
  var SAFETY_OFF = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'].map(function (c) { return { category: c, threshold: 'BLOCK_NONE' }; });

  async function geminiGenerate(s, parts, schema) {
    needKey(s);
    var models = geminiModelList(s.model);
    var last;
    for (var i = 0; i < models.length; i++) {
      var model = models[i];
      try {
        if (i > 0 && typeof KD.status === 'function') KD.status('Mô hình đang quá tải, đang thử ' + model + '…');
        var url = s.base.replace(/\/$/, '') + '/models/' + encodeURIComponent(model) + ':generateContent';
        var body = {
          contents: [{ role: 'user', parts: parts }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 },
          safetySettings: SAFETY_OFF
        };
        var d = await post(url, { 'Content-Type': 'application/json', 'x-goog-api-key': s.key }, body);
        if (d.promptFeedback && d.promptFeedback.blockReason) throw AIError('refusal');
        var c = d.candidates && d.candidates[0];
        if (!c) throw AIError('refusal');
        if (c.finishReason && /SAFETY|PROHIBITED|BLOCKLIST|RECITATION|SPII/i.test(c.finishReason)) throw AIError('refusal');
        var text = (c.content && c.content.parts || []).map(function (p) { return p.text || ''; }).join('');
        if (!text) throw AIError('refusal');
        var parsed;
        try { parsed = KD.parseJsonLoose(text); } catch (e) { throw AIError('badjson'); }
        if (model !== s.model) {
          s.model = model;
          try {
            var cur = KD.loadSettings();
            cur.model = model;
            KD.saveSettings(cur);
          } catch (e3) {}
        }
        return parsed;
      } catch (e) {
        last = e;
        if (!isRetryable(e) || i === models.length - 1) throw e;
      }
    }
    throw last;
  }

  var CUE_SCHEMA = { type: 'ARRAY', items: { type: 'OBJECT', properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, text: { type: 'STRING' } }, required: ['start', 'end', 'text'] } };
  var BOX_SCHEMA = { type: 'ARRAY', items: { type: 'OBJECT', properties: { box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } }, text: { type: 'STRING' }, vi: { type: 'STRING' } }, required: ['box_2d', 'vi'] } };

  // ---------- OpenAI-compatible chat ----------
  async function chat(s, content) {
    needKey(s);
    var url = s.base.replace(/\/$/, '') + '/chat/completions';
    var d = await post(url, { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.key }, { model: s.model, messages: [{ role: 'user', content: content }] });
    var ch = d.choices && d.choices[0];
    if (!ch) throw AIError('refusal');
    if (ch.message && ch.message.refusal) throw AIError('refusal');
    if (ch.finish_reason === 'content_filter') throw AIError('refusal');
    var text = ch.message && ch.message.content;
    if (Array.isArray(text)) text = text.map(function (p) { return p.text || ''; }).join('');
    if (!text) throw AIError('refusal');
    try { return KD.parseJsonLoose(text); } catch (e) { throw AIError('badjson'); }
  }

  // ---------- comic: image -> [{x,y,w,h,text}] ----------
  var COMIC_PROMPT = 'This is a comic / manga / webtoon page. Find every piece of text (speech balloons, narration boxes, captions, sound effects with words). ' +
    'For each separate text region return a JSON object: "box_2d": [ymin, xmin, ymax, xmax] tightly around the original text, normalized 0-1000 relative to this image; ' +
    '"text": the original text exactly; "vi": a natural, concise Vietnamese translation that keeps the speaker\'s tone and fits a comic balloon. ' +
    'Merge lines of one balloon into one object. Keep character names consistent. Return only a JSON array; return [] if the image has no text.';

  KD.translateComicImage = async function (s, jpegBlob) {
    var b64 = await KD.blobToBase64(jpegBlob);
    var raw;
    if (s.provider === 'gemini') {
      raw = await geminiGenerate(s, [{ inline_data: { mime_type: 'image/jpeg', data: b64 } }, { text: COMIC_PROMPT }], BOX_SCHEMA);
    } else {
      raw = await chat(s, [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64, detail: 'high' } }, { type: 'text', text: COMIC_PROMPT }]);
    }
    if (raw && !Array.isArray(raw)) raw = raw.items || raw.boxes || raw.texts || raw.result || [];
    return Array.isArray(raw) ? raw : [];
  };

  // ---------- video: wav chunk -> cues (absolute seconds) ----------
  var SUB_PROMPT = 'Listen to this audio. Transcribe the speech and translate it into natural Vietnamese subtitles. ' +
    'Return a JSON array of subtitle cues: {"start": seconds, "end": seconds, "text": Vietnamese text}. Times are in seconds from the start of THIS audio, ' +
    'each cue 1-6 seconds and at most two short lines. Translate lyrics and dialogue alike; if nothing is spoken return [].';

  async function openaiStt(s, wav) {
    var fd = new FormData();
    fd.append('model', s.stt || 'whisper-1');
    fd.append('response_format', 'verbose_json');
    fd.append('timestamp_granularities[]', 'segment');
    fd.append('file', wav, 'audio.wav');
    var d = await post(s.base.replace(/\/$/, '') + '/audio/transcriptions', { 'Authorization': 'Bearer ' + s.key }, fd, true);
    if (d.segments && d.segments.length) return d.segments.map(function (x) { return { start: x.start, end: x.end, text: String(x.text || '').trim() }; });
    if (d.words && d.words.length) return KD.wordsToSegments(d.words.map(function (w) { return { text: w.word || w.text, start: w.start, end: w.end }; }));
    if (d.text) return [{ start: 0, end: Math.max(2, d.duration || 5), text: d.text }];
    return [];
  }

  async function xaiStt(s, wav) {
    var fd = new FormData();
    fd.append('model', s.stt || 'grok-voice-transcribe-2.0');
    fd.append('file', wav, 'audio.wav'); // file must be the last field
    var d = await post(s.base.replace(/\/$/, '') + '/stt', { 'Authorization': 'Bearer ' + s.key }, fd, true);
    if (d.words && d.words.length) return KD.wordsToSegments(d.words);
    if (d.text) return [{ start: 0, end: Math.max(2, d.duration || 5), text: d.text }];
    return [];
  }

  async function translateSegments(s, segs) {
    var out = [];
    var BATCH = 40;
    for (var i = 0; i < segs.length; i += BATCH) {
      var part = segs.slice(i, i + BATCH);
      var payload = part.map(function (x, j) { return { i: j, text: x.text }; });
      var prompt = 'Translate each subtitle line into natural, concise Vietnamese. Return only a JSON array of {"i": number, "vi": string}, same order and same "i". Input: ' + JSON.stringify(payload);
      var raw = await chat(s, prompt);
      if (raw && !Array.isArray(raw)) raw = raw.items || raw.lines || raw.translations || [];
      var map = {};
      (raw || []).forEach(function (r) { if (r && r.vi != null) map[r.i] = r.vi; });
      part.forEach(function (x, j) { out.push({ start: x.start, end: x.end, text: map[j] || x.text }); });
    }
    return out;
  }

  KD.subtitleChunk = async function (s, wavBlob, offset) {
    var cues;
    if (s.provider === 'gemini') {
      var b64 = await KD.blobToBase64(wavBlob);
      cues = await geminiGenerate(s, [{ inline_data: { mime_type: 'audio/wav', data: b64 } }, { text: SUB_PROMPT }], CUE_SCHEMA);
      if (!Array.isArray(cues)) cues = cues.cues || [];
      cues = cues.map(function (c) { return { start: KD.parseTimeLoose(c.start), end: KD.parseTimeLoose(c.end), text: c.text }; });
    } else {
      needKey(s);
      var segs = s.provider === 'xai' ? await xaiStt(s, wavBlob) : await openaiStt(s, wavBlob);
      segs = segs.filter(function (x) { return x.text; });
      cues = segs.length ? await translateSegments(s, segs) : [];
    }
    return cues.map(function (c) { return { start: c.start + offset, end: c.end + offset, text: c.text }; });
  };
})();
