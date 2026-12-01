'use strict';

/**
 * Voice entry: a dictated note becomes a draft, and only a confirmation makes
 * it money.
 *
 * Two outside services sit in this path -- one hears the audio, one reads the
 * transcript -- and neither is trusted with anything. The rules pinned here:
 *
 *   - nothing is written until the owner presses "Tasdiqlash";
 *   - a confirmation is written once, however many times the button is
 *     pressed or Telegram re-delivers it;
 *   - what a model answers is checked before it is offered: an object that is
 *     not a configured tenant, or an amount that is not a positive number, is
 *     shown as a problem and cannot be confirmed;
 *   - the same authorization gates as /yangi apply, to the voice message and
 *     to the button;
 *   - the two API keys are write-only settings: never returned, never logged.
 */

const test = require('node:test');
const assert = require('node:assert');
const { loadScript, readJsonOutput, postEvent, currentPeriodKey } = require('./gas-harness');

const ADMIN_KEY = 'voice-admin-key';
const BOT_TOKEN = '123456789:AAFakeTokenForTestsOnly_0123456789abcd';
const ANTHROPIC_KEY = 'sk-ant-api03-FakeKeyForTestsOnly_0123456789abcdef';
const GEMINI_KEY = 'fake-gemini-key-for-tests_0123456789';
const OWNER_ID = 111222333;
const INTRUDER_ID = 999888777;
const PERIOD = currentPeriodKey();

// "OggS" and a few bytes that are not valid UTF-8: a file read as text would
// not come back as these.
const VOICE_BYTES = [79, 103, 103, 83, -1, -128, 0, 127, -56];
const VOICE_BASE64 = Buffer.from(VOICE_BYTES.map(b => b & 0xff)).toString('base64');

const LEDGER_HEADER = [
  'ID', 'Request_ID', 'Created_At', 'Updated_At', 'Created_By', 'Source', 'Period',
  'Tenant', 'Type', 'Amount', 'Currency', 'Rate_Buy', 'Rate_Sell', 'Rate_Used',
  'Rate_Type', 'Amount_UZS', 'Method', 'Comment', 'Status', 'Related_ID',
  'Telegram_Msg_ID', 'Schema_Version', 'Entry_Group_ID', 'Entry_Kind'
];

const TENANTS = [
  { name: 'Apteka', defaultRent: 1000000, currency: 'UZS', active: true },
  { name: 'Alisher Salon', defaultRent: 500, currency: 'USD', active: true }
];

const json = (body, code = 200) => ({
  getResponseCode: () => code,
  getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body))
});

/** What the reader answers: the first text block is the schema's JSON. */
function claudeAnswer(entries, note = '', extra = {}) {
  return json(Object.assign({
    type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: JSON.stringify({ entries, note }) }
    ]
  }, extra));
}

/** What the listener answers, in the Interactions API's shape. */
function geminiAnswer(text) {
  return json({
    id: 'interaction_1', status: 'completed',
    steps: [
      { type: 'thought', summary: [] },
      { type: 'model_output', content: [{ type: 'text', text }] }
    ]
  });
}

const rentEntry = (overrides = {}) => Object.assign({
  type: 'Income', object: 'Alisher Salon', amount: 500, currency: 'USD',
  method: 'Naqd', period: PERIOD, comment: 'ijara'
}, overrides);

/**
 * A backend with both keys stored and both services stubbed. `script` holds
 * what each answers; a function is called with the request.
 */
function boot(options = {}) {
  const script = Object.assign({
    gemini: geminiAnswer('Alisherdan besh yuz dollar ijara oldim'),
    claude: claudeAnswer([rentEntry()]),
    telegram: {}
  }, options.script || {});
  const pick = (answer, url, params) => (typeof answer === 'function' ? answer(url, params) : answer);

  const gas = loadScript({
    properties: Object.assign({
      OMAD_ADMIN_KEY: ADMIN_KEY,
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_AUTHORIZED_USER_ID: String(OWNER_ID),
      TELEGRAM_GROUP_CHAT_ID: '-1001234567890',
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      VOICE_STT_API_KEY: GEMINI_KEY
    }, options.properties || {}),
    sheets: {
      System_Config: [
        ['Omad_Rates', JSON.stringify({ [PERIOD]: { buy: 12000, sell: 12500 } })],
        ['Omad_Tenants', JSON.stringify(options.tenants || TENANTS)],
        ['Omad_Active_Transactions_Sheet', 'Omad_Transactions_V2']
      ],
      Omad_Transactions_V2: [LEDGER_HEADER]
    },
    fetch: (url, params) => {
      if (url.indexOf('generativelanguage.googleapis.com') !== -1) return pick(script.gemini, url, params);
      if (url.indexOf('api.anthropic.com') !== -1) return pick(script.claude, url, params);
      if (url.indexOf('api.telegram.org/file/') !== -1) {
        // Telegram serves a voice file as a plain byte stream.
        return {
          getResponseCode: () => 200, getContentText: () => '', getContent: () => VOICE_BYTES.slice(),
          getHeaders: () => ({ 'Content-Type': 'application/octet-stream' })
        };
      }
      if (url.indexOf('/getFile') !== -1) return json({ ok: true, result: { file_path: 'voice/file_7.oga' } });
      const method = url.split('/').pop();
      if (script.telegram[method]) return pick(script.telegram[method], url, params);
      return json({ ok: true, result: { message_id: 555 } });
    }
  });
  gas.__script = script;
  return gas;
}

let updateSeq = 0;

function voiceUpdate(fromId = OWNER_ID, overrides = {}) {
  updateSeq += 1;
  return {
    message: Object.assign({
      message_id: 1000 + updateSeq,
      chat: { id: fromId, type: 'private' },
      from: { id: fromId },
      voice: { file_id: 'voice-file-id', duration: 6, mime_type: 'audio/ogg', file_size: 9 }
    }, overrides)
  };
}

function textUpdate(text, fromId = OWNER_ID) {
  updateSeq += 1;
  return { message: { message_id: 1000 + updateSeq, chat: { id: fromId, type: 'private' }, from: { id: fromId }, text } };
}

/** `shown` is the text the card under the button carries, as Telegram reports it back. */
function press(gas, data, fromId = OWNER_ID, shown = '') {
  return gas.doPost(postEvent({
    callback_query: {
      id: 'cb1', from: { id: fromId }, data,
      message: { message_id: 555, chat: { id: fromId, type: 'private' }, text: shown }
    }
  }));
}

function post(gas, body) {
  return readJsonOutput(gas.doPost(postEvent(Object.assign({ adminKey: ADMIN_KEY }, body))));
}

function transactions(gas) {
  return gas.__spreadsheet.getSheetByName('Omad_Transactions_V2')
    .getDataRange().getValues().slice(1).filter(r => r[0]).map(r => {
      const out = {};
      LEDGER_HEADER.forEach((name, i) => { out[name] = r[i]; });
      return out;
    });
}

const callsTo = (gas, fragment) => gas.__fetchCalls.filter(c => c.url.indexOf(fragment) !== -1);
const bodyOf = call => JSON.parse(call.params.payload);
const edits = gas => callsTo(gas, '/editMessageText').map(bodyOf);
const lastEdit = gas => edits(gas).pop();
const buttons = edit => (((edit || {}).reply_markup || {}).inline_keyboard || []).reduce((all, row) => all.concat(row), []);
const draftKeys = gas => Object.keys(gas.__cache).filter(k => k.indexOf('vdraft_') === 0);

/** Sends a voice message and returns the card it produced. */
function dictate(gas, update) {
  gas.doPost(postEvent(update || voiceUpdate()));
  return lastEdit(gas);
}

// ------------------------------------------------------- the Telegram path

test('a voice message becomes a confirmation card and writes nothing', () => {
  const gas = boot();
  const card = dictate(gas);

  assert.strictEqual(transactions(gas).length, 0, 'a draft is not a transaction');
  assert.ok(gas.__sentMessages.some(m => m.text.includes('aniqlanmoqda')), 'the owner is told it was received');

  assert.ok(card.text.includes('Tasdiqlang'));
  assert.ok(card.text.includes('hali hech narsa saqlanmadi'));
  assert.ok(card.text.includes('Alisherdan besh yuz dollar ijara oldim'), 'the words that were heard are shown');
  assert.ok(card.text.includes('Kirim') && card.text.includes('Alisher Salon'));
  assert.ok(card.text.includes('500 USD') && card.text.includes('Naqd'));
  assert.ok(card.text.includes('ijara'));
  assert.strictEqual(card.parse_mode, 'HTML');

  const [confirm, cancel] = buttons(card);
  assert.match(confirm.callback_data, /^bot_ov_ok:[a-f0-9]{32}$/);
  assert.match(cancel.callback_data, /^bot_ov_no:[a-f0-9]{32}$/);
  assert.ok(confirm.callback_data.length <= 64, 'Telegram limits callback data to 64 bytes');
  assert.strictEqual(draftKeys(gas).length, 1);
});

test('the audio reaches the listener byte for byte, and the keys travel only in headers', () => {
  const gas = boot();
  dictate(gas);

  const [stt] = callsTo(gas, 'generativelanguage.googleapis.com');
  assert.ok(stt.url.endsWith('/v1beta/interactions'));
  assert.strictEqual(stt.params.headers['x-goog-api-key'], GEMINI_KEY);
  assert.ok(!stt.url.includes(GEMINI_KEY), 'a key in a URL ends up in logs');
  const sttBody = bodyOf(stt);
  assert.strictEqual(sttBody.model, 'gemini-3.8-flash');
  assert.strictEqual(sttBody.store, false, 'the recording is not kept by the service');
  const audio = sttBody.input.find(part => part.type === 'audio');
  assert.strictEqual(audio.data, VOICE_BASE64);
  assert.strictEqual(audio.mime_type, 'audio/ogg');
  assert.ok(sttBody.input.find(part => part.type === 'text').text.includes('Alisher Salon'),
    'the listener is given the names it may hear');

  const [parse] = callsTo(gas, 'api.anthropic.com');
  assert.ok(parse.url.endsWith('/v1/messages'));
  assert.strictEqual(parse.params.headers['x-api-key'], ANTHROPIC_KEY);
  assert.ok(parse.params.headers['anthropic-version']);
  const parseBody = bodyOf(parse);
  assert.strictEqual(parseBody.model, 'claude-sonnet-5-5');
  assert.strictEqual(parseBody.output_config.format.type, 'json_schema');
  assert.strictEqual(parseBody.output_config.format.schema.additionalProperties, false);
  assert.ok(!('temperature' in parseBody) && !('thinking' in parseBody) && !('tools' in parseBody),
    'the reader is given no tool: it cannot write anything');
  const prompt = parseBody.messages[0].content;
  assert.ok(prompt.includes('"Apteka"') && prompt.includes('"Alisher Salon"'));
  assert.ok(prompt.includes(PERIOD));
  assert.ok(prompt.includes('Alisherdan besh yuz dollar ijara oldim'));
});

test('confirming writes the entry once, through the bulk path', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);

  press(gas, confirm.callback_data);

  const rows = transactions(gas);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].Tenant, 'Alisher Salon');
  assert.strictEqual(rows[0].Type, 'Income');
  assert.strictEqual(Number(rows[0].Amount), 500);
  assert.strictEqual(rows[0].Currency, 'USD');
  assert.strictEqual(rows[0].Method, 'Naqd');
  assert.strictEqual(rows[0].Period, PERIOD);
  assert.strictEqual(rows[0].Comment, 'ijara');
  assert.strictEqual(rows[0].Source, 'Telegram');
  assert.strictEqual(rows[0].Created_By, 'telegram_voice');
  assert.strictEqual(Number(rows[0].Rate_Used), 12500, 'an income in dollars is frozen at the sell rate, by the ledger');
  assert.strictEqual(Number(rows[0].Amount_UZS), 6250000);
  assert.ok(String(rows[0].Request_ID).indexOf('tgv_' + OWNER_ID + '_') === 0);

  const saved = lastEdit(gas);
  assert.ok(saved.text.includes('Saqlandi'));
  assert.strictEqual(buttons(saved).length, 0, 'a saved card has no buttons left');
});

test('pressing twice, or Telegram delivering the press twice, saves once', () => {
  const gas = boot();
  const [confirm] = buttons(dictate(gas));

  press(gas, confirm.callback_data);
  press(gas, confirm.callback_data);
  // The state the card keeps is a convenience; the request id is the guarantee.
  draftKeys(gas).forEach(key => {
    const draft = JSON.parse(gas.__cache[key]);
    draft.state = 'pending';
    gas.__cache[key] = JSON.stringify(draft);
  });
  press(gas, confirm.callback_data);

  assert.strictEqual(transactions(gas).length, 1);
});

test('a press on a card that already says "saved" asks Telegram for nothing', () => {
  const gas = boot();
  const [confirm, cancel] = buttons(dictate(gas));
  press(gas, confirm.callback_data);
  const saved = lastEdit(gas);
  const editsBefore = edits(gas).length;

  // Telegram hands the card's own text back with the press, without the markup.
  const shown = saved.text.replace(/<[^>]+>/g, '');
  press(gas, confirm.callback_data, OWNER_ID, shown);
  press(gas, cancel.callback_data, OWNER_ID, shown);

  assert.strictEqual(edits(gas).length, editsBefore, 'the same text is not sent again');
  assert.strictEqual(transactions(gas).length, 1, 'and a saved card is neither saved twice nor cancelled');
  assert.strictEqual(draftKeys(gas).length, 1);
});

test('a card whose first confirmation was cut short is finished by the second', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);
  press(gas, confirm.callback_data);
  const editsBefore = edits(gas).length;

  // The rows are in, but the card on the owner's screen still asks.
  press(gas, confirm.callback_data, OWNER_ID, card.text.replace(/<[^>]+>/g, ''));

  assert.strictEqual(edits(gas).length, editsBefore + 1);
  assert.ok(lastEdit(gas).text.includes('Saqlandi'));
  assert.strictEqual(transactions(gas).length, 1);
});

