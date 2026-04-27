const SHEET_NAME = 'tasks';
const EVENTS_SHEET_NAME = 'events';
const SETTINGS_SHEET_NAME = 'settings';
const HEADERS = ['id', 'text', 'done', 'seen', 'createdAt'];
const EVENT_HEADERS = [
  'id', 'text', 'scheduledAt', 'createdBy', 'seen', 'done',
  'createdAt', 'updatedAt', 'deletedAt', 'notifyStatus', 'calendarEventId',
];
const SETTING_HEADERS = ['key', 'value'];
const LOCK_TIMEOUT_MS = 10000;
const TZ = 'Asia/Tokyo';

// 「Anyone」アクセスの GAS Web App では Session.getEffectiveUser().getEmail() が
// 消費者 Gmail アカウントでは空文字を返すため、ここに owner メール を ハードコード する。
const OWNER_EMAIL_FALLBACK = 'ooxmichaelxoo@gmail.com';

// 予定操作の メール送信時、owner 本人にも控えを bcc で送る。
// 理由: お母さんが「送った証拠」を受信箱で確認できるようにする。Gmail 迷惑判定で届かない事故の早期検出にも有効。
const OWNER_BCC_ON_SEND = true;

// 表示名 のデフォルト。settings シートに値が無いときに使う。
// メール本文 の "〇〇 から …" の 〇〇 部分。
const DEFAULT_OWNER_NAME = 'おかあさん';
const DEFAULT_PARTNER_NAME = '息子さん';

// per-request cache
let __ownerCache = null;
let __partnerCache = null;
let __ownerNameCache = null;
let __partnerNameCache = null;

function doGet(e)  { return handle_((e && e.parameter) || {}); }
function doPost(e) {
  let params = {};
  if (e && e.postData && e.postData.contents) {
    try { params = JSON.parse(e.postData.contents); } catch (_) {}
  }
  return handle_(params);
}

