'use strict';

/**
 * "Ovoz bilan" in a real browser, against the real backend.
 *
 * The page records with the browser's own MediaRecorder (Chromium is given a
 * fake microphone), posts the recording to `script.gs` running in the test
 * harness, and shows what comes back. Only the two outside services are
 * stubbed, at the backend's network boundary.
 *
 * What is pinned is the promise the screen makes: nothing is stored until
 * "Tasdiqlash" is pressed, pressing it stores exactly what the card showed,
 * once, and a draft the backend could not stand behind cannot be confirmed
 * here at all — it can only be finished by hand in the Ommaviy grid.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { loadScript, readJsonOutput, postEvent, currentPeriodKey } = require('./gas-harness');

const ROOT = path.join(__dirname, '..');

let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch (error) {
  chromium = null;
}

const describe = chromium ? test.describe : test.describe.skip;

const ADMIN_KEY = 'omad-voice-e2e-key';
const ANTHROPIC_KEY = 'sk-ant-api03-FakeKeyForTestsOnly_0123456789abcdef';
const GEMINI_KEY = 'fake-gemini-key-for-tests_0123456789';
const PERIOD = currentPeriodKey();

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
  getContentText: () => JSON.stringify(body)
});

const rentEntry = (overrides = {}) => Object.assign({
  type: 'Income', object: 'Alisher Salon', amount: 500, currency: 'USD',
  method: 'Naqd', period: PERIOD, comment: 'ijara'
}, overrides);

function startStaticServer() {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** The backend with both services answering what `script` says. */
function bootBackend(options = {}) {
  const script = Object.assign({ transcript: 'Alisherdan besh yuz dollar ijara oldim', entries: [rentEntry()], note: '' }, options);
  const heard = [];
  const backend = loadScript({
    properties: Object.assign({
      OMAD_ADMIN_KEY: ADMIN_KEY,
      TELEGRAM_BOT_TOKEN: '123456789:AAFakeTokenForTestsOnly_0123456789abcd',
      TELEGRAM_GROUP_CHAT_ID: '-1001234567890',
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      VOICE_STT_API_KEY: GEMINI_KEY
    }, options.properties || {}),
    sheets: {
      System_Config: [
        ['Omad_Rates', JSON.stringify({ [PERIOD]: { buy: 12000, sell: 12500 } })],
        ['Omad_Tenants', JSON.stringify(TENANTS)],
        ['Omad_Active_Transactions_Sheet', 'Omad_Transactions_V2']
      ],
      Omad_Transactions_V2: [LEDGER_HEADER]
    },
    fetch: (url, params) => {
      if (url.indexOf('generativelanguage.googleapis.com') !== -1) {
        if (params.method === 'get') return json({ name: 'models/gemini-3.8-flash' });
        // "Tekshirish" asks each model for one word, with no recording in it.
        const audio = JSON.parse(params.payload).input.find(part => part.type === 'audio');
        if (audio) heard.push(audio);
        return json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: script.transcript }] }] });
      }
      if (url.indexOf('api.anthropic.com') !== -1) {
        if (params.method === 'get') return json({ id: 'claude-sonnet-5-5' });
        return json({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: JSON.stringify({ entries: script.entries, note: script.note }) }]
        });
      }
      return json({ ok: true, result: { message_id: 555 } });
    }
  });
  backend.__heard = heard;
  return backend;
}

function storedRows(backend) {
  return backend.__spreadsheet.getSheetByName('Omad_Transactions_V2')
    .getDataRange().getValues().slice(1).filter(r => r[0])
    .map(r => {
      const out = {};
      LEDGER_HEADER.forEach((name, i) => { out[name] = r[i]; });
      return out;
    });
}

