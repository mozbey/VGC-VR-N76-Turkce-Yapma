import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const N = createRequire(import.meta.url)('../n76bt.js');

// Gerçek VR-N76'dan okunan yanıt (COM üzerinden GET_DID): model "TA2BI_N76"
const REAL_REPLY = 'ff0100230002803600303030312d303030332d31000000000054413242495f4e3736000000000000000001';
const ORIGINAL = N.fromHex('303030312d303030332d31000000000056522d4e3736000000000000000000000001'); // model "VR-N76"

test('GET_DID isteği ve gerçek yanıt çözümleme', () => {
  assert.equal(N.toHex(N.buildFrame(2, 54)), 'ff01000000020036');
  const [f] = new N.FrameParser().push(N.fromHex(REAL_REPLY));
  assert.equal(f.cmd, 0x8036);
  assert.equal(f.payload[0], 0);
  const d = N.parseDid(f.payload.slice(1));
  assert.deepEqual(d, { id: '0001-0003-1', model: 'TA2BI_N76', vendor: 1 });
});

test('SET_DID çerçevesi: yalnız model alanı değişir, orijinal belgelenmiş çerçeveyle aynı', () => {
  const blob = N.withModel(ORIGINAL, 'TA2BI');
  assert.equal(N.toHex(blob), '303030312d303030332d31000000000054413242490000000000000000000000' + '0001');
  assert.equal(N.toHex(N.buildFrame(2, 45, blob)), 'ff0100220002002d' + N.toHex(blob));
  for (let i = 0; i < 34; i++) if (i < 16 || i >= 32) assert.equal(blob[i], ORIGINAL[i]);
});

test('ayrıştırıcı bölünmüş ve art arda gelen çerçeveleri ve çöp baytları işler', () => {
  const p = new N.FrameParser();
  const raw = N.fromHex(REAL_REPLY);
  const stream = Uint8Array.of(0x00, 0xFF, 0x12, ...raw, ...raw);
  const got = [];
  for (let i = 0; i < stream.length; i += 7) got.push(...p.push(stream.subarray(i, i + 7)));
  assert.equal(got.length, 2);
  assert.ok(got.every(f => f.payload.length === 35));
});

test('ad doğrulama', () => {
  for (const ok of ['TA2BI', 'TA2BI_N76', 'A', 'a-b c', 'X'.repeat(16)]) assert.equal(N.validateName(ok), null, ok);
  for (const bad of ['', 'X'.repeat(17), 'Türkçe', 'a.b', 'a/b', 'ş']) assert.notEqual(N.validateName(bad), null, bad);
  assert.throws(() => N.withModel(ORIGINAL, 'ş'));
});

test('oturum: yaz, geri oku, doğrula (sahte telsiz)', async () => {
  const sim = N.createSimulator(ORIGINAL);
  const radio = new N.Radio(sim.io, 500); sim.radio = radio;
  const cur = await radio.getDid();
  assert.equal(N.parseDid(cur).model, 'VR-N76');
  const back = await radio.setDid(N.withModel(cur, 'TA2BI_N76'));
  assert.equal(N.parseDid(back).model, 'TA2BI_N76');
  assert.equal(N.parseDid(sim.blob).model, 'TA2BI_N76');
  // geri alma: yedek değeri aynı yolla
  await radio.setDid(ORIGINAL);
  assert.equal(N.toHex(sim.blob), N.toHex(ORIGINAL));
});

test('koruma: okumadan yazma, kimlik/satıcı değişimi ve yanlış uzunluk reddedilir; telsize hiçbir şey gitmez', async () => {
  const sim = N.createSimulator(ORIGINAL);
  const radio = new N.Radio(sim.io, 500); sim.radio = radio;
  await assert.rejects(radio.setDid(ORIGINAL), /Önce telsizden okuyun/);
  await radio.getDid();
  const writesAfterRead = sim.writes.length;
  const badId = ORIGINAL.slice(); badId[0] ^= 1;
  const badVendor = ORIGINAL.slice(); badVendor[33] = 2;
  await assert.rejects(radio.setDid(badId), /reddedildi/);
  await assert.rejects(radio.setDid(badVendor), /reddedildi/);
  await assert.rejects(radio.setDid(ORIGINAL.slice(0, 33)), /34 bayt/);
  assert.equal(sim.writes.length, writesAfterRead);
});

test('beklenmeyen uzunlukta GET_DID yanıtı reddedilir', async () => {
  const io = { write: () => Promise.resolve() };
  const radio = new N.Radio(io, 500);
  const p = radio.getDid();
  radio.feed(N.buildFrame(2, 54 | 0x8000, Uint8Array.of(0, 1, 2, 3)));
  await assert.rejects(p, /Beklenmeyen DID uzunluğu/);
});

test('zaman aşımı', async () => {
  const radio = new N.Radio({ write: () => Promise.resolve() }, 50);
  await assert.rejects(radio.getDid(), /zaman aşımı/);
});

/* ---- Telsiz bilgisi ---- */

// Gerçek VR-N76: GET_DEV_INFO yanıt verisi (durum baytı atılmış)
const REAL_DEV_INFO = '010103010096d06020540000';
// Gerçek VR-N76: GET_MSG yanıt verisi: 4 sıfır bayt + "TA2BI_N76" + NUL
const REAL_MSG = '0000000054413242495f4e373600';

function session(opts) {
  const sim = N.createSimulator(ORIGINAL, opts);
  const radio = new N.Radio(sim.io, 500); sim.radio = radio;
  return { sim, radio };
}

test('GET_DEV_INFO: istek çerçevesi ve gerçek yanıt çözümleme', async () => {
  assert.equal(N.toHex(N.buildFrame(2, 4, Uint8Array.of(3))), 'ff0100010002000403');
  assert.deepEqual(N.parseDevInfo(N.fromHex(REAL_DEV_INFO)), { vendor: 1, product: 0x0103, hw: 1, fw: 150, extra: 'd06020540000', raw: REAL_DEV_INFO });
  assert.throws(() => N.parseDevInfo(N.fromHex('01010301')), /GET_DEV_INFO/);
  const { sim, radio } = session();
  const info = await radio.getDevInfo();
  assert.equal(info.product, 259);
  assert.equal(info.hw, 1);
  assert.equal(info.fw, 150);
  assert.deepEqual(sim.requests.map(r => [r.cmd, r.payload]), [[4, '03']]);
});

/* ---- Açılış mesajı ---- */

test('GET_MSG: gerçek yanıt NUL sonlandırıcıyla çözülür; NUL yoksa da çözülür', () => {
  assert.deepEqual(N.parseMsg(N.fromHex(REAL_MSG)), { text: 'TA2BI_N76', ascii: true });
  assert.equal(N.parseMsg(N.fromHex('0000000041424300' + '5a5a')).text, 'ABC');   // ilk NUL'dan sonrası yok sayılır
  assert.equal(N.parseMsg(N.fromHex('0000000041')).text, 'A');
  assert.equal(N.parseMsg(N.fromHex('00000000')).text, '');
  assert.equal(N.parseMsg(N.fromHex('00000000e9')).ascii, false);
  assert.throws(() => N.parseMsg(N.fromHex('000000')), /GET_MSG/);
  assert.throws(() => N.parseMsg(N.fromHex('0100000041')), /başlığı/);
});

test('SET_MSG yükü: 4 sıfır bayt + ASCII, en çok 50 karakter, ASCII dışı reddedilir', () => {
  assert.equal(N.toHex(N.buildMsgPayload('TA2BI_N76')), '0000000054413242495f4e3736');
  assert.equal(N.toHex(N.buildFrame(2, 67, N.buildMsgPayload('HI'))), 'ff01000600020043' + '000000004849');
  assert.equal(N.buildMsgPayload('X'.repeat(50)).length, 54);
  assert.throws(() => N.buildMsgPayload('X'.repeat(51)), /50/);
  assert.throws(() => N.buildMsgPayload(''), /boş/);
  for (const bad of ['Türkçe', 'ş', 'a\u00e9', 'tab\t', 'line\r', '\u20ac']) assert.throws(() => N.buildMsgPayload(bad), /ASCII/, JSON.stringify(bad));
  assert.equal(N.validateMsg('Merhaba dunya! 73'), null);
});

test('açılış mesajı oturumu: oku, yaz, geri oku, geri al (sahte telsiz)', async () => {
  const { sim, radio } = session({ msg: 'TA2BI_N76' });
  const m = await radio.getMsg();
  assert.equal(m.text, 'TA2BI_N76');
  assert.equal(N.toHex(m.raw), REAL_MSG);
  const back = await radio.setMsg('YENI MESAJ 73');
  assert.equal(back.text, 'YENI MESAJ 73');
  assert.equal(sim.msg, 'YENI MESAJ 73');
  await radio.setMsg(radio.msgBaseline);
  assert.equal(sim.msg, 'TA2BI_N76');
  const sets = sim.requests.filter(r => r.cmd === 67);
  assert.deepEqual(sets.map(r => r.payload), ['00000000' + N.toHex(Buffer.from('YENI MESAJ 73')), '0000000054413242495f4e3736']);
});