function handle_(params) {
  __ownerCache = null; __partnerCache = null;  // reset cache per request
  __ownerNameCache = null; __partnerNameCache = null;
  const action = String(params.action || 'list');
  let result;
  try {
    const email = String(params.email || '').toLowerCase();
    if (!isAllowed_(email)) throw new Error('unauthorized');
    switch (action) {
      // config
      case 'getConfig': result = apiGetConfig(email); break;
      case 'setPartner':
        if (!isOwner_(email)) throw new Error('owner_only');
        result = apiSetPartner(params.partner, params.pin);
        break;
      case 'setOwner':
        if (!isOwner_(email)) throw new Error('owner_only');
        result = apiSetOwner(params.owner, params.pin);
        break;
      case 'setOwnerName':
        if (!isOwner_(email)) throw new Error('owner_only');
        result = apiSetOwnerName(params.name, params.pin);
        break;
      case 'setPartnerName':
        if (!isOwner_(email)) throw new Error('owner_only');
        result = apiSetPartnerName(params.name, params.pin);
        break;
      case 'verifyPin':
        if (!isOwner_(email)) throw new Error('owner_only');
        result = apiVerifyPin(params.pin);
        break;
      case 'setPin':
        if (!isOwner_(email)) throw new Error('owner_only');
        result = apiSetPin(params.current, params.next);
        break;
      // tasks
      case 'list':       result = apiList(); break;
      case 'add':        result = apiAdd(params.text); break;
      case 'toggle':     result = apiToggle(params.id, parseBool_(params.done)); break;
      case 'seen':       result = apiSeen(email); break;
      case 'clearDone':  result = apiClearDone(); break;
      // events
      case 'eventList':   result = apiEventList(); break;
      case 'eventAdd':    result = apiEventAdd(email, params.text, params.scheduledAt); break;
      case 'eventEdit':   result = apiEventEdit(email, params.id, params.text, params.scheduledAt); break;
      case 'eventDelete': result = apiEventDelete(email, params.id); break;
      case 'eventAck':    result = apiEventAck(params.id); break;
      case 'eventDone':   result = apiEventDone(params.id, parseBool_(params.done)); break;
      default: throw new Error('unknown action: ' + action);
    }
  } catch (err) {
    result = { error: String((err && err.message) || err) };
  }
  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function parseBool_(v) { return v === true || v === 'true' || v === 'TRUE'; }

// ============ config / auth ============

function getOwnerEmail_() {
  if (__ownerCache) return __ownerCache;
  // 1. 設定シートに保存された owner を最優先（UI 経由で変更可能）
  try {
    const sheet = getSettingsSheet_();
    const row = rows_(sheet).find(r => r.key === 'ownerEmail');
    if (row && row.value) {
      __ownerCache = String(row.value).toLowerCase();
      return __ownerCache;
    }
  } catch (_) {}
  // 2. Session API（Anyone-access の Gmail では空が返る）
  let email = '';
  try { email = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (_) {}
  // 3. ハードコード fallback（コード内の 緊急用）
  if (!email && OWNER_EMAIL_FALLBACK) email = String(OWNER_EMAIL_FALLBACK).toLowerCase();
  __ownerCache = email;
  return email;
}

function getPartnerEmail_() {
  if (__partnerCache !== null) return __partnerCache;  // partnerは空でもキャッシュ可
  const sheet = getSettingsSheet_();
  const row = rows_(sheet).find(r => r.key === 'partnerEmail');
  __partnerCache = row ? String(row.value || '').toLowerCase() : '';
  return __partnerCache;
}

function getOwnerName_() {
  if (__ownerNameCache !== null) return __ownerNameCache;
  const sheet = getSettingsSheet_();
  const row = rows_(sheet).find(r => r.key === 'ownerName');
  const v = row ? String(row.value || '').trim() : '';
  __ownerNameCache = v || DEFAULT_OWNER_NAME;
  return __ownerNameCache;
}

function getPartnerName_() {
  if (__partnerNameCache !== null) return __partnerNameCache;
  const sheet = getSettingsSheet_();
  const row = rows_(sheet).find(r => r.key === 'partnerName');
  const v = row ? String(row.value || '').trim() : '';
  __partnerNameCache = v || DEFAULT_PARTNER_NAME;
  return __partnerNameCache;
}

// メール本文用の "〇〇 から" の 〇〇 を解決する。
// 受信者は partner なので、送信者が owner の場合 owner名 ("おかあさん"等) を返す。
// 送信者の email が マッチしない 場合は raw email を返す (誰かわからない事故防止)。
function senderLabel_(email) {
  const e = String(email || '').toLowerCase();
  if (!e) return getOwnerName_();   // 空の場合は owner と仮定 (mark seen 等)
  if (e === getOwnerEmail_()) return getOwnerName_();
  if (e === getPartnerEmail_()) return getPartnerName_();
  return e;
}

function isOwner_(email) { return !!email && email === getOwnerEmail_(); }
function isAllowed_(email) {
  if (!email) return false;
  if (email === getOwnerEmail_()) return true;
  const partner = getPartnerEmail_();
  return !!partner && email === partner;
}

function apiGetConfig(callerEmail) {
  return {
    owner: getOwnerEmail_(),
    partner: getPartnerEmail_(),
    ownerName: getOwnerName_(),
    partnerName: getPartnerName_(),
    isOwner: isOwner_(callerEmail),
    pinSet: !!getPinHash_(),
  };
}

function apiSetOwnerName(name, pin) {
  return withLock_(() => {
    if (getPinHash_() && !verifyPin_(pin)) throw new Error('wrong_pin');
    const v = String(name || '').trim().slice(0, 20);
    if (!v) throw new Error('name_required');
    setSettingValue_('ownerName', v);
    __ownerNameCache = v;
    return apiGetConfig(getOwnerEmail_());
  });
}

function apiSetPartnerName(name, pin) {
  return withLock_(() => {
    if (getPinHash_() && !verifyPin_(pin)) throw new Error('wrong_pin');
    const v = String(name || '').trim().slice(0, 20);
    if (!v) throw new Error('name_required');
    setSettingValue_('partnerName', v);
    __partnerNameCache = v;
    return apiGetConfig(getOwnerEmail_());
  });
}

// settings シート の 任意キーに値を upsert する。pinHash 等 を 含めた 既存パターン と 同等。
function setSettingValue_(key, value) {
  const sheet = getSettingsSheet_();
  const row = rows_(sheet).find(r => r.key === key);
  if (row) sheet.getRange(row._row, 2).setValue(value);
  else     sheet.appendRow([key, value]);
}

function apiSetPartner(partner, pin) {
  return withLock_(() => {
    if (getPinHash_() && !verifyPin_(pin)) throw new Error('wrong_pin');
    const sheet = getSettingsSheet_();
    const e = String(partner || '').toLowerCase().trim();
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('invalid_email');
    if (e && e === getOwnerEmail_()) throw new Error('same_as_owner');
    const row = rows_(sheet).find(r => r.key === 'partnerEmail');
    if (row) sheet.getRange(row._row, 2).setValue(e);
    else     sheet.appendRow(['partnerEmail', e]);
    __partnerCache = e;
    return { owner: getOwnerEmail_(), partner: e, isOwner: true, pinSet: !!getPinHash_() };
  });
}

function apiSetOwner(newOwner, pin) {
  return withLock_(() => {
    if (getPinHash_() && !verifyPin_(pin)) throw new Error('wrong_pin');
    const e = String(newOwner || '').toLowerCase().trim();
    if (!e) throw new Error('email_required');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('invalid_email');
    if (e === getPartnerEmail_()) throw new Error('same_as_partner');
    const sheet = getSettingsSheet_();
    const row = rows_(sheet).find(r => r.key === 'ownerEmail');
    if (row) sheet.getRange(row._row, 2).setValue(e);
    else     sheet.appendRow(['ownerEmail', e]);
    __ownerCache = e;
    return { owner: e, partner: getPartnerEmail_(), isOwner: true, pinSet: !!getPinHash_() };
  });
}

function apiVerifyPin(pin) {
  return { ok: verifyPin_(pin) };
}

function apiSetPin(currentPin, nextPin) {
  return withLock_(() => {
    const existing = getPinHash_();
    if (existing && !verifyPin_(currentPin)) throw new Error('wrong_pin');
    const np = String(nextPin || '');
    if (!/^\d{4}$/.test(np)) throw new Error('invalid_pin_format');
    setPinHash_(hashPin_(np));
    return { ok: true, pinSet: true };
  });
}

function hashPin_(pin) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(pin) + ':kyou-no-list');
  return Utilities.base64Encode(bytes);
}
function verifyPin_(pin) {
  const stored = getPinHash_();
  if (!stored) return true; // 未設定の場合は素通し
  if (!pin) return false;
  return hashPin_(pin) === stored;
}
function getPinHash_() {
  const sheet = getSettingsSheet_();
  const row = rows_(sheet).find(r => r.key === 'pinHash');
  return row ? String(row.value || '') : '';
}
function setPinHash_(hash) {
  const sheet = getSettingsSheet_();
  const row = rows_(sheet).find(r => r.key === 'pinHash');
  if (row) sheet.getRange(row._row, 2).setValue(hash);
  else     sheet.appendRow(['pinHash', hash]);
}

