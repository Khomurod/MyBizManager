'use strict';

// ==========================================================
// Ovoz bilan kiritish — say it, check it, confirm it
// ----------------------------------------------------------
// The owner dictates what happened ("Alisherdan noyabr uchun besh yuz dollar
// ijara oldim"), in Uzbek, Russian or both. The recording goes to the backend,
// which has it transcribed and read into entries, and answers with a DRAFT.
// Nothing is saved by that. The draft is shown here as a card, and only
// "Tasdiqlash va saqlash" records it.
//
// Two things this file deliberately does not do:
//
//   - It does not save through a path of its own. A confirmed draft is one
//     `create_transaction_bulk` submission, the action the Ommaviy tab uses,
//     with a request id made when the draft arrived — so pressing the button
//     twice, or retrying after an uncertain answer, lands on the same rows.
//   - It does not repair a draft. An entry the backend could not stand behind
//     (an unknown tenant, an amount it could not make out) arrives with a
//     `problem`, the confirm button stays off, and "Tahrirlash" hands the
//     whole thing to the Ommaviy grid, where a person finishes it.
//
// The same thing works in Telegram: a voice message to the bot comes back as
// the same card with the same two choices (apps-script/28_voice_entry.gs).
// ==========================================================

/** A note, not a meeting: recording stops by itself here. */
const VOICE_MAX_RECORD_SECONDS = 120;
/** What the backend accepts (base64 characters). Checked here to fail early. */
const VOICE_MAX_AUDIO_BASE64 = 4 * 1024 * 1024;

let voiceRecorder = null;
let voiceStream = null;
let voiceTimer = null;
let voiceStartedAt = 0;

/** `{ transcript, entries, note, canConfirm, requestId }` while a card is shown. */
let voiceDraft = null;
/** A draft is being asked for. */
let voiceBusy = false;
/** A confirmed draft is being saved: the modal cannot be closed under it. */
let voiceSaving = false;
/** Bumped by every reset, so an answer that arrives late is recognised as late. */
let voiceSeq = 0;
/**
 * The settings are being saved. One save at a time: two in flight can answer
 * out of order, and the older answer would put back a model name the server
 * no longer holds. The fields stay editable meanwhile.
 */
let voiceSettingsSaving = false;

function voiceEl(id) {
    return document.getElementById(id);
}

function voiceModalOpen() {
    const modal = voiceEl('voiceModal');
    return !!modal && !modal.classList.contains('hidden');
}

/** One of 'input', 'working', 'draft'. */
function showVoiceStep(step, workingText) {
    voiceEl('voiceStepInput').classList.toggle('hidden', step !== 'input');
    voiceEl('voiceStepWorking').classList.toggle('hidden', step !== 'working');
    voiceEl('voiceStepDraft').classList.toggle('hidden', step !== 'draft');
    if (workingText) voiceEl('voiceWorkingText').textContent = workingText;
}

function setVoiceError(message, offerSettings) {
    const box = voiceEl('voiceError');
    box.textContent = message || '';
    box.classList.toggle('hidden', !message);
    voiceEl('voiceSettingsLink').classList.toggle('hidden', !(message && offerSettings));
}

// ------------------------------------------------------------- open / close

/** What had the focus when the dialog opened, to hand it back on close. */
let voiceOpener = null;

function openVoiceEntry() {
    resetVoiceEntry();
    voiceEl('voiceText').value = '';
    if (!voiceModalOpen()) voiceOpener = document.activeElement;
    voiceEl('voiceModal').classList.remove('hidden');
    // Into the dialog: it says it is modal, so the keyboard has to be in it.
    voiceEl('voiceRecordBtn').focus();
}

function closeVoiceEntry() {
    // A save in flight has already left; closing would hide its answer.
    if (voiceSaving) return;
    const wasOpen = voiceModalOpen();
    resetVoiceEntry();
    voiceEl('voiceModal').classList.add('hidden');
    if (wasOpen && voiceOpener && document.contains(voiceOpener) && typeof voiceOpener.focus === 'function') {
        voiceOpener.focus();
    }
    voiceOpener = null;
}