test('geri okuma uyuşmazsa SET_MSG hata verir ve yeniden denenmez', async () => {
  const { sim, radio } = session({ msg: 'ESKI' });
  await radio.getMsg();
  const orig = sim.io.write;
  // telsiz yazmayı kabul etmiş gibi yanıtlasın ama değeri değiştirmesin
  sim.io.write = bytes => { const f = new N.FrameParser().push(bytes)[0]; if (f.cmd === 67) { const r = N.buildFrame(2, 67 | 0x8000, Uint8Array.of(0)); setTimeout(() => radio.feed(r), 1); sim.requests.push({ cmd: 67 }); return Promise.resolve(); } return orig(bytes); };
  await assert.rejects(radio.setMsg('YENI'), /uyuşmuyor/);
  assert.equal(sim.requests.filter(r => r.cmd === 67).length, 1);
});

/* ---- Koruma ---- */

test('koruma: SET_MSG okumadan önce, geçersiz yükle ve yanlış biçimle gönderilmez', async () => {
  const { sim, radio } = session();
  await assert.rejects(radio.setMsg('MERHABA'), /Önce telsizden okuyun/);
  assert.equal(sim.writes.length, 0);
  await radio.getMsg();
  const n = sim.writes.length;
  for (const bad of [
    Uint8Array.of(0, 0, 0, 0),                          // boş metin
    Uint8Array.of(1, 0, 0, 0, 0x41),                    // başlık sıfır değil
    Uint8Array.of(0, 0, 0, 0x41),                       // başlık kısa
    Uint8Array.of(0, 0, 0, 0, 0xe9),                    // ASCII dışı
    new Uint8Array(4 + 51).fill(0x41, 4),               // 51 karakter
    new Uint8Array(4 + 5).fill(0x41, 4).fill(0, 6, 7),  // gömülü NUL
  ]) await assert.rejects(radio._request(67, bad), undefined, N.toHex(bad));
  assert.equal(sim.writes.length, n);
});

test('koruma: izin listesi dışındaki komutlar ve yükler gönderilmez', async () => {
  const { sim, radio } = session();
  await radio.getDid();
  const n = sim.writes.length;
  const tries = [
    [5, Uint8Array.of(0, 1)],        // READ_STATUS: listede yok
    [52, new Uint8Array(0)],         // READ_RF_STATUS: listede yok
    [4, Uint8Array.of(2)],           // GET_DEV_INFO yanlış yük
    [4, new Uint8Array(0)],
    [13, Uint8Array.of(32)],         // kanal aralığı dışı
    [13, new Uint8Array(0)],
    [13, Uint8Array.of(1, 2)],
    [54, Uint8Array.of(0)],          // GET_DID yük almaz
    [68, Uint8Array.of(0)],
    [66, new Uint8Array(0)],
    [69, Uint8Array.of(0, 0, 0, 0, 0x41)],
    [46, new Uint8Array(0)], [0, new Uint8Array(0)], [0x8036, new Uint8Array(0)],
  ];
  for (const [cmd, payload] of tries) await assert.rejects(radio._request(cmd, payload), /izin listesinde/, cmd + ':' + N.toHex(payload));
  assert.equal(sim.writes.length, n);
  assert.equal(N.isReadAllowed(13, Uint8Array.of(31)), true);
  assert.equal(N.isReadAllowed(45, new Uint8Array(0)), false);
});

test('aynı anda ikinci istek reddedilir', async () => {
  const { radio } = session();
  const p = radio.getDevInfo();
  await assert.rejects(radio.getMsg(), /sürüyor/);
  await p;
});

/* ---- Tam yedek ---- */

test('tam yedek: plan, sıra ve kanallar tek tek okunur (sahte telsiz)', async () => {
  const { sim, radio } = session();
  const seen = [];
  const entries = await radio.readBackup((i, t, name) => seen.push([i, t, name]));
  assert.equal(entries.length, N.BACKUP_PLAN.length);
  assert.equal(entries.length, 11 + 32 + 3);
  assert.equal(sim.overlap, false);
  assert.equal(sim.requests.length, 46);
  // planlanan komutlar tam bu sırayla gitti, hepsi grup 2
  assert.ok(sim.requests.every(r => r.group === 2));
  const sent = sim.requests.map(r => r.cmd + ':' + r.payload);
  const expected = [
    '4:03', '1:', '3:', '10:', '29:', '63:', '39:', '54:', '55:', '68:', '72:',
    ...Array.from({ length: 32 }, (_, i) => '13:' + i.toString(16).padStart(2, '0')),
    '22:', '20:', '76:',
  ];
  assert.deepEqual(sent, expected);
  // yazma komutu yok
  assert.ok(!sim.requests.some(r => r.cmd === 45 || r.cmd === 67));
  // yanıtlar durum baytıyla birlikte saklanır
  const byName = Object.fromEntries(entries.map(e => [e.name, e]));
  assert.equal(byName.GET_DEV_INFO.reply, '00' + REAL_DEV_INFO);
  assert.equal(byName.GET_DEV_INFO.request, '03');
  assert.equal(byName.GET_DID.reply, '00' + N.toHex(ORIGINAL));
  assert.ok(byName.READ_RF_CH_7.reply.startsWith('0007'));      // sahte telsiz kanal indeksini yankılar
  assert.ok(byName.READ_RF_CH_31.reply.startsWith('001f'));
  assert.notEqual(byName.READ_RF_CH_7.reply, byName.READ_RF_CH_8.reply);
  // ilerleme: 0..46 artan, sonunda tamam
  assert.deepEqual(seen[0], [0, 46, 'GET_DEV_INFO']);
  assert.deepEqual(seen.at(-1), [46, 46, '']);
  // okuma yedeği oturum taban değerlerini yazmaz/etkilemez
  assert.equal(radio.baseline, null);
  assert.equal(radio.msgBaseline, null);
});

test('tam yedek: zaman aşımında durur, o ana kadarkini hataya ekler, devam etmez', async () => {
  const sim = N.createSimulator(ORIGINAL);
  const radio = new N.Radio(sim.io, 60); sim.radio = radio;
  const orig = sim.io.write;
  sim.io.write = bytes => { const f = new N.FrameParser().push(bytes)[0]; sim.requests.push({ cmd: f.cmd, payload: N.toHex(f.payload) }); return f.cmd === 13 && f.payload[0] === 3 ? Promise.resolve() : (sim.requests.pop(), orig(bytes)); };
  await assert.rejects(radio.readBackup(), e => {
    assert.match(e.message, /zaman aşımı/);
    assert.equal(e.failedAt, 'READ_RF_CH_3');
    assert.equal(e.partial.length, 11 + 3);
    return true;
  });
});

test('yedek dosyaları: geri alma JSON ↔ ayrıştırma; tam yedek de geri alma kaynağı olur', async () => {
  const msgRaw = N.fromHex(REAL_MSG);
  const small = JSON.parse(N.makeRestoreJson(ORIGINAL, msgRaw, { zaman: 'Z' }));
  assert.equal(small.get_did_payload, N.toHex(ORIGINAL));
  assert.equal(small.get_msg_payload, REAL_MSG);
  assert.equal(small.acilis_mesaji, 'TA2BI_N76');
  const p = N.parseBackupFile(JSON.stringify(small));
  assert.equal(N.toHex(p.did), N.toHex(ORIGINAL));
  assert.equal(p.msg.text, 'TA2BI_N76');

  // eski (yalnız ad) yedek biçimi hâlâ okunur
  const old = N.parseBackupFile(JSON.stringify({ get_did_payload: N.toHex(ORIGINAL) }));
  assert.equal(old.msg, null);

  const { radio } = session({ msg: 'TA2BI_N76' });
  const full = JSON.parse(N.makeBackupJson(await radio.readBackup(), { zaman: 'Z' }));
  assert.equal(full.komutlar.length, 46);
  assert.equal(full.komutlar[0].ad, 'GET_DEV_INFO');
  assert.match(full.aciklama, /desteklenmez/);
  const q = N.parseBackupFile(JSON.stringify(full));
  assert.equal(N.toHex(q.did), N.toHex(ORIGINAL));
  assert.equal(q.msg.text, 'TA2BI_N76');

  assert.throws(() => N.parseBackupFile('{}'), /yok/);
  assert.throws(() => N.parseBackupFile('{"get_did_payload":"00"}'), /34/);
  assert.throws(() => N.parseBackupFile('{"get_msg_payload":"zz"}'), /onaltılık/);
  assert.throws(() => N.parseBackupFile('not json'));
});