// ============ tasks ============
function apiList()           { return list_(getSheet_()); }
function apiAdd(text)        { return withLock_(() => add_(getSheet_(), text)); }
function apiToggle(id, done) { return withLock_(() => toggle_(getSheet_(), id, done)); }
function apiSeen(email)      { return withLock_(() => markAllSeen_(getSheet_(), email)); }
function apiClearDone()      { return withLock_(() => clearDone_(getSheet_())); }

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(LOCK_TIMEOUT_MS);
  try { return fn(); } finally { try { lock.releaseLock(); } catch (_) {} }
}

function getSheet_()         { return getOrCreateSheet_(SHEET_NAME, HEADERS); }
function getEventsSheet_()   { return getOrCreateSheet_(EVENTS_SHEET_NAME, EVENT_HEADERS); }
function getSettingsSheet_() { return getOrCreateSheet_(SETTINGS_SHEET_NAME, SETTING_HEADERS); }

function getOrCreateSheet_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('スプレッドシートにひもづけてください');
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function rows_(sheet) {
  const range = sheet.getDataRange().getValues();
  if (range.length < 1) return [];
  const head = range[0];
  return range.slice(1).map((r, i) => {
    const o = { _row: i + 2 };
    head.forEach((h, j) => { o[h] = r[j]; });
    return o;
  });
}

function list_(sheet) {
  const tasks = rows_(sheet)
    .filter(r => r.id)
    .map(r => ({
      id: String(r.id),
      text: String(r.text),
      done: parseBool_(r.done),
      seen: parseBool_(r.seen),
    }));
  return { tasks };
}