const plain = text => text.replace(/<[^>]+>/g, '');
const sends = gas => callsTo(gas, '/sendMessage').map(bodyOf);
/** Puts the one stored draft into `state`, as a confirmation that is (or was) writing would have. */
function setDraft(gas, patch) {
  const [key] = draftKeys(gas);
  gas.__cache[key] = JSON.stringify(Object.assign(JSON.parse(gas.__cache[key]), patch));
}

test('"cancel" pressed while the confirmation is writing cancels nothing and says so', () => {
  const gas = boot();
  const card = dictate(gas);
  const [, cancel] = buttons(card);
  setDraft(gas, { state: 'saving', savingAt: Date.now() });
  const editsBefore = edits(gas).length;

  press(gas, cancel.callback_data, OWNER_ID, plain(card.text));

  assert.strictEqual(edits(gas).length, editsBefore, 'the card is left for the confirmation to redraw');
  assert.ok(sends(gas).pop().text.includes('hozir saqlanmoqda'));
  assert.strictEqual(draftKeys(gas).length, 1, 'the draft the confirmation is saving is still there');
  assert.ok(!edits(gas).some(edit => edit.text.includes('Bekor qilindi')), 'and nobody was told it was cancelled');
});

test('a confirmation that died is not a lock: the ledger says whether it wrote', () => {
  const longAgo = Date.now() - 8 * 60 * 1000;

  // It died before writing: the draft can be cancelled after all.
  const unwritten = boot();
  const first = dictate(unwritten);
  setDraft(unwritten, { state: 'saving', savingAt: longAgo });
  press(unwritten, buttons(first)[1].callback_data, OWNER_ID, plain(first.text));
  assert.ok(lastEdit(unwritten).text.includes('Bekor qilindi'));
  assert.strictEqual(transactions(unwritten).length, 0);

  // It wrote and died before saying so: "cancel" finds the rows and shows them saved.
  const written = boot();
  const second = dictate(written);
  press(written, buttons(second)[0].callback_data);
  setDraft(written, { state: 'saving', savingAt: longAgo });
  press(written, buttons(second)[1].callback_data, OWNER_ID, plain(second.text));
  assert.ok(lastEdit(written).text.includes('Saqlandi'));
  assert.ok(!lastEdit(written).text.includes('Bekor qilindi'));
  assert.strictEqual(transactions(written).length, 1);
  assert.strictEqual(JSON.parse(written.__cache[draftKeys(written)[0]]).state, 'saved');
});

test('a card whose draft is gone is not told "nothing was saved" when the ledger says otherwise', () => {
  const gas = boot();
  const card = dictate(gas);
  press(gas, buttons(card)[0].callback_data);
  // The cache dropped the draft; the old card, never redrawn, still has its button.
  draftKeys(gas).forEach(key => { delete gas.__cache[key]; });

  press(gas, buttons(card)[0].callback_data, OWNER_ID, plain(card.text));

  assert.ok(lastEdit(gas).text.includes('allaqachon saqlangan'));
  assert.ok(!lastEdit(gas).text.includes('qayta yuboring'), 'dictating it again would book it twice');
  assert.strictEqual(transactions(gas).length, 1);
});

test('a save that threw is "unknown", and the next press is the same submission', () => {
  const gas = boot();
  const card = dictate(gas);
  const write = gas.createTransactionBulk_;
  // The rows go in, and the answer is lost on the way back.
  gas.createTransactionBulk_ = (doc, payload) => { write(doc, payload); throw new Error('timeout after the write'); };
  press(gas, buttons(card)[0].callback_data);

  const unsure = lastEdit(gas);
  assert.ok(unsure.text.includes("Saqlangani noma'lum"));
  assert.ok(!unsure.text.includes('Saqlanmadi:'), 'it does not claim the write failed');
  assert.strictEqual(buttons(unsure).length, 2);

  gas.createTransactionBulk_ = write;
  press(gas, buttons(unsure)[0].callback_data, OWNER_ID, plain(unsure.text));
  assert.ok(lastEdit(gas).text.includes('Saqlandi'));
  // Whether the first attempt queued its report is not known: it is not promised.
  assert.ok(lastEdit(gas).text.includes('Avvalgi urinishda saqlangan'), lastEdit(gas).text);
  assert.ok(!lastEdit(gas).text.includes('hisobot alohida yuboriladi'));
  assert.strictEqual(transactions(gas).length, 1);
});

/** Leaves only the first tenant configured, as if the second were removed after the card was made. */
function removeSecondTenant(gas) {
  const config = gas.__spreadsheet.getSheetByName('System_Config');
  const values = config.getDataRange().getValues();
  const row = values.findIndex(r => r[0] === 'Omad_Tenants');
  config.getRange(row + 1, 2).setValue(JSON.stringify([TENANTS[0]]));
}

test('a confirmation let through beside one still writing cannot give that one\'s claim back', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm, cancel] = buttons(card);
  // The first press holds the claim and is still writing when the second comes.
  setDraft(gas, { state: 'saving', savingAt: Date.now(), savingBy: 'the-first-press' });
  removeSecondTenant(gas);

  const editsBefore = edits(gas).length;
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  assert.strictEqual(transactions(gas).length, 0, 'the second press was refused');
  // And it says nothing on the card: the first press may be writing, and its
  // outcome is the card's. A "Saqlanmadi" drawn now could land after a "saved".
  assert.strictEqual(edits(gas).length, editsBefore);
  const draft = JSON.parse(gas.__cache[draftKeys(gas)[0]]);
  assert.strictEqual(draft.state, 'saving', 'and the first press still holds its claim');
  assert.strictEqual(draft.savingBy, 'the-first-press');

  // So "cancel" still cannot pull the draft out from under the first press.
  press(gas, cancel.callback_data, OWNER_ID, plain(card.text));
  assert.ok(sends(gas).pop().text.includes('hozir saqlanmoqda'));
  assert.strictEqual(draftKeys(gas).length, 1);
});

test('a press refused over rows an earlier attempt already wrote says they are saved', () => {
  const gas = boot();
  const card = dictate(gas);
  const write = gas.createTransactionBulk_;
  gas.createTransactionBulk_ = (doc, payload) => { write(doc, payload); throw new Error('timeout after the write'); };
  press(gas, buttons(card)[0].callback_data);
  gas.createTransactionBulk_ = write;
  const unsure = lastEdit(gas);

  // The bulk checks the entries before it looks for its own rows: this retry
  // is refused although the first attempt is in the ledger.
  removeSecondTenant(gas);
  press(gas, buttons(unsure)[0].callback_data, OWNER_ID, plain(unsure.text));

  const after = lastEdit(gas);
  assert.ok(after.text.includes('Saqlandi'), after.text);
  assert.ok(after.text.includes('Avvalgi urinishda saqlangan'));
  assert.ok(!after.text.includes('Saqlanmadi'));
  assert.strictEqual(buttons(after).length, 0);
  assert.strictEqual(transactions(gas).length, 1);
  assert.strictEqual(JSON.parse(gas.__cache[draftKeys(gas)[0]]).state, 'saved');
});

test('a card whose draft is gone and whose rows are not in the ledger is settled: nothing saved, and it stays so', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);
  const write = gas.createTransactionBulk_;
  // This press has claimed the draft and is on its way to the ledger when the
  // draft is lost and another press settles the card (what a press on a card
  // whose draft is gone does, in its own execution).
  gas.createTransactionBulk_ = (doc, payload) => {
    draftKeys(gas).forEach(key => { delete gas.__cache[key]; });
    assert.strictEqual(gas.voiceSettleExpired_(doc, payload.requestId), false);
    return write(doc, payload);
  };
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  gas.createTransactionBulk_ = write;
  assert.strictEqual(transactions(gas).length, 0, 'the press that was on its way was refused when it got there');
  assert.ok(!edits(gas).some(edit => /Saqlanmadi:|Saqlandi/.test(edit.text)), 'and it redrew nothing');

  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  const text = lastEdit(gas).text;
  assert.ok(text.includes('hech narsa saqlanmagan va endi saqlanmaydi'), text);
  assert.ok(text.includes('yangiroq kartasi') && text.includes('qayta yuboring'), text);
  assert.ok(text.indexOf('yangiroq kartasi') < text.indexOf('qayta yuboring'), 'a newer card of the note comes before a resend');
  assert.strictEqual(buttons(lastEdit(gas)).length, 0);
});

test('a void outlives the cache: a confirmation that arrives after every cache entry is gone is still refused', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);
  const write = gas.createTransactionBulk_;
  gas.createTransactionBulk_ = (doc, payload) => {
    draftKeys(gas).forEach(key => { delete gas.__cache[key]; });
    assert.strictEqual(gas.voiceSettleExpired_(doc, payload.requestId), false);
    // The cache forgets everything before this press reaches the ledger.
    Object.keys(gas.__cache).forEach(key => { delete gas.__cache[key]; });
    return write(doc, payload);
  };
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  gas.createTransactionBulk_ = write;
  assert.strictEqual(transactions(gas).length, 0);
});

test('a void made by one runtime is seen by the other, both ways', () => {
  // Under `npm run test:edge`, post() is answered by the Edge function and the
  // direct calls by Apps Script: the void is a record in the store they share.
  const gas = boot();
  const draft = post(gas, { action: 'voice_parse_entry', text: 'Alisherdan besh yuz dollar ijara oldim' });
  const payload = requestId => ({ requestId, source: 'Web', createdBy: 'tester', entries: draft.entries });
  const here = () => { gas.resetRequestMemos_(); return gas.appDoc_(); };

  const first = 'wv_1764400000002_aaa111';
  assert.strictEqual(gas.checkVoiceSave_(here(), { requestId: first }).saved, false);
  const late = post(gas, Object.assign({ action: 'create_transaction_bulk' }, payload(first)));
  assert.strictEqual(late.code, 'bulk_request_void');

  const second = 'wv_1764400000003_bbb222';
  assert.strictEqual(post(gas, { action: 'check_voice_save', requestId: second }).saved, false);
  assert.strictEqual(gas.createTransactionBulk_(here(), payload(second)).code, 'bulk_request_void');
  assert.strictEqual(transactions(gas).length, 0);
});

test('a card that cannot be settled keeps its buttons and does not say "send it again"', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);
  draftKeys(gas).forEach(key => { delete gas.__cache[key]; });
  const lookup = gas.voiceDraftWasSaved_;
  gas.voiceDraftWasSaved_ = () => { throw new Error('ledger unreadable'); };
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  gas.voiceDraftWasSaved_ = lookup;

  const unsettled = lastEdit(gas);
  assert.ok(unsettled.text.includes('qayta yubormang'), unsettled.text);
  assert.ok(!unsettled.text.includes('qayta yuboring'));
  assert.strictEqual(buttons(unsettled).length, 2, 'the next press asks again');

  press(gas, buttons(unsettled)[0].callback_data, OWNER_ID, plain(unsettled.text));
  assert.ok(lastEdit(gas).text.includes('endi saqlanmaydi'));
  assert.strictEqual(transactions(gas).length, 0);
});

test('the void record stays small without ever dropping a void in force: a full record refuses the next one', () => {
  const gas = boot();
  gas.resetRequestMemos_();
  const doc = gas.appDoc_();
  const sheet = doc.getSheetByName('System_Config');
  const config = () => JSON.parse(gas.getConfig(sheet, 'Voice_Voided_Requests'));
  const id = i => 'wv_1764400000000_n' + String(i).padStart(4, '0');

  // Voids that have run out make room: they go when the next one is written.
  const ranOut = {};
  for (let i = 0; i < gas.BULK_VOID_MAX; i++) ranOut['wv_1764300000000_old' + String(i).padStart(4, '0')] = Date.now() - 1000;
  gas.setConfig(sheet, 'Voice_Voided_Requests', JSON.stringify(ranOut));
  gas.voidBulkRequest_(doc, id(0));
  assert.deepStrictEqual(Object.keys(config()), [id(0)]);

  for (let i = 1; i < gas.BULK_VOID_MAX; i++) gas.voidBulkRequest_(doc, id(i));
  // Full of voids still in force: the next is refused, and none is dropped.
  assert.throws(() => gas.voidBulkRequest_(doc, id(gas.BULK_VOID_MAX)), /to'la/);
  assert.strictEqual(Object.keys(config()).length, gas.BULK_VOID_MAX);
  assert.strictEqual(gas.bulkRequestVoided_(doc, id(0)), true, 'the oldest still in force stays');
  assert.strictEqual(gas.bulkRequestVoided_(doc, id(gas.BULK_VOID_MAX)), false);
  // One already in the record can be given again: the record does not grow.
  gas.voidBulkRequest_(doc, id(0));
  assert.strictEqual(Object.keys(config()).length, gas.BULK_VOID_MAX);
  assert.strictEqual(gas.bulkRequestVoided_(doc, 'seed_1'), false, 'an ordinary bulk is never looked up');
});

test('a full void record keeps every "nothing was saved" true, and says "not known" instead of a new one', () => {
  const gas = boot();
  const draft = post(gas, { action: 'voice_parse_entry', text: 'Alisherdan besh yuz dollar ijara oldim' });
  const save = requestId => post(gas, { action: 'create_transaction_bulk', requestId, source: 'Web', createdBy: 'tester', entries: draft.entries });

  // The page is told a lost save is not there...
  const lost = 'wv_1764400000000_lost01';
  assert.deepStrictEqual(post(gas, { action: 'check_voice_save', requestId: lost }), { status: 'success', saved: false });
  // ...then the record fills up with other voids in force before the lost save
  // arrives. (Through the page that takes many hours: its requests are throttled.)
  gas.resetRequestMemos_();
  const doc = gas.appDoc_();
  for (let i = 1; i < gas.BULK_VOID_MAX; i++) gas.voidBulkRequest_(doc, 'wv_1764400000000_fill' + String(i).padStart(4, '0'));
  const refused = post(gas, { action: 'check_voice_save', requestId: 'wv_1764400000001_more01' });
  assert.strictEqual(refused.status, 'error', 'no "not saved" that could not be kept true');

  const late = save(lost);
  assert.strictEqual(late.code, 'bulk_request_void', 'the first "not saved" is still kept');
  assert.strictEqual(transactions(gas).length, 0);

  // A Telegram card whose draft is gone is not settled either: its buttons stay, and it does not say "send it again".
  const card = dictate(gas);
  const [confirm] = buttons(card);
  draftKeys(gas).forEach(key => { delete gas.__cache[key]; });
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  const unsettled = lastEdit(gas);
  assert.ok(unsettled.text.includes('qayta yubormang'), unsettled.text);
  assert.strictEqual(buttons(unsettled).length, 2, 'the buttons stay');
  assert.strictEqual(transactions(gas).length, 0);
});

test('a confirmation on its way when the card was cancelled cannot write after "Bekor qilindi"', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm, cancel] = buttons(card);
  // The first press holds the claim; a second is let through beside it.
  setDraft(gas, { state: 'saving', savingAt: Date.now(), savingBy: 'the-first-press' });
  const write = gas.createTransactionBulk_;
  gas.createTransactionBulk_ = (doc, payload) => {
    // Before the second gets to the ledger, the first is refused and gives
    // its claim back, and the owner presses "cancel".
    gas.voiceReleaseClaim_(gas.CacheService.getScriptCache(), draftKeys(gas)[0], 'the-first-press');
    press(gas, cancel.callback_data, OWNER_ID, plain(card.text));
    return write(doc, payload);
  };
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  gas.createTransactionBulk_ = write;

  assert.ok(lastEdit(gas).text.includes('Bekor qilindi'), lastEdit(gas).text);
  assert.strictEqual(transactions(gas).length, 0);
  assert.strictEqual(draftKeys(gas).length, 0);
});