/* ---- Seri port bağlantı hataları ---- */

const domErr = (name, message) => Object.assign(new Error(message), { name });

test('port hata açıklaması: Chrome\'un "Failed to open serial port" hatası olası nedenleri sıralar', () => {
  const i = N.explainPortError(domErr('NetworkError', "Failed to execute 'open' on 'SerialPort': Failed to open serial port."), 'open');
  assert.equal(i.kind, 'open');
  assert.match(i.detail, /^NetworkError: Failed to execute 'open'/);
  assert.equal(i.causes.length, 4);
  const all = i.causes.join('\n');
  assert.match(all, /diğer sekmeleri/);           // başka sekme/program
  assert.match(all, /Chrome'u tamamen kapatıp/);
  assert.match(all, /"giden" biri "gelen"/);       // yanlış COM
  assert.match(all, /telefona veya başka bir uygulamaya/);
  assert.match(all, /eşleşmeyi ve giden COM portunu/);
});

test('port hata açıklaması: iptal, zaman aşımı, kopma, zaten açık, izin, bulunamadı', () => {
  assert.equal(N.explainPortError(domErr('NotFoundError', 'No port selected by the user.'), 'pick').kind, 'cancel');
  assert.deepEqual(N.explainPortError(domErr('NotFoundError', 'x'), 'pick').causes, []);
  assert.equal(N.explainPortError(domErr('NotFoundError', 'x'), 'open').kind, 'not-found');
  assert.equal(N.explainPortError(domErr('TimeoutError', 'x'), 'open').kind, 'timeout');
  assert.equal(N.explainPortError(domErr('ConnectionLost', 'x'), 'open').kind, 'lost');
  assert.equal(N.explainPortError(domErr('InvalidStateError', 'The port is already open.'), 'open').kind, 'invalid-state');
  assert.equal(N.explainPortError(domErr('SecurityError', 'x'), 'pick').kind, 'security');
  assert.equal(N.explainPortError(new Error('bilinmeyen'), 'open').kind, 'open');
  assert.equal(N.explainPortError(undefined, 'open').kind, 'open');
});

test('openPort: başarı, hata aynen iletilir ve kapatma denenmez', async () => {
  const calls = [];
  const ok = { open: async o => { calls.push(['open', o.baudRate]); }, close: async () => calls.push(['close']) };
  await N.openPort(ok, { baudRate: 115200 }, 500);
  assert.deepEqual(calls, [['open', 115200]]);
  const err = domErr('NetworkError', 'Failed to open serial port.');
  const bad = { open: () => Promise.reject(err), close: async () => calls.push(['close']) };
  await assert.rejects(N.openPort(bad, {}, 500), e => e === err);
  const sync = { open: () => { throw domErr('InvalidStateError', 'The port is already open.'); }, close: async () => calls.push(['close']) };
  await assert.rejects(N.openPort(sync, {}, 500), /already open/);
  assert.deepEqual(calls, [['open', 115200]]);
});

test('openPort: zaman aşımı TimeoutError verir, portu kapatmayı dener, geç açılırsa yine kapatır', async () => {
  let release, closes = 0;
  const port = {
    open: () => new Promise(r => { release = r; }),
    close: async () => { closes++; throw domErr('InvalidStateError', 'açma sürüyor'); },   // açma sürerken close hata verebilir
  };
  const t0 = Date.now(); const ticks = [];
  await assert.rejects(N.openPort(port, {}, 1150, s => ticks.push(s)), e => e.name === 'TimeoutError' && /sn içinde kurulamadı/.test(e.message));
  assert.ok(Date.now() - t0 >= 1100);
  assert.deepEqual(ticks, [1]);
  assert.equal(closes, 1);
  release();                            // açma sonradan tamamlanır → port bırakılmaz
  await new Promise(r => setTimeout(r, 20));
  assert.equal(closes, 2);
});

test('closeSerial: kilitleri bırakır, portu kapatır, hata fırlatmaz', async () => {
  const log = [];
  await N.closeSerial({
    reader: { cancel: async () => log.push('cancel'), releaseLock: () => log.push('rel-r') },
    writer: { releaseLock: () => { log.push('rel-w'); throw new Error('x'); } },
    port: { close: async () => { log.push('close'); throw domErr('InvalidStateError', 'x'); } },
  });
  assert.deepEqual(log, ['cancel', 'rel-r', 'rel-w', 'close']);
  await N.closeSerial({ reader: null, writer: null, port: null });
  await N.closeSerial({ reader: { cancel: () => Promise.reject(new Error('x')), releaseLock() {} }, port: { close: async () => log.push('close2') } });
  assert.equal(log.at(-1), 'close2');
});

/* ---- Çok satırlı açılış mesajı ve piksel genişliği ---- */

test('piksel genişliği: tablo değerleri (cihazdaki yazı tipi tablosundan)', () => {
  assert.equal(N.textWidthPx('TA2BI_N76'), 71);
  assert.equal(N.textWidthPx('MURAT OZ TA2BI dard81.org.tr'), 202);
  assert.equal(N.textWidthPx('TA2BI dard81.org.tr'), 135);
  assert.equal(N.textWidthPx('i'.repeat(30)), 150);
  assert.equal(N.textWidthPx(''), 0);
  assert.equal(N.textWidthPx(' '), 4);
  assert.equal(N.textWidthPx('W'), 10);
  assert.equal(N.textWidthPx('M'), 10);
  assert.equal(N.textWidthPx('.'), 5);
  assert.equal(N.textWidthPx('_'), 8);
  assert.equal(N.textWidthPx('~'), 8);
  assert.equal(N.textWidthPx('\u00e9'), 8);   // tablo dışı: 8 px
});

test('validateBootMessage: sığan mesajlar', () => {
  const r = N.validateBootMessage('TA2BI_N76');
  assert.deepEqual(r, { ok: true, hatalar: [], satirlar: [{ metin: 'TA2BI_N76', px: 71 }], bayt: 9 });
  const two = N.validateBootMessage('MURAT OZ TA2BI\ndard81.org.tr');
  assert.equal(two.ok, true);
  assert.deepEqual(two.satirlar.map(s => s.px), [105, 93]);
  assert.equal(two.bayt, 28);
  assert.equal(N.validateBootMessage('i'.repeat(30)).ok, true);                // tam 150 px
});

test('validateBootMessage: reddedilenler', () => {
  const wide = N.validateBootMessage('MURAT OZ TA2BI dard81.org.tr');          // 202 px
  assert.equal(wide.ok, false);
  assert.match(wide.hatalar.join('|'), /1\. satır 202 px/);
  assert.equal(N.validateBootMessage('i'.repeat(31)).ok, false);              // 155 px
  const second = N.validateBootMessage('KISA\n' + 'W'.repeat(16));              // 160 px, 2. satır
  assert.match(second.hatalar.join('|'), /2\. satır 160 px/);
  assert.equal(N.validateBootMessage('a\nb\nc\nd\ne').ok, true);              // 5 satır
  assert.match(N.validateBootMessage('a\nb\nc\nd\ne\nf').hatalar.join('|'), /6 satır/);
  assert.equal(N.validateBootMessage('1\n'.repeat(25).slice(0, 49)).ok, false);   // 25 satır
  const bytes = N.validateBootMessage('i'.repeat(25) + '\n' + 'i'.repeat(25));    // 51 bayt, her satır 125 px
  assert.equal(bytes.bayt, 51);
  assert.match(bytes.hatalar.join('|'), /51 bayt/);
  assert.equal(N.validateBootMessage('i'.repeat(25) + '\n' + 'i'.repeat(24)).ok, true);   // 50 bayt
  for (const empty of ['', ' ', '\n', ' \n  ', undefined]) assert.match(N.validateBootMessage(empty).hatalar.join('|'), /boş/, JSON.stringify(empty));
  assert.match(N.validateBootMessage('Türkçe').hatalar.join('|'), /ASCII/);
  assert.match(N.validateBootMessage('a\r\nb').hatalar.join('|'), /ASCII/);
  assert.match(N.validateBootMessage('tab\t').hatalar.join('|'), /ASCII/);
});

test('wrapBootMessage: kelime sarma, var olan satır sonları, uzun kelime bölme', () => {
  assert.equal(N.wrapBootMessage('MURAT OZ TA2BI dard81.org.tr'), 'MURAT OZ TA2BI\ndard81.org.tr');
  assert.equal(N.wrapBootMessage('TA2BI_N76'), 'TA2BI_N76');
  assert.equal(N.wrapBootMessage('A  B   C'), 'A B C');                         // fazla boşluk tek boşluk olur
  assert.equal(N.wrapBootMessage('ILK\nIKINCI'), 'ILK\nIKINCI');                // satır sonu korunur
  assert.equal(N.wrapBootMessage('A\n\nB'), 'A\n\nB');                          // boş satır korunur
  const long = N.wrapBootMessage('W'.repeat(40));                               // kelime tek başına 400 px
  assert.deepEqual(long.split('\n').map(l => l.length), [15, 15, 10]);
  assert.ok(long.split('\n').every(l => N.textWidthPx(l) <= 150));
  const text = 'bir iki uc dort bes alti yedi sekiz dokuz on onbir oniki';
  const w = N.wrapBootMessage(text);
  assert.ok(w.split('\n').every(l => N.textWidthPx(l) <= N.BOOT_MAX_PX));
  assert.equal(w.replace(/\n/g, ' '), text);                                    // kelimeler aynı, yalnız satır sonları
});

test('önizleme düzeni: ortalanmış satırlar, 18 px aralık, dikey ortalı', () => {
  const l = N.bootLayout('TA2BI_N76\nab');
  assert.deepEqual(l.map(x => x.metin), ['TA2BI_N76', 'ab']);
  assert.equal(l[0].x, (155 - 71) / 2);
  assert.equal(l[1].y - l[0].y, 18);
  assert.equal(l[0].y, (128 - 2 * 18) / 2);
  assert.equal(N.bootLayout('MURAT OZ TA2BI dard81.org.tr')[0].overflow, true);
  assert.equal(N.bootLayout('TA2BI_N76')[0].overflow, false);
});

test('SET_MSG yükü: satır sonları 0x0A olarak dahil, 50 bayt toplam sınırı', () => {
  const p = N.buildMsgPayload('MURAT OZ TA2BI\ndard81.org.tr');
  assert.equal(N.toHex(p), '00000000' + N.toHex(Buffer.from('MURAT OZ TA2BI\ndard81.org.tr')));
  assert.equal(p[4 + 14], 0x0a);
  assert.equal(N.toHex(N.buildFrame(2, 67, N.buildMsgPayload('A\nB'))), 'ff01000700020043' + '00000000410a42');
  assert.equal(N.buildMsgPayload('x\n'.repeat(25)).length, 4 + 50);
  assert.throws(() => N.buildMsgPayload('x\n'.repeat(25) + 'y'), /50 bayt/);
  assert.throws(() => N.buildMsgPayload('a\r\nb'), /ASCII/);
});

test('GET_MSG: satır sonları korunur (ilk NUL\'a kadar)', () => {
  const raw = N.fromHex('00000000' + N.toHex(Buffer.from('MURAT OZ TA2BI\ndard81.org.tr')) + '00');
  assert.deepEqual(N.parseMsg(raw), { text: 'MURAT OZ TA2BI\ndard81.org.tr', ascii: true });
  assert.equal(N.parseMsg(N.fromHex('000000004a0a4b0a')).text, 'J\nK\n');
  assert.equal(N.parseMsg(N.fromHex('000000004a0a004b')).text, 'J\n');
});

test('çok satırlı mesaj: yaz, geri oku, doğrula, geri al (sahte telsiz)', async () => {
  // oturum ilk değeri 202 px taşan, tek satırlık mesaj (kullanıcının gerçek durumu): geri alma yine mümkün olmalı
  const { sim, radio } = session({ msg: 'MURAT OZ TA2BI dard81.org.tr' });
  const m = await radio.getMsg();
  assert.equal(m.text, 'MURAT OZ TA2BI dard81.org.tr');
  const wrapped = N.wrapBootMessage(m.text);
  assert.equal(N.validateBootMessage(wrapped).ok, true);
  const back = await radio.setMsg(wrapped);
  assert.equal(back.text, 'MURAT OZ TA2BI\ndard81.org.tr');
  assert.equal(sim.msg, 'MURAT OZ TA2BI\ndard81.org.tr');
  assert.equal(sim.requests.filter(r => r.cmd === 67)[0].payload, '00000000' + N.toHex(Buffer.from('MURAT OZ TA2BI\ndard81.org.tr')));
  await radio.setMsg(radio.msgBaseline);                                         // taşan ilk değere geri alma: bayt kuralı yeterli
  assert.equal(sim.msg, 'MURAT OZ TA2BI dard81.org.tr');
});

test('yedek dosyası: satır sonlu mesaj gidiş dönüş, eski yedek biçimi aynı', () => {
  const raw = N.fromHex('00000000' + N.toHex(Buffer.from('IKI\nSATIR')) + '00');
  const j = JSON.parse(N.makeRestoreJson(ORIGINAL, raw, { zaman: 'Z' }));
  assert.equal(j.acilis_mesaji, 'IKI\nSATIR');
  assert.equal(j.get_msg_payload, N.toHex(raw));
  assert.equal(N.parseBackupFile(JSON.stringify(j)).msg.text, 'IKI\nSATIR');
  assert.deepEqual(N.parseBackupFile('{"get_msg_payload":"0000000054413242495f4e373600"}').msg, { text: 'TA2BI_N76', ascii: true });
});

/* ---- BLE (Web Bluetooth) taşıyıcısı, sahte navigator.bluetooth nesneleriyle ---- */

const sleep = ms => new Promise(r => setTimeout(r, ms));
const GAIA = N.BLE_SERVICE_GAIA, BENSHI = N.BLE_SERVICE_BENSHI;

class FakeChar extends EventTarget {
  constructor(uuid, properties) { super(); this.uuid = uuid; this.properties = properties; this.writes = []; this.notifying = false; this.stopped = 0; this.busy = 0; this.maxBusy = 0; this.failWith = null; this.onWrite = null; }
  async startNotifications() { if (this.startFail) throw this.startFail; this.notifying = true; }
  async stopNotifications() { this.stopped++; this.notifying = false; }
  async _w(kind, v) {
    this.busy++; this.maxBusy = Math.max(this.maxBusy, this.busy);
    try {
      await sleep(1);
      if (this.failWith) throw this.failWith;
      const bytes = new Uint8Array(v.buffer ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v);
      this.writes.push({ kind, bytes });
      if (this.onWrite) this.onWrite(bytes);
    } finally { this.busy--; }
  }
  writeValueWithResponse(v) { return this._w('response', v); }
  writeValueWithoutResponse(v) { return this._w('noresp', v); }
}
// bildirim: DataView değerini hedefe koyarak olay yayar
function emit(ch, u8) { Object.defineProperty(ch, 'value', { value: new DataView(u8.buffer, u8.byteOffset, u8.byteLength), configurable: true }); ch.dispatchEvent(new Event('characteristicvaluechanged')); }

/**
 * Sahte telsiz GATT'ı. services: { uuid: { chars: { uuid: FakeChar } } }. Sahte beyin: createSimulator; yanıtları 20 baytlık
 * parçalarla bildirim karakteristiğine verir.
 */
function fakeDevice({ profile = 'gaia', writeProps = { write: true, writeWithoutResponse: true }, noWrite1101 = false } = {}) {
  const sim = N.createSimulator(ORIGINAL, { msg: 'TA2BI_N76' });
  const dev = new EventTarget();
  const notify = new FakeChar(profile === 'gaia' ? N.BLE_CHAR_NOTIFY : N.BLE_CHAR_BENSHI_NOTIFY, { notify: true, indicate: true });
  const write = new FakeChar(profile === 'gaia' ? (noWrite1101 ? N.BLE_CHAR_WRITE_ALT : N.BLE_CHAR_WRITE) : N.BLE_CHAR_BENSHI_WRITE, writeProps);
  const chunkSizes = [];
  let pendingReply = [], scheduled = false;
  sim.radio = { feed(chunk) {
    pendingReply.push(...chunk);
    if (scheduled) return; scheduled = true;
    setTimeout(() => {                                   // aynı turdaki parçalar tek yanıt çerçevesi: 20'şer baytla böl
      const all = Uint8Array.from(pendingReply); pendingReply = []; scheduled = false;
      for (let i = 0; i < all.length; i += 20) { const part = all.slice(i, i + 20); chunkSizes.push(part.length); emit(notify, part); }
    }, 0);
  } };
  write.onWrite = bytes => { sim.io.write(bytes); };
  const chars = profile === 'gaia' ? { [write.uuid]: write, [notify.uuid]: notify } : { [write.uuid]: write, [notify.uuid]: notify };
  const svcUuid = profile === 'gaia' ? GAIA : BENSHI;
  const state = { connects: 0, disconnects: 0, requested: [] };
  dev.gatt = {
    connected: false,
    async connect() { state.connects++; if (state.connectDelay) await sleep(state.connectDelay); this.connected = true; return this; },
    disconnect() { state.disconnects++; this.connected = false; },
    async getPrimaryService(uuid) {
      state.requested.push(uuid);
      if (uuid !== svcUuid) throw Object.assign(new Error('No Services matching UUID ' + uuid + ' found in Device.'), { name: 'NotFoundError' });
      return { async getCharacteristic(c) { if (!chars[c]) throw Object.assign(new Error('No Characteristics matching UUID ' + c + ' found in Service.'), { name: 'NotFoundError' }); return chars[c]; } };
    },
  };
  dev.drop = () => { dev.gatt.connected = false; dev.dispatchEvent(new Event('gattserverdisconnected')); };
  return { dev, sim, write, notify, chunkSizes, state };
}

async function bleSession(opts, linkOpts) {
  const f = fakeDevice(opts);
  const radio = new N.Radio({ write: u8 => f.link.write(u8) }, 800);
  f.radio = radio;
  f.dropped = 0;
  f.link = await N.openBleLink(f.dev, { onData: u8 => radio.feed(u8), onDisconnect: () => f.dropped++, ...linkOpts });
  return f;
}

test('BLE: seçici ada göre süzmez, iki servisi isteğe bağlı ister', () => {
  const o = N.bleRequestOptions();
  assert.equal(o.acceptAllDevices, true);
  assert.equal(o.filters, undefined);
  assert.deepEqual(o.optionalServices, ['00001100-d102-11e1-9b23-00025b00a5a5', '00000001-ba2a-46c9-ae49-01b0961f68bb']);
  assert.equal(N.BLE_CHAR_WRITE, '00001101-d102-11e1-9b23-00025b00a5a5');
  assert.equal(N.BLE_CHAR_NOTIFY, '00001102-d102-11e1-9b23-00025b00a5a5');
  assert.equal(N.BLE_CHAR_WRITE_ALT, '00001103-d102-11e1-9b23-00025b00a5a5');
});

test('BLE: GAIA servisi bulunur (1101 yazma, 1102 bildirim, bildirim yazmadan önce açılır)', async () => {
  const f = await bleSession();
  assert.equal(f.link.profile, 'gaia');
  assert.equal(f.link.writeUuid, N.BLE_CHAR_WRITE);
  assert.equal(f.link.notifyUuid, N.BLE_CHAR_NOTIFY);
  assert.equal(f.notify.notifying, true);
  assert.equal(f.write.writes.length, 0);
  assert.deepEqual(f.state.requested, [GAIA]);
  await f.link.close();
});

test('BLE: 1101 yoksa yedek yazma 1103 kullanılır', async () => {
  const f = await bleSession({ noWrite1101: true });
  assert.equal(f.link.writeUuid, N.BLE_CHAR_WRITE_ALT);
  await f.link.close();
});

test('BLE: yalnız Benshi servisi varsa ona düşülür (0002 yazma, 0003 bildirim)', async () => {
  const f = await bleSession({ profile: 'benshi' });
  assert.equal(f.link.profile, 'benshi');
  assert.deepEqual(f.state.requested, [GAIA, BENSHI]);
  assert.equal(f.link.writeUuid, N.BLE_CHAR_BENSHI_WRITE);
  assert.equal(f.link.notifyUuid, N.BLE_CHAR_BENSHI_NOTIFY);
  const did = await f.radio.getDid();                        // Benshi üzerinden de aynı GAIA çerçeveleri
  assert.equal(N.parseDid(did).model, 'VR-N76');
  await f.link.close();
});

test('BLE: hiçbir servis yoksa açıklayıcı hata verir ve kaynakları bırakır', async () => {
  const dev = new EventTarget();
  let disc = 0;
  dev.gatt = { async connect() { return this; }, disconnect() { disc++; }, async getPrimaryService(u) { throw Object.assign(new Error('No Services matching UUID ' + u), { name: 'NotFoundError' }); } };
  const err = await N.openBleLink(dev, {}).then(() => null, e => e);
  assert.equal(err.name, 'NotFoundError');
  const info = N.explainBleError(err, 'open');
  assert.equal(info.kind, 'no-service');
  assert.match(info.causes.join('\n'), /ada göre süzülmez/);
  assert.ok(disc >= 1);
});

test('BLE: 20 baytlık parçalı bildirimler birleşir (GET_DID yanıtı 43 bayt = 20+20+3)', async () => {
  const f = await bleSession();
  const did = await f.radio.getDid();
  assert.equal(N.parseDid(did).model, 'VR-N76');
  assert.deepEqual(f.chunkSizes, [20, 20, 3]);
  const info = await f.radio.getDevInfo();
  assert.equal(info.fw, 150);
  assert.deepEqual(f.chunkSizes.slice(3), [20, 1]);             // 8 başlık + 1 durum + 12 veri = 21 bayt → 20 + 1
  await f.link.close();
});

test('BLE: tam yedek parçalı bildirimlerle de çalışır, istekler art arda gider', async () => {
  const f = await bleSession();
  const entries = await f.radio.readBackup();
  assert.equal(entries.length, 46);
  assert.equal(f.sim.overlap, false);
  assert.equal(f.write.maxBusy, 1);
  await f.link.close();
});

test('BLE: yanıtlı yazma destekliyse çerçeve tek seferde (uzun yazma), 62 baytlık SET_MSG parçalanmaz', async () => {
  const f = await bleSession({ writeProps: { write: true, writeWithoutResponse: true } });
  assert.equal(f.link.writeMode, 'response');
  await f.radio.getMsg();
  const text = 'ABCDEFGHIJ\nKLMNOPQRST\nUVWXYZ0123\n456789abcd\nefghijklmn';   // 54 bayt değil; 50 bayt
  assert.equal(text.length, 54);
  const msg = text.slice(0, 50);
  const back = await f.radio.setMsg(msg);
  assert.equal(back.text, msg);
  const sets = f.write.writes.filter(w => w.bytes[7] === 67);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].kind, 'response');
  assert.equal(sets[0].bytes.length, 8 + 4 + 50);
  assert.ok(f.write.writes.every(w => w.kind === 'response'));
  await f.link.close();
});