function add_(sheet, text) {
  const t = String(text || '').trim().slice(0, 200);
  if (!t) throw new Error('テキストがからです');
  const id = Utilities.getUuid();
  sheet.appendRow([id, t, false, false, new Date().toISOString()]);
  return list_(sheet);
}

function toggle_(sheet, id, done) {
  const target = rows_(sheet).find(r => String(r.id) === String(id));
  if (!target) throw new Error('タスクがみつかりません');
  const doneCol = HEADERS.indexOf('done') + 1;
  const seenCol = HEADERS.indexOf('seen') + 1;
  sheet.getRange(target._row, doneCol).setValue(!!done);
  if (done) sheet.getRange(target._row, seenCol).setValue(false);
  return list_(sheet);
}

function markAllSeen_(sheet, senderEmail) {
  const seenCol = HEADERS.indexOf('seen') + 1;
  let newlySeen = 0;
  rows_(sheet).forEach(r => {
    if (parseBool_(r.done) && !parseBool_(r.seen)) {
      sheet.getRange(r._row, seenCol).setValue(true);
      newlySeen++;
    }
  });
  if (newlySeen > 0 && getPartnerEmail_()) {
    sendMail_({
      subject: '「みたよ」が とどきました',
      body: senderLabel_(senderEmail) + ' から ' + newlySeen + ' こ の タスクに「みたよ」が とどきました。',
    });
  }
  return list_(sheet);
}

function clearDone_(sheet) {
  const toDelete = rows_(sheet)
    .filter(r => parseBool_(r.done))
    .map(r => r._row)
    .sort((a, b) => b - a);
  toDelete.forEach(row => sheet.deleteRow(row));
  return list_(sheet);
}

// ============ events ============

function apiEventList() { return withLock_(() => eventsList_(getEventsSheet_())); }

function apiEventAdd(email, text, scheduledAt) {
  return withLock_(() => {
    // partnerEmail が未設定 でも ローカル カレンダー には 入れる。
    // 画面上 "カレンダー のみ。みせってい" の バッジ と トースト で ユーザーに 伝える。
    const sheet = getEventsSheet_();
    const t = String(text || '').trim().slice(0, 200);
    const sched = parseISO_(scheduledAt);
    if (!t) throw new Error('テキストがからです');
    if (!sched) throw new Error('日時が ただしくありません');
    const id = Utilities.getUuid();
    const now = new Date();
    // カレンダー登録とメール送信は独立。片方が失敗してももう片方で届く冗長設計。
    const cal = createCalendarEvent_(t, sched);
    const mailStatus = sendNewEventEmail_(email, t, sched);
    const notifyStatus = composeNotifyStatus_(cal, mailStatus);
    appendRow_(sheet, EVENT_HEADERS, {
      id: id, text: t, scheduledAt: sched.toISOString(), createdBy: email,
      seen: false, done: false,
      createdAt: now.toISOString(), updatedAt: now.toISOString(), deletedAt: '',
      notifyStatus: notifyStatus, calendarEventId: cal.id,
    });
    return Object.assign(eventsList_(sheet), { notifyStatus: notifyStatus });
  });
}

function apiEventEdit(email, id, text, scheduledAt) {
  return withLock_(() => {
    // partnerEmail が なくても 既存 の 予定 は 編集 できる (みせってい 状態でも 詰まらせない)。
    const sheet = getEventsSheet_();
    const target = rows_(sheet).find(r => String(r.id) === String(id) && !r.deletedAt);
    if (!target) throw new Error('よていが みつかりません');
    const t = String(text || '').trim().slice(0, 200);
    const sched = parseISO_(scheduledAt);
    if (!t) throw new Error('テキストがからです');
    if (!sched) throw new Error('日時が ただしくありません');
    const oldText = String(target.text);
    const oldSched = parseISO_(target.scheduledAt);
    const oldCalendarId = String(target.calendarEventId || '');

    let newCalendarId = oldCalendarId;
    let calOk;
    const upd = updateCalendarEvent_(oldCalendarId, t, sched);
    if (upd.shouldRecreate) {
      // 旧 ID が見つからない場合、ゴミを残さないよう明示削除を試みてから再作成。
      deleteCalendarEvent_(oldCalendarId);
      const created = createCalendarEvent_(t, sched);
      newCalendarId = created.id;
      calOk = created.ok;
    } else {
      calOk = upd.ok;
    }
    // Calendar の setTime は invitee に更新通知を送らない仕様のため、常に MailApp で通知する。
    const mailStatus = sendEditEventEmail_(email, oldText, oldSched, t, sched);
    const notifyStatus = composeNotifyStatus_({ ok: calOk }, mailStatus);

    // 時刻が 変わると 旧 scheduledAt 用 の リマインダー送信済みフラグ が 残るので クリア。
    // deleteProperty は キー が なくても 例外を出さないので 無条件で 呼んで OK。
    try { PropertiesService.getScriptProperties().deleteProperty('rsent:' + String(id)); } catch (_) {}

    setRowValuesAtomic_(sheet, target._row, {
      text: t,
      scheduledAt: sched.toISOString(),
      updatedAt: new Date().toISOString(),
      seen: false,
      calendarEventId: newCalendarId,
      notifyStatus: notifyStatus,
    });
    return Object.assign(eventsList_(sheet), { notifyStatus: notifyStatus });
  });
}