/** Short, because the server derives longer ids from it. */
function newVoiceRequestId() {
    return `wv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * What the ledger says of a submission whose answer was lost: 'saved',
 * 'absent' or 'unknown' (the question got no answer). 'absent' is final: the
 * server voided the request id as it answered, so the lost attempt cannot
 * arrive later and write. Anything sent after it needs a new id.
 */
async function voiceSaveOutcome(draft) {
    try {
        const answer = await callBackend({ action: 'check_voice_save', requestId: draft.requestId });
        if (!isSuccessResponse(answer)) return 'unknown';
        return answer.saved ? 'saved' : 'absent';
    } catch (error) {
        return 'unknown';
    }
}

/** The end of a draft the ledger turned out to hold already. */
function finishVoiceSavedEarlier() {
    const writeSeq = nextOmadWrite_();
    voiceDraft = null;
    closeVoiceEntry();
    alert('Bu yozuvlar allaqachon saqlangan.');
    // No figures came with this: the background refresh brings them.
    settleOmadWrite_(null, writeSeq);
}

/**
 * The dialog's close button.
 *
 * A draft whose save may have gone through is not simply thrown away: closing
 * forgets its request id, and whatever is entered next is a new submission.
 * The ledger is asked first. Saved: said so. Not there: closed. No answer:
 * the first press says what is not known, and only the second one closes.
 */
async function requestCloseVoiceEntry() {
    const draft = voiceDraft;
    if (voiceSaving) return;
    if (!draft || !draft.uncertain || draft.closeWarned) {
        closeVoiceEntry();
        return;
    }
    setVoiceSaveLock(true, 'Tekshirilmoqda…');
    const outcome = await voiceSaveOutcome(draft);
    setVoiceSaveLock(false);
    if (voiceDraft !== draft) return;
    if (outcome === 'saved') {
        finishVoiceSavedEarlier();
    } else if (outcome === 'absent') {
        closeVoiceEntry();
    } else {
        draft.closeWarned = true;
        setVoiceError("Bu yozuv saqlangan-saqlanmagani noma'lum: server javob bermadi. Qayta kiritishdan oldin " +
            "Tarixni tekshiring. Baribir yopish uchun yana bir marta bosing.");
    }
}

/** Tab stays inside the open dialog, and Escape is a tap beside it. */
function onVoiceModalKeydown(event) {
    if (!voiceModalOpen()) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        dismissVoiceEntry();
        return;
    }
    if (event.key !== 'Tab') return;
    const stops = Array.from(voiceEl('voiceModal').querySelectorAll('button, textarea, input, select, a[href]'))
        .filter(el => !el.disabled && el.getClientRects().length > 0);
    if (!stops.length) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    const inside = voiceEl('voiceModal').contains(document.activeElement);
    if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
    }
}

/**
 * A tap on the dimmed page around the dialog. It closes an idle dialog only:
 * a recording under way, a request on its way and a draft waiting to be
 * confirmed are all work a stray tap must not throw away. The close button
 * still closes any of them.
 */
function dismissVoiceEntry() {
    if (voiceRecorder || voiceBusy || voiceDraft) return;
    closeVoiceEntry();
}

/** Back to the first step. A recording in progress is thrown away, not sent. */
function resetVoiceEntry() {
    if (voiceSaving) return;
    stopVoiceCapture(true);
    voiceSeq++;
    voiceBusy = false;
    voiceDraft = null;
    setVoiceError('');
    renderVoiceIdle();
    showVoiceStep('input');
}

function openVoiceSettings() {
    closeVoiceEntry();
    switchTab('settings');
    showSettingsSection('telegram');
}

// ------------------------------------------------------------- recording

/** The first container this browser can record: Chromium and Firefox give WebM/Opus, Safari MP4/AAC. */
function voiceRecorderMime() {
    const wanted = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (const type of wanted) {
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
}

function renderVoiceIdle() {
    const button = voiceEl('voiceRecordBtn');
    button.classList.add('ui-btn-primary');
    button.classList.remove('ui-btn-danger');
    button.setAttribute('aria-pressed', 'false');
    voiceEl('voiceRecordLabel').textContent = 'Yozishni boshlash';
    voiceEl('voiceRecordStatus').textContent = '';
    voiceEl('voiceTextBtn').disabled = false;
}

function renderVoiceRecording() {
    const seconds = Math.floor((Date.now() - voiceStartedAt) / 1000);
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    const button = voiceEl('voiceRecordBtn');
    button.classList.remove('ui-btn-primary');
    button.classList.add('ui-btn-danger');
    button.setAttribute('aria-pressed', 'true');
    voiceEl('voiceRecordLabel').textContent = `To'xtatish va yuborish (${clock})`;
    voiceEl('voiceRecordStatus').textContent = 'Yozilmoqda… gapiring.';
    voiceEl('voiceTextBtn').disabled = true;
}