test('a void made by "Bekor qilish" holds while the record fills up, so the confirmation on its way is still refused', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm, cancel] = buttons(card);
  setDraft(gas, { state: 'saving', savingAt: Date.now(), savingBy: 'the-first-press' });
  const write = gas.createTransactionBulk_;
  let full = null;
  gas.createTransactionBulk_ = (doc, payload) => {
    // The first press gives its claim back and the owner cancels...
    gas.voiceReleaseClaim_(gas.CacheService.getScriptCache(), draftKeys(gas)[0], 'the-first-press');
    press(gas, cancel.callback_data, OWNER_ID, plain(card.text));
    // ...then other voids in force fill the record before this press gets to the ledger.
    for (let i = 1; i < gas.BULK_VOID_MAX; i++) gas.voidBulkRequest_(doc, 'wv_1764400000000_fill' + String(i).padStart(4, '0'));
    try { gas.voidBulkRequest_(doc, 'wv_1764400000001_more01'); } catch (error) { full = String(error); }
    return write(doc, payload);
  };
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  gas.createTransactionBulk_ = write;

  assert.ok(/to'la/.test(full || ''), 'the record was full: ' + full);
  assert.ok(lastEdit(gas).text.includes('Bekor qilindi'), lastEdit(gas).text);
  assert.strictEqual(transactions(gas).length, 0, 'the cancelled request was not dropped to make room');
});

test('a cancel that cannot be made to hold (a full void record) leaves the draft, and does not say "Bekor qilindi"', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm, cancel] = buttons(card);
  gas.resetRequestMemos_();
  const doc = gas.appDoc_();
  for (let i = 0; i < gas.BULK_VOID_MAX; i++) gas.voidBulkRequest_(doc, 'wv_1764400000000_fill' + String(i).padStart(4, '0'));

  const editsBefore = edits(gas).length;
  press(gas, cancel.callback_data, OWNER_ID, plain(card.text));
  assert.strictEqual(edits(gas).length, editsBefore, 'the card and its buttons stay');
  const told = sends(gas).pop().text;
  assert.ok(told.includes("bajarib bo'lmadi"), told);
  assert.strictEqual(JSON.parse(gas.__cache[draftKeys(gas)[0]]).state, 'pending', 'the draft is still there');

  // The owner can still decide: a confirmation saves it once.
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  assert.ok(lastEdit(gas).text.includes('Saqlandi'), lastEdit(gas).text);
  assert.strictEqual(transactions(gas).length, 1);
});

test('a voice message whose claim cannot be read is not heard: nothing is paid for, and the owner is told', () => {
  const gas = boot();
  const update = voiceUpdate();
  const real = gas.CacheService.getScriptCache();
  const failing = {
    get: key => {
      if (String(key).indexOf('voice_seen_') === 0) throw new Error('Exception: Service error: CacheService');
      return real.get(key);
    },
    put: (key, value, seconds) => real.put(key, value, seconds),
    remove: key => real.remove(key)
  };
  gas.handleVoiceTelegramMessage_(update.message, OWNER_ID, OWNER_ID, null, failing, { voice: update.message.voice });

  assert.strictEqual(callsTo(gas, '/getFile').length, 0);
  assert.strictEqual(callsTo(gas, 'generativelanguage.googleapis.com').length, 0);
  assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 0);
  assert.strictEqual(draftKeys(gas).length, 0);
  const told = sends(gas).pop().text;
  assert.ok(told.includes('tekshira olmadim'), told);
  assert.ok(!told.includes('hech narsa saqlanmadi'), 'an earlier delivery may have made a card');

  // Sent again once the cache answers, it is heard.
  gas.doPost(postEvent(update));
  assert.strictEqual(callsTo(gas, 'generativelanguage.googleapis.com').length, 1);
  assert.strictEqual(draftKeys(gas).length, 1);
});

test('a refusal on a card filled to the brim keeps every entry whole above the button', () => {
  const gas = boot();
  // A draft whose card, without the words heard, is as long as a confirmable card may be.
  const entries = [];
  for (let i = 0; i < 10; i++) {
    entries.push({ kind: 'ordinary', type: 'Income', tenant: 'Alisher Salon', period: PERIOD, amount: 100 + i,
      currency: 'USD', method: 'Naqd', comment: '' });
  }
  const draft = { transcript: 'Alisherdan '.repeat(80), note: '', entries };
  const limit = gas.TELEGRAM_MAX_TEXT_LENGTH - gas.VOICE_CARD_RESERVE;
  let pad = 0;
  for (;;) {
    entries.forEach(entry => { entry.comment = '<&> '.repeat(pad + 1).slice(0, 300); });
    if (!gas.voiceCardFits_(draft)) break;
    pad += 1;
  }
  entries.forEach(entry => { entry.comment = '<&> '.repeat(pad).slice(0, 300); });
  assert.ok(gas.voiceCardFits_(draft));
  assert.ok(gas.voiceCardText_(draft, 'pending', '', '', 0).length > limit - 120, 'the card is close to the limit');

  // A refusal that quotes a name made of ampersands: five characters each once escaped.
  const refusal = 'Saqlanmadi: ijarachi topilmadi: ' + '&'.repeat(280);
  const text = gas.buildVoiceCardText_(draft, 'pending', refusal);
  assert.ok(text.length <= gas.TELEGRAM_MAX_TEXT_LENGTH, String(text.length));
  assertWholeMarkup(text);
  const shownComment = gas.escapeTelegramHtml_(entries[0].comment);
  assert.strictEqual((text.match(/📝 [^\n]*/g) || []).filter(line => line === '📝 ' + shownComment).length, 10,
    'every comment is shown in full');
  assert.ok(!text.includes('…\n'), 'and none is cut');
});

test('a report that could not be queued is said on the card, not promised', () => {
  const gas = boot();
  const card = dictate(gas);
  gas.enqueueLedgerReportsBatch_ = () => { throw new Error('queue unavailable'); };
  press(gas, buttons(card)[0].callback_data);

  const saved = lastEdit(gas);
  assert.ok(saved.text.includes('Saqlandi'));
  assert.ok(saved.text.includes("navbatga qo'yilmadi"));
  assert.ok(!saved.text.includes('alohida yuboriladi'));
  assert.strictEqual(transactions(gas).length, 1);
});

test('the web page can ask whether a save whose answer it lost went through, and "no" is final', () => {
  const gas = boot();
  const draft = post(gas, { action: 'voice_parse_entry', text: 'Alisherdan besh yuz dollar ijara oldim' });
  const save = requestId => post(gas, { action: 'create_transaction_bulk', requestId, source: 'Web', createdBy: 'tester', entries: draft.entries });

  const lost = 'wv_1764400000000_abc123';
  assert.deepStrictEqual(post(gas, { action: 'check_voice_save', requestId: lost }), { status: 'success', saved: false });
  // The lost attempt reaches the server after the page was told it is not there: refused.
  const late = save(lost);
  assert.strictEqual(late.status, 'error');
  assert.strictEqual(late.code, 'bulk_request_void');
  assert.strictEqual(transactions(gas).length, 0);

  const next = 'wv_1764400000001_def456';
  assert.strictEqual(save(next).status, 'success');
  assert.deepStrictEqual(post(gas, { action: 'check_voice_save', requestId: next }), { status: 'success', saved: true });
  assert.strictEqual(save(next).duplicate, true, 'asking about a saved one voids nothing');
  assert.strictEqual(transactions(gas).length, 1);

  for (const bad of ['', 'tgv_1_abc', 'wv_../../x', 'wv_' + 'a'.repeat(80)]) {
    assert.strictEqual(post(gas, { action: 'check_voice_save', requestId: bad }).status, 'error', bad);
  }
  assert.throws(() => gas.voidBulkRequest_(null, 'bulk_1764400000000_x'), /bekor qilib bo'lmaydi/,
    'only the voice entry\'s ids can be voided');
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 1, 'asking costs nothing outside');
});

test('a voice message Telegram delivers twice is heard once', () => {
  const gas = boot();
  const update = voiceUpdate();
  gas.doPost(postEvent(update));
  gas.doPost(postEvent(update));

  assert.strictEqual(callsTo(gas, 'generativelanguage.googleapis.com').length, 1);
  assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 1);
  assert.strictEqual(draftKeys(gas).length, 1);
});

test('cancelling discards the draft, and its confirm button is dead afterwards', () => {
  const gas = boot();
  const [confirm, cancel] = buttons(dictate(gas));

  press(gas, cancel.callback_data);
  assert.ok(lastEdit(gas).text.includes('Bekor qilindi'));
  assert.strictEqual(draftKeys(gas).length, 0);

  press(gas, confirm.callback_data);
  assert.ok(lastEdit(gas).text.includes("muddati o'tgan"));
  assert.strictEqual(transactions(gas).length, 0);
});

test('several payments in one note are one card and one submission', () => {
  const gas = boot({
    script: {
      claude: claudeAnswer([
        rentEntry(),
        { type: 'Expense', object: 'Umumiy Naqd Puldan', amount: 350000.4, currency: 'UZS', method: 'Bank', period: PERIOD, comment: 'svet' }
      ])
    }
  });
  const card = dictate(gas);
  assert.ok(card.text.includes('1) ') && card.text.includes('2) '));
  assert.ok(card.text.includes('Umumiy Bankdan'), 'a general expense comes out of the bucket its method names');
  assert.ok(card.text.includes('350 000 UZS'));

  press(gas, buttons(card)[0].callback_data);
  const rows = transactions(gas);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[1].Tenant, 'Umumiy Bankdan');
  assert.strictEqual(Number(rows[1].Amount), 350000, "so'm is whole");
  assert.notStrictEqual(rows[0].Entry_Group_ID, rows[1].Entry_Group_ID, 'each payment is its own entry');
  assert.ok(lastEdit(gas).text.includes('2 ta yozuv'));
});

// --------------------------------------------- a model's answer is a suggestion

/** The card's confirm button, if it has one. */
const confirmOf = card => buttons(card).find(b => b.callback_data.indexOf('bot_ov_ok:') === 0);
const cancelOf = card => buttons(card).find(b => b.callback_data.indexOf('bot_ov_no:') === 0);
const picksOf = card => buttons(card).filter(b => b.callback_data.indexOf('bot_ov_t:') === 0);

test('a tenant that is not on the list cannot be confirmed', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Bobur Market' })]) } });
  const card = dictate(gas);

  assert.ok(card.text.includes('Tuzatish kerak'));
  assert.ok(card.text.includes('hali hech narsa saqlanmadi'));
  assert.ok(card.text.includes('Bobur Market'), 'the owner sees what was understood');
  assert.strictEqual(confirmOf(card), undefined, 'no button saves it as it stands');
  assert.ok(cancelOf(card));
  assert.deepStrictEqual(picksOf(card).map(b => b.text), ['Apteka', 'Alisher Salon'], 'the tenants are offered instead');
  assert.strictEqual(JSON.parse(gas.__cache[draftKeys(gas)[0]]).canConfirm, false);
  assert.strictEqual(transactions(gas).length, 0);
});

test('an amount the reader could not make out is a problem, not a zero entry', () => {
  for (const amount of [0, -500, 'besh yuz', null]) {
    const gas = boot({ script: { claude: claudeAnswer([rentEntry({ amount })], 'Summa aniq eshitilmadi.') } });
    const card = dictate(gas);
    assert.ok(card.text.includes('Summa aniqlanmadi'), `amount ${amount}`);
    assert.ok(card.text.includes('Summa aniq eshitilmadi.'), 'the note is shown');
    assert.strictEqual(confirmOf(card), undefined);
    assert.strictEqual(picksOf(card).length, 0, 'an amount is not picked from a list: it is corrected');
    assert.ok(card.text.includes('javob qilib'), 'the card says how it is corrected');
  }
});

test('one bad entry blocks the whole card: a note is saved whole or not at all', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry(), rentEntry({ object: '' })]) } });
  const card = dictate(gas);
  assert.strictEqual(confirmOf(card), undefined);
  // A forged or stale confirm for it is not a way round the missing button.
  const [key] = draftKeys(gas);
  const draftId = key.split('_').pop();
  press(gas, 'bot_ov_ok:' + draftId, OWNER_ID, plain(card.text));
  assert.strictEqual(transactions(gas).length, 0);
  assert.strictEqual(JSON.parse(gas.__cache[key]).state, 'pending');
});