function apiEventDelete(email, id) {
  return withLock_(() => {
    const sheet = getEventsSheet_();
    const target = rows_(sheet).find(r => String(r.id) === String(id) && !r.deletedAt);
    if (!target) throw new Error('よていが みつかりません');
    const text = String(target.text);
    const sched = parseISO_(target.scheduledAt);
    const calOk = deleteCalendarEvent_(String(target.calendarEventId || ''));
    // CalendarApp.deleteEvent() は ゲストにキャンセル通知を送らない仕様のため、常に MailApp で通知する。
    const mailStatus = sendCancelEventEmail_(email, text, sched);
    const notifyStatus = composeNotifyStatus_({ ok: calOk }, mailStatus);

    setRowValuesAtomic_(sheet, target._row, {
      deletedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      notifyStatus: notifyStatus,
    });
    return Object.assign(eventsList_(sheet), { notifyStatus: notifyStatus });
  });
}

function apiEventAck(id) {
  return withLock_(() => {
    const sheet = getEventsSheet_();
    const target = rows_(sheet).find(r => String(r.id) === String(id) && !r.deletedAt);
    if (!target) throw new Error('よていが みつかりません');
    setRowValuesAtomic_(sheet, target._row, { seen: true });
    return eventsList_(sheet);
  });
}

function apiEventDone(id, done) {
  return withLock_(() => {
    const sheet = getEventsSheet_();
    const target = rows_(sheet).find(r => String(r.id) === String(id) && !r.deletedAt);
    if (!target) throw new Error('よていが みつかりません');
    setRowValuesAtomic_(sheet, target._row, { done: !!done, updatedAt: new Date().toISOString() });
    return eventsList_(sheet);
  });
}

function appendRow_(sheet, headers, obj) {
  const row = headers.map(h => obj.hasOwnProperty(h) ? obj[h] : '');
  sheet.appendRow(row);
}

function setRowValuesAtomic_(sheet, row, obj) {
  const range = sheet.getRange(row, 1, 1, EVENT_HEADERS.length);
  const current = range.getValues()[0];
  const updated = EVENT_HEADERS.map((h, i) => obj.hasOwnProperty(h) ? obj[h] : current[i]);
  range.setValues([updated]);
}

function eventsList_(sheet) {
  const now = new Date();
  const events = rows_(sheet)
    .filter(r => r.id && !r.deletedAt)
    .map(r => {
      const sched = parseISO_(r.scheduledAt);
      return {
        id: String(r.id),
        text: String(r.text),
        scheduledAt: sched ? sched.toISOString() : null,
        scheduledLabel: sched ? formatDateTime_(sched) : '',
        bucket: bucketize_(sched, now),
        seen: parseBool_(r.seen),
        done: parseBool_(r.done),
        createdBy: String(r.createdBy || ''),
        notifyStatus: String(r.notifyStatus || ''),
      };
    });
  return { events: events, now: now.toISOString() };
}

function bucketize_(sched, now) {
  if (!sched) return 'これから';
  const diffMs = sched.getTime() - now.getTime();
  if (diffMs < -30 * 60 * 1000) return 'すんだ';
  if (diffMs < 0)               return 'いまさっき';
  if (diffMs < 30 * 60 * 1000)  return 'もうすぐ';
  const schedDay = ymd_(sched);
  const today    = ymd_(now);
  const tomorrow = ymd_(new Date(now.getTime() + 86400 * 1000));
  if (schedDay === today)    return 'きょう';
  if (schedDay === tomorrow) return 'あした';
  return 'これから';
}