async function toggleVoiceRecording() {
    if (voiceRecorder) {
        finishVoiceRecording();
        return;
    }
    if (voiceBusy) return;
    setVoiceError('');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
        setVoiceError("Bu brauzerda mikrofon ishlamaydi. Matn bilan yozing yoki Telegramda botga ovozli xabar yuboring.");
        return;
    }

    const seq = voiceSeq;
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
        setVoiceError("Mikrofonga ruxsat berilmadi. Brauzer sozlamalarida ruxsat bering yoki matn bilan yozing.");
        return;
    }
    // The permission prompt can outlive the modal, or a second tap.
    if (seq !== voiceSeq || !voiceModalOpen() || voiceRecorder) {
        stream.getTracks().forEach(track => track.stop());
        return;
    }

    let recorder;
    try {
        const mimeType = voiceRecorderMime();
        // Speech needs very little: this keeps two minutes well under the limit.
        recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 32000 } : undefined);
    } catch (error) {
        stream.getTracks().forEach(track => track.stop());
        setVoiceError("Yozib bo'lmadi. Matn bilan yozing yoki Telegramda ovozli xabar yuboring.");
        return;
    }

    // Held by this recording alone. A recorder stops asynchronously, so one
    // that was thrown away can finish after the next has begun; nothing it
    // reports may be mistaken for the new one's.
    const chunks = [];
    const startedAt = Date.now();
    recorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
    recorder.onstop = () => onVoiceRecordingStopped(recorder, chunks, startedAt);
    voiceRecorder = recorder;
    voiceStream = stream;
    voiceStartedAt = startedAt;
    // A new recording is what the owner wants answered: an earlier one still
    // being read when this began is dropped, rather than answered and this
    // one dropped in its place.
    voiceSeq++;
    recorder.start();

    renderVoiceRecording();
    voiceTimer = setInterval(() => {
        if (!voiceRecorder) return;
        renderVoiceRecording();
        if (Date.now() - voiceStartedAt >= VOICE_MAX_RECORD_SECONDS * 1000) finishVoiceRecording();
    }, 250);
}

/** Stops and sends. */
function finishVoiceRecording() {
    if (voiceRecorder && voiceRecorder.state !== 'inactive') voiceRecorder.stop();
}

/** Stops the microphone. With `discard`, what was recorded goes nowhere. */
function stopVoiceCapture(discard) {
    if (discard && voiceRecorder) voiceRecorder.voiceDiscarded = true;
    if (voiceTimer) clearInterval(voiceTimer);
    voiceTimer = null;
    if (voiceRecorder && voiceRecorder.state !== 'inactive') {
        try { voiceRecorder.stop(); } catch (error) {}
    }
    if (voiceStream) voiceStream.getTracks().forEach(track => track.stop());
    voiceStream = null;
    voiceRecorder = null;
}

function voiceBlobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error || new Error('read failed'));
        reader.onload = () => {
            const url = String(reader.result || '');
            resolve(url.slice(url.indexOf(',') + 1));
        };
        reader.readAsDataURL(blob);
    });
}

async function onVoiceRecordingStopped(recorder, chunks, startedAt) {
    const elapsed = Date.now() - startedAt;
    // Only when this is still the current recording: a discarded one stops
    // late, and must not switch off the one that followed it.
    if (voiceRecorder === recorder) {
        stopVoiceCapture(false);
        renderVoiceIdle();
    }
    if (recorder.voiceDiscarded) return;

    const type = recorder.mimeType || (chunks[0] && chunks[0].type) || 'audio/webm';
    const blob = new Blob(chunks, { type });
    if (!blob.size || elapsed < 700) {
        setVoiceError("Yozuv juda qisqa bo'ldi. Tugmani bosing, gapiring, keyin yana bosing.");
        return;
    }

    // Reading the recording takes a moment, and the dialog can be closed or
    // started again in it. What was said into a dialog that is gone is not
    // sent, and is not answered into the one that replaced it.
    const seq = voiceSeq;
    let data;
    try {
        data = await voiceBlobToBase64(blob);
    } catch (error) {
        if (seq === voiceSeq && voiceModalOpen()) setVoiceError("Yozuvni o'qib bo'lmadi. Qayta urinib ko'ring.");
        return;
    }
    if (seq !== voiceSeq || !voiceModalOpen() || voiceRecorder) return;
    if (data.length > VOICE_MAX_AUDIO_BASE64) {
        setVoiceError('Yozuv juda uzun. Qisqaroq qilib ayting.');
        return;
    }
    requestVoiceDraft({ audio: { mime: type, data } }, 'Ovoz aniqlanmoqda…');
}

// ------------------------------------------------------------- the draft

function submitVoiceText() {
    if (voiceBusy || voiceRecorder) return;
    const text = voiceEl('voiceText').value.trim();
    if (!text) {
        setVoiceError('Matn kiriting yoki ovoz yozing.');
        return;
    }
    requestVoiceDraft({ text }, 'Tahlil qilinmoqda…');
}

/** Asks the backend for a draft. Writes nothing, here or there. */
async function requestVoiceDraft(payload, workingText) {
    if (voiceBusy) return;
    voiceBusy = true;
    const seq = ++voiceSeq;
    setVoiceError('');
    showVoiceStep('working', workingText);

    let answer = null;
    let failure = '';
    try {
        answer = await callBackend({ action: 'voice_parse_entry', ...payload });
    } catch (error) {
        failure = "Server bilan bog'lanib bo'lmadi. Qaytadan urinib ko'ring.";
    }
    // Closed, or started again, while this was on its way.
    if (seq !== voiceSeq) return;
    voiceBusy = false;

    if (!isSuccessResponse(answer)) {
        showVoiceStep('input');
        // What was heard is kept, so a slip of the reader is fixed by typing.
        if (answer && answer.transcript) voiceEl('voiceText').value = answer.transcript;
        setVoiceError(failure || (answer && answer.message) || 'Xatolik yuz berdi.',
            !!answer && answer.code === 'voice_not_configured');
        return;
    }

    const entries = Array.isArray(answer.entries) ? answer.entries : [];
    if (entries.length === 0) {
        showVoiceStep('input');
        voiceEl('voiceText').value = answer.transcript || '';
        setVoiceError('Tranzaksiya aniqlanmadi' + (answer.note ? ': ' + answer.note : '.') +
            ' Aniqroq aytib yoki yozib ko\'ring.');
        return;
    }

    voiceDraft = {
        transcript: String(answer.transcript || ''),
        entries: entries,
        note: String(answer.note || ''),
        canConfirm: answer.canConfirm === true && entries.every(entry => !entry.problem),
        // Made once per draft: every press of the confirm button is the same
        // submission -- until the server says that submission is void.
        requestId: newVoiceRequestId()
    };
    renderVoiceDraft();
}

