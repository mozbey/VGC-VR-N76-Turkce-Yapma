import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const O = createRequire(import.meta.url)('../n76ota.js');

const IMAGE = new Uint8Array(readFileSync(new URL('../data/vr_n76_tr_asama13.bin', import.meta.url)));
const SPEC = O.IMAGES.asama13;
const FAST = { settle: 20, reconnectStep: 20, reconnect: 3000, rebootGone: 2000, reply: 2000, vmu: 4000, chunk: 4000, validation: 6000, complete: 4000 };
const noop = () => {};
const hx = O.hex;

/** Python ota_flash.py (gerçek telsizde 6 yüklemede kullanılan) çerçeveleme işlevlerinin çıktıları. */
const GOLDEN = {
  tail: '9ff558f6',
  connect: 'ff010000000a0640',
  reg: 'ff010001000a400112',
  sync: 'ff010007000a06421300049ff558f6',
  start: 'ff010003000a0642010000',
  startdata: 'ff010003000a0642150000',
  data: 'ff01000e000a064204000b0000010203040506070809',
  valid: 'ff010003000a0642160000',
  commit: 'ff010004000a06420c000100',
  abort: 'ff010003000a0642070000',
  warn: 'ff010005000a06421f00020081',
  inprog: 'ff010004000a06420e000100',
  cancel: 'ff010001000a400212',
  disc: 'ff010000000a0641',
  devinfo: 'ff0100010002000403',
};

test('sabitlenmiş imaj: dosya boyutu, SHA-256 ve md5 sabitleri dosyayla birebir', () => {
  assert.equal(IMAGE.length, SPEC.size);
  assert.equal(createHash('sha256').update(IMAGE).digest('hex'), SPEC.sha256);
  assert.equal(createHash('md5').update(IMAGE).digest('hex'), SPEC.md5);
  assert.equal(hx(O.tailOf(SPEC)), GOLDEN.tail);
});

test('verifyImage: değişmiş bayt veya boyut reddedilir', async () => {
  await O.verifyImage(IMAGE, 'asama13');
  const bad = IMAGE.slice(); bad[123456] ^= 1;
  await assert.rejects(() => O.verifyImage(bad, 'asama13'), /SHA-256/);
  await assert.rejects(() => O.verifyImage(IMAGE.slice(0, IMAGE.length - 1), 'asama13'), /boyut/);
  await assert.rejects(() => O.verifyImage(IMAGE, 'baska'), /bilinmeyen/);
});

test('çerçeveler Python ota_flash.py çıktısıyla bayt bayt aynı', () => {
  const T = O.tailOf(SPEC);
  const F = (g, c, b) => hx(O.frame(g, c, b));
  assert.equal(F(O.G_EXT, O.VM_CONNECT), GOLDEN.connect);
  assert.equal(F(O.G_EXT, O.REG_BT, Uint8Array.of(0x12)), GOLDEN.reg);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(19, T)), GOLDEN.sync);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(1)), GOLDEN.start);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(21)), GOLDEN.startdata);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(4, Uint8Array.of(0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9))), GOLDEN.data);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(22)), GOLDEN.valid);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(12, Uint8Array.of(0))), GOLDEN.commit);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(7)), GOLDEN.abort);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(31, Uint8Array.of(0x00, 0x81))), GOLDEN.warn);
  assert.equal(F(O.G_EXT, O.VM_CONTROL, O.vm(14, Uint8Array.of(0))), GOLDEN.inprog);
  assert.equal(F(O.G_EXT, O.CANCEL_BT, Uint8Array.of(0x12)), GOLDEN.cancel);
  assert.equal(F(O.G_EXT, O.VM_DISCONNECT), GOLDEN.disc);
  assert.equal(F(O.G_BASIC, 4, Uint8Array.of(3)), GOLDEN.devinfo);
});