describe('Ovoz bilan kiritish, in a browser against the real backend', () => {
  let server; let browser; let baseUrl;

  test.before(async () => {
    server = await startStaticServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    // A microphone that needs no hardware and no permission prompt.
    browser = await chromium.launch({
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
  });

  test.after(async () => {
    if (browser) await browser.close();
    if (server) server.close();
  });

  /**
   * Opens the admin on the Yangi tab. `hold` keeps every bulk save in the air
   * until released; `lose: { count }` saves that many and drops their answers
   * (`write: false`: drops them before they reach the backend); `failCheck`
   * drops every question about an earlier save.
   */
  async function openAdmin(options = {}) {
    const backend = options.backend || bootBackend(options);
    const submitted = [];
    const checks = [];
    const waiting = [];
    const context = await browser.newContext({ viewport: { width: 414, height: 896 }, permissions: ['microphone'] });

    await context.addInitScript(() => {
      localStorage.setItem('omad_role', 'omad_admin');
      localStorage.setItem('omad_session', 'e2e-session-token');
      localStorage.setItem('omad_session_expires', String(Date.now() + 86400000));
      localStorage.setItem('omad_user', 'tester');
    });

    await context.route('**script.google.com/**', async route => {
      const request = route.request();
      if (request.method() === 'GET') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        return;
      }
      let payload = {};
      try { payload = JSON.parse(request.postData() || '{}'); } catch (e) { payload = {}; }
      const answered = () => readJsonOutput(backend.doPost(postEvent(
        Object.assign({}, payload, { sessionToken: undefined, adminKey: ADMIN_KEY }))));
      const fulfill = () => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answered()) });

      if (payload.action === 'create_transaction_bulk') {
        submitted.push(payload);
        if (options.lose && options.lose.count > 0) {
          // The save is done; its answer never reaches the page.
          options.lose.count -= 1;
          if (options.lose.write !== false) answered();
          await route.abort('failed');
          return;
        }
        if (options.hold) {
          await new Promise(resolve => waiting.push(async () => { await fulfill(); resolve(); }));
          return;
        }
      }
      if (payload.action === 'check_voice_save') {
        checks.push(payload);
        if (options.failCheck) {
          await route.abort('failed');
          return;
        }
      }
      // Sign-in attempts are limited per minute; these tests are not about that.
      Object.keys(backend.__cache).filter(k => k.indexOf('rl_auth_key') === 0).forEach(k => { delete backend.__cache[k]; });
      await fulfill();
    });

    const page = await context.newPage();
    const pageErrors = [];
    const alerts = [];
    page.on('pageerror', error => pageErrors.push(String(error)));
    await page.exposeFunction('recordAlert', text => { alerts.push(text); });
    await page.goto(`${baseUrl}/omad_admin.html`);
    await page.waitForFunction(() => Array.isArray(app.tenants) && app.tenants.length > 0);
    await page.evaluate(() => { window.alert = text => { window.recordAlert(String(text)); }; window.confirm = () => true; });

    await page.click('#nav-entry');
    await page.waitForSelector('#tab-entry.active');

    async function release() {
      while (!waiting.length) await page.waitForTimeout(20);
      await waiting.shift()();
    }
    return { page, context, backend, submitted, checks, pageErrors, alerts, release };
  }

  async function dictateText(page, text) {
    await page.click('#tab-entry .voice-open-btn');
    await page.waitForSelector('#voiceModal:not(.hidden)');
    await page.fill('#voiceText', text);
    await page.click('#voiceTextBtn');
  }

  test('a typed note becomes a card, and only the confirm button stores it', async () => {
    const { page, context, backend, submitted, pageErrors, alerts } = await openAdmin();
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');

      assert.strictEqual(storedRows(backend).length, 0, 'a card on screen is not a row in the ledger');
      assert.strictEqual(submitted.length, 0);
      assert.match(await page.textContent('#voiceDraftBanner'), /Hali hech narsa saqlanmadi/);
      assert.match(await page.textContent('#voiceTranscript'), /Alisherdan besh yuz dollar ijara oldim/);
      assert.strictEqual(await page.textContent('.voice-entry-object'), 'Alisher Salon');
      assert.match(await page.textContent('.voice-entry-amount'), /500\s*USD/);
      assert.match(await page.textContent('.voice-entry'), /Kirim/);
      assert.strictEqual(await page.isDisabled('#voiceConfirmBtn'), false);

      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      const rows = storedRows(backend);
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].Tenant, 'Alisher Salon');
      assert.strictEqual(Number(rows[0].Amount), 500);
      assert.strictEqual(rows[0].Currency, 'USD');
      assert.strictEqual(rows[0].Type, 'Income');
      assert.strictEqual(rows[0].Period, PERIOD);
      assert.strictEqual(rows[0].Source, 'Web');
      assert.deepStrictEqual(alerts, ['Yozuv saqlandi.']);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('a recording from the microphone reaches the backend as audio and comes back as a card', async () => {
    const { page, context, backend, pageErrors } = await openAdmin();
    try {
      await page.click('#tab-entry .voice-open-btn');
      await page.click('#voiceRecordBtn');
      await page.waitForFunction(() => /To'xtatish/.test(document.getElementById('voiceRecordLabel').textContent));
      assert.strictEqual(await page.getAttribute('#voiceRecordBtn', 'aria-pressed'), 'true');
      await page.waitForTimeout(1200);
      await page.click('#voiceRecordBtn');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');

      assert.strictEqual(backend.__heard.length, 1);
      assert.strictEqual(backend.__heard[0].mime_type, 'audio/webm');
      const bytes = Buffer.from(backend.__heard[0].data, 'base64');
      assert.ok(bytes.length > 200, 'something was actually recorded');
      assert.strictEqual(bytes.subarray(0, 4).toString('hex'), '1a45dfa3', 'a WebM file, intact');
      assert.strictEqual(storedRows(backend).length, 0);

      const live = await page.evaluate(() => navigator.mediaDevices.enumerateDevices().then(() => (voiceStream ? 1 : 0)));
      assert.strictEqual(live, 0, 'the microphone is released once the recording is sent');
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('closing the dialog, or starting again, discards the draft without storing anything', async () => {
    const { page, context, backend, submitted } = await openAdmin();
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      await page.click('#voiceRetryBtn');
      await page.waitForSelector('#voiceStepInput:not(.hidden)');
      await page.click('#voiceModal [aria-label="Yopish"]');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      assert.strictEqual(submitted.length, 0);
      assert.strictEqual(storedRows(backend).length, 0);
    } finally {
      await context.close();
    }
  });

  test('a stray tap beside the dialog closes it only when nothing would be lost', async () => {
    const { page, context, backend, pageErrors } = await openAdmin();
    const tapBeside = () => page.evaluate(() => document.getElementById('voiceModal').click());
    try {
      // Idle: the tap closes it, like every other dialog on the page.
      await page.click('#tab-entry .voice-open-btn');
      await page.waitForSelector('#voiceModal:not(.hidden)');
      await tapBeside();
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      // Recording: the tap is ignored and the recording goes on.
      await page.click('#tab-entry .voice-open-btn');
      await page.click('#voiceRecordBtn');
      await page.waitForFunction(() => /To'xtatish/.test(document.getElementById('voiceRecordLabel').textContent));
      await tapBeside();
      assert.strictEqual(await page.isVisible('#voiceModal'), true);
      assert.strictEqual(await page.getAttribute('#voiceRecordBtn', 'aria-pressed'), 'true');
      await page.waitForTimeout(1000);
      await page.click('#voiceRecordBtn');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      assert.strictEqual(backend.__heard.length, 1, 'what was said still arrived');

      // A draft on screen: the tap is ignored, the close button is not.
      await tapBeside();
      assert.strictEqual(await page.isVisible('#voiceStepDraft'), true);
      await page.click('#voiceModal [aria-label="Yopish"]');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      assert.strictEqual(storedRows(backend).length, 0);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('pressing confirm again while the save is in the air is still one submission', async () => {
    const { page, context, backend, submitted, release } = await openAdmin({ hold: true });
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      await page.click('#voiceConfirmBtn');
      await page.waitForFunction(() => document.getElementById('voiceConfirmBtn').disabled);
      await page.evaluate(() => { confirmVoiceDraft(); closeVoiceEntry(); });

      assert.strictEqual(await page.isVisible('#voiceModal'), true, 'a save in flight cannot be closed away');
      await release();
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      assert.strictEqual(submitted.length, 1);
      assert.strictEqual(storedRows(backend).length, 1);
    } finally {
      await context.close();
    }
  });

  test('a refused save keeps the card, and the next press is a retry of the same submission', async () => {
    const backend = bootBackend();
    const { page, context, submitted } = await openAdmin({ backend });
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');

      // The tenant is removed between the card and the press, then restored.
      const config = backend.__spreadsheet.getSheetByName('System_Config');
      const values = config.getDataRange().getValues();
      const row = values.findIndex(r => r[0] === 'Omad_Tenants');
      config.getRange(row + 1, 2).setValue(JSON.stringify([TENANTS[0]]));

      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceError:not(.hidden)');
      assert.strictEqual(storedRows(backend).length, 0);
      assert.strictEqual(await page.isVisible('#voiceStepDraft'), true);

      config.getRange(row + 1, 2).setValue(JSON.stringify(TENANTS));
      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      assert.strictEqual(submitted.length, 2);
      assert.strictEqual(submitted[0].requestId, submitted[1].requestId);
      assert.strictEqual(storedRows(backend).length, 1);
    } finally {
      await context.close();
    }
  });

  test('after a save whose answer was lost, only the same submission can be made again', async () => {
    const backend = bootBackend();
    const { page, context, submitted, alerts, pageErrors } = await openAdmin({ backend, lose: { count: 1 } });
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceError:not(.hidden)');

      assert.strictEqual(storedRows(backend).length, 1, 'the row is in, whatever the page was told');
      assert.match(await page.textContent('#voiceError'), /saqlangan bo'lishi ham mumkin/);
      // The grid and a new dictation would each submit these rows under a new id.
      assert.strictEqual(await page.isDisabled('#voiceEditBtn'), true);
      assert.strictEqual(await page.isDisabled('#voiceRetryBtn'), true);
      assert.strictEqual(await page.isDisabled('#voiceConfirmBtn'), false);
      await page.evaluate(() => editVoiceDraft());
      assert.strictEqual(await page.isVisible('#voiceStepDraft'), true, 'and not by calling it directly either');

      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      assert.strictEqual(submitted.length, 2);
      assert.strictEqual(submitted[0].requestId, submitted[1].requestId);
      assert.strictEqual(storedRows(backend).length, 1);
      assert.deepStrictEqual(alerts, ['Bu yozuvlar allaqachon saqlangan.']);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('a retry refused after a lost answer asks the ledger before it lets the draft be changed', async () => {
    const backend = bootBackend();
    const { page, context, submitted, checks, alerts, pageErrors } = await openAdmin({ backend, lose: { count: 1 } });
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceError:not(.hidden)');
      assert.strictEqual(storedRows(backend).length, 1);

      // The retry is checked before the ledger is searched, so it is refused
      // over rows that are already in.
      const config = backend.__spreadsheet.getSheetByName('System_Config');
      const values = config.getDataRange().getValues();
      const row = values.findIndex(r => r[0] === 'Omad_Tenants');
      config.getRange(row + 1, 2).setValue(JSON.stringify([TENANTS[0]]));

      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });

      assert.strictEqual(submitted.length, 2);
      assert.strictEqual(checks.length, 1);
      assert.strictEqual(checks[0].requestId, submitted[0].requestId);
      assert.strictEqual(storedRows(backend).length, 1);
      assert.deepStrictEqual(alerts, ['Bu yozuvlar allaqachon saqlangan.']);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('a lost save that reaches the server after the page was told "not there" is refused, and the next press is new', async () => {
    const backend = bootBackend();
    const { page, context, submitted, checks, alerts, pageErrors } = await openAdmin({ backend, lose: { count: 1, write: false } });
    const late = () => readJsonOutput(backend.doPost(postEvent(
      Object.assign({}, submitted[0], { sessionToken: undefined, adminKey: ADMIN_KEY }))));
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceError:not(.hidden)');

      // The retry is refused, and the ledger, asked, does not hold the rows.
      const config = backend.__spreadsheet.getSheetByName('System_Config');
      const values = config.getDataRange().getValues();
      const row = values.findIndex(r => r[0] === 'Omad_Tenants');
      config.getRange(row + 1, 2).setValue(JSON.stringify([TENANTS[0]]));
      await page.click('#voiceConfirmBtn');
      await page.waitForFunction(() => !voiceSaving && !voiceDraft.uncertain);
      assert.strictEqual(checks.length, 1);
      assert.doesNotMatch(await page.textContent('#voiceError'), /saqlangan bo'lishi mumkin/);
      assert.strictEqual(await page.isDisabled('#voiceEditBtn'), false, 'settled: the draft can be changed');

      // The first attempt only now reaches the server: it writes nothing.
      config.getRange(row + 1, 2).setValue(JSON.stringify(TENANTS));
      const answer = late();
      assert.strictEqual(answer.code, 'bulk_request_void');
      assert.strictEqual(storedRows(backend).length, 0);

      // The next press is a submission of its own, and it is saved once.
      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });
      assert.strictEqual(submitted.length, 3);
      assert.strictEqual(submitted[1].requestId, submitted[0].requestId);
      assert.notStrictEqual(submitted[2].requestId, submitted[0].requestId);
      assert.strictEqual(storedRows(backend).length, 1);
      assert.deepStrictEqual(alerts, ['Yozuv saqlandi.']);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('closing a draft whose save may have gone through asks the ledger first', async () => {
    // It went through: the close says so instead of forgetting it.
    let opened = await openAdmin({ lose: { count: 1 } });
    try {
      await dictateText(opened.page, 'Alisherdan besh yuz dollar ijara oldim');
      await opened.page.click('#voiceConfirmBtn');
      await opened.page.waitForSelector('#voiceError:not(.hidden)');
      await opened.page.click('#voiceModal [aria-label="Yopish"]');
      await opened.page.waitForSelector('#voiceModal.hidden', { state: 'attached' });
      assert.strictEqual(opened.checks.length, 1);
      assert.deepStrictEqual(opened.alerts, ['Bu yozuvlar allaqachon saqlangan.']);
      assert.strictEqual(storedRows(opened.backend).length, 1);
    } finally {
      await opened.context.close();
    }

    // It never arrived: the dialog simply closes.
    opened = await openAdmin({ lose: { count: 1, write: false } });
    try {
      await dictateText(opened.page, 'Alisherdan besh yuz dollar ijara oldim');
      await opened.page.click('#voiceConfirmBtn');
      await opened.page.waitForSelector('#voiceError:not(.hidden)');
      await opened.page.click('#voiceModal [aria-label="Yopish"]');
      await opened.page.waitForSelector('#voiceModal.hidden', { state: 'attached' });
      assert.deepStrictEqual(opened.alerts, []);
      assert.strictEqual(storedRows(opened.backend).length, 0);
      // If the lost attempt arrives now, it is refused: the close was told "not there".
      const late = readJsonOutput(opened.backend.doPost(postEvent(
        Object.assign({}, opened.submitted[0], { sessionToken: undefined, adminKey: ADMIN_KEY }))));
      assert.strictEqual(late.code, 'bulk_request_void');
      assert.strictEqual(storedRows(opened.backend).length, 0);
    } finally {
      await opened.context.close();
    }

    // Nobody can say: the first press warns, the second closes.
    opened = await openAdmin({ lose: { count: 1, write: false }, failCheck: true });
    try {
      await dictateText(opened.page, 'Alisherdan besh yuz dollar ijara oldim');
      await opened.page.click('#voiceConfirmBtn');
      await opened.page.waitForSelector('#voiceError:not(.hidden)');
      await opened.page.click('#voiceModal [aria-label="Yopish"]');
      await opened.page.waitForFunction(() => /noma'lum/.test(document.getElementById('voiceError').textContent));
      assert.strictEqual(await opened.page.isVisible('#voiceStepDraft'), true);
      assert.match(await opened.page.textContent('#voiceError'), /Tarixni tekshiring/);
      await opened.page.click('#voiceModal [aria-label="Yopish"]');
      await opened.page.waitForSelector('#voiceModal.hidden', { state: 'attached' });
      assert.deepStrictEqual(opened.pageErrors, []);
    } finally {
      await opened.context.close();
    }
  });

  test('the card shows the month\'s debt and a look-alike already in the ledger, and still saves', async () => {
    const backend = bootBackend();
    const seeded = readJsonOutput(backend.doPost(postEvent({
      adminKey: ADMIN_KEY, action: 'create_transaction_bulk', requestId: 'seed_e2e_1', source: 'Web', createdBy: 'tester',
      deferReports: true,
      entries: [{ kind: 'ordinary', type: 'Income', tenant: 'Alisher Salon', period: PERIOD, amount: 500, currency: 'USD', method: 'Naqd', comment: '' }]
    })));
    assert.strictEqual(seeded.status, 'success');
    const { page, context, pageErrors } = await openAdmin({ backend });
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      assert.match(await page.textContent('.voice-entry-debt'), /qarz yo'q/);
      assert.match(await page.textContent('.voice-entry-lookalike'), /Shunga o'xshash yozuv bor/);
      assert.strictEqual(await page.isDisabled('#voiceConfirmBtn'), false, 'information, not a block');
      await page.click('#voiceConfirmBtn');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });
      assert.strictEqual(storedRows(backend).length, 2);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('the keyboard is taken into the dialog, kept in it, and given back', async () => {
    const { page, context, pageErrors } = await openAdmin();
    const focused = () => page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.className));
    try {
      await page.focus('#tab-entry .voice-open-btn');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#voiceModal:not(.hidden)');
      assert.strictEqual(await focused(), 'voiceRecordBtn');

      // Round the dialog and back, never out into the page behind it.
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab');
        assert.strictEqual(await page.evaluate(() => document.getElementById('voiceModal').contains(document.activeElement)), true);
      }
      await page.keyboard.press('Shift+Tab');
      assert.strictEqual(await page.evaluate(() => document.getElementById('voiceModal').contains(document.activeElement)), true);

      await page.keyboard.press('Escape');
      await page.waitForSelector('#voiceModal.hidden', { state: 'attached' });
      assert.match(await focused(), /voice-open-btn/, 'focus returns to the button that opened it');
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('a draft with a problem cannot be confirmed; "Tahrirlash" moves it to the grid with no tenant guessed', async () => {
    const { page, context, backend, submitted } = await openAdmin({
      entries: [
        rentEntry({ object: 'Bobur Market', amount: 700000, currency: 'UZS' }),
        { type: 'Expense', object: 'Umumiy Bankdan', amount: 350000, currency: 'UZS', method: 'Bank', period: PERIOD, comment: 'svet' }
      ],
      note: 'Ijarachi nomi aniq emas.'
    });
    try {
      await dictateText(page, 'Bobur marketdan yetti yuz ming oldim, bankdan svetga uch yuz ellik ming');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');

      assert.strictEqual(await page.isDisabled('#voiceConfirmBtn'), true);
      assert.match(await page.textContent('#voiceDraftBanner'), /saqlab bo'lmaydi/);
      assert.match(await page.textContent('.voice-entry-problem'), /Bobur Market/);
      assert.match(await page.textContent('#voiceNote'), /Ijarachi nomi aniq emas/);
      // Not through the button, and not around it either.
      await page.evaluate(() => confirmVoiceDraft());
      assert.strictEqual(submitted.length, 0);

      await page.click('#voiceEditBtn');
      await page.waitForSelector('#tab-bulk.active');
      const grid = await page.$$eval('.bulk-row', rows => rows.map(row => ({
        kind: row.querySelector('.bulk-kind').value,
        tenant: row.querySelector('.bulk-tenant').value,
        amount: row.querySelector('.bulk-amount').value.replace(/\s/g, ''),
        method: row.querySelector('.bulk-method').value,
        comment: row.querySelector('.bulk-comment').value
      })));
      assert.deepStrictEqual(grid, [
        { kind: 'income', tenant: '', amount: '700000', method: 'Naqd', comment: 'ijara' },
        { kind: 'expense', tenant: 'Umumiy Bankdan', amount: '350000', method: 'Bank', comment: 'svet' }
      ]);

      await page.click('#bulkSubmitBtn');
      await page.waitForSelector('#bulkError:not(.hidden)');
      assert.match(await page.textContent('#bulkError'), /obyekt tanlanmagan/);
      assert.strictEqual(storedRows(backend).length, 0);
    } finally {
      await context.close();
    }
  });

  test('without the keys the dialog says so and leads to the settings card', async () => {
    const { page, context } = await openAdmin({ properties: { ANTHROPIC_API_KEY: '', VOICE_STT_API_KEY: '' } });
    try {
      await dictateText(page, 'Alisherdan besh yuz dollar ijara oldim');
      await page.waitForSelector('#voiceError:not(.hidden)');
      assert.match(await page.textContent('#voiceError'), /hali sozlanmagan/);

      await page.click('#voiceSettingsLink');
      await page.waitForSelector('#settings-telegram:not(.hidden)');
      await page.waitForFunction(() => /O'rnatilmagan/.test(document.getElementById('voiceAnthropicStatus').textContent));
      assert.match(await page.textContent('#voiceReadyStatus'), /Sozlanmagan/);
    } finally {
      await context.close();
    }
  });

  test('with only the Claude key, a recording names the missing Gemini key and typing still works', async () => {
    const { page, context, backend, pageErrors } = await openAdmin({ properties: { VOICE_STT_API_KEY: '' } });
    try {
      await page.click('#tab-entry .voice-open-btn');
      await page.click('#voiceRecordBtn');
      await page.waitForFunction(() => /To'xtatish/.test(document.getElementById('voiceRecordLabel').textContent));
      await page.waitForTimeout(800);
      await page.click('#voiceRecordBtn');
      await page.waitForSelector('#voiceError:not(.hidden)');

      const said = await page.textContent('#voiceError');
      assert.match(said, /Gemini kaliti kerak/);
      assert.doesNotMatch(said, /hali sozlanmagan/);
      assert.ok(await page.isVisible('#voiceSettingsLink'), 'the way to the settings is offered');
      assert.strictEqual(backend.__heard.length, 0, 'nothing was sent to be heard');

      // The dialog is still open on its first step: the same note, typed.
      await page.fill('#voiceText', 'Alisherdan besh yuz dollar ijara oldim');
      await page.click('#voiceTextBtn');
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');
      assert.strictEqual(storedRows(backend).length, 0);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('the settings card stores the keys and never shows them again', async () => {
    const { page, context, backend, pageErrors } = await openAdmin({ properties: { ANTHROPIC_API_KEY: '', VOICE_STT_API_KEY: '' } });
    try {
      await page.click('#nav-settings');
      await page.evaluate(() => showSettingsSection('telegram'));
      await page.fill('#voiceAnthropicKey', ANTHROPIC_KEY);
      await page.fill('#voiceSttKey', GEMINI_KEY);
      await page.click('#voiceSettingsSaveBtn');
      await page.waitForFunction(() => /saqlandi/.test(document.getElementById('voiceSettingsMessage').textContent));

      assert.strictEqual(backend.__properties.ANTHROPIC_API_KEY, ANTHROPIC_KEY);
      assert.strictEqual(backend.__properties.VOICE_STT_API_KEY, GEMINI_KEY);
      assert.strictEqual(await page.inputValue('#voiceAnthropicKey'), '');
      assert.strictEqual(await page.inputValue('#voiceSttKey'), '');
      assert.match(await page.textContent('#voiceAnthropicStatus'), new RegExp("O'rnatilgan.*" + ANTHROPIC_KEY.slice(-4)));
      assert.match(await page.textContent('#voiceReadyStatus'), /Tayyor/);
      const html = await page.content();
      assert.ok(!html.includes(ANTHROPIC_KEY) && !html.includes(GEMINI_KEY));

      assert.match(await page.textContent('#voiceSttActiveStatus'), /Hali tekshirilmagan/);
      await page.click('#voiceSettingsTestBtn');
      await page.waitForFunction(() => /Claude API ishlayapti/.test(document.getElementById('voiceSettingsMessage').textContent));
      assert.match(await page.textContent('#voiceSettingsMessage'), /Gemini API ishlayapti, asosiy model: gemini-3\.8-flash/);
      assert.match(await page.textContent('#voiceSttActiveStatus'), /^gemini-3\.8-flash \(tekshirildi: \d\d\.\d\d \d\d:\d\d\)$/);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });
  test('a recording started while the one before is still being read is the one answered', async () => {
    const { page, context, backend, pageErrors } = await openAdmin();
    try {
      await page.click('#tab-entry .voice-open-btn');
      // Each recording's read is held until the test lets it go, and says which one it was.
      await page.evaluate(() => {
        window.heldReads = [];
        window.voiceBlobToBase64 = () => new Promise(resolve => {
          const name = window.heldReads.length === 0 ? 'QUFBQQ==' : 'QkJCQg==';
          window.heldReads.push(() => resolve(name));
        });
      });
      const record = async () => {
        await page.click('#voiceRecordBtn');
        await page.waitForFunction(() => /To'xtatish/.test(document.getElementById('voiceRecordLabel').textContent));
        await page.waitForTimeout(900);
        await page.click('#voiceRecordBtn');
        await page.waitForFunction(() => !voiceRecorder);
      };
      await record();
      await page.waitForFunction(() => window.heldReads.length === 1);
      await record();
      await page.waitForFunction(() => window.heldReads.length === 2);
      // The first read finishes first.
      await page.evaluate(() => { window.heldReads[0](); });
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.heldReads[1](); });
      await page.waitForSelector('#voiceStepDraft:not(.hidden)');

      assert.deepStrictEqual(backend.__heard.map(h => h.data), ['QkJCQg=='], 'the second recording, and only it');
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  test('a model name typed while the settings are being saved is kept, not replaced by the one saved', async () => {
    const { page, context, pageErrors } = await openAdmin();
    try {
      await page.click('#nav-settings');
      await page.evaluate(() => showSettingsSection('telegram'));
      await page.evaluate(() => {
        const real = window.callBackend;
        window.voiceSaves = [];
        window.callBackend = (payload, ...rest) => {
          if (!payload || payload.action !== 'save_voice_settings') return real(payload, ...rest);
          window.voiceSaves.push(payload.parseModel);
          if (window.voiceSaves.length > 1) return real(payload, ...rest);
          return new Promise(resolve => { window.releaseVoiceSave = () => resolve(real(payload, ...rest)); });
        };
      });
      await page.fill('#voiceParseModel', 'claude-model-a');
      await page.click('#voiceSettingsSaveBtn');
      await page.waitForFunction(() => typeof window.releaseVoiceSave === 'function');
      await page.fill('#voiceParseModel', 'claude-model-b');
      // One save at a time: a second one is not sent while the first is out.
      assert.strictEqual(await page.isDisabled('#voiceSettingsSaveBtn'), true);
      await page.evaluate(() => saveVoiceSettings());
      assert.deepStrictEqual(await page.evaluate(() => window.voiceSaves), ['claude-model-a']);
      await page.focus('#voiceSttModel');
      await page.evaluate(() => window.releaseVoiceSave());
      await page.waitForFunction(() => /saqlandi/.test(document.getElementById('voiceSettingsMessage').textContent));

      assert.strictEqual(await page.inputValue('#voiceParseModel'), 'claude-model-b', 'the newer edit stays');
      // ...and is saved by the next press.
      assert.strictEqual(await page.isDisabled('#voiceSettingsSaveBtn'), false);
      await page.click('#voiceSettingsSaveBtn');
      await page.waitForFunction(() => window.voiceSaves.length === 2);
      assert.deepStrictEqual(await page.evaluate(() => window.voiceSaves), ['claude-model-a', 'claude-model-b']);
      assert.deepStrictEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });
});