function voiceEntryCard(entry) {
    const income = entry.type !== 'Expense';
    const object = entry.tenant || entry.heard || '—';
    const details = [periodLabel(entry.period), entry.method, entry.comment].filter(Boolean).join(' · ');
    return '' +
        `<div class="voice-entry rounded-xl border p-3 ${entry.problem ? 'border-red-200 bg-red-50' : 'border-slate-200 bg-white'}">` +
        '<div class="flex items-start justify-between gap-3">' +
        '<div class="min-w-0">' +
        `<span class="ui-badge ${income ? 'ui-badge-success' : 'ui-badge-danger'}">${income ? 'Kirim' : 'Chiqim'}</span>` +
        `<p class="voice-entry-object mt-1 truncate font-semibold text-slate-900">${escapeHTML(object)}</p>` +
        `<p class="text-sm text-slate-500">${escapeHTML(details)}</p>` +
        '</div>' +
        `<p class="voice-entry-amount ui-figure shrink-0 text-right text-lg text-slate-900">${escapeHTML(formatMoneyValue(entry.amount) || '0')} ` +
        `<span class="text-sm font-semibold text-slate-500">${escapeHTML(entry.currency)}</span></p>` +
        '</div>' +
        (entry.problem
            ? `<p class="voice-entry-problem mt-2 flex items-center gap-1.5 text-sm font-semibold text-red-700">${uiIcon('triangle-alert', 'ui-icon-sm')}${escapeHTML(entry.problem)}</p>`
            : '') +
        // What the ledger already says: read before the press, never a block.
        (entry.debtText
            ? `<p class="voice-entry-debt mt-2 flex items-start gap-1.5 text-sm text-slate-600">${uiIcon('receipt', 'ui-icon-sm')}<span>${escapeHTML(entry.debtText)}</span></p>`
            : '') +
        (entry.lookalikeText
            ? `<p class="voice-entry-lookalike mt-2 flex items-start gap-1.5 text-sm font-semibold text-amber-700">${uiIcon('rotate-ccw', 'ui-icon-sm')}<span>${escapeHTML(entry.lookalikeText)}</span></p>`
            : '') +
        '</div>';
}

function renderVoiceDraft() {
    const draft = voiceDraft;
    if (!draft) return;

    voiceEl('voiceTranscript').textContent = `«${draft.transcript}»`;
    voiceEl('voiceEntries').innerHTML = draft.entries.map(voiceEntryCard).join('');

    const note = voiceEl('voiceNote');
    note.textContent = draft.note;
    note.classList.toggle('hidden', !draft.note);

    const banner = voiceEl('voiceDraftBanner');
    banner.className = draft.canConfirm ? 'ui-alert ui-alert-info mb-3' : 'ui-alert ui-alert-warning mb-3';
    banner.textContent = draft.canConfirm
        ? 'Hali hech narsa saqlanmadi. Tekshirib, tasdiqlang.'
        : "Bu holicha saqlab bo'lmaydi va hech narsa saqlanmadi. «Tahrirlash» orqali tuzating yoki qayta ayting.";

    voiceEl('voiceConfirmBtn').disabled = !draft.canConfirm;
    // After a save whose answer never arrived, the rows may be in the ledger.
    // Both of these would make a second submission of them under a new id --
    // the grid mints its own, and so does a new dictation -- so until a press
    // of the confirm button (the same submission) has settled it, they wait.
    voiceEl('voiceEditBtn').disabled = !!draft.uncertain;
    voiceEl('voiceRetryBtn').disabled = !!draft.uncertain;
    voiceEl('voiceConfirmLabel').textContent = draft.entries.length > 1
        ? `${draft.entries.length} ta yozuvni tasdiqlash va saqlash`
        : 'Tasdiqlash va saqlash';
    showVoiceStep('draft');
}