test('Deframer: bölünmüş, art arda, çöp baytlı ve sağlama baytlı (bayrak 1) çerçeveler', () => {
  const a = O.frame(10, 0x8000 | 1602, Uint8Array.of(0));
  const b = O.frame(10, 0x4003, Uint8Array.of(0x12, 20, 0, 5, 1, 2, 3, 4, 5));
  const withSum = Uint8Array.from([...a]); withSum[2] = 1;
  const d = new O.Deframer();
  const got = [];
  const stream = Uint8Array.from([0x00, 0xFF, 0x12, ...a, ...b, ...withSum]);
  for (let i = 0; i < stream.length; i += 3) got.push(...d.feed(stream.slice(i, i + 3)));
  assert.equal(got.length, 2);                     // sağlama baytlı çerçeve 1 bayt fazla ister: akış sonunda eksik kalır
  assert.deepEqual(got.map(m => m.cmd), [0x8000 | 1602, 0x4003]);
  assert.equal(hx(got[1].body), '12140005' + '0102030405');
  got.push(...d.feed(Uint8Array.of(0x99)));        // sağlama baytı gelince tamamlanır
  assert.equal(got.length, 3);
  assert.equal(got[2].group, 10);
});

test('izin listesi: yalnız güncelleme komutları ve salt okunur GET_DEV_INFO gönderilebilir', async () => {
  const sent = [];
  const s = new O.OtaSession({ write: async b => sent.push(b) }, noop, FAST);
  await assert.rejects(() => s.send(45, new Uint8Array(34), { group: 2 }), /izin listesinde değil/);     // SET_DID
  await assert.rejects(() => s.send(67, Uint8Array.of(0, 0, 0, 0, 65), { group: 2 }), /izin listesinde değil/); // SET_MSG
  await assert.rejects(() => s.send(4, Uint8Array.of(9), { group: 2 }), /izin listesinde değil/);
  await assert.rejects(() => s.send(O.VM_CONTROL, O.vm(99)), /izin listesinde değil/);                    // bilinmeyen VM_CONTROL türü
  await assert.rejects(() => s.send(O.VM_CONTROL, O.vm(12, Uint8Array.of(5))), /geçersiz/);               // COMPLETE_RES yalnız 0/1
  await assert.rejects(() => s.send(O.VM_CONTROL, Uint8Array.of(19, 0, 9, 1)), /izin listesinde değil/);  // uzunluk alanı tutmuyor
  await assert.rejects(() => s.send(1234, new Uint8Array(0)), /izin listesinde değil/);
  await assert.rejects(() => s.send(1, new Uint8Array(0), { group: 7 }), /izin listesinde değil/);
  assert.equal(sent.length, 0);
  await s.send(4, Uint8Array.of(3), { group: 2 });
  await s.send(O.VM_CONNECT);
  assert.equal(sent.length, 2);
});

test('tam güncelleme (sahte telsiz): imaj bayt bayt iletilir, onaylanır, komut sırası doğru', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE, chunk: 247, rebootConnectFailures: 2 });
  const phases = []; let last = 0;
  const r = await O.flash({
    image: IMAGE, imageId: 'asama13', timeouts: FAST, log: noop, onPhase: p => phases.push(p),
    progress: (d, t) => { assert.equal(t, IMAGE.length); assert.ok(d > last); last = d; },
    connect: () => sim.connect(noop, FAST),
  });
  assert.equal(r.info.product, 0x0103);
  assert.equal(last, IMAGE.length);
  assert.deepEqual(phases, ['connect', 'preflight', 'transfer', 'reboot', 'reconnect', 'confirm', 'done']);
  assert.ok(sim.committed && sim.completed);
  assert.equal(sim.aborted, 0);
  assert.equal(createHash('sha256').update(sim.image()).digest('hex'), SPEC.sha256);
  assert.equal(sim.connects, 1 + 3);                       // ilk bağlantı + 2 başarısız + 1 başarılı yeniden bağlanma
  const seq = sim.requests.map(q => q.group + ':' + q.cmd + (q.cmd === 1602 ? '/' + parseInt(q.body.slice(0, 2), 16) : ''));
  const head = seq.slice(0, 8);
  assert.deepEqual(head, ['2:4', '10:1600', '10:16385', '10:1602/19', '10:1602/1', '10:1602/21', '10:1602/4', '10:1602/4']);
  const nData = Math.ceil(IMAGE.length / 247);
  const iVal = seq.indexOf('10:1602/22');
  assert.equal(seq.slice(8, iVal).filter(x => x === '10:1602/4').length + 2, nData);
  const tailSeq = seq.slice(iVal);
  assert.deepEqual(tailSeq.slice(0, 3), ['10:1602/22', '10:1602/22', '10:1602/12']);     // doğrulama iki kez sorulur, sonra onay
  assert.ok(tailSeq.includes('10:1602/14'));
  assert.ok(!seq.includes('2:45') && !seq.includes('2:67'));
});