function ymd_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd'); }

function formatDateTime_(d) {
  const wkIdx = parseInt(Utilities.formatDate(d, TZ, 'u'), 10) % 7;
  const wk = ['げつ','か','すい','もく','きん','ど','にち'][wkIdx === 0 ? 6 : wkIdx - 1];
  return Utilities.formatDate(d, TZ, 'M月d日') + '(' + wk + ') '
       + Utilities.formatDate(d, TZ, 'H:mm');
}

function parseISO_(s) {
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

// ============ Calendar + Mail ============

function createCalendarEvent_(text, sched) {
  try {
    const cal = CalendarApp.getDefaultCalendar();
    const end = new Date(sched.getTime() + 30 * 60 * 1000);
    const partner = getPartnerEmail_();
    const opts = partner ? { guests: partner, sendInvites: true } : {};
    const event = cal.createEvent(text, sched, end, opts);
    return { id: event.getId(), ok: true };
  } catch (e) {
    return { id: '', ok: false };
  }
}

function updateCalendarEvent_(eventId, text, sched) {
  if (!eventId) return { ok: false, shouldRecreate: true };
  try {
    const event = CalendarApp.getDefaultCalendar().getEventById(eventId);
    if (!event) return { ok: false, shouldRecreate: true };
    event.setTitle(text);
    event.setTime(sched, new Date(sched.getTime() + 30 * 60 * 1000));
    return { ok: true, shouldRecreate: false };
  } catch (e) {
    return { ok: false, shouldRecreate: false };
  }
}

function deleteCalendarEvent_(eventId) {
  if (!eventId) return true;
  try {
    const event = CalendarApp.getDefaultCalendar().getEventById(eventId);
    if (!event) return true;
    event.deleteEvent();
    return true;
  } catch (e) {
    // 孤立 カレンダーイベント が 残る 可能性があるため ログに残す。
    Logger.log('deleteCalendarEvent_ failed id=' + eventId + ' err=' + (e && e.message));
    return false;
  }
}

function sendNewEventEmail_(sender, text, sched) {
  return sendMail_({
    subject: '【よてい】' + text,
    body:
      senderLabel_(sender) + ' から あたらしい よてい が とどきました。\n\n' +
      'いつ: ' + formatDateTime_(sched) + '\n' +
      'なに: ' + text + '\n',
  });
}

function sendEditEventEmail_(sender, oldText, oldSched, newText, newSched) {
  return sendMail_({
    subject: '【よてい へんこう】' + newText,
    body:
      senderLabel_(sender) + ' が よてい を へんこう しました。\n\n' +
      'まえ: ' + (oldSched ? formatDateTime_(oldSched) + '  ' + oldText : oldText) + '\n' +
      'いま: ' + formatDateTime_(newSched) + '  ' + newText + '\n',
  });
}

function sendCancelEventEmail_(sender, text, sched) {
  return sendMail_({
    subject: '【よてい とりけし】' + text,
    body:
      senderLabel_(sender) + ' が よてい を とりけし しました。\n\n' +
      'いつ: ' + (sched ? formatDateTime_(sched) : '') + '\n' +
      'なに: ' + text + '\n',
  });
}

function sendMail_(opts) {
  const to = getPartnerEmail_();
  if (!to) return 'skipped_no_partner';
  try {
    const remaining = MailApp.getRemainingDailyQuota();
    if (remaining <= 0) return 'quota_exceeded';
    const params = { to: to, subject: opts.subject, body: opts.body, name: 'ふたりのメモ' };
    if (OWNER_BCC_ON_SEND) {
      const owner = getOwnerEmail_();
      if (owner && owner !== to) params.bcc = owner;
    }
    MailApp.sendEmail(params);
    return 'sent';
  } catch (e) {
    return 'failed:' + (e && e.message ? String(e.message).slice(0, 60) : 'unknown');
  }
}

// 画面トースト用のステータス文字列を組み立てる: "cal:ok mail:sent" など。
// 値を 2 次元化することで、カレンダーとメールを独立して診断できる。
function composeNotifyStatus_(cal, mailStatus) {
  const calPart = cal && cal.ok ? 'ok' : 'ng';
  return 'cal:' + calPart + ' mail:' + String(mailStatus || 'unknown');
}

// ============ デバッグ ============
// この関数を GAS エディタから ▶ 実行して、Calendar / Mail スコープの 承認ダイアログ を 強制的に 出す。
// 実行ログ で どの API が 動く / 動かない か 確認できる。
function debugScopes() {
  Logger.log('=== Scope Diagnostic ===');
  try {
    const cal = CalendarApp.getDefaultCalendar();
    Logger.log('CalendarApp OK: name=' + cal.getName());
  } catch (e) {
    Logger.log('CalendarApp FAILED: ' + e.message);
  }
  try {
    const q = MailApp.getRemainingDailyQuota();
    Logger.log('MailApp OK: remaining quota=' + q);
  } catch (e) {
    Logger.log('MailApp FAILED: ' + e.message);
  }
  try {
    const u = Session.getEffectiveUser().getEmail();
    Logger.log('Session OK: effectiveUser=' + (u || '(empty)'));
  } catch (e) {
    Logger.log('Session FAILED: ' + e.message);
  }
  try {
    Logger.log('owner from settings: ' + getOwnerEmail_());
    Logger.log('partner from settings: ' + getPartnerEmail_());
  } catch (e) {
    Logger.log('Settings read FAILED: ' + e.message);
  }
}

// 実際に メール を 1 通送って 到達確認する。
// partnerEmail 未設定 なら skipped_no_partner が ログに出る。
function debugSendTestEmail() {
  Logger.log('=== Send Test Mail ===');
  Logger.log('owner  : ' + getOwnerEmail_());
  Logger.log('partner: ' + getPartnerEmail_());
  try { Logger.log('remaining quota: ' + MailApp.getRemainingDailyQuota()); } catch (e) { Logger.log('quota FAILED: ' + e.message); }
  const status = sendMail_({
    subject: '【テスト】ふたりのメモ 到達確認',
    body:
      'この メール が とどいたら メール 送信 は うごいて います。\n' +
      '送信時刻: ' + new Date().toISOString() + '\n',
  });
  Logger.log('sendMail_ returned: ' + status);
}

// 実際に Calendar に テスト イベント を 作って 削除する (招待は送らない)
function debugCreateTestCalendarEvent() {
  try {
    const cal = CalendarApp.getDefaultCalendar();
    const start = new Date(Date.now() + 60 * 60 * 1000);
    const end   = new Date(Date.now() + 90 * 60 * 1000);
    const ev = cal.createEvent('TEST: scope check', start, end);
    Logger.log('createEvent OK: id=' + ev.getId());
    ev.deleteEvent();
    Logger.log('deleteEvent OK');
  } catch (e) {
    Logger.log('TEST FAILED: ' + e.message);
  }
}

// ============ リマインダー (時間主導型トリガーで定期実行) ============
// 既存の sendNewEventEmail_ は「予定追加した瞬間」に1通送るだけ。
// この セクション は「予定時刻が近づいたら もう1通送る」リマインダー機能。
//
// 使い方:
//   1. GAS エディタで setupTriggers を 一度だけ ▶ 実行
//   2. 5分おきに checkAndSendReminders が自動で動く
//   3. 予定時刻の REMINDER_LEAD_MINUTES 分前 に partner + (BCC)owner にメール送信
//
// 送信済みフラグは ScriptProperties で管理しているので、シート列の追加は不要。

const REMINDER_LEAD_MINUTES = 30;          // 予定時刻の何分前に通知するか
const REMINDER_CHECK_INTERVAL_MIN = 5;     // トリガー実行間隔(分)。LEAD より十分小さく

/**
 * GAS エディタから ▶ 実行する 設定 関数。
 * 既存の同名トリガーを全削除 → 5分おきの新規トリガー作成 → 即時1回テスト実行。
 * 冪等なので 何度実行しても 安全。
 */
function setupTriggers() {
  const fn = 'checkAndSendReminders';
  let removed = 0;
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === fn) { ScriptApp.deleteTrigger(t); removed++; }
  });
  ScriptApp.newTrigger(fn)
    .timeBased()
    .everyMinutes(REMINDER_CHECK_INTERVAL_MIN)
    .create();
  Logger.log('--- setupTriggers ---');
  Logger.log('removed old triggers: ' + removed);
  Logger.log('created: ' + fn + ' / every ' + REMINDER_CHECK_INTERVAL_MIN + ' min');
  Logger.log('lead time: ' + REMINDER_LEAD_MINUTES + ' min before scheduledAt');
  Logger.log('owner=' + getOwnerEmail_() + ' / partner=' + getPartnerEmail_());
  try { Logger.log('mail quota=' + MailApp.getRemainingDailyQuota()); } catch (e) { Logger.log('quota check FAILED: ' + e.message); }
  // 健全性確認のため即時1回実行
  Logger.log('--- running checkAndSendReminders once now ---');
  checkAndSendReminders();
  Logger.log('--- setup done ---');
}