/** An entry as `create_transaction_bulk` takes it: the card's own fields are not sent. */
function voiceBulkEntry(entry) {
    return {
        kind: 'ordinary', type: entry.type === 'Expense' ? 'Expense' : 'Income',
        tenant: entry.tenant, period: entry.period, amount: entry.amount,
        currency: entry.currency, method: entry.method, comment: entry.comment || ''
    };
}

function setVoiceSaveLock(locked, label) {
    voiceSaving = locked;
    ['voiceConfirmBtn', 'voiceEditBtn', 'voiceRetryBtn'].forEach(id => { voiceEl(id).disabled = locked; });
    if (locked) voiceEl('voiceConfirmLabel').textContent = label || 'Saqlanmoqda…';
    // Puts every button back the way the draft says, not simply "on".
    else if (voiceDraft) renderVoiceDraft();
}

/** The only place in this file that writes. */
async function confirmVoiceDraft() {
    const draft = voiceDraft;
    if (!draft || !draft.canConfirm || voiceSaving) return;

    setVoiceError('');
    setVoiceSaveLock(true);
    let answer = null;
    let saved = null;
    let savedEarlier = false;
    const writeSeq = nextOmadWrite_();
    try {
        answer = await callBackend({
            action: 'create_transaction_bulk',
            requestId: draft.requestId,
            source: 'Web',
            createdBy: localStorage.getItem('omad_user') || 'web',
            entries: draft.entries.map(voiceBulkEntry),
            includeDashboard: true
        });
        if (isSuccessResponse(answer)) {
            draft.uncertain = false;
            saved = { count: draft.entries.length, duplicate: !!answer.duplicate };
        } else {
            // The draft and its request id stay: pressing again retries this
            // submission rather than making a second one.
            const where = answer && answer.entryIndex !== undefined ? `${Number(answer.entryIndex) + 1}-yozuv: ` : '';
            const refusal = where + ((answer && answer.message) || 'Saqlanmadi.');
            // A refusal wrote nothing -- this time. It says nothing of an
            // attempt whose answer was lost: the entries are checked before
            // the ledger is searched for them, so a retry can be refused over
            // rows that are already in. Only the ledger settles that.
            const asked = !!draft.uncertain;
            const outcome = asked ? await voiceSaveOutcome(draft) : 'absent';
            if (outcome === 'saved') {
                savedEarlier = true;
            } else if (outcome === 'absent') {
                draft.uncertain = false;
                // Asking voided the id (see voiceSaveOutcome), so the next
                // press is a new submission. A plain refusal is not asked
                // about and keeps its id: the next press retries it.
                if (asked) draft.requestId = newVoiceRequestId();
                setVoiceError(refusal);
            } else {
                setVoiceError(refusal + " Avvalgi urinish saqlangan bo'lishi mumkin — Tarixni tekshiring.");
            }
        }
    } catch (error) {
        draft.uncertain = true;
        draft.closeWarned = false;
        setVoiceError("Tarmoq xatosi: yozuv saqlangan bo'lishi ham mumkin. «Tasdiqlash»ni yana bosing — ikki marta saqlanmaydi.");
    } finally {
        setVoiceSaveLock(false);
    }
    if (savedEarlier) {
        finishVoiceSavedEarlier();
        return;
    }
    if (!saved) return;

    voiceDraft = null;
    closeVoiceEntry();
    alert(saved.duplicate
        ? 'Bu yozuvlar allaqachon saqlangan.'
        : (saved.count > 1 ? `${saved.count} ta yozuv saqlandi.` : 'Yozuv saqlandi.'));
    // Outside the try above: a failed refresh is not a failed save.
    settleOmadWrite_(answer, writeSeq);
}