test('BLE: yalnız yanıtsız yazma varsa çerçeve 20 baytlık parçalara bölünüp sırayla yazılır', async () => {
  const f = await bleSession({ writeProps: { writeWithoutResponse: true } });
  assert.equal(f.link.writeMode, 'chunked');
  await f.radio.getMsg();
  f.write.writes.length = 0;
  const msg = 'A'.repeat(20) + '\n' + 'B'.repeat(20) + '\n' + 'C'.repeat(7);     // 49 bayt → 8+4+49 = 61 bayt
  await f.radio.setMsg(msg);
  const parts = f.write.writes.filter(w => w.kind === 'noresp').slice(0, 4);
  assert.deepEqual(parts.map(p => p.bytes.length), [20, 20, 20, 1]);
  const joined = Uint8Array.from(parts.flatMap(p => [...p.bytes]));
  assert.equal(N.toHex(joined), N.toHex(N.buildFrame(2, 67, N.buildMsgPayload(msg))));
  assert.equal(f.write.maxBusy, 1);                                              // parçalar paralel gitmez
  assert.ok(f.write.writes.every(w => w.kind === 'noresp'));
  await f.link.close();
});

test('BLE: izin listesi korumaları taşıyıcıdan bağımsız geçerli, yasak komut BLE\'ye hiç yazılmaz', async () => {
  const f = await bleSession();
  await assert.rejects(f.radio._request(52, new Uint8Array(0)), /izin listesinde/);
  await assert.rejects(f.radio.setMsg('MERHABA'), /Önce telsizden okuyun/);
  assert.equal(f.write.writes.length, 0);
  await f.link.close();
});