test('fields outside what the ledger knows are brought back inside it', () => {
  const gas = boot({
    script: {
      claude: claudeAnswer([{
        type: 'Refund', object: 'apteka', amount: 1200000.7, currency: 'EUR', method: 'Crypto',
        period: PERIOD, comment: '  ijara   uchun  ', extra: 'ignored'
      }])
    }
  });
  const result = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'apteka bir million ikki yuz ming berdi' });
  assert.strictEqual(result.status, 'success');
  const [entry] = result.entries;
  assert.strictEqual(entry.type, 'Income');
  assert.strictEqual(entry.tenant, 'Apteka', 'case is not a different tenant');
  assert.strictEqual(entry.amount, 1200001);
  assert.strictEqual(entry.currency, 'UZS');
  assert.strictEqual(entry.method, 'Naqd');
  assert.strictEqual(entry.period, PERIOD);
  assert.strictEqual(entry.comment, 'ijara uchun');
  assert.strictEqual(entry.problem, '');
  assert.strictEqual(result.canConfirm, true);
});

test('a month the reader left empty is a problem, not the current month', () => {
  // The reader is told to answer the current month itself when none was said:
  // an empty answer does not show that none was.
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ period: '' })]) } });
  const result = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'Alisherdan noyabr uchun besh yuz dollar oldim' });
  assert.strictEqual(result.entries[0].problem, 'Oy aniqlanmadi.');
  assert.strictEqual(result.entries[0].period, '', 'no month is put in its place');
  assert.strictEqual(result.canConfirm, false);
});

test('a month the reader named but did not resolve is a problem, not the current month', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ period: 'noyabr' }), rentEntry({ period: '2026-13' })]) } });
  const result = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'Alisherdan noyabr uchun besh yuz dollar oldim' });
  assert.ok(result.entries[0].problem.includes('Davr aniqlanmadi: noyabr'));
  assert.ok(result.entries[1].problem.includes('Davr aniqlanmadi'));
  assert.strictEqual(result.canConfirm, false);
});

test('an expense the reader could not attribute is not booked to the general money', () => {
  const gas = boot({
    script: {
      claude: claudeAnswer([
        { type: 'Expense', object: '', amount: 200000, currency: 'UZS', method: 'Bank', period: PERIOD, comment: 'remont' }
      ], 'Ikki ijarachi mos keldi.')
    }
  });
  const card = dictate(gas);
  assert.ok(card.text.includes('Chiqim kimga tegishli ekani aniqlanmadi'));
  assert.ok(!card.text.includes('Umumiy Bankdan'), 'the bucket is not guessed into the entry');
  assert.strictEqual(confirmOf(card), undefined);
  // It is offered, beside the tenants, for the owner to choose.
  assert.deepStrictEqual(picksOf(card).map(b => b.text), ['💼 Umumiy Bankdan', 'Apteka', 'Alisher Salon']);
});

test('an income into an expense bucket is refused', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Umumiy Naqd Puldan' })]) } });
  const card = dictate(gas);
  assert.strictEqual(confirmOf(card), undefined);
  assert.ok(card.text.includes('ijarachi aniqlanmadi'));
  assert.ok(!picksOf(card).some(b => b.text.includes('Umumiy')), 'an income is offered tenants only');
});

test('a note with no transaction in it says so and stores nothing', () => {
  const gas = boot({ script: { claude: claudeAnswer([], 'Bu tranzaksiya emas.') } });
  const card = dictate(gas);
  assert.ok(card.text.includes('Tranzaksiya aniqlanmadi'));
  assert.strictEqual(buttons(card).length, 0);
  assert.strictEqual(draftKeys(gas).length, 0);
});

test('more payments than one note may hold are cut, and the card says so', () => {
  const many = [];
  for (let i = 0; i < 14; i++) many.push(rentEntry({ amount: 100 + i }));
  const gas = boot({ script: { claude: claudeAnswer(many) } });
  const result = gas.buildVoiceDraft_(gas.appDoc_(), { text: "o'n to'rtta to'lov bor edi bugun" });
  assert.strictEqual(result.entries.length, 10);
  assert.ok(result.note.includes('10 ta'));
  assert.ok(result.note.includes('oxirgi 4 tasi olinmadi'), 'how many were left out is said in numbers');
  assert.strictEqual(result.canConfirm, false, 'the part nobody checked is missing, so the rest is not offered');

  const exactly = boot({ script: { claude: claudeAnswer(many.slice(0, 10)) } });
  const whole = exactly.buildVoiceDraft_(exactly.appDoc_(), { text: "o'nta to'lov bor edi bugun" });
  assert.strictEqual(whole.entries.length, 10);
  assert.strictEqual(whole.canConfirm, true, 'ten is a note; eleven is two');
});

test('a month more than a year from today is a question, not an entry', () => {
  const shift = months => {
    const [year, month] = PERIOD.split('-').map(Number);
    const index = year * 12 + (month - 1) + months;
    return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
  };
  const gas = boot({
    script: { claude: claudeAnswer([
      rentEntry({ period: shift(-12) }), rentEntry({ period: shift(12) }),
      rentEntry({ period: shift(-13) }), rentEntry({ period: shift(120) })
    ]) }
  });
  const result = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'Alisherdan besh yuz dollar ijara oldim' });

  assert.strictEqual(result.entries[0].problem, '', 'a year back is a late payment');
  assert.strictEqual(result.entries[1].problem, '', 'a year ahead is an advance');
  assert.ok(result.entries[2].problem.includes('juda uzoq'));
  assert.ok(result.entries[3].problem.includes('juda uzoq'), 'a misheard year is not offered for confirmation');
  assert.strictEqual(result.canConfirm, false);
});

/** Every tag that opens closes, and nothing is left half-written. */
function assertWholeMarkup(text) {
  assert.ok(text.length <= 3500, 'within what Telegram is sent: ' + text.length);
  assert.strictEqual((text.match(/<b>/g) || []).length, (text.match(/<\/b>/g) || []).length);
  assert.strictEqual((text.match(/<i>/g) || []).length, (text.match(/<\/i>/g) || []).length);
  assert.ok(!/&(?!amp;|lt;|gt;|quot;)/.test(text), 'no bare or truncated entity');
  assert.ok(!/<(?!\/?[bi]>)/.test(text), 'no bare or truncated tag');
}

test('a long note keeps every entry whole on its card; only the words heard are shortened', () => {
  const comment = 'noyabr oyi ijarasi <qisman> & qolgani keyingi hafta';
  const three = [rentEntry({ amount: 101, comment }), rentEntry({ amount: 102, comment }), rentEntry({ amount: 103, comment })];
  const heard = 'Alisherdan <ijara> & '.repeat(140).trim();
  const gas = boot({ script: { gemini: geminiAnswer(heard), claude: claudeAnswer(three) } });
  const card = dictate(gas);

  assertWholeMarkup(card.text);
  assert.strictEqual(buttons(card).length, 2);
  assert.ok(card.text.includes('…»'), 'the transcript is the part that gave way');
  const shownComment = 'noyabr oyi ijarasi &lt;qisman&gt; &amp; qolgani keyingi hafta';
  assert.strictEqual(card.text.split(shownComment).length - 1, 3, 'every comment is on the card in full');

  press(gas, buttons(card)[0].callback_data);
  assert.strictEqual(transactions(gas).length, 3);
  assertWholeMarkup(lastEdit(gas).text);
});

test('entries that cannot all be shown whole are not offered for confirmation', () => {
  const longComment = '<b>&</b> '.repeat(40).slice(0, 300);
  const many = [];
  for (let i = 0; i < 10; i++) many.push(rentEntry({ amount: 100 + i, comment: longComment }));
  const gas = boot({ script: { claude: claudeAnswer(many) } });
  const card = dictate(gas);

  assert.ok(card.text.includes('Xabar juda uzun'));
  assert.ok(card.text.includes('hech narsa saqlanmadi'));
  assert.strictEqual(buttons(card).length, 0, 'no button saves what the card could not show');
  assert.strictEqual(draftKeys(gas).length, 0);
  assert.strictEqual(transactions(gas).length, 0);
});

test('a card that cannot be confirmed anyway is shortened rather than lost', () => {
  const longComment = '<b>&</b> '.repeat(40).slice(0, 300);
  const many = [];
  for (let i = 0; i < 10; i++) many.push(rentEntry({ amount: 100 + i, object: i ? 'Alisher Salon' : 'Nomalum', comment: longComment }));
  const gas = boot({ script: { claude: claudeAnswer(many) } });
  const card = dictate(gas);

  assert.ok(card.text.includes("Saqlab bo'lmaydi"));
  assertWholeMarkup(card.text);
  assert.strictEqual(buttons(card).length, 0);
});

test('a recording that comes out longer than a note may be is refused whole, not read in part', () => {
  const gas = boot({ script: { gemini: geminiAnswer('Aptekadan bir million oldim '.repeat(120)) } });
  const card = dictate(gas);
  assert.ok(card.text.includes('juda uzun'));
  assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 0, 'the reader never sees the first half of it');
  assert.strictEqual(draftKeys(gas).length, 0);
});

// ------------------------------------------------------- when a service fails

test('a refusal, a cut-off answer and an unreadable one are errors, never entries', () => {
  const cases = [
    claudeAnswer([rentEntry()], '', { stop_reason: 'refusal', content: [] }),
    claudeAnswer([rentEntry()], '', { stop_reason: 'max_tokens' }),
    json({ type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }),
    json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401),
    json('<html>Bad gateway</html>', 502)
  ];
  cases.forEach((claude, index) => {
    const gas = boot({ script: { claude } });
    const card = dictate(gas);
    assert.ok(card.text.includes('Hech narsa saqlanmadi'), `case ${index}`);
    assert.strictEqual(buttons(card).length, 0, `case ${index}`);
    assert.strictEqual(draftKeys(gas).length, 0, `case ${index}`);
  });
});

test('an error from a service never carries a key back to the chat', () => {
  const gas = boot({
    script: {
      claude: json({ error: { message: 'bad key ' + ANTHROPIC_KEY + ' for x-api-key: ' + ANTHROPIC_KEY } }, 401)
    }
  });
  const card = dictate(gas);
  assert.ok(card.text.includes('401'));
  assert.ok(!JSON.stringify(gas.__fetchCalls.filter(c => c.url.includes('api.telegram.org'))).includes(ANTHROPIC_KEY));
});

test('the listener is asked again in the plainest form when it refuses an option', () => {
  let asked = 0;
  const gas = boot({
    script: {
      gemini: (url, params) => {
        asked += 1;
        const body = JSON.parse(params.payload);
        assert.strictEqual(body.store, false, 'a recording is never sent in a form the service keeps');
        return body.generation_config
          ? json({ error: { code: 400, message: 'Unknown field: generation_config' } }, 400)
          : geminiAnswer('Aptekadan bir million oldim');
      }
    }
  });
  const card = dictate(gas);
  assert.strictEqual(asked, 2);
  assert.ok(card.text.includes('Aptekadan bir million oldim'));
});

// ------------------------------------------------------- a busy service

const EDGE = process.env.MBM_RUNTIME === 'edge';
const busy = (code = 503) => json({
  error: { code, message: 'gemini-3.8-flash is currently experiencing high demand. Please try again later.', status: 'UNAVAILABLE' }
}, code);
/** Everything the owner was shown, sent or edited in. */
const shown = gas => gas.__sentMessages.map(m => m.text).concat(edits(gas).map(e => e.text)).join('\n');

const LISTENERS = ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const modelOf = params => JSON.parse(params.payload).model;
const configSheet = gas => { gas.resetRequestMemos_(); return gas.appDoc_().getSheetByName('System_Config'); };
const readConfig = (gas, key) => gas.getConfig(configSheet(gas), key);
const writeConfig = (gas, key, value) => gas.setConfig(configSheet(gas), key, value);
const health = gas => JSON.parse(readConfig(gas, 'Voice_Stt_Health') || '{}');

test('a busy model hands the recording to the next one at once, and that one is asked first next time', () => {
  const models = [];
  const gas = boot({
    script: {
      gemini: (url, params) => {
        models.push(modelOf(params));
        return modelOf(params) === 'gemini-3.8-flash' ? busy() : geminiAnswer('Aptekadan bir million oldim');
      }
    }
  });
  const card = dictate(gas);
  assert.deepStrictEqual(models, ['gemini-3.8-flash', 'gemini-3.5-flash']);
  if (!EDGE) assert.deepStrictEqual(gas.__sleeps, [], 'another model is asked without waiting');
  assert.ok(card.text.includes('Aptekadan bir million oldim'));
  assert.strictEqual(buttons(card).length, 2);
  assert.strictEqual(health(gas).active, 'gemini-3.5-flash');
  assert.ok(!gas.__properties.VOICE_STT_MODEL, 'the owner\'s choice of model is not rewritten');

  models.length = 0;
  dictate(gas, voiceUpdate());
  assert.deepStrictEqual(models, ['gemini-3.5-flash'], 'the busy model is not tried first again');
});

test('a model out of quota or unknown to Google hands over too', () => {
  const models = [];
  const gas = boot({
    script: {
      gemini: (url, params) => {
        const model = modelOf(params);
        models.push(model);
        if (model === 'gemini-3.8-flash') return json({ error: { code: 429, message: 'quota' } }, 429);
        if (model === 'gemini-3.5-flash') return json({ error: { code: 404, message: 'not found' } }, 404);
        return geminiAnswer('Aptekadan bir million oldim');
      }
    }
  });
  const card = dictate(gas);
  assert.deepStrictEqual(models, ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite']);
  assert.ok(card.text.includes('Aptekadan bir million oldim'));
});

test('when every model is busy the first is asked once more after a pause, then the owner is told in Uzbek', () => {
  const models = [];
  const gas = boot({ script: { gemini: (url, params) => { models.push(modelOf(params)); return busy(); } } });
  gas.doPost(postEvent(voiceUpdate()));

  assert.deepStrictEqual(models, LISTENERS.concat('gemini-3.8-flash'));
  if (!EDGE) assert.deepStrictEqual(gas.__sleeps, [1500]);
  const said = shown(gas);
  assert.ok(said.includes('Gemini API hozir band (503)'), said);
  assert.ok(said.includes('barcha Gemini modellari sinab'));
  assert.ok(said.includes('daqiqadan keyin qayta'));
  assert.ok(!said.includes('high demand'), 'not the service\'s English');
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 0);
  assert.strictEqual(draftKeys(gas).length, 0);
  assert.strictEqual(transactions(gas).length, 0);
});