test('uyarı (UPDATE_ERROR 0x81): ERROR_WARN_RES ile onaylanıp SYNC yinelenir', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE, chunk: 247, warnFirstSync: true });
  await O.flash({ image: IMAGE, imageId: 'asama13', timeouts: FAST, log: noop, connect: () => sim.connect(noop, FAST) });
  const warn = sim.requests.filter(q => q.cmd === 1602 && q.body.startsWith('1f0002'));
  assert.equal(warn.length, 1);
  assert.equal(warn[0].body, '1f00020081');
  assert.ok(sim.completed);
});

test('VR-N76 olmayan ürün veya farklı donanım: telsize hiçbir güncelleme komutu gitmez', async () => {
  for (const o of [{ product: 0x0104 }, { hw: 2 }, { fw: 147 }, { fw: 151 }]) {
    const sim = O.createOtaSimulator(Object.assign({ image: IMAGE }, o));
    await assert.rejects(() => O.flash({ image: IMAGE, imageId: 'asama13', timeouts: FAST, log: noop, connect: () => sim.connect(noop, FAST) }), /yazma reddedildi/);
    assert.deepEqual(sim.requests.map(q => q.cmd), [4]);      // yalnız GET_DEV_INFO
  }
});

test('değiştirilmiş imaj hiç bağlanmadan reddedilir', async () => {
  const bad = IMAGE.slice(); bad[0] ^= 0xFF;
  let connected = 0;
  await assert.rejects(() => O.flash({ image: bad, imageId: 'asama13', timeouts: FAST, connect: async () => { connected++; } }), /SHA-256/);
  assert.equal(connected, 0);
});

test('aktarım sırasında telsiz hata verirse UPDATE_ABORT gider, onay gitmez', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE, chunk: 247, failOn: 'data' });
  await assert.rejects(() => O.flash({ image: IMAGE, imageId: 'asama13', timeouts: FAST, log: noop, connect: () => sim.connect(noop, FAST) }), /UPDATE_ERROR/);
  assert.ok(sim.aborted >= 1);
  assert.equal(sim.committed, false);
  assert.ok(!sim.requests.some(q => q.cmd === 1602 && q.body.startsWith('0c')));
  const kinds = sim.requests.filter(q => q.cmd === 1602).map(q => parseInt(q.body.slice(0, 2), 16));
  assert.ok(kinds.includes(7));
});

test('pil zayıf (START sırasında UPDATE_ERROR 33): hiçbir veri gönderilmez', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE, failOn: 'start' });
  await assert.rejects(() => O.flash({ image: IMAGE, imageId: 'asama13', timeouts: FAST, log: noop, connect: () => sim.connect(noop, FAST) }), /BATTERY_LOW/);
  assert.equal(sim.receivedBytes, 0);
  assert.equal(sim.committed, false);
});