test('BLE: eşleştirme hatası anlaşılır mesajla bildirilir ve yazma yeniden denenmez', async () => {
  const f = await bleSession();
  await f.radio.getMsg();
  f.write.writes.length = 0;
  f.write.failWith = Object.assign(new Error('GATT Error: Insufficient authentication.'), { name: 'NetworkError' });
  let attempts = 0; const orig = f.write.writeValueWithResponse.bind(f.write);
  f.write.writeValueWithResponse = v => { attempts++; return orig(v); };
  const err = await f.radio.setMsg('MERHABA').then(() => null, e => e);
  assert.ok(err);
  assert.match(err.message, /Eşleştirme gerekiyor/);
  assert.match(err.message, /eşleştirme penceresi/);
  assert.equal(err.bleKind, 'pairing');
  assert.equal(attempts, 1);                                       // otomatik yeniden deneme yok
  assert.equal(f.write.writes.length, 0);
  const info = N.explainBleError(err, 'write');
  assert.equal(info.kind, 'pairing');
  const all = info.causes.join('\n');
  assert.match(all, /unut/);
  assert.match(all, /VERO HT/);
  assert.match(all, /Bluetooth'unu kapatıp açın/);
  await f.link.close();
});

test('BLE: hata sınıflandırma (iptal, zaman aşımı, kopma, izin, genel)', () => {
  const e = (name, message) => Object.assign(new Error(message), { name });
  assert.equal(N.explainBleError(e('NotFoundError', 'User cancelled the requestDevice() chooser.'), 'pick').kind, 'cancel');
  assert.equal(N.explainBleError(e('TimeoutError', 'x'), 'open').kind, 'timeout');
  assert.equal(N.explainBleError(e('ConnectionLost', 'x'), 'open').kind, 'lost');
  assert.equal(N.explainBleError(e('NetworkError', 'GATT Server is disconnected. Cannot perform GATT operations.'), 'write').kind, 'lost');
  assert.equal(N.explainBleError(e('InvalidStateError', 'GATT Server is disconnected.'), 'write').kind, 'lost');
  assert.equal(N.explainBleError(e('NetworkError', 'GATT Error: Insufficient encryption.'), 'open').kind, 'pairing');
  assert.equal(N.explainBleError(e('SecurityError', 'x'), 'pick').kind, 'security');
  assert.equal(N.explainBleError(e('NotSupportedError', 'x'), 'open').kind, 'unsupported');
  const gen = N.explainBleError(e('NetworkError', 'Connection attempt failed.'), 'open');
  assert.equal(gen.kind, 'open');
  assert.equal(gen.causes.length, 5);
  assert.match(gen.causes.join('\n'), /konum izni/);
});

test('BLE: bildirim açma yetki hatası bağlanmayı başarısız kılar ve bağlantıyı bırakır', async () => {
  const f = fakeDevice();
  f.notify.startFail = Object.assign(new Error('GATT operation not permitted.'), { name: 'NotAllowedError' });
  const err = await N.openBleLink(f.dev, {}).then(() => null, e => e);
  assert.ok(err);
  assert.equal(N.explainBleError(err, 'open').kind, 'pairing');
  assert.equal(f.state.disconnects >= 1, true);
  assert.equal(f.dev.gatt.connected, false);
});

test('BLE: bağlantı kopması onDisconnect çağırır, sonraki yazma ConnectionLost verir', async () => {
  const f = await bleSession();
  await f.radio.getDid();
  f.dev.drop();
  assert.equal(f.dropped, 1);
  const err = await f.radio.getDid().then(() => null, e => e);
  assert.equal(err.name, 'ConnectionLost');
  assert.equal(N.explainBleError(err, 'write').kind, 'lost');
  f.dev.drop();
  assert.equal(f.dropped, 1);                                      // tek bildirim
});

test('BLE: close() bildirimi kapatır, dinleyicileri kaldırır, GATT bağlantısını keser', async () => {
  const f = await bleSession();
  await f.link.close();
  assert.equal(f.notify.stopped, 1);
  assert.equal(f.dev.gatt.connected, false);
  f.dev.drop();
  assert.equal(f.dropped, 0);                                      // close sonrası olay iletilmez
  const before = f.radio.pending; emit(f.notify, Uint8Array.of(1, 2, 3));   // dinleyici kalkmış: hata yok
  assert.equal(f.radio.pending, before);
});

test('BLE: bağlanma zaman aşımı TimeoutError verir; geç tamamlanırsa bağlantı bırakılır', async () => {
  const f = fakeDevice();
  f.state.connectDelay = 300;
  const t0 = Date.now(); const ticks = [];
  const err = await N.openBleLink(f.dev, { timeoutMs: 1100, onTick: s => ticks.push(s) }).then(() => null, e => e);
  // gecikme 300 ms < 1100 ms: bağlanır; bu kez gerçekten takılan bir cihaz
  assert.equal(err, null);
  const dev = new EventTarget(); let disc = 0, release;
  dev.gatt = { connect: () => new Promise(r => { release = () => r(dev.gatt); }), disconnect() { disc++; }, async getPrimaryService() { return { async getCharacteristic() { return new FakeChar('x', { write: true }); } }; } };
  const e2 = await N.openBleLink(dev, { timeoutMs: 1150, onTick: s => ticks.push(s) }).then(() => null, e => e);
  assert.equal(e2.name, 'TimeoutError');
  assert.match(e2.message, /sn içinde kurulamadı/);
  assert.ok(Date.now() - t0 >= 1100);
  assert.ok(ticks.includes(1));
  assert.ok(disc >= 1);
  const before = disc;
  release(); await sleep(20);
  assert.ok(disc > before);                                         // geç gelen bağlantı hemen kesildi
});

test('BLE: sarılmış eşleştirme hatasında ayrıntı özgün GATT hatasını gösterir', async () => {
  const f = await bleSession();
  await f.radio.getMsg();
  f.write.failWith = Object.assign(new Error('GATT Error: Insufficient authentication.'), { name: 'NetworkError' });
  const err = await f.radio.setMsg('X').then(() => null, e => e);
  const info = N.explainBleError(err, 'write');
  assert.equal(info.kind, 'pairing');
  assert.match(info.detail, /^NetworkError: GATT Error: Insufficient authentication/);
  await f.link.close();
});

/* ---- Web Serial: port bilgisi, seçici, açma + sınama, otomatik bulma, sekme koordinasyonu (sahte nesneler) ---- */

/**
 * Sahte SerialPort. behavior: 'radio' (sahte telsiz yanıt verir), 'silent' (açılır ama yanıt yok),
 * 'openfail' (open reddedilir), 'hang' (open takılır). Akışlar gerçek ReadableStream/WritableStream'dir; kilitliyken close() reddedilir.
 */
function fakePort({ behavior = 'radio', info = {}, name = 'COM?' } = {}) {
  const sim = N.createSimulator(ORIGINAL, { msg: 'TA2BI_N76' });
  const p = { name, opens: 0, closes: 0, isOpen: false, readable: null, writable: null, ctl: null, writes: [], getInfo: () => info };
  sim.radio = { feed(chunk) { if (p.ctl) { try { p.ctl.enqueue(chunk.slice()); } catch (_) {} } } };
  p.open = async () => {
    p.opens++;
    if (behavior === 'openfail') throw Object.assign(new Error("Failed to open serial port."), { name: 'NetworkError' });
    if (behavior === 'hang') return new Promise(() => {});
    p.isOpen = true;
    p.readable = new ReadableStream({ start(c) { p.ctl = c; } });
    p.writable = new WritableStream({ write(chunk) { p.writes.push(chunk.slice()); if (behavior === 'radio') sim.io.write(chunk); } });
  };
  p.close = async () => {
    if (p.readable && p.readable.locked) throw Object.assign(new Error('Kilitli akış'), { name: 'InvalidStateError' });
    if (p.writable && p.writable.locked) throw Object.assign(new Error('Kilitli akış'), { name: 'InvalidStateError' });
    p.closes++; p.isOpen = false; p.readable = null; p.writable = null; p.ctl = null;
  };
  return p;
}

test('port bilgisi: Bluetooth / USB / bilinmeyen', () => {
  assert.equal(N.describePort(fakePort({ info: { bluetoothServiceClassId: '00001101-0000-1000-8000-00805f9b34fb' } })).kind, 'bluetooth');
  const usb = N.describePort(fakePort({ info: { usbVendorId: 0x10c4, usbProductId: 0xea60 } }));
  assert.equal(usb.kind, 'usb');
  assert.match(usb.text, /VID 0x10C4, PID 0xEA60/);
  const unk = N.describePort(fakePort({ info: {} }));
  assert.equal(unk.kind, 'unknown');
  assert.match(unk.text, /sanal Bluetooth COM/);
  assert.equal(N.describePort({ getInfo() { throw new Error('x'); } }).kind, 'unknown');
  assert.equal(N.describePort(null).kind, 'unknown');
});

test('port seçici: Bluetooth süzgeciyle dener, desteklenmiyorsa süzgeçsize döner, iptali iletir', async () => {
  const SPP = '00001101-0000-1000-8000-00805f9b34fb';
  const calls = [];
  const ok = { requestPort: async o => { calls.push(o); return 'P'; } };
  assert.equal(await N.requestSerialPort(ok), 'P');
  assert.deepEqual(calls[0], { filters: [{ bluetoothServiceClassId: SPP }], allowedBluetoothServiceClassIds: [SPP] });
  const old = { requestPort: async o => { calls.push(o); if (o) throw Object.assign(new TypeError('filter'), { name: 'TypeError' }); return 'PLAIN'; } };
  assert.equal(await N.requestSerialPort(old), 'PLAIN');
  assert.equal(calls.at(-1), undefined);
  const ns = { requestPort: async o => { if (o) throw Object.assign(new Error('x'), { name: 'NotSupportedError' }); return 'PLAIN2'; } };
  assert.equal(await N.requestSerialPort(ns), 'PLAIN2');
  const cancel = { requestPort: async () => { throw Object.assign(new Error('No port selected by the user.'), { name: 'NotFoundError' }); } };
  await assert.rejects(N.requestSerialPort(cancel), e => e.name === 'NotFoundError');
  calls.length = 0;
  assert.equal(await N.requestSerialPort(ok, { filtered: false }), 'P');
  assert.equal(calls[0], undefined);
});

test('açıldıktan sonra otomatik sınama: GET_DEV_INFO yanıt verir (ürün/firmware)', async () => {
  const p = fakePort();
  let radio = null;
  const link = await N.openSerialLink(p, { onData: u8 => radio.feed(u8) });
  radio = new N.Radio({ write: u8 => link.write(u8) }, 500);
  const pr = await N.probeRadio(radio, 400);
  assert.equal(pr.ok, true);
  assert.equal(pr.info.product, 259);
  assert.equal(pr.info.fw, 150);
  // yalnız GET_DEV_INFO gitti
  assert.deepEqual(p.writes.map(w => N.toHex(w)), ['ff0100010002000403']);
  assert.equal(radio.timeoutMs, 500);                                         // sınama süresi geçici
  await link.close();
  assert.equal(p.closes, 1);
  assert.equal(p.isOpen, false);
});

test('otomatik sınama zaman aşımı: yanıt yok → ok:false, bağlantı bırakılmaz', async () => {
  const p = fakePort({ behavior: 'silent' });
  let radio = null;
  const link = await N.openSerialLink(p, { onData: u8 => radio.feed(u8) });
  radio = new N.Radio({ write: u8 => link.write(u8) }, 5000);
  const t0 = Date.now();
  const pr = await N.probeRadio(radio, 120);
  assert.equal(pr.ok, false);
  assert.equal(pr.error.name, 'RadioTimeout');
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(p.isOpen, true);                                               // port açık kaldı
  assert.equal(p.closes, 0);
  assert.equal(p.writes.length, 1);
  const info = N.explainPortError(pr.error, 'open');
  assert.equal(info.kind, 'no-reply');
  assert.match(info.title, /telsiz yanıt vermiyor/);
  assert.match(info.causes.join('\n'), /gelen \(incoming\) COM portunu seçtiniz/);
  assert.match(info.causes.join('\n'), /başka bir istemciye/);
  await link.close();
  assert.equal(p.closes, 1);
});

test('açma hatası kaynak bırakmaz; kopma bildirilir, kendi kapatmamız bildirilmez', async () => {
  const bad = fakePort({ behavior: 'openfail' });
  await assert.rejects(N.openSerialLink(bad, {}), /Failed to open/);
  const p = fakePort();
  const whys = [];
  const link = await N.openSerialLink(p, { onClose: w => whys.push(w) });
  p.ctl.close();                                                              // cihaz tarafı akışı bitirdi
  await sleep(20);
  assert.deepEqual(whys, ['Seri port kapandı.']);
  await link.close();
  assert.deepEqual(whys, ['Seri port kapandı.']);
  const q = fakePort(); const w2 = [];
  const l2 = await N.openSerialLink(q, { onClose: w => w2.push(w) });
  await l2.close(); await sleep(20);
  assert.deepEqual(w2, []);
  assert.equal(q.closes, 1);
});

test('Otomatik bul: sırayla dener, yanıt vermeyeni ve açılamayanı kapatır, ilk yanıt verende durur', async () => {
  const silent = fakePort({ behavior: 'silent', name: 'COM5' });
  const failing = fakePort({ behavior: 'openfail', name: 'COM9' });
  const good = fakePort({ name: 'COM6' });
  const later = fakePort({ name: 'COM7' });
  const seen = [];
  const r = await N.findRadioPort([silent, failing, good, later], { probeMs: 150, openTimeoutMs: 500, onAttempt: (p, i, n) => seen.push([p.name, i, n]) });
  assert.equal(r.found, true);
  assert.equal(r.port, good);
  assert.equal(r.info.fw, 150);
  assert.deepEqual(seen, [['COM5', 0, 4], ['COM9', 1, 4], ['COM6', 2, 4]]);
  assert.deepEqual(r.tried.map(t => [t.port.name, t.reason]), [['COM5', 'no-reply'], ['COM9', 'open-failed']]);
  assert.equal(silent.closes, 1); assert.equal(silent.isOpen, false);       // yanıt vermeyen kapatıldı
  assert.equal(failing.closes, 0);
  assert.equal(good.isOpen, true);                                           // bulunan açık kalır
  assert.equal(later.opens, 0);                                              // sonrakiler denenmedi
  assert.ok(good.writes.every(w => N.toHex(w) === 'ff0100010002000403'));    // yalnız GET_DEV_INFO
  await r.link.close();
  assert.equal(good.closes, 1);
});

test('Otomatik bul: son çalışan port önce denenir; hiçbiri yanıt vermezse hepsi kapatılır ve açıklama üretilir', async () => {
  const a = fakePort({ behavior: 'silent', name: 'A' });
  const b = fakePort({ name: 'B' });
  const order = [];
  const r = await N.findRadioPort([a, b], { preferred: b, probeMs: 150, onAttempt: p => order.push(p.name) });
  assert.deepEqual(order, ['B']);
  assert.equal(r.port, b);
  assert.equal(a.opens, 0);
  await r.link.close();

  const x = fakePort({ behavior: 'silent', name: 'X', info: { bluetoothServiceClassId: 'spp' } });
  const y = fakePort({ behavior: 'openfail', name: 'Y' });
  const none = await N.findRadioPort([x, y], { probeMs: 100 });
  assert.equal(none.found, false);
  assert.equal(x.isOpen, false);
  const ex = N.explainAutoFind(none.tried);
  assert.equal(ex.kind, 'autofail');
  assert.match(ex.detail, /1\. Bluetooth seri .*: açıldı ama telsiz yanıt vermedi/);
  assert.match(ex.detail, /2\. seri port .*: açılamadı \(Failed to open serial port\.\)/);
  assert.equal((await N.findRadioPort([], {})).found, false);
});

test('Otomatik bul: tercih edilen port listede yoksa sıra bozulmaz', async () => {
  const a = fakePort({ name: 'A' }), ghost = fakePort({ name: 'G' });
  const r = await N.findRadioPort([a], { preferred: ghost, probeMs: 150 });
  assert.equal(r.port, a);
  assert.equal(ghost.opens, 0);
  await r.link.close();
});

test('bağlantıyı yenile: yalnız açık kalmış portlar kapatılır, kilitli olanlar failed sayılır', async () => {
  const open = fakePort(); await open.open();
  const closed = fakePort();
  const locked = fakePort(); await locked.open(); locked.readable.getReader();   // kilitli akış (sızıntı gibi)
  const serial = { getPorts: async () => [open, closed, locked] };
  const r = await N.releaseOpenPorts(serial);
  assert.deepEqual(r, { total: 3, closed: 1, failed: 1 });
  assert.equal(open.closes, 1);
  assert.equal(closed.closes, 0);
  assert.equal(locked.closes, 0);
  assert.deepEqual(await N.releaseOpenPorts({ getPorts: async () => [] }), { total: 0, closed: 0, failed: 0 });
});

test('iki sekme: biri bağlıyken diğeri uyarı alır, "kapat" isteği bağlantıyı kapatır', async () => {
  const events = { b: [], closeReq: 0 };
  const A = N.createTabCoordinator({ id: 'A', name: 'n76-test-1', onCloseRequest: async () => { events.closeReq++; A.setConnected(false); } });
  A.setConnected(true);
  await sleep(30);
  // B sonradan açılır, ping atar; A bağlı olduğunu duyurur
  const B = N.createTabCoordinator({ id: 'B', name: 'n76-test-1', onOthers: v => events.b.push(v) });
  await sleep(50);
  assert.deepEqual(events.b, [true]);
  assert.equal(B.othersConnected(), true);
  assert.equal(A.othersConnected(), false);
  // bağlı olmayan B kapat isteği gönderir → A kapatır, B uyarısı kalkar
  B.requestClose();
  await sleep(50);
  assert.equal(events.closeReq, 1);
  assert.deepEqual(events.b, [true, false]);
  assert.equal(B.othersConnected(), false);
  // bağlı olmayan sekme kapat isteğini yok sayar
  A.requestClose(); await sleep(30);
  assert.equal(events.closeReq, 1);
  // B bağlanınca A uyarı alır; B sekmesi kapanınca uyarı kalkar
  const seenA = [];
  const A2 = N.createTabCoordinator({ id: 'A2', name: 'n76-test-1', onOthers: v => seenA.push(v) });
  B.setConnected(true); await sleep(30);
  assert.equal(A2.othersConnected(), true);
  B.close(); await sleep(30);
  assert.equal(A2.othersConnected(), false);
  assert.deepEqual(seenA.slice(-2), [true, false]);
  A.close(); A2.close();
});

test('sekme koordinasyonu: BroadcastChannel yoksa null, ve farklı kanal adındaki sekmeler birbirini görmez', async () => {
  const broken = N.createTabCoordinator({ BroadcastChannel: function () { throw new Error('yok'); } });
  assert.equal(broken, null);
  const seen = [];
  const A = N.createTabCoordinator({ id: 'a', name: 'kanal-1' });
  const B = N.createTabCoordinator({ id: 'b', name: 'kanal-2', onOthers: v => seen.push(v) });
  A.setConnected(true); await sleep(30);
  assert.deepEqual(seen, []);
  A.close(); B.close();
});

test('"başka programda açık" açıklaması Chrome sekmesini ve pencereyi açıkça söyler', () => {
  const i = N.explainPortError(Object.assign(new Error('Failed to open serial port.'), { name: 'NetworkError' }), 'open');
  assert.match(i.causes[0], /Chrome'un başka bir sekmesinde\/penceresinde açık olabilir/);
  assert.match(i.causes[0], /Chrome'u tamamen kapatıp açın/);
  assert.match(i.causes[0], /Bağlantıyı yenile/);
});

/* ---- ASCII çerçeve/şekil şablonları ---- */

const TPL_SAMPLES = ['TA2BI', 'TA2BI\nMURAT OZ', 'TA2BI\nMURAT OZ\ndard81.org.tr'];

test('şablonlar: altı şablon var, her biri yalnız yazdırılabilir ASCII üretir', () => {
  assert.deepEqual(N.BOOT_TEMPLATES.map(t => t.id), ['star', 'double', 'bracket', 'arrow', 'fancy', 'card']);
  assert.equal(N.TEMPLATE_MAX_LINES, 3);
  for (const t of N.BOOT_TEMPLATES) for (const s of TPL_SAMPLES) {
    const r = N.applyBootTemplate(t.id, s);
    if (r.ok) assert.match(r.text, /^[\x20-\x7e\n]+$/, t.id);
  }
});

test('şablonlar: örnek metinlerin çıktısı validateBootMessage\'dan geçer ya da anlamlı hata verir', () => {
  for (const t of N.BOOT_TEMPLATES) for (const s of TPL_SAMPLES) {
    const r = N.applyBootTemplate(t.id, s);
    if (r.ok) {
      const v = N.validateBootMessage(r.text);
      assert.equal(v.ok, true, t.id + ' ' + JSON.stringify(s));
      assert.equal(r.bayt, r.text.length);
      assert.ok(v.satirlar.every(l => l.px <= 150) && v.satirlar.length <= 5 && r.text.length <= 50);
    } else {
      assert.equal(r.text, s, 'başarısızsa metin değişmez');
      assert.ok(r.hatalar.length >= 1 && r.hatalar.every(h => typeof h === 'string' && h.length > 10), t.id);
    }
  }
});

test('şablonlar: tam çıktılar', () => {
  const g = (id, s) => N.applyBootTemplate(id, s);
  assert.equal(g('star', 'TA2BI').text, '*********\n* TA2BI *\n*********');
  assert.equal(g('double', 'TA2BI\nMURAT OZ').text, '=========\nTA2BI\nMURAT OZ\n=========');
  assert.equal(g('bracket', 'TA2BI\nMURAT OZ').text, '[ TA2BI ]\n[ MURAT OZ ]');
  assert.equal(g('arrow', 'TA2BI').text, '>>> TA2BI <<<');
  assert.equal(g('fancy', 'TA2BI\nMURAT OZ').text, '~ TA2BI ~\n~ MURAT OZ ~');
  assert.equal(g('card', 'TA2BI\nMURAT OZ\ndard81.org.tr').text, 'TA2BI\n-------------\nMURAT OZ\ndard81.org.tr');
  // fazladan boşluk ve boş satırlar atılır
  assert.equal(g('bracket', '  TA2BI  \n\n  MURAT OZ ').text, '[ TA2BI ]\n[ MURAT OZ ]');
});

test('şablonlar: kenarlık genişliği metin satırlarının en genişine ±8 px yakın', () => {
  for (const s of TPL_SAMPLES) {
    for (const [id, plain] of [['star', false], ['double', true], ['card', true]]) {
      const r = N.applyBootTemplate(id, s);
      if (!r.ok) continue;
      const lines = r.text.split('\n');
      const border = lines.filter(l => /^([*=-])\1*$/.test(l));
      const body = lines.filter(l => !/^([*=-])\1*$/.test(l));
      assert.ok(border.length >= 1, id);
      const target = Math.max(...body.map(N.textWidthPx));
      for (const b of border) assert.ok(Math.abs(N.textWidthPx(b) - target) <= 8, `${id} ${JSON.stringify(s)}: ${N.textWidthPx(b)} vs ${target}`);
    }
  }
  // sınır karakter genişlikleri (tablodan)
  assert.deepEqual(['*', '=', '-', '~', '>', '<', '[', ']'].map(N.charWidthPx), [7, 7, 7, 8, 7, 7, 7, 7]);
  // geniş metin: kenarlık yine ±8 içinde
  const wide = N.applyBootTemplate('double', 'W'.repeat(10) + '\n' + 'MAVI');
  assert.equal(wide.ok, true);
  const lines = wide.text.split('\n');
  assert.ok(Math.abs(N.textWidthPx(lines[0]) - 100) <= 8);
});

test('şablonlar: 50 bayt aşımı ve piksel aşımı reddedilir, gereken bayt/piksel söylenir, metin değişmez', () => {
  const s = 'TA2BI\nMURAT OZ\ndard81.org.tr';
  const star = N.applyBootTemplate('star', s);
  assert.equal(star.ok, false);
  assert.equal(star.text, s);
  assert.match(star.hatalar[0], /Bu şablon 74 bayt gerektiriyor \(en çok 50\): metni en az 24 bayt kısaltın/);
  const dbl = N.applyBootTemplate('double', s);
  assert.equal(dbl.ok, false);
  assert.match(dbl.hatalar.join('|'), /56 bayt gerektiriyor.*en az 6 bayt/);
  // piksel aşımı: metin kendi başına 150'ye yakın, çerçeve taşırır
  const px = N.applyBootTemplate('star', 'i'.repeat(28));      // 140 px + 22 = 162 px
  assert.equal(px.ok, false);
  assert.match(px.hatalar.join('|'), /2\. satır 162 px gerektiriyor \(en çok 150 px\)/);
  // Türkçe karakter, çok satır, boş metin, tek satırlı kart, bilinmeyen şablon
  assert.match(N.applyBootTemplate('bracket', 'Türkçe').hatalar[0], /ASCII/);
  assert.match(N.applyBootTemplate('bracket', 'a\nb\nc\nd').hatalar[0], /en çok 3 satırlı.*4 satır/);
  assert.match(N.applyBootTemplate('bracket', '  \n ').hatalar[0], /Önce mesaj metnini yazın/);
  assert.match(N.applyBootTemplate('card', 'TA2BI').hatalar[0], /en az 2 satır/);
  assert.match(N.applyBootTemplate('yok', 'A').hatalar[0], /Bilinmeyen/);
});

test('şablon çıktısı gerçek yazma yoluyla da geçerli: SET_MSG yükü ve sahte telsizde gidiş-dönüş', async () => {
  const r = N.applyBootTemplate('bracket', 'TA2BI\nMURAT OZ');
  assert.equal(r.ok, true);
  const { sim, radio } = session({ msg: 'ESKI' });
  await radio.getMsg();
  const back = await radio.setMsg(r.text);
  assert.equal(back.text, '[ TA2BI ]\n[ MURAT OZ ]');
  assert.equal(sim.msg, back.text);
  // şablon yalnız metni düzenler: şablon uygulamak telsize hiçbir şey göndermez
  const before = sim.writes.length;
  N.applyBootTemplate('star', 'TA2BI');
  assert.equal(sim.writes.length, before);
});

test('şablon geri al: tek adım, başarısız uygulama geri al durumunu değiştirmez', () => {
  const s = N.createTemplateSession();
  assert.equal(s.canUndo(), false);
  assert.equal(s.undo(), null);
  const a = s.apply('bracket', 'TA2BI');
  assert.equal(a.ok, true);
  assert.equal(s.canUndo(), true);
  const bad = s.apply('star', 'TA2BI\nMURAT OZ\ndard81.org.tr');      // sığmaz
  assert.equal(bad.ok, false);
  assert.equal(s.undo(), 'TA2BI');                                    // önceki başarılı uygulamanın öncesi
  assert.equal(s.canUndo(), false);                                   // tek adım
  assert.equal(s.undo(), null);
  s.apply('arrow', 'A\nB'); s.apply('fancy', '>>> A <<<\n>>> B <<<');
  assert.equal(s.undo(), '>>> A <<<\n>>> B <<<');                     // en son uygulamanın öncesi
});