test('a recording in the web app goes through the same models and gets the same Uzbek answer', () => {
  const models = [];
  const gas = boot({ script: { gemini: (url, params) => { models.push(modelOf(params)); return busy(); } } });
  const answer = post(gas, { action: 'voice_parse_entry', audio: { mime: 'audio/webm', data: 'AAAA' } });
  assert.deepStrictEqual(models, LISTENERS.concat('gemini-3.8-flash'));
  assert.strictEqual(answer.status, 'error');
  assert.match(answer.message, /Gemini API hozir band \(503\)/);
  assert.notStrictEqual(answer.code, 'voice_not_configured', 'the settings are fine: no way to them is offered');
});

test('a model Google does not know does not hide that the others were busy', () => {
  const gas = boot({
    script: {
      gemini: (url, params) => (modelOf(params) === 'gemini-3.8-flash'
        ? json({ error: { code: 404, message: 'models/gemini-3.8-flash is not found' } }, 404)
        : busy())
    }
  });
  gas.doPost(postEvent(voiceUpdate()));
  const said = shown(gas);
  assert.ok(said.includes('Gemini API hozir band (503)'), said);
  assert.ok(!said.includes('404'));
});

test('a refused key after a busy model is what the owner hears about, and no further model is asked', () => {
  const models = [];
  const gas = boot({
    script: {
      gemini: (url, params) => {
        models.push(modelOf(params));
        return modelOf(params) === 'gemini-3.8-flash' ? busy() : json({ error: { code: 403, message: 'denied' } }, 403);
      }
    }
  });
  gas.doPost(postEvent(voiceUpdate()));
  assert.deepStrictEqual(models, ['gemini-3.8-flash', 'gemini-3.5-flash']);
  const said = shown(gas);
  assert.ok(said.includes('kalitni qabul qilmadi'), said);
  assert.ok(!said.includes('hozir band'));
  if (!EDGE) assert.deepStrictEqual(gas.__sleeps, [], 'no pause: asking again would not help');
});

test('a plain retry that cannot reach Google ends the round', () => {
  let asked = 0;
  const gas = boot({
    script: {
      gemini: (url, params) => {
        asked += 1;
        if (JSON.parse(params.payload).generation_config) return json({ error: { code: 400, message: 'Unknown field' } }, 400);
        throw new Error('connection reset');
      }
    }
  });
  gas.doPost(postEvent(voiceUpdate()));
  assert.strictEqual(asked, 2, 'one model, asked twice; the others are not tried');
  assert.ok(shown(gas).includes("bog'lanib bo'lmadi"));
});

test('a model the last check did not find is not asked first even if it was the one remembered', () => {
  const models = [];
  const gas = boot({ script: { gemini: (url, params) => { models.push(modelOf(params)); return geminiAnswer('Aptekadan bir million oldim'); } } });
  writeConfig(gas, 'Voice_Stt_Health', JSON.stringify({
    active: 'gemini-3.8-flash', checkedAt: Date.now(),
    results: [{ model: 'gemini-3.8-flash', code: 404, ms: 10 }, { model: 'gemini-3.5-flash', code: 503, ms: 10 }]
  }));
  dictate(gas);
  assert.deepStrictEqual(models, ['gemini-3.5-flash']);
});

test('a model chosen in Sozlamalar is asked first, and the list stands behind it', () => {
  const models = [];
  const gas = boot({
    properties: { VOICE_STT_MODEL: 'gemini-3.5-flash-lite' },
    script: { gemini: (url, params) => { models.push(modelOf(params)); return busy(); } }
  });
  gas.doPost(postEvent(voiceUpdate()));
  assert.deepStrictEqual(models.slice(0, 4),
    ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.1-flash-lite']);
});

test('a model the last check did not find is not offered a recording', () => {
  const models = [];
  const gas = boot({
    script: {
      gemini: (url, params) => {
        models.push(modelOf(params));
        return modelOf(params) === 'gemini-3.5-flash-lite'
          ? json({ error: { code: 404, message: 'not found' } }, 404)
          : busy();
      }
    }
  });
  gas.__properties.VOICE_STT_API_KEY = GEMINI_KEY;
  post(gas, { action: 'test_voice_settings' });
  models.length = 0;
  gas.doPost(postEvent(voiceUpdate()));
  assert.ok(!models.includes('gemini-3.5-flash-lite'), models.join(','));
});

test('a refused key is not asked again: only "busy" is', () => {
  let asked = 0;
  const gas = boot({
    script: { gemini: () => { asked += 1; return json({ error: { code: 403, message: 'API key not valid' } }, 403); } }
  });
  gas.doPost(postEvent(voiceUpdate()));
  assert.strictEqual(asked, 1);
  assert.ok(shown(gas).includes('kalitni qabul qilmadi'));
  if (!EDGE) assert.deepStrictEqual(gas.__sleeps, []);
});

test('an overloaded reader is asked once more after a pause', () => {
  let asked = 0;
  const gas = boot({
    script: {
      claude: () => {
        asked += 1;
        return asked === 1
          ? json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529)
          : claudeAnswer([rentEntry()]);
      }
    }
  });
  const card = dictate(gas);
  assert.strictEqual(asked, 2);
  assert.ok(card.text.includes('500 USD'));
  assert.strictEqual(buttons(card).length, 2);
});

test('a reader still overloaded is reported as busy, in Uzbek, and nothing is drafted', () => {
  let asked = 0;
  const gas = boot({
    script: {
      claude: () => {
        asked += 1;
        return json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529);
      }
    }
  });
  gas.doPost(postEvent(voiceUpdate()));
  assert.strictEqual(asked, 2);
  assert.ok(shown(gas).includes('Claude API hozir band (529)'));
  assert.strictEqual(draftKeys(gas).length, 0);
});

test('the reader is asked again without a fallback when its model does not take one', () => {
  const seen = [];
  const gas = boot({
    properties: { VOICE_PARSE_MODEL: 'claude-haiku-5-5' },
    script: {
      claude: (url, params) => {
        const body = JSON.parse(params.payload);
        seen.push({ model: body.model, fallbacks: body.fallbacks, beta: params.headers['anthropic-beta'] });
        return body.fallbacks
          ? json({ type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks: not supported' } }, 400)
          : claudeAnswer([rentEntry()]);
      }
    }
  });
  const card = dictate(gas);
  assert.deepStrictEqual(seen, [
    { model: 'claude-haiku-5-5', fallbacks: 'default', beta: 'server-side-fallback-2026-07-01' },
    { model: 'claude-haiku-5-5', fallbacks: undefined, beta: undefined }
  ]);
  assert.strictEqual(buttons(card).length, 2);
});

test('silence is reported as silence, and the reader is not asked about it', () => {
  const gas = boot({ script: { gemini: geminiAnswer('  ') } });
  const card = dictate(gas);
  assert.ok(card.text.includes("so'z aniqlanmadi"));
  assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 0);
});

test('a save the ledger refuses leaves the card and its buttons in place', () => {
  const gas = boot();
  const card = dictate(gas);
  // The tenant is removed between the card and the press.
  const config = gas.__spreadsheet.getSheetByName('System_Config');
  const values = config.getDataRange().getValues();
  const row = values.findIndex(r => r[0] === 'Omad_Tenants');
  config.getRange(row + 1, 2).setValue(JSON.stringify([TENANTS[0]]));

  press(gas, buttons(card)[0].callback_data);
  assert.strictEqual(transactions(gas).length, 0);
  const after = lastEdit(gas);
  assert.ok(after.text.includes('Saqlanmadi'));
  assert.strictEqual(buttons(after).length, 2);
});

// ------------------------------------------------------------------- gates

test('a stranger\'s voice message is refused before anything is downloaded or spent', () => {
  const gas = boot();
  gas.doPost(postEvent(voiceUpdate(INTRUDER_ID)));

  assert.ok(gas.__sentMessages.some(m => m.text.includes("huquqi yo'q")));
  assert.strictEqual(callsTo(gas, '/getFile').length, 0);
  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0);
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 0);
  assert.deepStrictEqual(Object.keys(gas.__cache).filter(k => k.indexOf('rl_') !== 0), []);
});

test('a stranger cannot confirm the owner\'s card', () => {
  const gas = boot();
  const [confirm] = buttons(dictate(gas));
  press(gas, confirm.callback_data, INTRUDER_ID);
  assert.strictEqual(transactions(gas).length, 0);
});

test('a voice message in a group is ignored like everything else there', () => {
  const gas = boot();
  const update = voiceUpdate();
  update.message.chat = { id: -1001234567890, type: 'supergroup' };
  gas.doPost(postEvent(update));
  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0);
  assert.strictEqual(gas.__sentMessages.length, 0);
});

test('a forged button id reaches no draft', () => {
  const gas = boot();
  dictate(gas);
  for (const data of ['bot_ov_ok:', 'bot_ov_ok:../../x', 'bot_ov_ok:' + 'z'.repeat(32), 'bot_ov_ok:' + 'a'.repeat(32)]) {
    press(gas, data);
  }
  assert.strictEqual(transactions(gas).length, 0);
});

test('without the keys the owner is told where to enter them, and nothing is called', () => {
  const gas = boot({ properties: { ANTHROPIC_API_KEY: '', VOICE_STT_API_KEY: '' } });
  gas.doPost(postEvent(voiceUpdate()));
  assert.ok(gas.__sentMessages.some(m => m.text.includes('hali sozlanmagan')));
  assert.strictEqual(callsTo(gas, '/getFile').length, 0);
  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0);
});

test('with only the Claude key, a voice message is told the Gemini key is missing and that typing works', () => {
  const gas = boot({ properties: { VOICE_STT_API_KEY: '' } });
  gas.doPost(postEvent(voiceUpdate()));

  const told = gas.__sentMessages.map(m => m.text).join('\n');
  assert.ok(told.includes('Gemini kaliti kerak'), 'the missing key is named');
  assert.ok(told.includes('matn bilan'), 'a typed note is offered meanwhile');
  assert.ok(!told.includes('hali sozlanmagan'), 'not "nothing is set up": the Claude key is in');
  assert.strictEqual(callsTo(gas, '/getFile').length, 0);
  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0);
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 0);
});

test('with only the Claude key, a recording in the web app names the missing Gemini key', () => {
  const gas = boot({ properties: { VOICE_STT_API_KEY: '' } });
  const answer = post(gas, { action: 'voice_parse_entry', audio: { mime: 'audio/webm', data: 'AAAA' } });

  assert.strictEqual(answer.status, 'error');
  assert.strictEqual(answer.code, 'voice_not_configured', 'the dialog still offers the way to the settings');
  assert.match(answer.message, /Gemini kaliti kerak/);
  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0);
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 0);

  // A typed note in the same dialog is read.
  assert.strictEqual(post(gas, { action: 'voice_parse_entry', text: 'Alisherdan besh yuz dollar ijara oldim' }).status, 'success');
});

test('a voice message too long to be a note is refused before it is downloaded', () => {
  const gas = boot();
  gas.doPost(postEvent(voiceUpdate(OWNER_ID, {
    voice: { file_id: 'long', duration: 900, mime_type: 'audio/ogg', file_size: 5000000 }
  })));
  assert.ok(gas.__sentMessages.some(m => m.text.includes('juda uzun')));
  assert.strictEqual(callsTo(gas, '/getFile').length, 0);
});

// ------------------------------------------------------- typed notes, /yangi

test('a typed note takes the same road, without the listener', () => {
  const gas = boot({ properties: { VOICE_STT_API_KEY: '' } });
  gas.doPost(postEvent(textUpdate('Aptekadan 1 mln ijara oldim')));

  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0);
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 1);
  assert.strictEqual(buttons(lastEdit(gas)).length, 2);
  assert.strictEqual(transactions(gas).length, 0);
});

test('a typed note is not copied into the debug log; a command still is', () => {
  const gas = boot();
  const note = 'Aptekadan bir million ijara oldim';
  gas.doPost(postEvent(textUpdate(note)));
  gas.doPost(postEvent(textUpdate('/yangi')));

  const log = gas.__spreadsheet.getSheetByName('Telegram_Debug_Log').getDataRange().getValues()
    .map(row => row.join(' ')).join('\n');
  assert.ok(!log.includes(note), 'the log is not a second, unconfirmed copy of the books');
  assert.ok(log.includes(`[${note.length} belgi]`));
  assert.ok(log.includes('/yangi'));
});

test('commands, single words and text typed without a key are left alone', () => {
  const gas = boot();
  for (const text of ['/start', 'salom', '500000', '/boshqa buyruq matni']) gas.doPost(postEvent(textUpdate(text)));
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 0);

  const noKey = boot({ properties: { ANTHROPIC_API_KEY: '' } });
  noKey.doPost(postEvent(textUpdate('Aptekadan 1 mln ijara oldim')));
  assert.strictEqual(noKey.__sentMessages.length, 0, 'exactly as before the feature existed');
});

test('an answer typed for /yangi is never read as a dictation', () => {
  const gas = boot();
  gas.doPost(postEvent(textUpdate('/yangi')));
  press(gas, 'bot_type:Income');
  press(gas, 'bot_ten:0');
  press(gas, 'bot_curr:UZS');
  gas.doPost(postEvent(textUpdate('1 000 000')));
  gas.doPost(postEvent(textUpdate('ijara uchun oldim')));

  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 0);
  const rows = transactions(gas);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].Created_By === 'telegram_voice', false);
});