/**
 * トリガー本体。5分おきに呼ばれる。
 * 予定時刻まで [-INTERVAL分, +LEAD分] の窓に入っていて、まだ送ってない予定をメール送信。
 */
function checkAndSendReminders() {
  withLock_(() => {
    const props = PropertiesService.getScriptProperties();
    const now = new Date();
    const lowerMs = -REMINDER_CHECK_INTERVAL_MIN * 60 * 1000;
    const upperMs = REMINDER_LEAD_MINUTES * 60 * 1000;
    const sheet = getEventsSheet_();
    let sent = 0, skipped = 0, examined = 0;

    rows_(sheet).forEach(r => {
      if (!r.id || r.deletedAt || parseBool_(r.done)) return;
      const sched = parseISO_(r.scheduledAt);
      if (!sched) return;
      examined++;
      const diffMs = sched.getTime() - now.getTime();
      if (diffMs > upperMs || diffMs < lowerMs) return;

      const key = 'rsent:' + String(r.id);
      if (props.getProperty(key)) { skipped++; return; }

      const status = sendReminderEmail_(String(r.text), sched, diffMs);
      props.setProperty(key, now.toISOString() + '|' + status);
      sent++;

      // 監査用に notifyStatus にも 追記 (上限250文字)
      const old = String(r.notifyStatus || '');
      const merged = (old + ' / reminder:' + status).slice(0, 250);
      setRowValuesAtomic_(sheet, r._row, { notifyStatus: merged });
    });
    Logger.log('checkAndSendReminders: now=' + now.toISOString() +
               ' examined=' + examined + ' sent=' + sent + ' skipped(already)=' + skipped);
  });
}

