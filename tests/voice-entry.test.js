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
        return { getResponseCode: () => 200, getContentText: () => '', getContent: () => VOICE_BYTES.slice() };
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

function press(gas, data, fromId = OWNER_ID) {
  return gas.doPost(postEvent({
    callback_query: { id: 'cb1', from: { id: fromId }, data, message: { message_id: 555, chat: { id: fromId, type: 'private' } } }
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
  assert.ok([12000, 12500].includes(Number(rows[0].Rate_Used)), 'the rate is the ledger\'s own, frozen at the save');
  assert.strictEqual(Number(rows[0].Amount_UZS), 500 * Number(rows[0].Rate_Used));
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
        { type: 'Expense', object: '', amount: 350000.4, currency: 'UZS', method: 'Bank', period: PERIOD, comment: 'svet' }
      ])
    }
  });
  const card = dictate(gas);
  assert.ok(card.text.includes('1) ') && card.text.includes('2) '));
  assert.ok(card.text.includes('Umumiy Bankdan'), 'an expense with no object comes out of the bucket its method names');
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

test('a tenant that is not on the list cannot be confirmed', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Bobur Market' })]) } });
  const card = dictate(gas);

  assert.ok(card.text.includes("Saqlab bo'lmaydi"));
  assert.ok(card.text.includes('Bobur Market'), 'the owner sees what was understood');
  assert.strictEqual(buttons(card).length, 0);
  assert.strictEqual(draftKeys(gas).length, 0, 'there is nothing a button could save');
  assert.strictEqual(transactions(gas).length, 0);
});

test('an amount the reader could not make out is a problem, not a zero entry', () => {
  for (const amount of [0, -500, 'besh yuz', null]) {
    const gas = boot({ script: { claude: claudeAnswer([rentEntry({ amount })], 'Summa aniq eshitilmadi.') } });
    const card = dictate(gas);
    assert.ok(card.text.includes('Summa aniqlanmadi'), `amount ${amount}`);
    assert.ok(card.text.includes('Summa aniq eshitilmadi.'), 'the note is shown');
    assert.strictEqual(buttons(card).length, 0);
  }
});

test('one bad entry blocks the whole card: a note is saved whole or not at all', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry(), rentEntry({ object: '' })]) } });
  const card = dictate(gas);
  assert.strictEqual(buttons(card).length, 0);
  assert.strictEqual(draftKeys(gas).length, 0);
});

test('fields outside what the ledger knows are brought back inside it', () => {
  const gas = boot({
    script: {
      claude: claudeAnswer([{
        type: 'Refund', object: 'apteka', amount: 1200000.7, currency: 'EUR', method: 'Crypto',
        period: 'noyabr', comment: '  ijara   uchun  ', extra: 'ignored'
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

test('an income into an expense bucket is refused', () => {
  const gas = boot({ script: { claude: claudeAnswer([rentEntry({ object: 'Umumiy Naqd Puldan' })]) } });
  const card = dictate(gas);
  assert.strictEqual(buttons(card).length, 0);
  assert.ok(card.text.includes('ijarachi aniqlanmadi'));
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
  for (const action of ['voice_parse_entry', 'get_voice_settings', 'save_voice_settings', 'test_voice_settings']) {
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
  let refused = 0;
  for (let i = 0; i < 25; i++) {
    // The admin key has a ceiling of its own, lower than this one.
    Object.keys(gas.__cache).filter(k => k.indexOf('rl_auth_key') === 0).forEach(k => { delete gas.__cache[k]; });
    if (post(gas, { action: 'voice_parse_entry', text: 'Aptekadan 1 mln oldim' }).status === 'error') refused += 1;
  }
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

test('"Tekshirish" asks each service about its key and model, and spends nothing', () => {
  const gas = boot({
    script: {
      claude: (url, params) => (params.method === 'get' ? json({ id: 'claude-sonnet-5-5' }) : claudeAnswer([])),
      gemini: (url, params) => (params.method === 'get'
        ? json({ error: { code: 404, message: 'models/gemini-3.8-flash is not found' } }, 404)
        : geminiAnswer('x'))
    }
  });
  const result = post(gas, { action: 'test_voice_settings' });

  assert.strictEqual(result.anthropic.ok, true);
  assert.strictEqual(result.stt.ok, false);
  assert.ok(result.stt.message.includes('404'));
  const calls = gas.__fetchCalls.filter(c => /anthropic|googleapis/.test(c.url));
  assert.deepStrictEqual(calls.map(c => c.params.method), ['get', 'get']);
  assert.ok(calls[0].url.endsWith('/v1/models/claude-sonnet-5-5'));
  assert.ok(calls[1].url.endsWith('/v1beta/models/gemini-3.8-flash'));
});