test('a voice message in the middle of /yangi leaves that session where it was', () => {
  const gas = boot();
  gas.doPost(postEvent(textUpdate('/yangi')));
  press(gas, 'bot_type:Income');
  const before = gas.__cache['yangi_' + OWNER_ID];
  dictate(gas);
  assert.strictEqual(gas.__cache['yangi_' + OWNER_ID], before);
});

// ----------------------------------------------------------------- the web

test('the web action answers with a draft and writes nothing', () => {
  const gas = boot();
  const result = post(gas, { action: 'voice_parse_entry', audio: { mime: 'audio/webm;codecs=opus', data: VOICE_BASE64 } });

  assert.strictEqual(result.status, 'success');
  assert.strictEqual(result.transcript, 'Alisherdan besh yuz dollar ijara oldim');
  assert.strictEqual(result.canConfirm, true);
  assert.deepStrictEqual(result.entries.map(e => [e.kind, e.type, e.tenant, e.amount, e.currency, e.method, e.period, e.problem]),
    [['ordinary', 'Income', 'Alisher Salon', 500, 'USD', 'Naqd', PERIOD, '']]);
  assert.strictEqual(transactions(gas).length, 0);
  assert.strictEqual(bodyOf(callsTo(gas, 'googleapis.com')[0]).input[1].mime_type, 'audio/webm');
  assert.strictEqual(draftKeys(gas).length, 0, 'the page holds its own draft');
});

test('the draft the web gets is one create_transaction_bulk accepts as it stands', () => {
  const gas = boot();
  const draft = post(gas, { action: 'voice_parse_entry', text: 'Alisherdan besh yuz dollar ijara oldim' });
  const saved = post(gas, {
    action: 'create_transaction_bulk', requestId: 'voice_web_1', source: 'Web', createdBy: 'tester',
    deferReports: true, entries: draft.entries
  });
  assert.strictEqual(saved.status, 'success');
  assert.strictEqual(transactions(gas).length, 1);
});

test('every voice action is refused without a session', () => {
  for (const action of ['voice_parse_entry', 'get_voice_settings', 'save_voice_settings', 'test_voice_settings', 'check_voice_save']) {
    const gas = boot();
    const result = readJsonOutput(gas.doPost(postEvent({ action, text: 'Aptekadan 1 mln oldim', anthropicKey: ANTHROPIC_KEY })));
    assert.strictEqual(result.status, 'error', action);
    assert.strictEqual(callsTo(gas, 'anthropic.com').length, 0, action);
    assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0, action);
  }
});

test('audio that is not audio, or far too much of it, is refused before it is sent anywhere', () => {
  const gas = boot();
  const cases = [
    { mime: 'application/pdf', data: VOICE_BASE64 },
    { mime: 'audio/ogg', data: '<script>' },
    { mime: 'audio/ogg', data: 'A'.repeat(4 * 1024 * 1024 + 4) }
  ];
  for (const audio of cases) {
    const result = post(gas, { action: 'voice_parse_entry', audio });
    assert.strictEqual(result.status, 'error', audio.mime);
  }
  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 0);
});

test('parsing is rate limited: each call is a paid one', () => {
  const gas = boot();
  // One clock minute for the whole burst, however slowly the runner goes.
  gas.rateLimitKey_ = bucketKey => 'rl_' + bucketKey + '_fixed';
  let refused = 0;
  for (let i = 0; i < 25; i++) {
    // The admin key has a ceiling of its own, lower than this one.
    Object.keys(gas.__cache).filter(k => k.indexOf('rl_auth_key') === 0).forEach(k => { delete gas.__cache[k]; });
    if (post(gas, { action: 'voice_parse_entry', text: 'Aptekadan 1 mln oldim' }).status === 'error') refused += 1;
  }
  assert.deepStrictEqual(Object.keys(gas.__cache).filter(k => k.indexOf('rl_voice') === 0), ['rl_voice_fixed']);
  assert.strictEqual(refused, 5);
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 20);
});

// ---------------------------------------------------------------- settings

test('the settings view says whether a key is stored, never what it is', () => {
  const gas = boot();
  const view = post(gas, { action: 'get_voice_settings' });
  const text = JSON.stringify(view);

  assert.strictEqual(view.settings.anthropicConfigured, true);
  assert.strictEqual(view.settings.sttConfigured, true);
  assert.strictEqual(view.settings.voiceReady, true);
  assert.strictEqual(view.settings.anthropicKeyTail, ANTHROPIC_KEY.slice(-4));
  assert.strictEqual(view.settings.sttModel, 'gemini-3.8-flash');
  assert.ok(!text.includes(ANTHROPIC_KEY) && !text.includes(GEMINI_KEY));
});

test('saving stores the keys, keeps a blank field as it was, and answers without them', () => {
  const gas = boot({ properties: { ANTHROPIC_API_KEY: '', VOICE_STT_API_KEY: '' } });
  assert.strictEqual(post(gas, { action: 'get_voice_settings' }).settings.voiceReady, false);

  const saved = post(gas, { action: 'save_voice_settings', anthropicKey: '  ' + ANTHROPIC_KEY + ' ', sttKey: GEMINI_KEY });
  assert.strictEqual(saved.status, 'success');
  assert.strictEqual(saved.settings.voiceReady, true);
  assert.ok(!JSON.stringify(saved).includes(ANTHROPIC_KEY) && !JSON.stringify(saved).includes(GEMINI_KEY));
  assert.strictEqual(gas.__properties.ANTHROPIC_API_KEY, ANTHROPIC_KEY);

  post(gas, { action: 'save_voice_settings', anthropicKey: '', sttKey: '', sttModel: 'gemini-3.5-transcribe' });
  assert.strictEqual(gas.__properties.ANTHROPIC_API_KEY, ANTHROPIC_KEY, 'a blank field is not a deletion');
  assert.strictEqual(gas.__properties.VOICE_STT_MODEL, 'gemini-3.5-transcribe');

  assert.strictEqual(post(gas, { action: 'get_voice_settings' }).settings.parseModel, 'claude-sonnet-5-5');
  post(gas, { action: 'save_voice_settings', parseModel: 'claude-opus-5-5' });
  assert.strictEqual(gas.__properties.VOICE_PARSE_MODEL, 'claude-opus-5-5');
  post(gas, { action: 'save_voice_settings', parseModel: '' });
  assert.ok(!gas.__properties.VOICE_PARSE_MODEL, 'blank is the default, not a stored value');

  const cleared = post(gas, { action: 'save_voice_settings', clearSttKey: true, sttModel: '' });
  assert.strictEqual(cleared.settings.sttConfigured, false);
  assert.strictEqual(cleared.settings.sttModel, 'gemini-3.8-flash');
  assert.strictEqual(cleared.settings.textReady, true);
});

test('a value that is not a key is refused and nothing is stored', () => {
  const gas = boot({ properties: { ANTHROPIC_API_KEY: '' } });
  for (const body of [
    { anthropicKey: 'my password' },
    { anthropicKey: 'sk-proj-openai-key-0123456789abcdef' },
    { sttKey: 'short' },
    { sttModel: 'models/../../etc' },
    { parseModel: 'gpt-5' }
  ]) {
    assert.strictEqual(post(gas, Object.assign({ action: 'save_voice_settings' }, body)).status, 'error', JSON.stringify(body));
  }
  assert.ok(!gas.__properties.ANTHROPIC_API_KEY);
});

test('a Gemini key is not judged by its shape: the service is the judge', () => {
  const gas = boot({ properties: { VOICE_STT_API_KEY: '' } });
  // Google issues keys in more than one form; one of them has a dot in it.
  const dotted = 'AQ.fake-authorization-key_for-tests-0123456789';
  const saved = post(gas, { action: 'save_voice_settings', sttKey: '  ' + dotted + '  ' });
  assert.strictEqual(saved.status, 'success');
  assert.strictEqual(gas.__properties.VOICE_STT_API_KEY, dotted);
  assert.strictEqual(saved.settings.sttKeyTail, '6789');
  assert.ok(!JSON.stringify(saved).includes(dotted));

  // Any visible ASCII travels in a header, so any is accepted.
  const plus = 'AIzaFake+Key/For=Tests~0123456789';
  assert.strictEqual(post(gas, { action: 'save_voice_settings', sttKey: plus }).status, 'success');
  assert.strictEqual(gas.__properties.VOICE_STT_API_KEY, plus);

  // What cannot travel in a header is still kept out.
  for (const bad of ['a key with spaces in it, twenty+', 'line\nbreak-0123456789abcdef', 'ключ-0123456789abcdef', 'x'.repeat(600)]) {
    assert.strictEqual(post(gas, { action: 'save_voice_settings', sttKey: bad }).status, 'error', bad);
  }
  assert.strictEqual(gas.__properties.VOICE_STT_API_KEY, plus);
});

test('neither key is ever written to a sheet or a log', () => {
  const gas = boot({ properties: { ANTHROPIC_API_KEY: '', VOICE_STT_API_KEY: '' } });
  post(gas, { action: 'save_voice_settings', anthropicKey: ANTHROPIC_KEY, sttKey: GEMINI_KEY });
  dictate(gas);

  const everything = JSON.stringify(gas.__spreadsheet.getSheets().map(s => s.getDataRange().getValues()));
  assert.ok(!everything.includes(ANTHROPIC_KEY));
  assert.ok(!everything.includes(GEMINI_KEY));
  assert.ok(!JSON.stringify(gas.__cache).includes(ANTHROPIC_KEY));

  assert.strictEqual(gas.redactSecrets_('x ' + ANTHROPIC_KEY + ' y ' + GEMINI_KEY), 'x [REDACTED] y [REDACTED]');
  assert.ok(!gas.redactSecrets_('{"x-api-key":"sk-ant-rotated-AAAAAAAAAAAAAAAAAAAAAAAA"}').includes('rotated'));
  assert.ok(!gas.redactSecrets_('x-goog-api-key: AIzaRotatedKey_0123456789abcdefghij').includes('Rotated'));
});

test('"Tekshirish" asks Claude about its key and model for free, and every Gemini model for one word', () => {
  const gas = boot({
    script: {
      claude: (url, params) => (params.method === 'get' ? json({ id: 'claude-sonnet-5-5' }) : claudeAnswer([])),
      gemini: (url, params) => {
        const model = modelOf(params);
        if (model === 'gemini-3.8-flash') return busy();
        if (model === 'gemini-3.5-flash-lite') return json({ error: { code: 404, message: 'not found' } }, 404);
        return geminiAnswer('OK');
      }
    }
  });
  const result = post(gas, { action: 'test_voice_settings' });

  assert.strictEqual(result.anthropic.ok, true);
  const claude = callsTo(gas, 'anthropic.com');
  assert.deepStrictEqual(claude.map(c => c.params.method), ['get']);
  assert.ok(claude[0].url.endsWith('/v1/models/claude-sonnet-5-5'));

  const gemini = callsTo(gas, 'googleapis.com');
  assert.deepStrictEqual(gemini.map(c => modelOf(c.params)), LISTENERS);
  for (const call of gemini) {
    const body = bodyOf(call);
    assert.ok(call.url.endsWith('/v1beta/interactions'));
    assert.strictEqual(body.store, false);
    assert.deepStrictEqual(body.input, [{ type: 'text', text: 'Reply with the single word: OK' }], 'one word, no recording');
  }

  assert.strictEqual(result.stt.ok, true);
  assert.match(result.stt.message, /asosiy model: gemini-3\.5-flash/);
  assert.match(result.stt.message, /gemini-3\.8-flash: band \(503\)/);
  assert.match(result.stt.message, /gemini-3\.5-flash-lite: topilmadi \(404\)/);
  assert.strictEqual(result.settings.sttActiveModel, 'gemini-3.5-flash');
  assert.ok(result.settings.sttCheckedAt > 0);
  assert.strictEqual(health(gas).active, 'gemini-3.5-flash');
});

test('"Tekshirish" with every Gemini model busy says so and keeps the model asked first', () => {
  const gas = boot({ script: { gemini: busy() } });
  const before = { active: 'gemini-3.5-flash', checkedAt: 1 };
  writeConfig(gas, 'Voice_Stt_Health', JSON.stringify(before));
  const result = post(gas, { action: 'test_voice_settings' });
  assert.strictEqual(result.stt.ok, false);
  assert.match(result.stt.message, /hech bir modelda javob bermadi/);
  assert.strictEqual(health(gas).active, 'gemini-3.5-flash');
});

test('a refused Gemini key ends "Tekshirish" at the first model: every model would say the same', () => {
  const gas = boot({ script: { gemini: json({ error: { code: 403, message: 'API key not valid' } }, 403) } });
  const result = post(gas, { action: 'test_voice_settings' });
  assert.strictEqual(callsTo(gas, 'googleapis.com').length, 1);
  assert.strictEqual(result.stt.ok, false);
  assert.match(result.stt.message, /kalitni qabul qilmadi/);
});

// ---------------------------------------------- the three-times-a-day check

test('the timed jobs check the Gemini models every eight hours, and only when a key is in', () => {
  const HOUR = 60 * 60 * 1000;
  const models = [];
  const gas = boot({
    script: {
      gemini: (url, params) => {
        models.push(modelOf(params));
        return modelOf(params) === 'gemini-3.8-flash' ? busy() : geminiAnswer('OK');
      }
    }
  });
  const now = Date.now();
  gas.voiceCheckListenersIfDue_(gas.appDoc_(), now);
  assert.deepStrictEqual(models, LISTENERS);
  assert.strictEqual(health(gas).active, 'gemini-3.5-flash');
  assert.strictEqual(health(gas).activeBy, 'check');

  models.length = 0;
  gas.voiceCheckListenersIfDue_(gas.appDoc_(), now + 7 * HOUR);
  assert.deepStrictEqual(models, [], 'not again within eight hours');

  // 3.8 has recovered: the next check makes it the first again.
  gas.__script.gemini = (url, params) => { models.push(modelOf(params)); return geminiAnswer('OK'); };
  gas.voiceCheckListenersIfDue_(gas.appDoc_(), now + 8 * HOUR + 1);
  assert.deepStrictEqual(models, LISTENERS);
  assert.strictEqual(health(gas).active, 'gemini-3.8-flash');

  const keyless = boot({ properties: { VOICE_STT_API_KEY: '' } });
  assert.strictEqual(keyless.voiceCheckListenersIfDue_(keyless.appDoc_(), now), null);
  assert.strictEqual(callsTo(keyless, 'googleapis.com').length, 0);
});