/**
 * Hands the draft to the Ommaviy grid, one row per entry, and saves nothing.
 *
 * A row whose object was not recognised opens with no object chosen rather
 * than with the first tenant on the list: the grid refuses to submit a row
 * without one, and a payment credited to whoever happens to be first is the
 * mistake this whole screen exists to prevent.
 */
function editVoiceDraft() {
    const draft = voiceDraft;
    if (!draft || voiceSaving || draft.uncertain) return;
    closeVoiceEntry();
    switchTab('bulk');

    draft.entries.forEach(entry => {
        const row = addBulkRow({
            kind: entry.type === 'Expense' ? 'expense' : 'income',
            tenant: entry.tenant,
            period: entry.period,
            amount: entry.amount > 0 ? formatMoneyValue(entry.amount) : '',
            currency: entry.currency,
            method: entry.method,
            comment: entry.comment
        });
        if (!row || entry.tenant) return;
        const select = row.querySelector('.bulk-tenant');
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = entry.heard ? `— tanlang («${entry.heard}») —` : '— tanlang —';
        select.insertBefore(blank, select.firstChild);
        select.value = '';
    });
    renderBulkSummary();
}

// ------------------------------------------------------------- settings

function voiceSettingsMessage(text, isError) {
    const box = voiceEl('voiceSettingsMessage');
    if (!box) return;
    box.textContent = text;
    box.className = isError
        ? 'mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-600'
        : 'mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-700';
}

function renderVoiceKeyStatus(id, configured, tail) {
    const element = voiceEl(id);
    if (!element) return;
    element.textContent = configured ? `✅ O'rnatilgan${tail ? ' (…' + tail + ')' : ''}` : "❌ O'rnatilmagan";
    element.className = configured ? 'text-right font-semibold text-emerald-700' : 'text-right font-semibold text-red-600';
}

