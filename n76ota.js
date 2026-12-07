/*
 * VGC VR-N76 firmware güncelleme (OTA) kütüphanesi — Türkçe menü imajı
 * Telif (c) 2026 TA2BI ve TA4OHN — MIT lisansı (kod). Bağlı imaj üreticinin yazılımının türevidir, bkz. README.
 *
 * Telsizin kendi GAIA "VM güncelleme" yolu (resmî uygulamanın btsnoop kaydıyla aynı mesaj sırası):
 *   1. aşama: VM_CONNECT, REGISTER_BT_NOTIFICATION(0x12), UPDATE_SYNC_REQ(md5 son 4 bayt), UPDATE_START_REQ, UPDATE_START_DATA_REQ,
 *             [telsiz çeker: UPDATE_DATA_BYTES_REQ → UPDATE_DATA]*, UPDATE_IS_VALIDATION_DONE_REQ,
 *             UPDATE_TRANSFER_COMPLETE_RES(0x00 = onayla) → telsiz deneme imajıyla yeniden başlar.
 *   2. aşama: yeniden bağlan, VM_CONNECT, REGISTER, SYNC (update_state=3 beklenir), START, UPDATE_IN_PROGRESS_RES, UPDATE_COMPLETE_IND.
 * Üreticinin yükleyicisi imzayı kendisi doğrular; bu kütüphane imzayı taklit etmez ve atlamaz.
 *
 * Güvenlik: yalnız bu dosyadaki SABİTLENMİŞ imaj (boyut + SHA-256 + md5) yazılabilir (IMAGES, verifyImage); gönderilebilen komutlar
 * yalnız aşağıdaki güncelleme komutları ve salt okunur GET_DEV_INFO'dur (send içindeki izin listesi). Yazma yalnız VR-N76 ürününe
 * (0x0103) ve incelenen donanım sürümüne (1) yapılır. Aktarım sırasında bir hata olursa UPDATE_ABORT gönderilir ve telsiz önceki
 * imajda kalır; onay (UPDATE_TRANSFER_COMPLETE_RES 0x00) ancak imajın tamamı aktarılıp telsiz doğruladıktan sonra gider.
 *
 * Hem tarayıcıda (window.N76OTA) hem Node'da çalışır. Taşıyıcıdan bağımsızdır: connect() bir OtaSession döndürür.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.N76OTA = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const G_BASIC = 2, G_EXT = 10;
  const VM_CONNECT = 1600, VM_DISCONNECT = 1601, VM_CONTROL = 1602, REG_BT = 0x4001, CANCEL_BT = 0x4002, BT_EVENT = 0x4003;
  const REPLY = 0x8000, VMU_BT_EVENT = 0x12;
  const CMD_GET_DEV_INFO = 4;
  // VM_CONTROL türleri (uygulama → telsiz)
  const C_START = 1, C_DATA = 4, C_ABORT = 7, C_COMPLETE_RES = 12, C_INPROG_RES = 14, C_SYNC = 19, C_START_DATA = 21, C_VALIDATION = 22, C_WARN_RES = 31;
  // VMU paket türleri (telsiz → uygulama)
  const V_START_CFM = 2, V_BYTES_REQ = 3, V_TRANSFER_COMPLETE = 11, V_ERROR = 17, V_COMPLETE = 18, V_SYNC_CFM = 20, V_VALIDATION_CFM = 23;
  const PRODUCT_VR_N76 = 0x0103, HW_VR_N76 = 1;
  const FW_BASE = 150;      // imajlar 0.9.6-2 (150) tabanlıdır; yalnız bu sürümde çalışan telsize yazılır
  const UPDATE_STATE_IN_PROGRESS = 3;
  const ERRORS = { 33: 'BATTERY_LOW (pil zayıf)', 128: 'APP_CONFIG_VERSION_INCOMPATIBLE', 129: 'SYNC_IS_DIFFERENT', 130: 'SYNC_ID_IS_ZERO', 35: 'IN_ERROR_STATE', 30: 'LOADER_ERROR' };
  const WARN_CODES = [0x80, 0x81, 0x82];
  const ALLOWED_CONTROL = [C_START, C_DATA, C_ABORT, C_COMPLETE_RES, C_INPROG_RES, C_SYNC, C_START_DATA, C_VALIDATION, C_WARN_RES];

  /**
   * Yazılabilecek tek imaj(lar). Dosya değişirse (boyut/SHA-256 tutmazsa) yazma reddedilir; sabitleri değiştirmek kod değişikliği ister.
   * md5Tail: md5'in son 4 baytı (telsizin "SYNC" kimliği); md5 sabiti birim testinde dosyayla çapraz doğrulanır.
   */
  const IMAGES = {
    asama13: {
      id: 'asama13',
      title: 'Türkçe menü, aşama 13 (0.9.6-2 tabanlı)',
      file: 'data/vr_n76_tr_asama13.bin',
      size: 1030152,
      sha256: 'ec63e8532d5acc7d82a6f23f4fbbfdd9213ad4b3fb8eb3ff9a195985b51e405c',
      md5: '63501e3ac1aabdf8a0a71f139ff558f6',
    },
  };

  class OtaError extends Error { constructor(msg) { super(msg); this.name = 'OtaError'; } }
  /** Devam edilebilir UPDATE_ERROR (0x80-0x82): uygulama ERROR_WARN_RES(kod) ile yanıtlamalıdır. */
  class OtaWarning extends OtaError { constructor(code, msg) { super(msg); this.name = 'OtaWarning'; this.code = code; } }

  const DEFAULT_TIMEOUTS = Object.freeze({
    reply: 15000, vmu: 30000, chunk: 60000, validation: 300000, complete: 120000,
    rebootGone: 40000,        // kesintiden sonra bağlantının kopmasını bekleme
    reconnect: 180000,        // yeniden başladıktan sonra yeniden bağlanmayı deneme süresi
    reconnectStep: 5000,
    settle: 15000,            // kopmadan sonra ilk yeniden bağlanma denemesinden önceki bekleme
  });

  const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
  const fromHex = s => Uint8Array.from(s.match(/../g) || [], h => parseInt(h, 16));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const be16 = n => [(n >> 8) & 255, n & 255];

  /* ---- çerçeveleme ---- */

  function frame(group, cmd, body) {
    body = body || new Uint8Array(0);
    if (body.length > 255) throw new OtaError('çerçeve gövdesi çok büyük: ' + body.length);
    const f = new Uint8Array(8 + body.length);
    f.set([0xFF, 0x01, 0x00, body.length, ...be16(group), ...be16(cmd)]);
    f.set(body, 8);
    return f;
  }

  /** VM_CONTROL iç paketi: tür(1) + uzunluk(2 BE) + veri. */
  function vm(ctype, inner) {
    inner = inner || new Uint8Array(0);
    const o = new Uint8Array(3 + inner.length);
    o.set([ctype, ...be16(inner.length)]); o.set(inner, 3);
    return o;
  }

  /** Akıştan GAIA çerçevelerini ayıklar (yeniden eşitlenir; bayrak 1 ise sonda sağlama baytı vardır). */
  class Deframer {
    constructor() { this.buf = new Uint8Array(0); }
    feed(data) {
      const m = new Uint8Array(this.buf.length + data.length);
      m.set(this.buf); m.set(data, this.buf.length);
      this.buf = m;
      const out = [];
      for (;;) {
        let i = -1;
        for (let k = 0; k + 1 < this.buf.length; k++) if (this.buf[k] === 0xFF && this.buf[k + 1] === 0x01) { i = k; break; }
        if (i < 0) {
          const keep = this.buf.length && this.buf[this.buf.length - 1] === 0xFF ? 1 : 0;
          this.buf = this.buf.slice(this.buf.length - keep);
          return out;
        }
        this.buf = this.buf.slice(i);
        if (this.buf.length < 8) return out;
        const flags = this.buf[2], n = this.buf[3];
        if (flags !== 0 && flags !== 1) { this.buf = this.buf.slice(1); continue; }
        const total = 8 + n + (flags & 1);
        if (this.buf.length < total) return out;
        out.push({ group: ((this.buf[4] << 8) | this.buf[5]) & 0x7FFF, cmd: (this.buf[6] << 8) | this.buf[7], body: this.buf.slice(8, 8 + n) });
        this.buf = this.buf.slice(total);
      }
    }
  }

  /* ---- oturum ---- */

  /**
   * Tek canlı bağlantı. link: { write(u8) → Promise, close() }. Gelen baytlar feed(u8) ile verilir; bağlantı kopunca markDead(neden) çağrılır.
   * Aynı anda tek bekleyen okuma vardır (protokol sıralıdır).
   */
  class OtaSession {
    constructor(link, log, to) {
      this.link = link; this.log = log || (() => {}); this.to = Object.assign({}, DEFAULT_TIMEOUTS, to || {});
      this.q = []; this.waiter = null; this.deadWaiters = []; this.dead = false; this.deadWhy = ''; this.cancelled = false;
      this.deframer = new Deframer();
      this.committed = false;   // onay gönderildikten sonra iptal edilemez
    }
    feed(data) {
      for (const m of this.deframer.feed(data)) {
        const w = this.waiter;
        if (w) { this.waiter = null; clearTimeout(w.timer); w.resolve(m); } else this.q.push(m);
      }
    }
    markDead(why) {
      if (this.dead) return;
      this.dead = true; this.deadWhy = why || '';
      const w = this.waiter;
      if (w && !this.q.length) { this.waiter = null; clearTimeout(w.timer); w.reject(new OtaError('bağlantı koptu: ' + w.what)); }
      for (const r of this.deadWaiters.splice(0)) r(true);
    }
    /** İptal (yalnız onaydan önce): bekleyen okumayı reddeder, sonraki okumalar da reddedilir. */
    cancel() {
      if (this.committed) return false;
      this.cancelled = true;
      const w = this.waiter;
      if (w) { this.waiter = null; clearTimeout(w.timer); w.reject(new OtaError('iptal edildi')); }
      return true;
    }
    /** Bağlantı kopana kadar (en çok ms) bekler. → true: koptu, false: süre doldu. */
    whenDead(ms) {
      if (this.dead) return Promise.resolve(true);
      return new Promise(resolve => {
        const t = setTimeout(() => { const i = this.deadWaiters.indexOf(done); if (i >= 0) this.deadWaiters.splice(i, 1); resolve(false); }, ms);
        const done = v => { clearTimeout(t); resolve(v); };
        this.deadWaiters.push(done);
      });
    }
    get(timeoutMs, what) {
      if (this.cancelled) return Promise.reject(new OtaError('iptal edildi'));
      if (this.q.length) return Promise.resolve(this.q.shift());
      if (this.dead) return Promise.reject(new OtaError('bağlantı koptu: ' + what));
      if (this.waiter) return Promise.reject(new OtaError('iç hata: birden fazla bekleyen okuma'));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.waiter = null; reject(new OtaError('zaman aşımı (' + (timeoutMs / 1000) + ' sn): ' + what)); }, Math.max(10, timeoutMs));
        this.waiter = { resolve, reject, timer, what };
      });
    }
    /** İzin listesi: yalnız güncelleme komutları ve salt okunur GET_DEV_INFO gönderilebilir. */
    _guard(group, cmd, body) {
      if (group === G_BASIC) { if (cmd === CMD_GET_DEV_INFO && body.length === 1 && body[0] === 3) return; throw new OtaError('komut izin listesinde değil: grup ' + group + ' komut ' + cmd); }
      if (group !== G_EXT) throw new OtaError('komut izin listesinde değil: grup ' + group);
      if (cmd === VM_CONNECT || cmd === VM_DISCONNECT) { if (body.length === 0) return; }
      else if (cmd === REG_BT || cmd === CANCEL_BT) { if (body.length === 1 && body[0] === VMU_BT_EVENT) return; }
      else if (cmd === VM_CONTROL) {
        if (body.length >= 3 && ALLOWED_CONTROL.includes(body[0]) && ((body[1] << 8) | body[2]) === body.length - 3) {
          if (body[0] === C_COMPLETE_RES && !(body.length === 4 && (body[3] === 0 || body[3] === 1))) throw new OtaError('UPDATE_TRANSFER_COMPLETE_RES yükü geçersiz');
          return;
        }
      }
      throw new OtaError('komut izin listesinde değil: grup ' + group + ' komut ' + cmd);
    }
    async send(cmd, body, opts) {
      const o = opts || {}, group = o.group === undefined ? G_EXT : o.group;
      body = body || new Uint8Array(0);
      this._guard(group, cmd, body);
      if (!o.quiet) this.log('-> cmd=0x' + cmd.toString(16).padStart(4, '0') + ' ' + hex(body.slice(0, 24)));
      await this.link.write(frame(group, cmd, body));
    }
    async reply(cmd, what) {
      const end = Date.now() + this.to.reply;
      for (;;) {
        const m = await this.get(Math.max(10, end - Date.now()), what);
        if (m.group === G_EXT && m.cmd === (cmd | REPLY)) {
          if (m.body[0] !== 0) throw new OtaError(what + ': telsiz reddetti (durum ' + (m.body.length ? hex(m.body.slice(0, 1)) : '?') + ')');
          return m;
        }
      }
    }
    /** İstenen VMU paketini bekler; UPDATE_ERROR gelirse OtaWarning/OtaError fırlatır. */
    async vmu(vtype, timeoutMs, what, also) {
      also = also || [];
      const end = Date.now() + timeoutMs;
      for (;;) {
        const m = await this.get(Math.max(10, end - Date.now()), what);
        if (m.group !== G_EXT) { this.log('<- (atlandı) grup=' + m.group + ' cmd=0x' + m.cmd.toString(16) + ' ' + hex(m.body.slice(0, 24))); continue; }
        if (m.cmd === (VM_CONTROL | REPLY)) {
          if (m.body[0] !== 0) throw new OtaError(what + ': VM_CONTROL cevabı hata (durum ' + hex(m.body.slice(0, 1)) + ')');
          continue;
        }
        if (m.cmd === BT_EVENT && m.body.length >= 4 && m.body[0] === VMU_BT_EVENT) {
          const n = (m.body[2] << 8) | m.body[3];
          const v = { type: m.body[1], body: m.body.slice(4, 4 + n) };
          if (v.type === V_ERROR) {
            const code = v.body.length >= 2 ? (v.body[0] << 8) | v.body[1] : -1;
            if (WARN_CODES.includes(code)) throw new OtaWarning(code, 'telsiz UPDATE_ERROR uyarısı: ' + (ERRORS[code] || code));
            throw new OtaError('telsiz UPDATE_ERROR bildirdi: ' + (ERRORS[code] || code));
          }
          if (v.type === vtype || also.includes(v.type)) return v;
          this.log('<- (atlandı) VMU tip=' + v.type + ' gövde=' + hex(v.body.slice(0, 24)));
        } else this.log('<- (atlandı) cmd=0x' + m.cmd.toString(16) + ' ' + hex(m.body.slice(0, 24)));
      }
    }

    async openVm() {
      await this.send(VM_CONNECT);
      await this.reply(VM_CONNECT, 'VM_CONNECT');
      await this.send(REG_BT, Uint8Array.of(VMU_BT_EVENT));
      await this.reply(REG_BT, 'REGISTER_BT_NOTIFICATION');
    }
    /**
     * Telsiz son (bitmemiş) imajın kimliğini hatırlar. Farklı kimlik UPDATE_ERROR 0x81 verir (devam edilebilir):
     * 1) ERROR_WARN_RES ile onayla ve SYNC'i yinele, 2) uyarı sürerse eski oturumu UPDATE_ABORT ile kapat ve bir kez daha dene.
     */
    async sync(tail) {
      let v = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.send(VM_CONTROL, vm(C_SYNC, tail));
        try { v = await this.vmu(V_SYNC_CFM, attempt === 0 ? this.to.vmu : Math.min(this.to.vmu, 8000), 'UPDATE_SYNC_CFM'); break; }
        catch (w) {
          if (!(w instanceof OtaWarning)) throw w;
          if (attempt === 0) { this.log('telsiz uyarı verdi (' + w.message + '); ERROR_WARN_RES ile onaylanıyor'); await this.send(VM_CONTROL, vm(C_WARN_RES, Uint8Array.from(be16(w.code)))); }
          else if (attempt === 1) { this.log('uyarı sürüyor; eski oturum UPDATE_ABORT ile kapatılıyor'); await this.send(VM_CONTROL, vm(C_ABORT)); await sleep(Math.min(1000, this.to.reply)); }
          else throw w;
        }
      }
      if (!v) throw new OtaError('UPDATE_SYNC_CFM alınamadı');
      if (v.body.length < 5 || hex(v.body.slice(1, 5)) !== hex(tail)) throw new OtaError('UPDATE_SYNC_CFM kimliği uyuşmuyor: ' + hex(v.body));
      return v;
    }
    async start() {
      await this.send(VM_CONTROL, vm(C_START));
      const v = await this.vmu(V_START_CFM, this.to.vmu, 'UPDATE_START_CFM');
      return v.body.length ? v.body[0] : -1;
    }
    async closeVm() {
      for (const [cmd, body] of [[CANCEL_BT, Uint8Array.of(VMU_BT_EVENT)], [VM_DISCONNECT, new Uint8Array(0)]]) {
        try { await this.send(cmd, body, { quiet: true }); } catch (_) { return; }
      }
      await sleep(Math.min(500, this.to.reply));
    }
    async close() { this.markDead('kapatıldı'); try { await this.link.close(); } catch (_) {} }
  }

  /* ---- imaj doğrulama ---- */

  async function sha256Hex(u8) {
    const c = (typeof globalThis !== 'undefined' && globalThis.crypto) || null;
    if (!c || !c.subtle) throw new OtaError('Bu tarayıcıda SubtleCrypto yok (HTTPS/localhost gerekir); imaj doğrulanamadı, yazma reddedildi.');
    return hex(new Uint8Array(await c.subtle.digest('SHA-256', u8)));
  }

  /** İmaj, sabitlenmiş IMAGES girdisiyle birebir aynı olmalı. → girdi. Aksi halde OtaError. */
  async function verifyImage(image, id) {
    const spec = IMAGES[id];
    if (!spec) throw new OtaError('bilinmeyen imaj: ' + id);
    if (!(image instanceof Uint8Array) || image.length !== spec.size) throw new OtaError('imaj boyutu beklenenden farklı (' + (image && image.length) + ' ≠ ' + spec.size + '); yazma reddedildi');
    if ((await sha256Hex(image)) !== spec.sha256) throw new OtaError('imaj SHA-256 değeri beklenenden farklı; dosya bozulmuş veya değiştirilmiş; yazma reddedildi');
    return spec;
  }
  const tailOf = spec => fromHex(spec.md5.slice(-8));

  /* ---- adımlar ---- */

  async function deviceInfo(s) {
    await s.send(CMD_GET_DEV_INFO, Uint8Array.of(3), { group: G_BASIC, quiet: true });
    const end = Date.now() + s.to.reply;
    for (;;) {
      const m = await s.get(Math.max(10, end - Date.now()), 'GET_DEV_INFO');
      if (m.group === G_BASIC && m.cmd === (CMD_GET_DEV_INFO | REPLY) && m.body.length >= 7 && m.body[0] === 0) {
        return { product: (m.body[2] << 8) | m.body[3], hw: m.body[4], fw: (m.body[5] << 8) | m.body[6], raw: hex(m.body.slice(1)) };
      }
    }
  }

  async function preflight(s) {
    const info = await deviceInfo(s);
    s.log('telsiz: ürün=0x' + info.product.toString(16).padStart(4, '0') + ' donanım=' + info.hw + ' firmware=' + info.fw);
    if (info.product !== PRODUCT_VR_N76) throw new OtaError('bu telsiz VR-N76 değil (ürün 0x' + info.product.toString(16).padStart(4, '0') + '); yazma reddedildi');
    if (info.hw !== HW_VR_N76) throw new OtaError('bu telsizin donanım sürümü ' + info.hw + '; imaj yalnız donanım ' + HW_VR_N76 + ' üzerinde denendi; yazma reddedildi');
    if (info.fw !== FW_BASE) throw new OtaError('telsizin yazılım sürümü ' + info.fw + '; imaj yalnız ' + FW_BASE + ' (resmî 0.9.6-2) üzerinde denendi. Önce resmî uygulamayla 0.9.6-2\'ye güncelleyin; yazma reddedildi');
    return info;
  }

  async function phase1(s, image, tail, progress) {
    const total = image.length;
    try {
      await s.openVm();
      await s.sync(tail);
      const code = await s.start();
      if (code !== 0) throw new OtaError('UPDATE_START_CFM beklenmeyen kod ' + code + ' (0 bekleniyordu); telsizi kapatıp açıp yeniden deneyin');
      await s.send(VM_CONTROL, vm(C_START_DATA));
      let offset = 0;
      while (offset < total) {
        const v = await s.vmu(V_BYTES_REQ, s.to.chunk, 'UPDATE_DATA_BYTES_REQ');
        if (v.body.length < 8) throw new OtaError('BYTES_REQ kısa: ' + hex(v.body));
        const n = ((v.body[0] << 24) | (v.body[1] << 16) | (v.body[2] << 8) | v.body[3]) >>> 0;
        const skip = ((v.body[4] << 24) | (v.body[5] << 16) | (v.body[6] << 8) | v.body[7]) >>> 0;
        offset += skip;
        const end = Math.min(offset + n, total);
        if (n <= 0 || offset >= total || end <= offset || end - offset + 8 > 255) throw new OtaError('telsizin istediği parça geçersiz: n=' + n + ' skip=' + skip + ' offset=' + offset + ' toplam=' + total);
        const inner = new Uint8Array(1 + end - offset);
        inner[0] = end >= total ? 1 : 0; inner.set(image.subarray(offset, end), 1);
        await s.send(VM_CONTROL, vm(C_DATA, inner), { quiet: true });
        offset = end;
        if (progress) progress(offset, total);
      }
      await s.send(VM_CONTROL, vm(C_VALIDATION));
      const end = Date.now() + s.to.validation;
      for (;;) {
        const v = await s.vmu(V_TRANSFER_COMPLETE, Math.max(100, end - Date.now()), 'UPDATE_TRANSFER_COMPLETE_IND', [V_VALIDATION_CFM]);
        if (v.type === V_TRANSFER_COMPLETE) break;
        // IS_VALIDATION_DONE_CFM: telsiz hâlâ doğruluyor; gövde = yeniden sormadan önceki bekleme (ms)
        const delay = v.body.length >= 2 ? (v.body[0] << 8) | v.body[1] : 1000;
        s.log('doğrulama sürüyor, ' + delay + ' ms sonra yeniden sorulacak');
        await sleep(Math.min(Math.max(delay, 100), 10000));
        await s.send(VM_CONTROL, vm(C_VALIDATION));
      }
      if (s.cancelled) throw new OtaError('iptal edildi');
      s.committed = true;                                              // bundan sonra iptal edilemez
      await s.send(VM_CONTROL, vm(C_COMPLETE_RES, Uint8Array.of(0)));  // 0x00 = onayla (0x01 = iptal)
    } catch (e) {
      try { if (!s.committed) { await s.send(VM_CONTROL, vm(C_ABORT), { quiet: true }); await sleep(Math.min(300, s.to.reply)); } } catch (_) {}
      throw e;
    }
  }

  async function phase2(s, tail) {
    await s.openVm();
    const v = await s.sync(tail);
    if (v.body[0] !== UPDATE_STATE_IN_PROGRESS) throw new OtaError('yeniden başlatma sonrası update_state=' + v.body[0] + ', ' + UPDATE_STATE_IN_PROGRESS + ' (IN_PROGRESS) bekleniyordu');
    const code = await s.start();
    if (code !== 0 && code !== 9) throw new OtaError('ikinci aşama START_CFM kodu ' + code + '; 0 veya 9 bekleniyordu');
    await s.send(VM_CONTROL, vm(C_INPROG_RES, Uint8Array.of(0)));
    await s.vmu(V_COMPLETE, s.to.complete, 'UPDATE_COMPLETE_IND');
    await s.closeVm();
  }

  /**
   * Yalnız el sıkışma: telsizi ve imajı sınar, hiçbir şey yazmaz (UPDATE_SYNC + kapatma).
   * connect: async () → OtaSession (bağlı). → { info, updateState }.
   */
  async function check(opts) {
    const spec = await verifyImage(opts.image, opts.imageId);
    const tail = tailOf(spec);
    const s = await opts.connect();
    try {
      const info = await preflight(s);
      await s.openVm();
      const v = await s.sync(tail);
      s.log('UPDATE_SYNC_CFM: update_state=' + v.body[0] + ' (hiçbir şey yazılmadı)');
      return { info, updateState: v.body[0] };
    } finally {
      try { await s.closeVm(); } catch (_) {}
      await s.close();
    }
  }

  /**
   * Tam güncelleme: 1. aşama, telsizin yeniden başlamasını bekle, yeniden bağlan, 2. aşama (onay).
   * opts: { image, imageId, connect: async () → OtaSession, log, progress(done,total), onPhase(ad), timeouts, ctl }
   * ctl: { session, cancel() } — arayüz "iptal" için kullanır (yalnız onaydan önce).
   */
  async function flash(opts) {
    const log = opts.log || (() => {}), onPhase = opts.onPhase || (() => {});
    const spec = await verifyImage(opts.image, opts.imageId);
    const tail = tailOf(spec), to = Object.assign({}, DEFAULT_TIMEOUTS, opts.timeouts || {});
    const ctl = opts.ctl || {};
    ctl.cancel = () => !!(ctl.session && ctl.session.cancel());
    onPhase('connect');
    let s = await opts.connect(); ctl.session = s;
    let info;
    try { onPhase('preflight'); info = await preflight(s); }
    catch (e) { await s.close(); throw e; }
    try { onPhase('transfer'); await phase1(s, opts.image, tail, opts.progress); }
    catch (e) { try { await s.closeVm(); } catch (_) {} await s.close(); throw e; }
    onPhase('reboot'); log('aktarım tamam, telsiz yeniden başlıyor…');
    if (!(await s.whenDead(to.rebootGone))) log('telsiz bağlantıyı kendisi kesmedi; kapatıyorum');
    await s.close();
    await sleep(to.settle);
    onPhase('reconnect');
    const deadline = Date.now() + to.reconnect;
    let s2 = null, last = null;
    while (Date.now() < deadline) {
      try { s2 = await opts.connect(); break; }
      catch (e) { last = e; log('yeniden bağlanılıyor… (' + (e && e.name ? e.name : 'hata') + ')'); await sleep(to.reconnectStep); }
    }
    if (!s2) throw new OtaError('telsiz yeniden başlayıp bağlanmadı (' + (last && last.message) + '); aktarım tamamlanmıştı ama ONAYLANMADI. Telsizi kapatıp açın, sayfada yeniden bağlanın ve "Yarım kalan güncellemeyi onayla"yı çalıştırın');
    s2.committed = true;      // onay (1. aşama) gitmiş: bundan sonra iptal edilemez
    ctl.session = s2;
    try { onPhase('confirm'); await phase2(s2, tail); }
    finally { await s2.close(); }
    onPhase('done'); log('güncelleme tamamlandı ve onaylandı');
    return { info };
  }

  /**
   * Yarım kalan güncellemeyi onaylar: aktarım tamamlanmış ama yeniden başlama sonrası onay gitmemişse. Yalnız flash() içindeki
   * 2. aşama çalışır (veri gönderilmez); telsiz IN_PROGRESS (update_state=3) değilse hiçbir şey yazılmadan hata verir.
   * opts: { image, imageId, connect, log, onPhase }
   */
  async function resume(opts) {
    const spec = await verifyImage(opts.image, opts.imageId);
    const tail = tailOf(spec), onPhase = opts.onPhase || (() => {});
    onPhase('connect');
    const s = await opts.connect();
    try {
      onPhase('confirm'); s.committed = true;
      await phase2(s, tail);
      onPhase('done'); (opts.log || (() => {}))('güncelleme tamamlandı ve onaylandı');
    } finally { await s.close(); }
  }

  /* ---- sahte telsiz (OTA): arayüz denemesi ve birim testleri ---- */

  const DEV_INFO_REAL = fromHex('010103010096d06020540000');   // gerçek VR-N76 yanıt verisi (durum baytı atılmış)

  /**
   * OTA'yı uygulayan sahte telsiz. connect(log, to) → OtaSession. Hiçbir gerçek aygıta dokunmaz.
   * opts: { image (beklenen imaj), chunk (telsizin istediği parça), chunkDelayMs, warnFirstSync (0x81 uyarısı), failOn (aşama adı: telsiz UPDATE_ERROR verir),
   *         rebootConnectFailures (yeniden başlama sırasında kaç bağlanma denemesi başarısız olsun), product, hw, fw, dropsOnCommit }
   */
  function createOtaSimulator(opts) {
    const o = Object.assign({ chunk: 240, chunkDelayMs: 0, warnFirstSync: false, rebootConnectFailures: 1, product: PRODUCT_VR_N76, hw: HW_VR_N76, fw: FW_BASE, dropsOnCommit: true }, opts || {});
    const sim = { state: 0, rememberedTail: null, received: [], receivedBytes: 0, committed: false, completed: false, aborted: 0, connects: 0, log: [], requests: [], warned: false, validations: 0, session: null };
    let down = 0;
    const vmuEvent = (type, data) => frame(G_EXT, BT_EVENT, Uint8Array.from([VMU_BT_EVENT, type, ...be16(data.length), ...data]));
    const push = (s, bytes, delay) => setTimeout(() => { if (sim.session === s && !s.dead) { s.feed(bytes.slice(0, 5)); s.feed(bytes.slice(5)); } }, delay || 0);
    function bytesReq(s) {
      const left = (o.image ? o.image.length : 0) - sim.receivedBytes;
      const n = Math.min(o.chunk, left);
      const b = Uint8Array.of((n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255, 0, 0, 0, 0);
      push(s, vmuEvent(V_BYTES_REQ, b), o.chunkDelayMs);
    }
    function onFrame(s, f) {
      sim.requests.push({ group: f.group, cmd: f.cmd, body: hex(f.body) });
      if (f.group === G_BASIC && f.cmd === CMD_GET_DEV_INFO) {
        const di = Uint8Array.from(DEV_INFO_REAL); di[1] = o.product >> 8; di[2] = o.product & 255; di[3] = o.hw; di[4] = o.fw >> 8; di[5] = o.fw & 255;
        return push(s, frame(G_BASIC, f.cmd | REPLY, Uint8Array.of(0, ...di)));
      }
      if (f.group !== G_EXT) return;
      if (f.cmd === VM_CONNECT || f.cmd === REG_BT || f.cmd === CANCEL_BT || f.cmd === VM_DISCONNECT) return push(s, frame(G_EXT, f.cmd | REPLY, Uint8Array.of(0)));
      if (f.cmd !== VM_CONTROL) return;
      push(s, frame(G_EXT, VM_CONTROL | REPLY, Uint8Array.of(0)));
      const t = f.body[0], inner = f.body.slice(3);
      const err = code => push(s, vmuEvent(V_ERROR, Uint8Array.from(be16(code))));
      if (t === C_SYNC) {
        const tailHex = hex(inner);
        if (o.warnFirstSync && !sim.warned) { sim.warned = true; return err(0x81); }
        if (sim.state === 0 && sim.rememberedTail && sim.rememberedTail !== tailHex && !sim.acked) { sim.acked = true; return err(0x81); }
        sim.rememberedTail = tailHex;
        sim.syncTail = tailHex;
        push(s, vmuEvent(V_SYNC_CFM, Uint8Array.of(sim.state, ...inner, 0, 0, 0, 0)));
      } else if (t === C_WARN_RES) { /* onay: telsiz SYNC'in yinelenmesini bekler */ }
      else if (t === C_ABORT) { sim.aborted++; sim.received = []; sim.receivedBytes = 0; if (sim.state !== UPDATE_STATE_IN_PROGRESS) sim.rememberedTail = null; sim.acked = false; }
      else if (t === C_START) { if (o.failOn === 'start') return err(33); push(s, vmuEvent(V_START_CFM, Uint8Array.of(sim.state === UPDATE_STATE_IN_PROGRESS ? 9 : 0, 0, 0))); }
      else if (t === C_START_DATA) { sim.received = []; sim.receivedBytes = 0; bytesReq(s); }
      else if (t === C_DATA) {
        const chunk = inner.slice(1); sim.received.push(chunk); sim.receivedBytes += chunk.length;
        if (o.failOn === 'data' && sim.receivedBytes > 5000) return err(35);
        if (sim.receivedBytes < (o.image ? o.image.length : 0)) bytesReq(s);
      } else if (t === C_VALIDATION) {
        if (sim.validations++ % 2 === 0) push(s, vmuEvent(V_VALIDATION_CFM, Uint8Array.of(0, 120)));
        else push(s, vmuEvent(V_TRANSFER_COMPLETE, new Uint8Array(0)));
      } else if (t === C_COMPLETE_RES) {
        if (inner[0] !== 0) return;
        sim.committed = true; sim.state = UPDATE_STATE_IN_PROGRESS; down = o.rebootConnectFailures;
        if (o.dropsOnCommit) setTimeout(() => s.markDead('telsiz yeniden başlıyor'), 5);
      } else if (t === C_INPROG_RES) { push(s, vmuEvent(V_COMPLETE, new Uint8Array(0))); sim.completed = true; sim.state = 0; }
    }
    sim.image = () => { const out = new Uint8Array(sim.receivedBytes); let p = 0; for (const c of sim.received) { out.set(c, p); p += c.length; } return out; };
    sim.connect = async (log, to) => {
      sim.connects++;
      if (down > 0) { down--; throw Object.assign(new Error('SPP servisi yok (telsiz yeniden başlıyor olabilir)'), { name: 'ConnectionError' }); }
      const link = { write: async bytes => { for (const f of dec.feed(bytes)) onFrame(s, f); }, close: async () => {} };
      const dec = new Deframer();
      const s = new OtaSession(link, log, to);
      sim.session = s;
      return s;
    };
    return sim;
  }

  return {
    G_BASIC, G_EXT, VM_CONNECT, VM_DISCONNECT, VM_CONTROL, REG_BT, CANCEL_BT, BT_EVENT, PRODUCT_VR_N76, HW_VR_N76,
    IMAGES, DEFAULT_TIMEOUTS, OtaError, OtaWarning, OtaSession, Deframer, frame, vm, hex, fromHex,
    verifyImage, sha256Hex, tailOf, deviceInfo, preflight, phase1, phase2, check, flash, resume, createOtaSimulator, FW_BASE,
  };
});