function sendReminderEmail_(text, sched, diffMs) {
  const minutesUntil = Math.round(diffMs / 60000);
  const whenLabel = minutesUntil <= 0 ? 'いま はじまり ます' : ('あと ' + minutesUntil + ' ふん');
  return sendMail_({
    subject: '【もうすぐ よてい】' + text,
    body:
      'もうすぐ よてい です。\n\n' +
      'いつ: ' + formatDateTime_(sched) + '（' + whenLabel + '）\n' +
      'なに: ' + text + '\n',
  });
}

/**
 * 「メールが届かない」を切り分ける診断ヘルパー。
 * 直近10件の events を notifyStatus 付きで出力する。
 *   - "mail:sent"               → 送信成功 (受信箱 / 迷惑 / All Mail を確認)
 *   - "mail:skipped_no_partner" → partnerEmail 未設定
 *   - "mail:quota_exceeded"     → GAS の 1日 メール 送信上限到達
 *   - "mail:failed:..."         → 例外メッセージ (権限不足など)
 */
function debugRecentEventStatus() {
  const sheet = getEventsSheet_();
  const all = rows_(sheet).filter(r => r.id);
  const recent = all.slice(-10).reverse();
  Logger.log('=== Recent ' + recent.length + ' events ===');
  recent.forEach(r => {
    Logger.log('id=' + String(r.id).slice(0, 8) +
               ' sched=' + r.scheduledAt +
               ' text=' + String(r.text).slice(0, 30) +
               ' status=' + String(r.notifyStatus || '(empty)') +
               (r.deletedAt ? ' [DELETED]' : ''));
  });
  Logger.log('=== Settings ===');
  Logger.log('owner=' + getOwnerEmail_());
  Logger.log('partner=' + getPartnerEmail_());
  try { Logger.log('mail quota=' + MailApp.getRemainingDailyQuota()); } catch (e) { Logger.log('quota FAILED: ' + e.message); }
  Logger.log('=== Triggers ===');
  ScriptApp.getProjectTriggers().forEach(t => {
    Logger.log('handler=' + t.getHandlerFunction() + ' source=' + t.getEventType());
  });
}