test('the five-minute job runs the check, and a failure in it never puts the key in a log', () => {
  const gas = boot({ script: { gemini: () => { throw new Error('boom ' + GEMINI_KEY); } } });
  gas.processPendingTelegramJobs();
  assert.ok(health(gas).checkedAt > 0, 'the check ran from the timed jobs');
  const logged = JSON.stringify(gas.__spreadsheet.getSheetByName('Telegram_Debug_Log')
    ? gas.__spreadsheet.getSheetByName('Telegram_Debug_Log').getDataRange().getValues() : []);
  assert.ok(!logged.includes(GEMINI_KEY), 'the key is never logged');
});

test('a new Gemini key or a newly chosen model starts the order afresh', () => {
  const gas = boot();
  writeConfig(gas, 'Voice_Stt_Health', JSON.stringify({ active: 'gemini-3.5-flash', checkedAt: Date.now() }));
  assert.strictEqual(post(gas, { action: 'save_voice_settings', sttModel: 'gemini-3.1-flash-lite' }).status, 'success');
  assert.deepStrictEqual(health(gas), {});
});

// ------------------------------------------------ fixing a card on the card

/** Telegram's answers with a new message id for every message sent, as Telegram gives. */
function countingTelegram() {
  let next = 700;
  return { sendMessage: () => json({ ok: true, result: { message_id: ++next } }) };
}

/** A reply to the message `cardId`, typed or (with `voice`) spoken. */
function replyUpdate(cardId, text, voice) {
  updateSeq += 1;
  const message = {
    message_id: 1000 + updateSeq, chat: { id: OWNER_ID, type: 'private' }, from: { id: OWNER_ID },
    reply_to_message: { message_id: cardId, from: { id: 42, is_bot: true } }
  };
  if (voice) message.voice = { file_id: 'voice-file-id', duration: 3, mime_type: 'audio/ogg', file_size: 9 };
  else message.text = text;
  return { message };
}

const pressOn = (gas, data, messageId, shown = '') => gas.doPost(postEvent({
  callback_query: {
    id: 'cb2', from: { id: OWNER_ID }, data,
    message: { message_id: messageId, chat: { id: OWNER_ID, type: 'private' }, text: shown }
  }
}));

test('a tenant the reader could not tell is picked with a button, and only then can be confirmed', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Alisher aka' })]) } });
  const card = dictate(gas);
  const [, salon] = picksOf(card);
  assert.strictEqual(salon.text, 'Alisher Salon');
  assert.ok(salon.callback_data.length <= 64);
  const oldKey = draftKeys(gas)[0];

  press(gas, salon.callback_data, OWNER_ID, plain(card.text));

  const picked = lastEdit(gas);
  assert.ok(picked.text.includes('Tasdiqlang'), picked.text);
  assert.ok(picked.text.includes('Alisher Salon'));
  assert.ok(!picked.text.includes('Bunday ijarachi'));
  assert.ok(confirmOf(picked));
  assert.strictEqual(picksOf(picked).length, 0);
  assert.ok(!gas.__cache[oldKey], 'the draft the old buttons named is gone');
  assert.strictEqual(draftKeys(gas).length, 1);
  assert.deepStrictEqual(JSON.parse(gas.__cache[draftKeys(gas)[0]]).corrections, ['1-yozuvning obyekti: Alisher Salon'],
    'the choice is kept for a later correction');

  // The old card's buttons reach nothing any more.
  press(gas, salon.callback_data, OWNER_ID, plain(card.text));
  press(gas, confirmOf(picked).callback_data, OWNER_ID, plain(picked.text));
  const rows = transactions(gas);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].Tenant, 'Alisher Salon');
  assert.strictEqual(rows[0].Request_ID.indexOf('tgv_' + OWNER_ID + '_' + draftKeys(gas)[0].split('_').pop()), 0);
});

test('an expense whose owner was not told can be booked to the general money with a button', () => {
  const gas = boot({
    script: {
      claude: claudeAnswer([
        { type: 'Expense', object: '', amount: 200000, currency: 'UZS', method: 'Bank', period: PERIOD, comment: 'remont' }
      ])
    }
  });
  const card = dictate(gas);
  press(gas, picksOf(card)[0].callback_data, OWNER_ID, plain(card.text));
  const picked = lastEdit(gas);
  press(gas, confirmOf(picked).callback_data, OWNER_ID, plain(picked.text));
  const rows = transactions(gas);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].Tenant, 'Umumiy Bankdan');
  assert.strictEqual(rows[0].Type, 'Expense');
});

test('a typed reply to a card corrects it: the reader hears the note and the correction, and a new card replaces it', () => {
  const asked = [];
  const gas = boot({
    script: {
      telegram: countingTelegram(),
      claude: (url, params) => {
        const prompt = JSON.parse(params.payload).messages[0].content;
        asked.push(prompt);
        return claudeAnswer([rentEntry(prompt.includes('<correction>') ? { amount: 600 } : {})]);
      }
    }
  });
  const card = dictate(gas);
  const cardId = callsTo(gas, '/editMessageText').map(bodyOf).pop().message_id;
  const [oldConfirm] = buttons(card);

  gas.doPost(postEvent(replyUpdate(cardId, "yo'q, 600 dollar")));

  assert.strictEqual(asked.length, 2);
  assert.ok(asked[1].includes('Alisherdan besh yuz dollar ijara oldim'), 'the note itself is read again');
  assert.ok(asked[1].includes("<correction>yo'q, 600 dollar</correction>"));
  assert.strictEqual(callsTo(gas, 'generativelanguage.googleapis.com').length, 1, 'a typed correction is not heard');

  const shown = edits(gas);
  const fresh = shown.find(e => e.text.includes('600 USD'));
  assert.ok(fresh && fresh.message_id !== cardId, 'the corrected card is a new message, under the reply');
  assert.ok(confirmOf(fresh));
  const old = shown.filter(e => e.message_id === cardId).pop();
  assert.ok(old.text.includes('Tuzatildi'));
  assert.strictEqual(buttons(old).length, 0);

  // The old card's confirm reaches nothing; the new one saves the corrected amount once.
  press(gas, oldConfirm.callback_data, OWNER_ID, plain(card.text));
  assert.strictEqual(transactions(gas).length, 0);
  pressOn(gas, confirmOf(fresh).callback_data, fresh.message_id, plain(fresh.text));
  const rows = transactions(gas);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(Number(rows[0].Amount), 600);
});

test('a spoken reply to a card is heard, then read with the note', () => {
  let heardCount = 0;
  const asked = [];
  const gas = boot({
    script: {
      telegram: countingTelegram(),
      gemini: () => geminiAnswer(++heardCount === 1 ? 'Alisherdan besh yuz dollar ijara oldim' : 'bankdan, naqd emas'),
      claude: (url, params) => {
        const prompt = JSON.parse(params.payload).messages[0].content;
        asked.push(prompt);
        return claudeAnswer([rentEntry(prompt.includes('<correction>') ? { method: 'Bank' } : {})]);
      }
    }
  });
  dictate(gas);
  const cardId = edits(gas).pop().message_id;
  gas.doPost(postEvent(replyUpdate(cardId, '', true)));

  assert.strictEqual(heardCount, 2);
  assert.ok(asked[1].includes('<correction>bankdan, naqd emas</correction>'));
  assert.ok(edits(gas).some(e => e.text.includes('500 USD</b> · Bank')));
});

test('with only the Claude key, a spoken correction names the missing Gemini key and leaves the card', () => {
  const gas = boot({ properties: { VOICE_STT_API_KEY: '' }, script: { telegram: countingTelegram() } });
  gas.doPost(postEvent(textUpdate('Alisherdan besh yuz dollar ijara oldim')));
  const card = lastEdit(gas);
  const editsBefore = edits(gas).length;
  gas.doPost(postEvent(replyUpdate(card.message_id, '', true)));

  assert.ok(gas.__sentMessages.some(m => m.text.includes('Gemini kaliti kerak')));
  assert.strictEqual(edits(gas).length, editsBefore, 'the card is not redrawn');
  assert.strictEqual(callsTo(gas, '/getFile').length, 0);
  assert.strictEqual(callsTo(gas, 'anthropic.com').length, 1, 'only the first reading');
});

test('a correction that arrives after the card was confirmed is not applied', () => {
  let gas = null;
  gas = boot({
    script: {
      telegram: countingTelegram(),
      claude: (url, params) => {
        const prompt = JSON.parse(params.payload).messages[0].content;
        if (prompt.includes('<correction>')) {
          // The owner pressed "Tasdiqlash" while the reader was working.
          const [key] = draftKeys(gas);
          gas.__cache[key] = JSON.stringify(Object.assign(JSON.parse(gas.__cache[key]), { state: 'saved' }));
          return claudeAnswer([rentEntry({ amount: 600 })]);
        }
        return claudeAnswer([rentEntry()]);
      }
    }
  });
  dictate(gas);
  const cardId = edits(gas).pop().message_id;
  gas.doPost(postEvent(replyUpdate(cardId, '600 dollar')));

  const last = edits(gas).pop();
  assert.ok(last.text.includes("qo'llanmadi"), last.text);
  assert.ok(!edits(gas).some(e => e.text.includes('600 USD')));
  assert.ok(!edits(gas).some(e => e.text.includes('Tuzatildi')));
  assert.strictEqual(draftKeys(gas).length, 1, 'no second draft was made');
});

test('a correction is refused on a saved card, and after too many corrections', () => {
  const gas = boot({ script: { telegram: countingTelegram() } });
  const card = dictate(gas);
  const cardId = edits(gas).pop().message_id;

  setDraft(gas, { fixes: 5 });
  gas.doPost(postEvent(replyUpdate(cardId, '600 dollar')));
  assert.ok(sends(gas).pop().text.includes('boshidan'));
  assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 1);

  setDraft(gas, { fixes: 0 });
  pressOn(gas, confirmOf(card).callback_data, cardId, plain(card.text));
  gas.doPost(postEvent(replyUpdate(cardId, '600 dollar')));
  assert.ok(sends(gas).pop().text.includes('allaqachon saqlangan'));
  assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 1, 'nothing was paid for');
  assert.strictEqual(transactions(gas).length, 1);
});

test('a reply to a message that is not a card is an ordinary message', () => {
  const gas = boot({ script: { telegram: countingTelegram() } });
  gas.doPost(postEvent(replyUpdate(4242, 'Alisherdan besh yuz dollar ijara oldim')));
  const card = edits(gas).pop();
  assert.ok(card.text.includes('Tasdiqlang'), 'it was read as a new note');
  assert.ok(!sends(gas).some(m => m.text.includes('Tuzatish qabul qilindi')));
  // And a command is never a correction.
  const cardId = card.message_id;
  gas.doPost(postEvent(replyUpdate(cardId, '/yangi')));
  assert.ok(sends(gas).pop().text.includes('operatsiya turini'));
});

// ------------------------------------------------- what the ledger already says

/** Writes rows straight through the bulk path, as another screen would have. */
function seed(gas, entries, requestId = 'seed_' + Math.random().toString(36).slice(2, 8)) {
  const saved = post(gas, {
    action: 'create_transaction_bulk', requestId, source: 'Web', createdBy: 'tester', deferReports: true,
    entries: entries.map(e => Object.assign({ kind: 'ordinary', period: PERIOD, currency: 'UZS', method: 'Naqd', comment: '' }, e))
  });
  assert.strictEqual(saved.status, 'success', JSON.stringify(saved));
}

test('a tenant\'s payment shows the month\'s debt before and after it', () => {
  const gas = boot({
    script: {
      claude: claudeAnswer([
        rentEntry({ object: 'Apteka', amount: 500000, currency: 'UZS' }),
        rentEntry({ object: 'Apteka', amount: 100000, currency: 'UZS' })
      ])
    }
  });
  seed(gas, [{ type: 'Income', tenant: 'Apteka', amount: 400000 }]);
  const draft = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'Aptekadan besh yuz ming, keyin yana yuz ming oldim' });

  assert.deepStrictEqual(Array.from(draft.entries, e => e.debt && [e.debt.expected, e.debt.before, e.debt.after]),
    [[1000000, 600000, 100000], [1000000, 100000, 0]], 'the second payment counts the first');
  assert.ok(draft.entries[0].debtText.includes("600 000 so'm"));
  assert.ok(draft.entries[0].debtText.includes("100 000 so'm qoladi"));
  assert.ok(draft.entries[1].debtText.includes('qarz yopiladi'));
  assert.strictEqual(draft.canConfirm, true, 'information, not a problem');

  const card = dictate(gas);
  assert.ok(card.text.includes('📊'));
  press(gas, confirmOf(card).callback_data);
  assert.ok(!lastEdit(gas).text.includes('📊'), 'a saved card does not show a debt that is no longer true');
});

test('a dollar payment is valued as the ledger will freeze it, and an overpayment is said', () => {
  const gas = boot();
  seed(gas, [{ type: 'Income', tenant: 'Alisher Salon', amount: 200, currency: 'USD' }]);
  const draft = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'Alisherdan besh yuz dollar ijara oldim' });
  const [entry] = draft.entries;
  // 500 USD rent at 12 500 is 6 250 000; 200 USD paid is 2 500 000; this 500 USD is 6 250 000.
  assert.deepStrictEqual([entry.debt.expected, entry.debt.before, entry.debt.after], [6250000, 3750000, -2500000]);
  assert.ok(entry.debtText.includes("2 500 000 so'm ortiqcha"));
});