test('iptal: onaydan önce UPDATE_ABORT ile durur; onaydan sonra iptal edilemez', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE, chunk: 100, chunkDelayMs: 1 });
  const ctl = {};
  let cancelled = false;
  const p = O.flash({
    image: IMAGE, imageId: 'asama13', timeouts: FAST, log: noop, ctl, connect: () => sim.connect(noop, FAST),
    progress: d => { if (d > 20000 && !cancelled) { cancelled = true; assert.equal(ctl.cancel(), true); } },
  });
  await assert.rejects(() => p, /iptal edildi/);
  assert.ok(sim.aborted >= 1 && !sim.committed);
  assert.ok(sim.receivedBytes < IMAGE.length);

  const sim2 = O.createOtaSimulator({ image: IMAGE, chunk: 247, rebootConnectFailures: 0 });
  const ctl2 = {};
  await O.flash({ image: IMAGE, imageId: 'asama13', timeouts: FAST, log: noop, ctl: ctl2, connect: () => sim2.connect(noop, FAST) });
  assert.equal(ctl2.cancel(), false);     // onay gitmiş oturumlar iptal edilemez
});

test('yeniden başlayan telsiz zamanında bağlanmazsa hata: aktarım tamam ama ONAYLANMADI', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE, chunk: 247, rebootConnectFailures: 1000 });
  await assert.rejects(() => O.flash({ image: IMAGE, imageId: 'asama13', timeouts: Object.assign({}, FAST, { reconnect: 200 }), log: noop, connect: () => sim.connect(noop, FAST) }), /ONAYLANMADI/);
  assert.ok(sim.committed && !sim.completed);
});

test('check: yalnız el sıkışma; veri, başlatma ve onay komutları gönderilmez', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE });
  const r = await O.check({ image: IMAGE, imageId: 'asama13', connect: () => sim.connect(noop, FAST) });
  assert.equal(r.updateState, 0);
  const kinds = sim.requests.filter(q => q.cmd === 1602).map(q => parseInt(q.body.slice(0, 2), 16));
  assert.deepEqual(kinds, [19]);                            // yalnız SYNC
  assert.equal(sim.receivedBytes, 0);
  assert.ok(!sim.committed);
});

test('zaman aşımı: telsiz yanıt vermezse hata verir ve bekleyen okuma temizlenir', async () => {
  const s = new O.OtaSession({ write: async () => {} }, noop, { reply: 60, vmu: 60 });
  await assert.rejects(() => s.reply(O.VM_CONNECT, 'VM_CONNECT'), /zaman aşımı/);
  s.markDead('x');
  await assert.rejects(() => s.get(100, 'x'), /bağlantı koptu/);
});

test('resume: aktarım tamam ama onaysız kalmış telsiz yalnız 2. aşamayla onaylanır, veri gitmez', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE, chunk: 247, rebootConnectFailures: 1000 });
  await assert.rejects(() => O.flash({ image: IMAGE, imageId: 'asama13', timeouts: Object.assign({}, FAST, { reconnect: 100 }), log: noop, connect: () => sim.connect(noop, FAST) }), /Yarım kalan güncellemeyi onayla/);
  assert.ok(sim.committed && !sim.completed);
  const before = sim.requests.length;
  await O.resume({ image: IMAGE, imageId: 'asama13', log: noop, connect: async () => { for (;;) { try { return await sim.connect(noop, FAST); } catch (_) { /* telsiz henüz açılmadı */ } } } });
  assert.ok(sim.completed);
  const kinds = sim.requests.slice(before).filter(q => q.cmd === 1602).map(q => parseInt(q.body.slice(0, 2), 16));
  assert.ok(!kinds.includes(4) && !kinds.includes(21) && !kinds.includes(22));      // veri/aktarım komutu yok
  assert.ok(kinds.includes(14));
});

test('resume: bekleyen güncelleme yoksa onay/başlatma gitmez', async () => {
  const sim = O.createOtaSimulator({ image: IMAGE });
  await assert.rejects(() => O.resume({ image: IMAGE, imageId: 'asama13', log: noop, connect: () => sim.connect(noop, FAST) }), /update_state/);
  const kinds = sim.requests.filter(q => q.cmd === 1602).map(q => parseInt(q.body.slice(0, 2), 16));
  assert.deepEqual(kinds, [19]);
  assert.ok(!sim.committed);
});
