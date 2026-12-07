/*
 * VGC VR-N76 Bluetooth adı ve açılış mesajı — protokol kütüphanesi
 * Telif (c) 2026 TA2BI ve TA4OHN — MIT lisansı (bkz. LICENSE).
 *
 * Telsizin Bluetooth adı, kalıcı PS anahtarı 0xBD'nin ("DID" kaydı) 34 baytlık değerindeki
 * 16 baytlık "model" alanından her açılışta üretilir. Bu alan GAIA grup 2, komut 45 (SET_DID)
 * ile yazılır; GET_DID (komut 54) ile okunur. Yeni ad bir sonraki güç döngüsünde uygulanır.
 *
 * DID değeri (34 bayt):  [0..15] id16 · [16..31] model (ad, NUL dolgulu) · [32..33] satıcı (u16, BE)
 * Açılış mesajı:         SET_MSG (67) yükü = 4 sıfır bayt + ASCII metin (en çok 50 bayt, satır sonu 0x0A dahil); GET_MSG (68)
 *                        yanıtı aynı biçim, sonunda NUL olabilir. Ekrana sığma (satır ≤150 px, ≤5 satır): validateBootMessage.
 * GAIA çerçevesi:        FF 01 <bayrak> <uzunluk> <grup:2 BE> <komut:2 BE> <yük>
 * Yanıt:                 komut | 0x8000, yük = <durum:1> <veri>
 *
 * Telsize yalnız açık izin listesindeki komutlar gidebilir: salt okunur komutlar ve iki korumalı yazma
 * (SET_DID, SET_MSG). Başka hiçbir komut gönderilemez.
 *
 * Hem tarayıcıda (window.N76BT) hem Node'da (require / import) çalışır.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.N76BT = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GROUP_BASIC = 0x0002;
  const CMD_GET_DEV_ID = 1;
  const CMD_GET_REG_TIMES = 3;
  const CMD_GET_DEV_INFO = 4;
  const CMD_READ_SETTINGS = 10;
  const CMD_READ_RF_CH = 13;
  const CMD_GET_HT_STATUS = 20;
  const CMD_GET_VOLUME = 22;
  const CMD_READ_ADVANCED_SETTINGS = 29;
  const CMD_READ_FREQ_RANGE = 39;
  const CMD_SET_DID = 45;
  const CMD_GET_DID = 54;
  const CMD_GET_PF = 55;
  const CMD_READ_ADVANCED_SETTINGS2 = 63;
  const CMD_SET_MSG = 67;
  const CMD_GET_MSG = 68;
  const CMD_GET_APRS_PATH = 72;
  const CMD_GET_POSITION = 76;
  const DID_LEN = 34;
  const ID_END = 16;       // id16: [0, 16)
  const MODEL_END = 32;    // model: [16, 32), satıcı: [32, 34)
  const NAME_MAX = 16;
  const NAME_RE = /^[0-9A-Za-z_ -]+$/;
  const MSG_HEADER = 4;    // SET_MSG / GET_MSG: yükün başındaki sıfır baytlar
  const MSG_MAX = 50;
  const RF_CHANNELS = 32;
  const KNOWN_ID16 = '0001-0003-1';   // incelenen VR-N76'daki id16 (NUL'a kadar ASCII)

  const toHex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
  function fromHex(s) {
    if (typeof s !== 'string' || s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('Geçersiz onaltılık metin');
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }
  const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const asciiUntilNul = u8 => {
    let s = '';
    for (const b of u8) { if (b === 0) break; s += String.fromCharCode(b); }
    return s;
  };
  const u8 = (...a) => Uint8Array.from(a);
  const EMPTY = new Uint8Array(0);

  function buildFrame(group, cmd, payload) {
    payload = payload || EMPTY;
    if (payload.length > 255) throw new Error('Yük çok uzun');
    const f = new Uint8Array(8 + payload.length);
    f.set([0xFF, 0x01, 0x00, payload.length, group >> 8, group & 0xFF, cmd >> 8, cmd & 0xFF]);
    f.set(payload, 8);
    return f;
  }

  /** Akıştan GAIA çerçevelerini ayıklar. push(u8) → çerçeve dizisi. */
  class FrameParser {
    constructor() { this.buf = new Uint8Array(0); }
    push(chunk) {
      const merged = new Uint8Array(this.buf.length + chunk.length);
      merged.set(this.buf); merged.set(chunk, this.buf.length);
      this.buf = merged;
      const frames = [];
      for (;;) {
        let i = 0;
        while (i + 1 < this.buf.length && !(this.buf[i] === 0xFF && this.buf[i + 1] === 0x01)) i++;
        if (i + 1 >= this.buf.length) { this.buf = this.buf.slice(this.buf[this.buf.length - 1] === 0xFF ? this.buf.length - 1 : this.buf.length); break; }
        if (i > 0) this.buf = this.buf.slice(i);
        if (this.buf.length < 8) break;
        const total = 8 + this.buf[3];
        if (this.buf.length < total) break;
        const b = this.buf;
        frames.push({
          flags: b[2],
          group: (b[4] << 8) | b[5],
          cmd: (b[6] << 8) | b[7],
          payload: b.slice(8, total),
        });
        this.buf = b.slice(total);
      }
      return frames;
    }
  }

  /* ---- Bluetooth adı (DID) ---- */

  function validateName(name) {
    if (typeof name !== 'string' || name.length < 1) return 'Ad boş olamaz.';
    if (name.length > NAME_MAX) return 'Ad en çok ' + NAME_MAX + ' karakter olabilir.';
    if (!NAME_RE.test(name)) return 'Yalnız harf (A-Z, a-z), rakam, boşluk, "-" ve "_" kullanılabilir.';
    return null;
  }

  function parseDid(blob) {
    if (!(blob instanceof Uint8Array) || blob.length !== DID_LEN) throw new Error('DID değeri ' + DID_LEN + ' bayt olmalı');
    return {
      id: asciiUntilNul(blob.subarray(0, ID_END)),
      model: asciiUntilNul(blob.subarray(ID_END, MODEL_END)),
      vendor: (blob[32] << 8) | blob[33],
    };
  }

  /** Mevcut DID değerinde yalnız model alanını değiştirir; id16 ve satıcı bayt bayt korunur. */
  function withModel(blob, name) {
    const err = validateName(name);
    if (err) throw new Error(err);
    parseDid(blob);
    const out = blob.slice();
    out.fill(0, ID_END, MODEL_END);
    for (let i = 0; i < name.length; i++) out[ID_END + i] = name.charCodeAt(i);
    return out;
  }

  /* ---- Telsiz bilgisi (GET_DEV_INFO) ---- */

  /** Yanıt verisi (durum baytı atılmış): satıcı(1) ürün(2 BE) donanım(1) yazılım(2 BE) + devamı. */
  function parseDevInfo(data) {
    if (!(data instanceof Uint8Array) || data.length < 6) throw new Error('Beklenmeyen GET_DEV_INFO uzunluğu');
    return {
      vendor: data[0],
      product: (data[1] << 8) | data[2],
      hw: data[3],
      fw: (data[4] << 8) | data[5],
      extra: toHex(data.subarray(6)),
      raw: toHex(data),
    };
  }

  /* ---- Açılış mesajı (SET_MSG / GET_MSG) ---- */

  /** Mesaj metni: yazdırılabilir ASCII (0x20-0x7E) ve satır sonu (0x0A). */
  const isMsgText = s => /^[\x20-\x7e\n]*$/.test(s);

  /** Bayt düzeyi denetim (SET_MSG koruması): yalnız karakter kümesi ve 1..50 bayt. Ekran sığması için validateBootMessage'a bakın. */
  function validateMsg(text) {
    if (typeof text !== 'string' || text.length < 1) return 'Mesaj boş olamaz.';
    if (text.length > MSG_MAX) return 'Mesaj en çok ' + MSG_MAX + ' bayt olabilir (satır sonları dahil).';
    if (!isMsgText(text)) return 'Yalnız ASCII karakterler ve satır sonu kullanılabilir (Türkçe harf ş, ı, ğ… yok).';
    return null;
  }

  /** SET_MSG yükü: 4 sıfır bayt + ASCII metin. */
  function buildMsgPayload(text) {
    const err = validateMsg(text);
    if (err) throw new Error(err);
    const out = new Uint8Array(MSG_HEADER + text.length);
    for (let i = 0; i < text.length; i++) out[MSG_HEADER + i] = text.charCodeAt(i);
    return out;
  }

  function validateMsgPayload(p) {
    if (!(p instanceof Uint8Array) || p.length <= MSG_HEADER) return 'SET_MSG yükü 4 sıfır bayt ve en az 1 karakter olmalı';
    for (let i = 0; i < MSG_HEADER; i++) if (p[i] !== 0) return 'SET_MSG yükü 4 sıfır baytla başlamalı';
    let s = '';
    for (let i = MSG_HEADER; i < p.length; i++) s += String.fromCharCode(p[i]);
    return validateMsg(s);
  }

  /**
   * GET_MSG yanıt verisi (durum baytı atılmış): 4 sıfır bayt + metin (+ NUL). Metin, 4. bayttan sonraki ilk NUL'a kadardır.
   * ascii=false: metin yazdırılabilir ASCII dışı bayt içeriyor (bu değer geri yüklenemez).
   */
  function parseMsg(data) {
    if (!(data instanceof Uint8Array) || data.length < MSG_HEADER) throw new Error('Beklenmeyen GET_MSG uzunluğu');
    for (let i = 0; i < MSG_HEADER; i++) if (data[i] !== 0) throw new Error('GET_MSG başlığı beklenmeyen değer içeriyor');
    const text = asciiUntilNul(data.subarray(MSG_HEADER));
    return { text, ascii: isMsgText(text) };
  }

  /* ---- Açılış ekranı düzeni (kod analizine dayanır; cihazda bire bir denenmedi) ---- */

  const BOOT_MAX_PX = 150;       // satır genişliği sınırı (ekran düzeni 155 px'te taşar; 5 px güvenlik payı)
  const BOOT_MAX_LINES = 5;
  const BOOT_LINE_PITCH = 18;    // satır aralığı, px
  const SCREEN_W = 160, SCREEN_H = 128;
  const BOOT_CENTER_W = 155;     // x = (155 - genişlik) / 2
  // Orantılı yazı tipi: ASCII 0x20..0x7E piksel genişlikleri (v150 tablosu). Tablo dışı karakter: 8 px.
  const FONT_W = [
    4,7,8,8,8,9,8,5,6,6,7,7,5,7,5,7,8,8,8,8,8,8,8,8,8,8,5,5,7,7,7,7,10,8,8,8,8,8,8,8,8,5,8,8,7,10,9,
    8,8,8,8,8,9,8,8,10,8,9,8,7,7,7,6,8,5,8,8,8,8,8,6,8,8,5,5,8,6,9,8,8,8,8,7,8,6,8,8,9,8,8,8,7,5,7,8,
  ];
  const charWidthPx = c => { const k = c.charCodeAt(0); return k >= 0x20 && k <= 0x7e ? FONT_W[k - 0x20] : 8; };

  /** Tek satırın ekrandaki genişliği (piksel). */
  function textWidthPx(line) {
    let w = 0;
    for (const c of String(line)) w += charWidthPx(c);
    return w;
  }

  /**
   * Yeni açılış mesajı için tam denetim: karakter kümesi, boşluk-dışı içerik, en çok 5 satır, satır başına en çok 150 px,
   * toplam en çok 50 bayt (satır sonları dahil). → { ok, hatalar[], satirlar:[{metin, px}], bayt }
   */
  function validateBootMessage(text) {
    const t = typeof text === 'string' ? text : '';
    const satirlar = t.split('\n').map(metin => ({ metin, px: textWidthPx(metin) }));
    const hatalar = [];
    if (!t.trim()) hatalar.push('Mesaj boş olamaz.');
    else {
      if (!isMsgText(t)) hatalar.push('Yalnız ASCII karakterler ve satır sonu kullanılabilir (Türkçe harf ş, ı, ğ… yok).');
      if (t.length > MSG_MAX) hatalar.push('Toplam ' + t.length + ' bayt: en çok ' + MSG_MAX + ' bayt olabilir (satır sonları dahil).');
      if (satirlar.length > BOOT_MAX_LINES) hatalar.push(satirlar.length + ' satır: en çok ' + BOOT_MAX_LINES + ' satır olabilir.');
      satirlar.forEach((s, i) => { if (s.px > BOOT_MAX_PX) hatalar.push((i + 1) + '. satır ' + s.px + ' px: en çok ' + BOOT_MAX_PX + ' px sığar, ekran dışına taşar.'); });
    }
    return { ok: hatalar.length === 0, hatalar, satirlar, bayt: t.length };
  }

  /** Kelimeleri 150 px'e kadar sarar; var olan satır sonları korunur; tek başına 150 px'ten uzun kelime karakter karakter bölünür. */
  function wrapBootMessage(text) {
    const out = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (let w of para.split(' ').filter(Boolean)) {
        while (textWidthPx(w) > BOOT_MAX_PX) {
          if (line) { out.push(line); line = ''; }
          let k = 1;
          while (k < w.length && textWidthPx(w.slice(0, k + 1)) <= BOOT_MAX_PX) k++;
          out.push(w.slice(0, k)); w = w.slice(k);
        }
        if (!w) continue;
        const cand = line ? line + ' ' + w : w;
        if (textWidthPx(cand) <= BOOT_MAX_PX) line = cand; else { out.push(line); line = w; }
      }
      out.push(line);
    }
    return out.join('\n');
  }

  /** Önizleme düzeni: satır başına x (ortalanmış) ve y (18 px aralıkla dikey ortalı), 160x128 ekranda. */
  function bootLayout(text) {
    const lines = String(text).split('\n');
    const top = (SCREEN_H - lines.length * BOOT_LINE_PITCH) / 2;
    return lines.map((metin, i) => {
      const px = textWidthPx(metin);
      return { metin, px, x: (BOOT_CENTER_W - px) / 2, y: top + i * BOOT_LINE_PITCH, overflow: px > BOOT_CENTER_W };
    });
  }

  /* ---- ASCII çerçeve/şekil şablonları (yalnız metni düzenler; telsize bir şey göndermez) ---- */

  const TEMPLATE_MAX_LINES = 3;     // şablon en çok 3 satırlık metni süsler
  const maxPx = lines => lines.reduce((m, l) => Math.max(m, textWidthPx(l)), 0);
  /** Genişliği hedef piksele en yakın (yarım karakter içinde) kenarlık: ch tekrarı. */
  const borderOf = (ch, targetPx) => ch.repeat(Math.max(1, Math.round(targetPx / charWidthPx(ch))));

  /** id, ad, örnek ve build(satırlar) → süslenmiş satırlar. Telsiz her satırı ortaladığı için dolgu boşluğu eklenmez. */
  const BOOT_TEMPLATES = [
    { id: 'star', name: 'Yıldız çerçeve', ornek: '* METIN * (üstte ve altta * kenarlık)', min: 1,
      build: L => { const body = L.map(l => '* ' + l + ' *'); const b = borderOf('*', maxPx(body)); return [b, ...body, b]; } },
    { id: 'double', name: 'Çift çizgi', ornek: '==== kenarlık (üstte ve altta), metin aynen', min: 1,
      build: L => { const b = borderOf('=', maxPx(L)); return [b, ...L, b]; } },
    { id: 'bracket', name: 'Köşeli', ornek: '[ METIN ]', min: 1, build: L => L.map(l => '[ ' + l + ' ]') },
    { id: 'arrow', name: 'Oklu', ornek: '>>> METIN <<<', min: 1, build: L => L.map(l => '>>> ' + l + ' <<<') },
    { id: 'fancy', name: 'Süslü', ornek: '~ METIN ~ (kenarlıksız)', min: 1, build: L => L.map(l => '~ ' + l + ' ~') },
    { id: 'card', name: 'Ayraçlı kart', ornek: 'ilk satır, ---- ayraç, sonraki satırlar (çağrı işareti / isim / adres)', min: 2,
      build: L => [L[0], borderOf('-', maxPx(L)), ...L.slice(1)] },
  ];

  /**
   * Şablonu uygular: metnin satırlarını (en çok 3, boş satırlar atılır) süsler ve sonucu validateBootMessage ile denetler.
   * → { ok, text, hatalar[], bayt, satirlar }. Sığmazsa ok:false, text değişmez, hatalar gereken bayt/pikseli söyler.
   */
  function applyBootTemplate(id, text) {
    const original = typeof text === 'string' ? text : '';
    const fail = hatalar => ({ ok: false, text: original, hatalar, bayt: original.length, satirlar: original.split('\n').map(metin => ({ metin, px: textWidthPx(metin) })) });
    const tpl = BOOT_TEMPLATES.find(t => t.id === id);
    if (!tpl) return fail(['Bilinmeyen şablon.']);
    const raw = original.split('\n').map(s => s.trim()).filter(Boolean);
    if (!raw.length) return fail(['Önce mesaj metnini yazın; şablon yazdığınız satırları süsler.']);
    if (!isMsgText(raw.join('\n'))) return fail(['Yalnız ASCII karakterler kullanılabilir (Türkçe harf ş, ı, ğ… yok); şablon uygulanmadı.']);
    if (raw.length > TEMPLATE_MAX_LINES) return fail(['Şablon en çok ' + TEMPLATE_MAX_LINES + ' satırlı metinle kullanılır (şu an ' + raw.length + ' satır): fazla satırları silin.']);
    if (raw.length < tpl.min) return fail([tpl.name + ' şablonu için en az ' + tpl.min + ' satır gerekir (ilk satır başlık, ayraçtan sonra diğer satırlar).']);
    const out = tpl.build(raw).join('\n');
    const v = validateBootMessage(out);
    if (!v.ok) {
      const m = [];
      if (v.bayt > MSG_MAX) m.push('Bu şablon ' + v.bayt + ' bayt gerektiriyor (en çok ' + MSG_MAX + '): metni en az ' + (v.bayt - MSG_MAX) + ' bayt kısaltın.');
      if (v.satirlar.length > BOOT_MAX_LINES) m.push('Bu şablon ' + v.satirlar.length + ' satır gerektiriyor (en çok ' + BOOT_MAX_LINES + ').');
      v.satirlar.forEach((s, i) => { if (s.px > BOOT_MAX_PX) m.push('Bu şablonda ' + (i + 1) + '. satır ' + s.px + ' px gerektiriyor (en çok ' + BOOT_MAX_PX + ' px): metni kısaltın veya başka şablon seçin.'); });
      return fail(m.length ? m : v.hatalar);
    }
    return { ok: true, text: out, hatalar: [], bayt: v.bayt, satirlar: v.satirlar };
  }

  /** Tek adımlık "Geri al" için: başarılı uygulamadan önceki metni tutar. */
  function createTemplateSession() {
    let prev = null;
    return {
      apply(id, text) { const r = applyBootTemplate(id, text); if (r.ok) prev = text; return r; },
      canUndo() { return prev !== null; },
      undo() { const p = prev; prev = null; return p; },
    };
  }

  /* ---- İzin listesi ---- */

  const noPayload = p => p.length === 0;
  /** Salt okunur komutlar: komut → yük denetimi. Yalnız bunlar (ve korumalı SET_DID/SET_MSG) gönderilebilir. */
  const READ_ALLOW = {
    [CMD_GET_DEV_ID]: noPayload,
    [CMD_GET_REG_TIMES]: noPayload,
    [CMD_GET_DEV_INFO]: p => p.length === 1 && p[0] === 3,
    [CMD_READ_SETTINGS]: noPayload,
    [CMD_READ_RF_CH]: p => p.length === 1 && p[0] < RF_CHANNELS,
    [CMD_GET_HT_STATUS]: noPayload,
    [CMD_GET_VOLUME]: noPayload,
    [CMD_READ_ADVANCED_SETTINGS]: noPayload,
    [CMD_READ_FREQ_RANGE]: noPayload,
    [CMD_GET_DID]: noPayload,
    [CMD_GET_PF]: noPayload,
    [CMD_READ_ADVANCED_SETTINGS2]: noPayload,
    [CMD_GET_MSG]: noPayload,
    [CMD_GET_APRS_PATH]: noPayload,
    [CMD_GET_POSITION]: noPayload,
  };
  const isReadAllowed = (cmd, payload) => Object.prototype.hasOwnProperty.call(READ_ALLOW, cmd) && READ_ALLOW[cmd](payload);

  /** Tam yedeğin okuma planı (sıra önemli; kanallar tek tek, art arda okunur). */
  const BACKUP_PLAN = (() => {
    const plan = [
      ['GET_DEV_INFO', CMD_GET_DEV_INFO, u8(3)],
      ['GET_DEV_ID', CMD_GET_DEV_ID],
      ['GET_REG_TIMES', CMD_GET_REG_TIMES],
      ['READ_SETTINGS', CMD_READ_SETTINGS],
      ['READ_ADVANCED_SETTINGS', CMD_READ_ADVANCED_SETTINGS],
      ['READ_ADVANCED_SETTINGS2', CMD_READ_ADVANCED_SETTINGS2],
      ['READ_FREQ_RANGE', CMD_READ_FREQ_RANGE],
      ['GET_DID', CMD_GET_DID],
      ['GET_PF', CMD_GET_PF],
      ['GET_MSG', CMD_GET_MSG],
      ['GET_APRS_PATH', CMD_GET_APRS_PATH],
    ];
    for (let ch = 0; ch < RF_CHANNELS; ch++) plan.push(['READ_RF_CH_' + ch, CMD_READ_RF_CH, u8(ch)]);
    plan.push(['GET_VOLUME', CMD_GET_VOLUME], ['GET_HT_STATUS', CMD_GET_HT_STATUS], ['GET_POSITION', CMD_GET_POSITION]);
    return plan.map(([name, cmd, payload]) => Object.freeze({ name, cmd, payload: payload || EMPTY }));
  })();

  /**
   * Telsiz oturumu. io = { write(u8) → Promise }. Gelen baytları feed(u8) ile besleyin.
   * Gönderilebilenler: READ_ALLOW listesindeki okumalar, SET_DID ve SET_MSG.
   * SET_DID yalnız bu oturumda okunan değerle id16 + satıcı alanları aynı olan, tam 34 baytlık yüklere izin verir.
   * SET_MSG yalnız `00000000` + ASCII(1..50) yüküne ve ancak mesaj bu oturumda okunduktan sonra izin verir.
   * Yazma komutları asla otomatik yeniden denenmez. Aynı anda tek istek sürer.
   */
  class Radio {
    constructor(io, timeoutMs) {
      this.io = io;
      this.timeoutMs = timeoutMs || 6000;
      this.parser = new FrameParser();
      this.pending = null;
      this.baseline = null;      // oturumdaki ilk GET_DID değeri
      this.msgBaseline = null;   // oturumdaki ilk GET_MSG metni
    }
    feed(chunk) {
      for (const f of this.parser.push(chunk)) {
        const p = this.pending;
        if (p && f.group === p.group && f.cmd === (p.cmd | 0x8000)) { this.pending = null; clearTimeout(p.timer); p.resolve(f); }
      }
    }
    _guard(cmd, payload) {
      if (cmd === CMD_SET_DID) {
        if (!this.baseline) throw new Error('Önce telsizden okuyun');
        if (!(payload instanceof Uint8Array) || payload.length !== DID_LEN) throw new Error('Yük tam ' + DID_LEN + ' bayt olmalı');
        if (!eq(payload.subarray(0, ID_END), this.baseline.subarray(0, ID_END)) || !eq(payload.subarray(MODEL_END), this.baseline.subarray(MODEL_END)))
          throw new Error('Yük, telsizin kimlik veya satıcı alanını değiştiriyor; reddedildi');
      } else if (cmd === CMD_SET_MSG) {
        if (this.msgBaseline === null) throw new Error('Önce telsizden okuyun');
        const err = validateMsgPayload(payload);
        if (err) throw new Error(err);
      } else if (!isReadAllowed(cmd, payload)) {
        throw new Error('Komut izin listesinde değil, gönderilmedi: ' + cmd);
      }
    }
    async _request(cmd, payload) {
      payload = payload || EMPTY;
      this._guard(cmd, payload);
      if (this.pending) throw new Error('Önceki istek sürüyor');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending = null;
          reject(Object.assign(new Error('Telsiz yanıt vermedi (zaman aşımı)'), { name: 'RadioTimeout' }));
        }, this.timeoutMs);
        this.pending = { group: GROUP_BASIC, cmd, resolve, timer };
        this.io.write(buildFrame(GROUP_BASIC, cmd, payload)).catch(e => { this.pending = null; clearTimeout(timer); reject(e); });
      });
    }
    async _data(cmd, payload, label) {
      const f = await this._request(cmd, payload);
      if (f.payload[0] !== 0) throw new Error(label + ' hata durumu: ' + f.payload[0]);
      return f.payload.slice(1);
    }

    async getDid() {
      const blob = await this._data(CMD_GET_DID, EMPTY, 'GET_DID');
      if (blob.length !== DID_LEN) throw new Error('Beklenmeyen DID uzunluğu: ' + blob.length + ' (34 bekleniyordu)');
      if (!this.baseline) this.baseline = blob.slice();
      return blob;
    }
    async setDid(blob) {
      await this._data(CMD_SET_DID, blob, 'SET_DID');
      const back = await this.getDid();
      if (!eq(back, blob)) throw new Error('Geri okuma yazılan değerle uyuşmuyor');
      return back;
    }

    async getDevInfo() {
      return parseDevInfo(await this._data(CMD_GET_DEV_INFO, u8(3), 'GET_DEV_INFO'));
    }

    /** → { text, ascii, raw } (raw: durum baytı atılmış ham yanıt verisi) */
    async getMsg() {
      const raw = await this._data(CMD_GET_MSG, EMPTY, 'GET_MSG');
      const m = parseMsg(raw);
      if (this.msgBaseline === null) this.msgBaseline = m.text;
      return { text: m.text, ascii: m.ascii, raw };
    }
    async setMsg(text) {
      await this._data(CMD_SET_MSG, buildMsgPayload(text), 'SET_MSG');
      const back = await this.getMsg();
      if (back.text !== text) throw new Error('Geri okuma yazılan mesajla uyuşmuyor');
      return back;
    }

    /**
     * Tam yedek: BACKUP_PLAN'daki salt okunur komutları sırayla, tek tek okur.
     * İlk hatada (ör. zaman aşımı) durur ve hataya o ana kadarki girdileri `partial` olarak ekler;
     * geç gelen yanıtın sonraki kanala karışmaması için sürdürülmez.
     */
    async readBackup(onProgress) {
      const entries = [];
      const total = BACKUP_PLAN.length;
      for (let i = 0; i < total; i++) {
        const { name, cmd, payload } = BACKUP_PLAN[i];
        if (onProgress) onProgress(i, total, name);
        let f;
        try { f = await this._request(cmd, payload); }
        catch (e) { e.partial = entries; e.failedAt = name; throw e; }
        entries.push({ name, group: GROUP_BASIC, cmd, request: toHex(payload), reply: toHex(f.payload) });
      }
      if (onProgress) onProgress(total, total, '');
      return entries;
    }
  }

  /* ---- Yedek dosyaları ---- */

  function strip(entries, name) {
    const e = entries.find(x => x.name === name);
    if (!e || e.reply.length < 2 || e.reply.slice(0, 2) !== '00') return null;
    return e.reply.slice(2);
  }

  /** Yazma öncesi zorunlu yedek (küçük): DID + açılış mesajı. msgRaw yoksa mesaj alanı yazılmaz. */
  function makeRestoreJson(didBlob, msgRaw, meta) {
    const d = parseDid(didBlob);
    const o = {
      arac: 'VGC VR-N76 Bluetooth Adi ve Acilis Mesaji (TA2BI, TA4OHN)',
      format: 'vr-n76-geri-alma-1',
      zaman: (meta && meta.zaman) || new Date().toISOString(),
      get_did_payload: toHex(didBlob), id: d.id, model: d.model, vendor: d.vendor,
    };
    if (msgRaw) { o.get_msg_payload = toHex(msgRaw); o.acilis_mesaji = parseMsg(msgRaw).text; }
    return JSON.stringify(o, null, 1);
  }

  /** Tam yedek (yalnız arşiv): tüm yanıtlar onaltılık, durum baytı dahil. DID ve mesaj alanları geri alma dosyası olarak da okunur. */
  function makeBackupJson(entries, meta) {
    const o = {
      arac: 'VGC VR-N76 tam yedek, salt okunur (TA2BI, TA4OHN)',
      format: 'vr-n76-tam-yedek-1',
      zaman: (meta && meta.zaman) || new Date().toISOString(),
      aciklama: 'Arşiv amaçlıdır. Kanal ve ayarların geri yüklenmesi desteklenmez; yalnız Bluetooth adı ve açılış mesajı geri alınabilir.',
    };
    const did = strip(entries, 'GET_DID');
    if (did && did.length === DID_LEN * 2) o.get_did_payload = did;
    const msg = strip(entries, 'GET_MSG');
    if (msg !== null) o.get_msg_payload = msg;
    o.komutlar = entries.map(e => ({ ad: e.name, grup: e.group, komut: e.cmd, istek: e.request, yanit: e.reply }));
    return JSON.stringify(o, null, 1);
  }

  /** Yedek/geri alma dosyasından → { did: Uint8Array|null, msg: {text, ascii}|null }. Geçersizse hata verir. */
  function parseBackupFile(text) {
    const o = JSON.parse(text);
    if (!o || typeof o !== 'object') throw new Error('Dosya bir yedek değil');
    let did = null, msg = null;
    if (o.get_did_payload != null) { did = fromHex(o.get_did_payload); parseDid(did); }
    if (o.get_msg_payload != null) msg = parseMsg(fromHex(o.get_msg_payload));
    if (!did && !msg) throw new Error('Dosyada Bluetooth adı veya açılış mesajı yok');
    return { did, msg };
  }

  /* ---- Seri port (Web Serial) yardımcıları ---- */

  const CONNECT_TIMEOUT_MS = 60000;

  const CAUSE_BUSY = 'Port başka bir yerde açık: COM portu başka bir programda (terminal, HTCommander, resmî uygulama) ya da Chrome\'un başka bir sekmesinde/penceresinde açık olabilir (bu sayfanın diğer sekmeleri dahil). O sekmeleri kapatın veya Chrome\'u tamamen kapatıp açın; bu sayfada "Bağlantıyı kes"e ya da "Bağlantıyı yenile"ye de basabilirsiniz.';
  const CAUSE_WRONG = 'Yanlış COM portu seçilmiş olabilir: Windows\'ta iki Bluetooth COM portu bulunur, biri "giden" biri "gelen". Yalnız giden olan telsize bağlanır. Listedeki diğer Bluetooth COM portunu deneyin ("Başka port seç").';
  const CAUSE_PHONE = 'Telsiz telefona veya başka bir uygulamaya bağlı olabilir (telsiz aynı anda tek seri istemci kabul eder). Onların Bluetooth\'unu veya uygulamasını kapatın, telsizi kapatıp açın.';
  const CAUSE_STALE = 'Telsiz yeniden başladıysa eski bağlantı bayat kalmış olabilir. Windows\'ta eşleşmeyi ve giden COM portunu kontrol edin (Ayarlar → Bluetooth ve cihazlar → Diğer Bluetooth ayarları → COM Bağlantı Noktaları); gerekirse eşleşmeyi silip yeniden ekleyin.';

  /**
   * Web Serial hatasını okunaklı Türkçe açıklamaya çevirir. phase: 'pick' (requestPort) veya 'open' (port.open ve sonrası).
   * → { kind, title, detail, causes[] }; kind: cancel | timeout | lost | invalid-state | security | not-found | open
   */
  function explainPortError(e, phase) {
    const name = (e && e.name) || 'Error';
    const msg = (e && e.message) || String(e);
    const detail = (name !== 'Error' ? name + ': ' : '') + msg;
    const mk = (kind, title, causes) => ({ kind, title, detail, causes });
    if (name === 'NotFoundError' && phase === 'pick') return mk('cancel', 'Port seçilmedi.', []);
    if (name === 'RadioTimeout' || name === 'NoReply') return mk('no-reply', 'Port açıldı ama telsiz yanıt vermiyor.', [
      'Büyük olasılıkla gelen (incoming) COM portunu seçtiniz: Windows\'ta iki Bluetooth COM portu bulunur, yalnız giden (outgoing) olan telsize bağlanır; gelen porta open() başarılı olur ama telsiz yanıt vermez. "Başka port seç…" ile diğerini deneyin.',
      'Telsiz başka bir istemciye (telefon/uygulama) bağlı olabilir. Onların Bluetooth\'unu veya uygulamasını kapatın, telsizi kapatıp açın; sonra "Aynı portu yeniden sına".',
      'Port bu sayfanın başka bir sekmesinde ya da başka bir programda açıkken de yanıt gelmeyebilir: "Diğer sekmedeki bağlantıyı kapat" veya "Bağlantıyı yenile"yi deneyin.',
    ]);
    if (name === 'TimeoutError') return mk('timeout', 'Bluetooth bağlantısı zamanında kurulamadı.', [
      'Telsiz kapalı, menzil dışında veya Bluetooth\'u kapalı olabilir. Telsizi açın, bilgisayara yaklaştırın ve tekrar deneyin.',
      CAUSE_PHONE, CAUSE_WRONG, CAUSE_STALE,
      'Bağlantı bazen uzun sürer; hemen tekrar deneyince çoğu zaman kurulur.',
    ]);
    if (name === 'ConnectionLost') return mk('lost', 'Bağlantı koptu.', [
      'Telsiz kapanmış, yeniden başlamış veya menzil dışına çıkmış olabilir. Telsizi kontrol edip yeniden "Bağlan"a basın.',
      CAUSE_PHONE, CAUSE_STALE,
    ]);
    if (name === 'InvalidStateError') return mk('invalid-state', 'Port bu tarayıcıda zaten açık görünüyor.', [
      'Bu sayfanın başka bir sekmesi veya penceresi portu tutuyor olabilir. Diğer sekmeleri kapatın, bu sayfada "Bağlantıyı kes"e basın, olmazsa Chrome\'u yeniden başlatın.',
      CAUSE_STALE,
    ]);
    if (name === 'SecurityError' || name === 'NotAllowedError') return mk('security', 'Tarayıcı bu sayfaya seri port izni vermedi.', [
      'Sayfa HTTPS veya localhost üzerinden açılmalıdır (file:// çalışmayabilir).',
      'Adres çubuğundaki site ayarlarından seri port iznini kontrol edin; kurumsal bir ilke Web Serial\'i kapatmış olabilir.',
    ]);
    if (name === 'NotFoundError') return mk('not-found', 'Port bulunamadı.', [
      'Cihaz çıkarılmış veya eşleşme silinmiş olabilir. ' + CAUSE_STALE,
      CAUSE_WRONG,
    ]);
    return mk('open', 'Port açılamadı.', [CAUSE_BUSY, CAUSE_WRONG, CAUSE_PHONE, CAUSE_STALE]);
  }

  /**
   * port.open'ı zaman aşımıyla çalıştırır. Süre dolarsa portu kapatmayı dener ve name='TimeoutError' ile reddeder;
   * açma sonradan başarılı olursa port hemen kapatılır (kaynak sızıntısı olmasın). onTick(geçen saniye) her saniye çağrılır.
   */
  async function openPort(port, options, timeoutMs, onTick) {
    timeoutMs = timeoutMs || CONNECT_TIMEOUT_MS;
    const started = Date.now();
    let timedOut = false, timer = null, ticker = null;
    const opening = Promise.resolve().then(() => port.open(options));
    opening.then(() => { if (timedOut) Promise.resolve().then(() => port.close()).catch(() => {}); }, () => {});
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        const e = new Error('Bağlantı ' + Math.round(timeoutMs / 1000) + ' sn içinde kurulamadı');
        e.name = 'TimeoutError';
        reject(e);
      }, timeoutMs);
    });
    if (onTick) ticker = setInterval(() => onTick(Math.floor((Date.now() - started) / 1000)), 1000);
    try { await Promise.race([opening, timeout]); }
    catch (e) {
      if (timedOut) { try { await port.close(); } catch (_) { /* açma sürüyor olabilir; geç tamamlanırsa yukarıda kapanır */ } }
      throw e;
    } finally { clearTimeout(timer); clearInterval(ticker); }
  }

  /** Okuyucu/yazıcı kilitlerini bırakır ve portu kapatmayı dener; hiçbir adım hata fırlatmaz. */
  async function closeSerial(h) {
    try { if (h.reader) { await h.reader.cancel(); h.reader.releaseLock(); } } catch (e) {}
    try { if (h.writer) h.writer.releaseLock(); } catch (e) {}
    try { if (h.port) await h.port.close(); } catch (e) {}
  }

  /* ---- Web Serial: port bilgisi, seçici, açma + telsiz sınaması, otomatik bulma ---- */

  const SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';
  const PROBE_MS = 8000;           // açılıştan sonra GET_DEV_INFO ile sınama süresi
  const AUTO_OPEN_MS = 25000;      // "Otomatik bul": port başına açma süresi

  /** SerialPort.getInfo() → { kind: 'bluetooth'|'usb'|'unknown', text } (kullanıcıya gösterilecek kısa açıklama). */
  function describePort(port) {
    let info = {};
    try { info = (port && typeof port.getInfo === 'function' && port.getInfo()) || {}; } catch (_) { info = {}; }
    const hx = n => '0x' + Number(n).toString(16).toUpperCase().padStart(4, '0');
    if (info.bluetoothServiceClassId !== undefined) return { kind: 'bluetooth', text: 'Bluetooth seri (hizmet ' + info.bluetoothServiceClassId + ')' };
    if (info.usbVendorId !== undefined) {
      return { kind: 'usb', text: 'USB seri (VID ' + hx(info.usbVendorId) + (info.usbProductId !== undefined ? ', PID ' + hx(info.usbProductId) : '') + '); telsiz Bluetooth\'tan bağlanır, bu port telsiz olmayabilir' };
    }
    return { kind: 'unknown', text: 'seri port (tür bilgisi yok; Windows sanal Bluetooth COM portu olabilir)' };
  }

  /**
   * Port seçici. Önce Bluetooth seri hizmeti süzgeciyle (varsa) dener; tarayıcı desteklemiyorsa (TypeError/NotSupportedError)
   * sessizce süzgeçsiz requestPort'a döner. opts.filtered=false: doğrudan süzgeçsiz. İptal (NotFoundError) aynen iletilir.
   */
  async function requestSerialPort(serial, opts) {
    if (opts && opts.filtered === false) return serial.requestPort();
    try {
      return await serial.requestPort({ filters: [{ bluetoothServiceClassId: SPP_UUID }], allowedBluetoothServiceClassIds: [SPP_UUID] });
    } catch (e) {
      if (e && (e.name === 'TypeError' || e.name === 'NotSupportedError')) return serial.requestPort();
      throw e;
    }
  }

  /**
   * Portu açar (zaman aşımlı), okuma döngüsünü başlatır. opts: { baudRate, timeoutMs, onTick, onData(u8), onClose(why) }.
   * → { port, write(u8), close(), onClose }. Okuma kendiliğinden biterse (cihaz kayboldu) link.onClose(why) çağrılır;
   * close() ile kapatılırsa çağrılmaz. Açıldıktan sonra bir adım başarısız olursa port bırakılır.
   */
  async function openSerialLink(port, opts) {
    const o = opts || {};
    await openPort(port, { baudRate: o.baudRate || 115200 }, o.timeoutMs, o.onTick);
    let writer = null, reader = null;
    try { writer = port.writable.getWriter(); reader = port.readable.getReader(); }
    catch (e) { await closeSerial({ reader, writer, port }); throw e; }
    let closed = false;
    const link = {
      port,
      onClose: o.onClose || null,
      write: u8 => writer.write(u8),
      async close() { closed = true; await closeSerial({ reader, writer, port }); },
    };
    (async () => {
      let why = null;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) { why = 'Seri port kapandı.'; break; }
          if (value && o.onData) o.onData(value);
        }
      } catch (e) { why = 'Okuma durdu: ' + e.message; }
      if (!closed && why && link.onClose) link.onClose(why);
    })();
    return link;
  }

  /** Yalnız salt okunur GET_DEV_INFO ile telsizin yanıt verip vermediğini dener. → { ok, info } | { ok:false, error } */
  async function probeRadio(radio, ms) {
    const old = radio.timeoutMs;
    radio.timeoutMs = ms || PROBE_MS;
    try { return { ok: true, info: await radio.getDevInfo() }; }
    catch (e) { return { ok: false, error: e }; }
    finally { radio.timeoutMs = old; }
  }

  /**
   * "Otomatik bul": izinli portları sırayla (varsa tercih edilen önce) açar, GET_DEV_INFO ile sınar, ilk yanıt verenle durur;
   * yanıt vermeyenleri/açılamayanları kapatır. opts: { preferred, openTimeoutMs, probeMs, onAttempt(port, i, n) }.
   * → { found:true, port, link, radio, info, tried } | { found:false, tried:[{ port, reason:'open-failed'|'no-reply', error }] }
   */
  async function findRadioPort(ports, opts) {
    const o = opts || {};
    const order = o.preferred && ports.includes(o.preferred) ? [o.preferred, ...ports.filter(p => p !== o.preferred)] : ports.slice();
    const tried = [];
    for (let i = 0; i < order.length; i++) {
      const port = order[i];
      if (o.onAttempt) o.onAttempt(port, i, order.length);
      let link = null;
      const radio = new Radio({ write: u8 => link.write(u8) }, o.probeMs || PROBE_MS);
      try {
        link = await openSerialLink(port, { timeoutMs: o.openTimeoutMs || AUTO_OPEN_MS, onData: u8 => radio.feed(u8) });
      } catch (e) { tried.push({ port, reason: 'open-failed', error: e }); continue; }
      const pr = await probeRadio(radio, o.probeMs || PROBE_MS);
      if (pr.ok) return { found: true, port, link, radio, info: pr.info, tried };
      tried.push({ port, reason: 'no-reply', error: pr.error });
      await link.close();
    }
    return { found: false, tried };
  }

  /** "Otomatik bul" başarısızsa gösterilecek açıklama. */
  function explainAutoFind(tried) {
    const lines = tried.map((t, i) => (i + 1) + '. ' + describePort(t.port).text + ': ' + (t.reason === 'no-reply' ? 'açıldı ama telsiz yanıt vermedi' : 'açılamadı (' + ((t.error && t.error.message) || '?') + ')'));
    return {
      kind: 'autofail',
      title: 'Otomatik bul: yanıt veren port bulunamadı.',
      detail: lines.join(' · '),
      causes: [CAUSE_WRONG, CAUSE_BUSY, CAUSE_PHONE, 'Windows\'ta giden (outgoing) Bluetooth COM portu henüz bu siteye izin verilmemiş olabilir: "Bağlan" ile portu bir kez seçin.'],
    };
  }

  /** Bu sekmede açık kalmış (readable/writable'ı olan) izinli portları kapatmayı dener. → { total, closed, failed } */
  async function releaseOpenPorts(serial) {
    let closed = 0, failed = 0;
    const ports = await serial.getPorts();
    for (const p of ports) {
      if (!p.readable && !p.writable) continue;
      try { await p.close(); closed++; } catch (_) { failed++; }
    }
    return { total: ports.length, closed, failed };
  }

  /**
   * Aynı sitenin sekmeleri arası haberleşme (BroadcastChannel). Bağlanan sekme duyurur; yeni sekme açılışta ping atar;
   * başka sekme bağlıysa onOthers(true) çağrılır; requestClose() bağlı diğer sekmeye onCloseRequest()'i çalıştırtır.
   * BroadcastChannel yoksa null döner. opts: { name, id, BroadcastChannel, onOthers(bool), onCloseRequest() }.
   */
  function createTabCoordinator(opts) {
    const o = opts || {};
    const Impl = o.BroadcastChannel || (typeof BroadcastChannel !== 'undefined' ? BroadcastChannel : null);
    if (!Impl) return null;
    const id = o.id || Math.random().toString(36).slice(2);
    let ch;
    try { ch = new Impl(o.name || 'n76-panel'); } catch (_) { return null; }
    const others = new Map();
    let mine = false;
    const anyOther = () => [...others.values()].some(Boolean);
    const post = m => { try { ch.postMessage(Object.assign({ from: id }, m)); } catch (_) {} };
    ch.onmessage = async ev => {
      const m = ev && ev.data;
      if (!m || m.from === id) return;
      if (m.t === 'ping') { if (mine) post({ t: 'state', connected: true }); }
      else if (m.t === 'state') { others.set(m.from, !!m.connected); if (o.onOthers) o.onOthers(anyOther()); }
      else if (m.t === 'close' && mine && o.onCloseRequest) { try { await o.onCloseRequest(); } catch (_) {} }
    };
    post({ t: 'ping' });
    return {
      id,
      othersConnected: anyOther,
      setConnected(b) { b = !!b; if (b === mine) return; mine = b; post({ t: 'state', connected: b }); },
      requestClose() { post({ t: 'close' }); },
      close() { if (mine) { mine = false; post({ t: 'state', connected: false }); } try { ch.close(); } catch (_) {} },
    };
  }

  /* ---- Web Bluetooth (BLE) taşıyıcısı: telefon/tablet ---- */
  // HTCommander "web" profili ve resmî uygulama analizinden uyarlandı. Aynı GAIA çerçeveleri (FF 01 ...) doğrudan
  // yazma karakteristiğine gider; yanıtlar bildirim/indication ile ATT MTU parçaları (varsayılan ~20 bayt) halinde gelir.

  const BLE_SERVICE_GAIA = '00001100-d102-11e1-9b23-00025b00a5a5';
  const BLE_CHAR_WRITE = '00001101-d102-11e1-9b23-00025b00a5a5';
  const BLE_CHAR_WRITE_ALT = '00001103-d102-11e1-9b23-00025b00a5a5';
  const BLE_CHAR_NOTIFY = '00001102-d102-11e1-9b23-00025b00a5a5';
  const BLE_SERVICE_BENSHI = '00000001-ba2a-46c9-ae49-01b0961f68bb';
  const BLE_CHAR_BENSHI_WRITE = '00000002-ba2a-46c9-ae49-01b0961f68bb';
  const BLE_CHAR_BENSHI_NOTIFY = '00000003-ba2a-46c9-ae49-01b0961f68bb';
  const BLE_CHUNK = 20;   // yalnız yanıtsız yazmada: ATT varsayılan MTU yükü
  /** Önce GAIA servisi, yoksa Benshi servisi denenir. */
  const BLE_PROFILES = [
    { name: 'gaia', service: BLE_SERVICE_GAIA, writes: [BLE_CHAR_WRITE, BLE_CHAR_WRITE_ALT], notify: BLE_CHAR_NOTIFY },
    { name: 'benshi', service: BLE_SERVICE_BENSHI, writes: [BLE_CHAR_BENSHI_WRITE], notify: BLE_CHAR_BENSHI_NOTIFY },
  ];

  /** Telsiz reklamındaki ad değiştirilebildiği için ada göre süzülmez: tüm cihazlar listelenir. */
  function bleRequestOptions() {
    return { acceptAllDevices: true, optionalServices: [BLE_SERVICE_GAIA, BLE_SERVICE_BENSHI] };
  }

  const BLE_APP = 'VERO HT (resmî) uygulamasını ve telsize bağlı olabilecek diğer uygulamaları tamamen kapatın: telsiz aynı anda tek BLE istemcisi kabul eder.';
  const BLE_PAIR = 'Eşleştirme gerekiyor olabilir: ilk komutta Android bir eşleştirme penceresi açabilir, onaylayın. Olmazsa telefonun Bluetooth ayarlarından telsizi (eski kaydı) "unut" deyip yeniden eşleştirin.';
  const BLE_RESTART = 'Telsizin Bluetooth\'unu kapatıp açın (veya telsizi kapatıp açın), sonra tekrar deneyin.';
  const BLE_PERM = 'Telefonda Bluetooth açık olmalı; Android\'de Chrome için konum izni ve konum hizmeti de gerekebilir (Ayarlar → Uygulamalar → Chrome → İzinler).';
  const BLE_PICK = 'Listeden doğru cihazı seçtiğinizden emin olun. Telsizin Bluetooth adı değiştirilmiş olabilir (ör. MURATOZ_N76); ada göre süzülmez, tüm cihazlar listelenir.';

  /**
   * Web Bluetooth hatasını okunaklı Türkçe açıklamaya çevirir. phase: 'pick' (requestDevice), 'open' (bağlanma/servis/bildirim) veya 'write'.
   * → { kind, title, detail, causes[] }; kind: cancel | timeout | lost | pairing | no-service | security | unsupported | open
   */
  function explainBleError(e, phase) {
    const src = (e && e.cause) || e;   // annotateBleError'ın sardığı özgün hata varsa ayrıntıda o gösterilir
    const name = (src && src.name) || 'Error';
    const msg = (src && src.message) || String(src);
    const detail = (name !== 'Error' ? name + ': ' : '') + msg;
    const mk = (kind, title, causes) => ({ kind, title, detail, causes });
    if (e && e.bleKind === 'pairing') return mk('pairing', 'Eşleştirme gerekiyor (GATT yetki hatası).', [BLE_PAIR, BLE_APP, BLE_RESTART]);
    if (name === 'NotFoundError' && phase === 'pick') return mk('cancel', 'Cihaz seçilmedi.', []);
    if (name === 'TimeoutError') return mk('timeout', 'Bluetooth bağlantısı zamanında kurulamadı.', [
      'Telsiz kapalı veya menzil dışında olabilir, ya da Bluetooth\'u kapalıdır. Telsizi açın, telefona yaklaştırın ve tekrar deneyin.',
      BLE_APP, BLE_PAIR, BLE_RESTART,
    ]);
    if (name === 'ConnectionLost') return mk('lost', 'Bağlantı koptu.', [
      'Telsiz kapanmış, yeniden başlamış veya menzil dışına çıkmış olabilir. Telsizi kontrol edip yeniden "Bağlan"a basın.',
      BLE_APP, BLE_PAIR,
    ]);
    if (/authenticat|encrypt|insufficient|bond|pairing|not permitted/i.test(msg)) return mk('pairing', 'Eşleştirme gerekiyor (GATT yetki hatası).', [BLE_PAIR, BLE_APP, BLE_RESTART]);
    if (/disconnected/i.test(msg) && (name === 'InvalidStateError' || name === 'NetworkError')) return mk('lost', 'Bağlantı koptu.', [
      'Telsiz kapanmış, yeniden başlamış veya menzil dışına çıkmış olabilir. Telsizi kontrol edip yeniden "Bağlan"a basın.',
      BLE_APP, BLE_PAIR,
    ]);
    if (name === 'NotFoundError' && (e.noService || /service|characteristic/i.test(msg))) return mk('no-service', 'Seçilen cihazda telsizin GAIA servisi bulunamadı.', [
      BLE_PICK, 'Telsizin yazılımı bu servisi sunmuyor olabilir.', BLE_RESTART,
    ]);
    if (name === 'SecurityError' || name === 'NotAllowedError') return mk('security', 'Tarayıcı bu sayfaya Bluetooth izni vermedi.', [
      'Sayfa HTTPS veya localhost üzerinden açılmalıdır.',
      'Tarayıcının site ayarlarında Bluetooth iznini kontrol edin; ' + BLE_PERM,
    ]);
    if (name === 'NotSupportedError') return mk('unsupported', 'Bu cihaz veya tarayıcı Web Bluetooth işlemini desteklemiyor.', [
      'Android\'de Chrome kullanın; iPhone/iPad için Web Bluetooth destekli bir tarayıcı gerekir.', BLE_PERM,
    ]);
    return mk('open', 'Telsize Bluetooth (BLE) ile bağlanılamadı.', [BLE_APP, BLE_PAIR, BLE_RESTART, BLE_PERM, BLE_PICK]);
  }

  /** Yazma sırasındaki hatayı kullanıcıya anlamlı hale getirir (eşleştirme / kopma); diğerleri aynen geçer. */
  function annotateBleError(e) {
    const info = explainBleError(e, 'write');
    if (info.kind !== 'pairing' && info.kind !== 'lost') return e;
    const ne = new Error(info.title + ' ' + info.causes[0]);
    ne.name = (e && e.name) || 'Error';
    ne.bleKind = info.kind;
    ne.cause = e;
    return ne;
  }

  function raceTimeout(promise, ms, onTick) {
    let timer = null, ticker = null;
    const started = Date.now();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error('Bağlantı ' + Math.round(ms / 1000) + ' sn içinde kurulamadı');
        e.name = 'TimeoutError';
        reject(e);
      }, ms);
    });
    if (onTick) ticker = setInterval(() => onTick(Math.floor((Date.now() - started) / 1000)), 1000);
    return Promise.race([promise, timeout]).finally(() => { clearTimeout(timer); clearInterval(ticker); });
  }

  const lostError = () => Object.assign(new Error('Bluetooth bağlantısı koptu'), { name: 'ConnectionLost', bleKind: 'lost' });

  /**
   * Seçilmiş BluetoothDevice'a bağlanır: GATT bağlantısı, servis/karakteristik bulma (GAIA, yoksa Benshi), bildirimleri açma
   * (ilk yazmadan önce). opts: { onData(u8), onDisconnect(), onTick(sn), timeoutMs }. Başarısızlıkta kaynakları bırakır.
   * → { profile, writeUuid, notifyUuid, write(u8), close() }. write: karakteristik yanıtlı yazmayı destekliyorsa tek seferde
   * (uzun yazma), yoksa 20 baytlık parçalarla sırayla; hiçbir koşulda yeniden denemez.
   */
  async function openBleLink(device, opts) {
    const o = opts || {};
    const timeoutMs = o.timeoutMs || CONNECT_TIMEOUT_MS;
    const st = { aborted: false, up: false, notify: null, handler: null };
    const dropGatt = () => { try { if (device.gatt) device.gatt.disconnect(); } catch (_) {} };
    const onGone = () => { const was = st.up; st.up = false; if (was && o.onDisconnect) o.onDisconnect(); };
    device.addEventListener('gattserverdisconnected', onGone);
    const cleanup = async () => {
      st.up = false;
      device.removeEventListener('gattserverdisconnected', onGone);
      if (st.notify) {
        try { st.notify.removeEventListener('characteristicvaluechanged', st.handler); } catch (_) {}
        try { await st.notify.stopNotifications(); } catch (_) {}
        st.notify = null;
      }
      dropGatt();
    };
    const chk = () => { if (st.aborted) { dropGatt(); throw Object.assign(new Error('iptal edildi'), { name: 'AbortError' }); } };
    const notFound = text => Object.assign(new Error(text), { name: 'NotFoundError', noService: true });

    const work = (async () => {
      const server = await device.gatt.connect(); chk();
      let service = null, profile = null;
      for (const p of BLE_PROFILES) {
        try { service = await server.getPrimaryService(p.service); profile = p; break; }
        catch (e) { chk(); if (!(e && e.name === 'NotFoundError')) throw e; }
      }
      if (!service) throw notFound('Telsizin GAIA servisi bulunamadı (00001100 ve Benshi servisleri yok)');
      chk();
      let write = null;
      for (const u of profile.writes) {
        try { write = await service.getCharacteristic(u); break; }
        catch (e) { chk(); if (!(e && e.name === 'NotFoundError')) throw e; }
      }
      if (!write) throw notFound('Yazma karakteristiği bulunamadı (' + profile.writes.join(', ') + ')');
      let notify;
      try { notify = await service.getCharacteristic(profile.notify); }
      catch (e) { chk(); throw (e && e.name === 'NotFoundError') ? notFound('Bildirim karakteristiği bulunamadı (' + profile.notify + ')') : e; }
      chk();
      st.handler = ev => {
        const v = ev.target.value;
        if (o.onData) o.onData(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
      };
      notify.addEventListener('characteristicvaluechanged', st.handler);
      st.notify = notify;
      await notify.startNotifications(); chk();
      return { profile: profile.name, write, notify };
    })();
    work.catch(() => {});

    let r;
    try { r = await raceTimeout(work, timeoutMs, o.onTick); }
    catch (e) { st.aborted = true; await cleanup(); throw e; }
    st.up = true;

    const ch = r.write;
    return {
      profile: r.profile,
      writeUuid: ch.uuid,
      notifyUuid: r.notify.uuid,
      writeMode: ch.properties.write ? 'response' : ch.properties.writeWithoutResponse ? 'chunked' : 'none',
      async write(bytes) {
        if (!st.up) throw lostError();
        try {
          if (ch.properties.write) {
            if (typeof ch.writeValueWithResponse === 'function') await ch.writeValueWithResponse(bytes);
            else await ch.writeValue(bytes);
          } else if (ch.properties.writeWithoutResponse) {
            for (let i = 0; i < bytes.length; i += BLE_CHUNK) {
              if (!st.up) throw lostError();
              await ch.writeValueWithoutResponse(bytes.slice(i, i + BLE_CHUNK));
            }
          } else throw new Error('Yazma karakteristiği yazmayı desteklemiyor');
        } catch (e) { throw annotateBleError(e); }
      },
      close: cleanup,
    };
  }

  /* ---- Sahte telsiz ---- */

  const synth = (seed, n) => Uint8Array.from({ length: n }, (_, i) => (seed * 7 + i * 13 + 1) & 0xff);
  const DEV_INFO_REAL = fromHex('010103010096d06020540000');   // gerçek VR-N76 yanıt verisi

  /**
   * Deneme için sahte telsiz: Radio.io olarak kullanılır, yanıtları radio.feed'e parçalı verir.
   * DID, DEV_INFO ve GET_MSG gerçek biçimdedir; diğer okumalar yapay sabit baytlardır (gerçek telsiz değerleri değil).
   * opts.msg: başlangıç açılış mesajı. sim.requests: gelen istekler; sim.overlap: yanıt gelmeden yeni istek geldiyse true.
   */
  function createSimulator(initialBlob, opts) {
    opts = opts || {};
    let blob = initialBlob.slice();
    let msg = opts.msg !== undefined ? opts.msg : 'HOSGELDINIZ VR-N76';
    const parser = new FrameParser();
    let inflight = 0;
    const fixed = {
      [CMD_GET_DEV_ID]: synth(1, 6), [CMD_GET_REG_TIMES]: synth(3, 4), [CMD_READ_SETTINGS]: synth(10, 24),
      [CMD_READ_ADVANCED_SETTINGS]: synth(29, 20), [CMD_READ_ADVANCED_SETTINGS2]: synth(63, 16),
      [CMD_READ_FREQ_RANGE]: synth(39, 8), [CMD_GET_PF]: synth(55, 12), [CMD_GET_APRS_PATH]: synth(72, 10),
      [CMD_GET_VOLUME]: synth(22, 2), [CMD_GET_HT_STATUS]: synth(20, 4), [CMD_GET_POSITION]: synth(76, 12),
    };
    const sim = {
      radio: null,
      writes: [],
      requests: [],
      overlap: false,
      get blob() { return blob.slice(); },
      get msg() { return msg; },
      io: {
        write(bytes) {
          sim.writes.push(bytes.slice());
          for (const f of parser.push(bytes)) {
            sim.requests.push({ group: f.group, cmd: f.cmd, payload: toHex(f.payload) });
            if (inflight > 0) sim.overlap = true;
            let status = 0, data = EMPTY;
            if (f.group !== GROUP_BASIC) status = 1;
            else if (f.cmd === CMD_GET_DID) data = blob;
            else if (f.cmd === CMD_SET_DID) { if (f.payload.length === DID_LEN) blob = f.payload.slice(); else status = 1; }
            else if (f.cmd === CMD_GET_DEV_INFO) { if (f.payload.length === 1 && f.payload[0] === 3) data = DEV_INFO_REAL; else status = 1; }
            else if (f.cmd === CMD_GET_MSG) {
              data = new Uint8Array(MSG_HEADER + msg.length + 1);
              for (let i = 0; i < msg.length; i++) data[MSG_HEADER + i] = msg.charCodeAt(i);
            } else if (f.cmd === CMD_SET_MSG) {
              if (f.payload.length > MSG_HEADER) msg = asciiUntilNul(f.payload.subarray(MSG_HEADER)); else status = 1;
            } else if (f.cmd === CMD_READ_RF_CH) {
              if (f.payload.length === 1 && f.payload[0] < RF_CHANNELS) data = Uint8Array.of(f.payload[0], ...synth(13 + f.payload[0], 24));
              else status = 1;
            } else if (fixed[f.cmd]) data = fixed[f.cmd];
            else status = 1;
            const reply = buildFrame(f.group, f.cmd | 0x8000, Uint8Array.of(status, ...data));
            inflight++;
            // gerçek RFCOMM akışı gibi parçalı gelsin
            setTimeout(() => { inflight--; sim.radio.feed(reply.slice(0, 5)); sim.radio.feed(reply.slice(5)); }, 5);
          }
          return Promise.resolve();
        },
      },
    };
    return sim;
  }

  function defaultBlob(model) {
    const b = new Uint8Array(DID_LEN);
    for (let i = 0; i < KNOWN_ID16.length; i++) b[i] = KNOWN_ID16.charCodeAt(i);
    for (let i = 0; i < model.length; i++) b[ID_END + i] = model.charCodeAt(i);
    b[33] = 1;
    return b;
  }

  return {
    GROUP_BASIC, CMD_GET_DEV_INFO, CMD_SET_DID, CMD_GET_DID, CMD_SET_MSG, CMD_GET_MSG, CMD_READ_RF_CH,
    DID_LEN, NAME_MAX, MSG_MAX, RF_CHANNELS, KNOWN_ID16, BACKUP_PLAN,
    BOOT_MAX_PX, BOOT_MAX_LINES, BOOT_LINE_PITCH, SCREEN_W, SCREEN_H,
    toHex, fromHex, buildFrame, FrameParser, validateName, parseDid, withModel,
    parseDevInfo, validateMsg, buildMsgPayload, parseMsg, isReadAllowed,
    textWidthPx, validateBootMessage, wrapBootMessage, bootLayout, charWidthPx, BOOT_TEMPLATES, TEMPLATE_MAX_LINES, applyBootTemplate, createTemplateSession,
    makeRestoreJson, makeBackupJson, parseBackupFile,
    Radio, createSimulator, defaultBlob, CONNECT_TIMEOUT_MS, explainPortError, openPort, closeSerial,
    SPP_UUID, PROBE_MS, AUTO_OPEN_MS, describePort, requestSerialPort, openSerialLink, probeRadio, findRadioPort, explainAutoFind, releaseOpenPorts, createTabCoordinator,
    BLE_SERVICE_GAIA, BLE_CHAR_WRITE, BLE_CHAR_WRITE_ALT, BLE_CHAR_NOTIFY, BLE_SERVICE_BENSHI, BLE_CHAR_BENSHI_WRITE, BLE_CHAR_BENSHI_NOTIFY,
    BLE_CHUNK, bleRequestOptions, explainBleError, openBleLink,
  };
});