test('a payment that looks like one already in the ledger is pointed out, and can still be confirmed', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Apteka', amount: 1000000, currency: 'UZS' })]) } });
  seed(gas, [{ type: 'Income', tenant: 'Apteka', amount: 1000000 }]);
  const card = dictate(gas);

  assert.ok(card.text.includes('🔁'));
  assert.ok(card.text.includes("Shunga o'xshash yozuv bor"));
  assert.ok(card.text.includes('1 000 000 UZS'));
  assert.ok(confirmOf(card), 'a warning, not a block');
});

test('an expense counts as a look-alike only when it is recent; a different amount never does', () => {
  const expense = { type: 'Expense', object: 'Umumiy Naqd Puldan', amount: 50000, currency: 'UZS', method: 'Naqd', period: PERIOD, comment: 'tozalash' };
  const gas = boot({ script: { claude: claudeAnswer([expense, Object.assign({}, expense, { amount: 60000 })]) } });
  seed(gas, [{ type: 'Expense', tenant: 'Umumiy Naqd Puldan', amount: 50000 }]);

  let draft = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'tozalashga ellik ming berdim' });
  assert.ok(draft.entries[0].lookalike);
  assert.strictEqual(draft.entries[1].lookalike, undefined);
  assert.strictEqual(draft.entries[0].debt, undefined, 'an expense has no debt');

  // The same expense ten days ago is an ordinary repeat, not a mistake.
  const read = gas.listActiveTransactions_;
  const tenDaysAgo = new Date(Date.now() - 10 * 86400000).toISOString();
  gas.listActiveTransactions_ = (doc, filters) => Array.from(read(doc, filters), row => Object.assign({}, row, { createdAt: tenDaysAgo }));
  draft = gas.buildVoiceDraft_(gas.appDoc_(), { text: 'tozalashga ellik ming berdim' });
  assert.strictEqual(draft.entries[0].lookalike, undefined);
});

test('the web gets the debt and the look-alike, and nothing the draft is rebuilt from', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Apteka', amount: 1000000, currency: 'UZS' })]) } });
  seed(gas, [{ type: 'Income', tenant: 'Apteka', amount: 1000000 }]);
  const result = post(gas, { action: 'voice_parse_entry', text: 'Aptekadan bir million oldim' });
  assert.deepStrictEqual(Object.keys(result).sort(), ['canConfirm', 'entries', 'note', 'status', 'transcript']);
  assert.ok(result.entries[0].debtText.includes('qarz'));
  assert.ok(result.entries[0].lookalikeText.includes("Shunga o'xshash"));
});

test('a ledger that cannot be read leaves the card without its notes, not without the card', () => {
  const gas = boot();
  gas.listActiveTransactions_ = () => { throw new Error('ledger unavailable'); };
  const card = dictate(gas);
  assert.ok(card.text.includes('Tasdiqlang'));
  assert.ok(!card.text.includes('📊'));
  assert.ok(confirmOf(card));
});

// ---------------------------------------------------- sixth review round

const draftIdOf = button => button.callback_data.split(':').pop();
/** Writes the stored draft's rows as a confirmation of it would, leaving the draft as it reads. */
function writeDraftRows(gas, draftId) {
  gas.resetRequestMemos_();
  const draft = JSON.parse(gas.__cache[draftKeys(gas)[0]]);
  const wrote = gas.createTransactionBulk_(gas.appDoc_(), {
    requestId: gas.voiceRequestBase_(OWNER_ID, draftId), entries: draft.entries.map(gas.voiceBulkEntry_),
    createdBy: 'telegram_voice', source: gas.TX_SOURCE_TELEGRAM
  });
  assert.strictEqual(wrote.status, 'success');
}

test('"cancel" finds rows a confirmation wrote while the draft still read "pending", and does not say "Bekor qilindi"', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm, cancel] = buttons(card);
  writeDraftRows(gas, draftIdOf(confirm));

  press(gas, cancel.callback_data, OWNER_ID, plain(card.text));
  assert.ok(!lastEdit(gas).text.includes('Bekor qilindi'), lastEdit(gas).text);
  assert.ok(lastEdit(gas).text.includes('Saqlandi'));
  assert.strictEqual(transactions(gas).length, 1);
  assert.strictEqual(JSON.parse(gas.__cache[draftKeys(gas)[0]]).state, 'saved');
});

test('a draft a correction replaced can never write, even by a confirmation already on its way', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);
  const [key] = draftKeys(gas);
  const seen = gas.__cache[key];
  // A first press holds the claim; this one is let through beside it.
  setDraft(gas, { state: 'saving', savingAt: Date.now(), savingBy: 'the-first-press' });
  const write = gas.createTransactionBulk_;
  let replaced = '';
  gas.createTransactionBulk_ = (doc, payload) => {
    // Before it reaches the ledger, the first press is refused and gives its
    // claim back, and a correction that read the draft before the claim replaces it.
    const cache = gas.CacheService.getScriptCache();
    gas.voiceReleaseClaim_(cache, key, 'the-first-press');
    assert.strictEqual(cache.get(key), seen, 'the draft reads as the correction saw it');
    replaced = gas.voiceSwapDraft_(doc, cache, key, seen, OWNER_ID, draftIdOf(confirm), JSON.parse(seen));
    return write(doc, payload);
  };
  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  gas.createTransactionBulk_ = write;

  assert.ok(replaced, 'the correction went through');
  assert.strictEqual(transactions(gas).length, 0, 'the replaced draft wrote nothing');
  assert.deepStrictEqual(draftKeys(gas).map(k => k.split('_').pop()), [replaced]);
});

test('a correction does not replace a draft whose rows are in the ledger', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);
  const [key] = draftKeys(gas);
  const seen = gas.__cache[key];
  writeDraftRows(gas, draftIdOf(confirm));
  gas.resetRequestMemos_();
  const swapped = gas.voiceSwapDraft_(gas.appDoc_(), gas.CacheService.getScriptCache(), key, seen, OWNER_ID,
    draftIdOf(confirm), JSON.parse(seen));
  assert.strictEqual(swapped, '');
  assert.strictEqual(gas.__cache[key], seen, 'the saved draft is still there');
});

test('a pick from a card that has moved on leaves the card as it is', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Alisher aka' })]) } });
  const card = dictate(gas);
  const [, salon] = picksOf(card);
  press(gas, salon.callback_data, OWNER_ID, plain(card.text));
  const picked = lastEdit(gas);
  press(gas, confirmOf(picked).callback_data, OWNER_ID, plain(picked.text));
  const saved = lastEdit(gas);
  assert.ok(saved.text.includes('Saqlandi'));
  const editsBefore = edits(gas).length;

  // A second tap of the old choice arrives late.
  press(gas, salon.callback_data, OWNER_ID, plain(saved.text));
  assert.strictEqual(edits(gas).length, editsBefore, 'the saved card is not overwritten');
  const told = sends(gas).pop().text;
  assert.ok(told.includes('amalda emas'), told);
  assert.ok(!/saqlanmadi|qayta yuboring/.test(told), 'nothing is said of what was saved');
  assert.strictEqual(transactions(gas).length, 1);
});

test('a late "cancel" of the draft a pick replaced leaves the card, which may be saved, as it is', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Alisher aka' })]) } });
  const card = dictate(gas);
  const oldCancel = cancelOf(card);
  const [, salon] = picksOf(card);
  press(gas, salon.callback_data, OWNER_ID, plain(card.text));
  const picked = lastEdit(gas);
  press(gas, confirmOf(picked).callback_data, OWNER_ID, plain(picked.text));
  const saved = lastEdit(gas);
  assert.ok(saved.text.includes('Saqlandi'));
  const editsBefore = edits(gas).length;

  press(gas, oldCancel.callback_data, OWNER_ID, plain(saved.text));
  assert.strictEqual(edits(gas).length, editsBefore, 'the saved card is not overwritten');
  const told = sends(gas).pop().text;
  assert.ok(told.includes('amalda emas'), told);
  assert.ok(!/saqlanmadi|qayta yuboring/.test(told), 'nothing is said of what was saved');
  assert.strictEqual(transactions(gas).length, 1);
});

test('a card redrawn after its first press was cut short does not promise a report it may not have queued', () => {
  const gas = boot();
  const card = dictate(gas);
  const [confirm] = buttons(card);
  // Saved, and then the press was cut short before the card was redrawn.
  const show = gas.voiceShowTelegram_;
  gas.voiceShowTelegram_ = () => { throw new Error('cut short'); };
  try { press(gas, confirm.callback_data, OWNER_ID, plain(card.text)); } catch (error) { /* the press died */ }
  gas.voiceShowTelegram_ = show;
  assert.strictEqual(transactions(gas).length, 1);

  press(gas, confirm.callback_data, OWNER_ID, plain(card.text));
  const redrawn = lastEdit(gas).text;
  assert.ok(redrawn.includes('Saqlandi'), redrawn);
  assert.ok(!redrawn.includes('hisobot alohida yuboriladi'), 'whether a report was queued is not known');
  assert.ok(redrawn.includes('Avvalgi urinishda saqlangan'), redrawn);
  assert.strictEqual(transactions(gas).length, 1);
});

test('a reply to a card whose draft is gone does not advise sending the note again', () => {
  const gas = boot({ script: { telegram: countingTelegram() } });
  dictate(gas);
  const cardId = edits(gas).pop().message_id;
  draftKeys(gas).forEach(key => { delete gas.__cache[key]; });

  gas.doPost(postEvent(replyUpdate(cardId, "yo'q, 600 dollar")));
  const told = sends(gas).pop().text;
  assert.ok(told.includes("tuzatish qo'llanmadi"), told);
  assert.ok(!told.includes('qayta yuboring'), 'the card may have been replaced by one that was saved');
  assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 1, 'nothing is paid for');
});

test('a correction is read as of the day the note was, so a payment does not move into the new month', () => {
  const asked = [];
  const gas = boot({
    script: {
      telegram: countingTelegram(),
      claude: (url, params) => {
        const prompt = JSON.parse(params.payload).messages[0].content;
        asked.push(prompt);
        return claudeAnswer([rentEntry(prompt.includes('<correction>') ? { amount: 600 } : {})]);
      }
    }
  });
  dictate(gas);
  const cardId = edits(gas).pop().message_id;
  assert.ok(asked[0].includes('Current accounting period: ' + PERIOD + '.'));
  // As if the note had been read on the last day of the month before.
  const before = { today: '2026-10-31', period: '2026-10' };
  setDraft(gas, { asOf: before });

  gas.doPost(postEvent(replyUpdate(cardId, 'summa 600 dollar')));
  assert.strictEqual(asked.length, 2);
  assert.ok(asked[1].includes("Today's date: 2026-10-31"), asked[1].slice(0, 200));
  assert.ok(asked[1].includes('Current accounting period: 2026-10.'));
  assert.deepStrictEqual(JSON.parse(gas.__cache[draftKeys(gas)[0]]).asOf, before, 'and the corrected draft keeps that day');
});

test('the tenants offered for a payment are those of its own month', () => {
  const gas = boot();
  const context = {
    period: '2026-11',
    tenants: [
      { name: 'Left in October', endPeriod: '2026-10' }, { name: 'Gone', active: false },
      { name: 'From November', startPeriod: '2026-11' }, { name: 'Here' }
    ]
  };
  const offer = period => Array.from(gas.voiceObjectOffer_(context, [{ fix: 'object', type: 'Income', period }]).names);
  assert.deepStrictEqual(offer('2026-10'), ['Left in October', 'Here'], 'an October payment: not a tenant who begins in November');
  assert.deepStrictEqual(offer('2026-11'), ['From November', 'Here']);
  assert.deepStrictEqual(offer(''), ['From November', 'Here'], 'no month of its own: the current one');
});

test('a card with no button that still does not fit says so in a few words', () => {
  const gas = boot();
  const name = 'x'.repeat(200);
  const entry = {
    type: 'Income', tenant: '', heard: name, amount: 1, currency: 'UZS', method: 'Naqd', period: PERIOD,
    comment: 'c'.repeat(300), problem: "Bunday ijarachi ro'yxatda yo'q: " + name
  };
  const draft = { transcript: 't'.repeat(2000), entries: Array(10).fill(entry), note: '', canConfirm: false };
  const text = gas.buildVoiceCardText_(draft, 'blocked');
  assert.ok(text.length <= gas.TELEGRAM_MAX_TEXT_LENGTH, String(text.length));
  assert.ok(text.includes('juda uzun'), text.slice(0, 200));
});

test('a command typed with spaces before it is never taken for a correction', () => {
  const gas = boot({ script: { telegram: countingTelegram() } });
  dictate(gas);
  const cardId = edits(gas).pop().message_id;
  const cache = gas.CacheService.getScriptCache();
  const reply = text => ({ text, reply_to_message: { message_id: cardId } });
  assert.strictEqual(gas.isVoiceCorrection_(reply('  /yangi'), OWNER_ID, cache), false);
  assert.strictEqual(gas.isVoiceCorrection_(reply('summa 600 dollar'), OWNER_ID, cache), true);
});

test('on the Edge runtime a claim the database refused stops the update before anything is paid for, so Telegram sends it again',
  { skip: process.env.MBM_RUNTIME !== 'edge' && 'Edge runtime only' }, () => {
    const gas = boot();
    const update = voiceUpdate();
    gas.__edgeCacheFault = request => (request.method === 'post' && String(request.body || '').indexOf('voice_seen_') !== -1
      ? { code: 503, headers: {}, text: '' } : null);
    assert.throws(() => gas.doPost(postEvent(update)), error => error.lostUnderLock === true,
      'index.ts answers this with 503, and Telegram delivers the update again');
    assert.strictEqual(callsTo(gas, 'generativelanguage.googleapis.com').length, 0);
    assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 0);
    assert.strictEqual(draftKeys(gas).length, 0);

    // Delivered again once the database takes the claim, it is heard once.
    gas.__edgeCacheFault = null;
    gas.doPost(postEvent(update));
    assert.strictEqual(callsTo(gas, 'api.anthropic.com').length, 1);
    assert.strictEqual(draftKeys(gas).length, 1);
  });