/** "30.11 16:40", in this device's time: when the Gemini models were last asked. */
function formatVoiceCheckTime(ms) {
    const d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Which Gemini model a recording goes to first, as the last check or recording found. */
function renderVoiceActiveModel(s) {
    const element = voiceEl('voiceSttActiveStatus');
    if (!element) return;
    const when = s.sttCheckedAt ? formatVoiceCheckTime(s.sttCheckedAt) : '';
    if (s.sttActiveModel) {
        element.textContent = s.sttActiveModel + (when ? ` (tekshirildi: ${when})` : '');
        element.className = 'text-right font-semibold text-emerald-700';
    } else if (when) {
        element.textContent = `Hech biri javob bermadi (tekshirildi: ${when})`;
        element.className = 'text-right font-semibold text-amber-600';
    } else {
        element.textContent = s.sttConfigured ? 'Hali tekshirilmagan' : '—';
        element.className = 'text-right font-semibold text-slate-500';
    }
}

/** Shows whether each key is stored. A key itself never comes back from the server. */
function renderVoiceSettings(settings) {
    const s = settings || {};
    renderVoiceKeyStatus('voiceAnthropicStatus', !!s.anthropicConfigured, s.anthropicKeyTail);
    renderVoiceKeyStatus('voiceSttStatus', !!s.sttConfigured, s.sttKeyTail);
    renderVoiceActiveModel(s);

    const ready = voiceEl('voiceReadyStatus');
    if (ready) {
        ready.textContent = s.voiceReady ? '✅ Tayyor' : (s.textReady ? '⚠️ Faqat matn (ovoz uchun Gemini kaliti kerak)' : '❌ Sozlanmagan');
        ready.className = s.voiceReady ? 'text-right font-semibold text-emerald-700'
            : (s.textReady ? 'text-right font-semibold text-amber-600' : 'text-right font-semibold text-red-600');
    }

    // A model field shows a value only when one was chosen; the default is its placeholder.
    [['voiceSttModel', s.sttModel, s.sttModelIsDefault], ['voiceParseModel', s.parseModel, s.parseModelIsDefault]]
        .forEach(([id, model, isDefault]) => {
            const input = voiceEl(id);
            if (!input) return;
            // Not over something the owner has typed and not yet saved: an
            // answer that was already on its way would undo it.
            if (document.activeElement !== input && input.dataset.dirty !== '1') {
                input.value = isDefault ? '' : (model || '');
            }
            if (model && isDefault) input.placeholder = model;
        });
}

async function loadVoiceSettings() {
    try {
        const data = await callBackend({ action: 'get_voice_settings' });
        if (data && data.settings) renderVoiceSettings(data.settings);
    } catch (error) {
        console.log("Ovozli kiritish sozlamalarini yuklab bo'lmadi");
    }
}

async function saveVoiceSettings() {
    if (voiceSettingsSaving) return;
    const anthropicInput = voiceEl('voiceAnthropicKey');
    const sttInput = voiceEl('voiceSttKey');
    const payload = {
        action: 'save_voice_settings',
        sttModel: voiceEl('voiceSttModel').value.trim(),
        parseModel: voiceEl('voiceParseModel').value.trim()
    };
    // What each field said when it was sent: one typed into after that still
    // holds an edit the server has not seen.
    const sent = voiceModelInputs().map(input => [input, input.value]);
    // A blank field keeps the stored key, so only a typed one is sent.
    if (anthropicInput.value.trim()) payload.anthropicKey = anthropicInput.value.trim();
    if (sttInput.value.trim()) payload.sttKey = sttInput.value.trim();

    const saveButton = voiceEl('voiceSettingsSaveBtn');
    voiceSettingsSaving = true;
    if (saveButton) saveButton.disabled = true;
    voiceSettingsMessage('Bajarilmoqda...', false);
    try {
        const data = await callBackend(payload);
        // Saved: what the server now holds is what the fields should show.
        if (isSuccessResponse(data)) {
            sent.forEach(([input, value]) => { if (input.value === value) delete input.dataset.dirty; });
        }
        if (data && data.settings) renderVoiceSettings(data.settings);
        voiceSettingsMessage(isSuccessResponse(data) ? 'Sozlamalar saqlandi.' : ((data && data.message) || 'Xatolik yuz berdi.'),
            !isSuccessResponse(data));
    } catch (error) {
        voiceSettingsMessage("Server bilan bog'lanib bo'lmadi.", true);
    } finally {
        // Either way, so a key never lingers in the page.
        anthropicInput.value = '';
        sttInput.value = '';
        voiceSettingsSaving = false;
        if (saveButton) saveButton.disabled = false;
    }
}

/** Asks both services whether they accept the stored keys. Costs nothing. */
async function testVoiceSettings() {
    voiceSettingsMessage('Tekshirilmoqda...', false);
    try {
        const data = await callBackend({ action: 'test_voice_settings' });
        if (data && data.settings) renderVoiceSettings(data.settings);
        if (!isSuccessResponse(data)) {
            voiceSettingsMessage((data && data.message) || 'Xatolik yuz berdi.', true);
            return;
        }
        const parts = [data.anthropic, data.stt].filter(Boolean);
        voiceSettingsMessage(parts.map(part => (part.ok ? '✅ ' : '❌ ') + part.message).join(' '),
            parts.some(part => !part.ok));
    } catch (error) {
        voiceSettingsMessage("Server bilan bog'lanib bo'lmadi.", true);
    }
}

// ------------------------------------------------------------- wiring

function voiceModelInputs() {
    return ['voiceSttModel', 'voiceParseModel'].map(voiceEl).filter(Boolean);
}

voiceModelInputs().forEach(input => {
    input.addEventListener('input', () => { input.dataset.dirty = '1'; });
});
document.addEventListener('keydown', onVoiceModalKeydown);

var switchTabBeforeVoice_ = switchTab;
switchTab = function (name) {
    // Leaving the page's current tab must not leave a microphone open behind it.
    if (voiceModalOpen()) closeVoiceEntry();
    switchTabBeforeVoice_(name);
    if (name === 'settings') loadVoiceSettings();
};
