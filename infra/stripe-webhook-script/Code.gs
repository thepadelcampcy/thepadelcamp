// =====================================================================
// Собрано на основе точного текущего кода, который ты прислал — это
// уже не реконструкция, а твой реальный Код.gs + все правки плана:
//   - parseAttribution() вместо .split('||') (base64url + фолбэк на старый формат)
//   - дедуп ДО обращения к Stripe API (paymentRowExists/appendPaymentRow вместо logPayment)
//   - resolveItemFromStripe теперь возвращает {label, slug}: label — человекочитаемое
//     имя для таблицы/Telegram, slug — короткое стабильное имя (lookup_key) для Meta/GA4
//   - notifyTelegram: muteHttpExceptions + email-фолбэк при сбое, вызывается последним
//   - убран мёртвый код (testMetaCAPI, testGA4, testStripeLookup)
//
// Всё остальное (doPost-скелет, sendToMetaCAPI, sendViewContentToMetaCAPI,
// sendToGA4, sha256Hex) — дословно твой текущий код, без изменений.
//
// Правка 2026-09-30: разбор client_reference_id обёрнут в try/catch. Раньше
// исключение здесь уходило в общий catch → 'Error: ...' → Worker отдавал 502 →
// Stripe повторял → дедуп отвечал 'OK'. Строка в таблице уже была записана,
// поэтому CAPI/GA4/Telegram по этой покупке не уходили никогда.
//
// Не забудь в Stripe Dashboard: lookup_key на 4 Price →
// morning_camp / evening_camp / weekend_camp / media_package
// =====================================================================

const props = PropertiesService.getScriptProperties();
const GA4_MEASUREMENT_ID = 'G-DDFNKFDZHR'; // не секрет, совпадает с GA4_ID в pixels.js
const GA4_API_SECRET = props.getProperty('GA4_API_SECRET');
const WEBHOOK_TOKEN = props.getProperty('WEBHOOK_TOKEN');
const SHEET_ID = '1eRs41v1VRVIKTOdovtrg9B1agOVEF6Bbw3zqC3Zz1jM'; // не секрет, ID таблицы
const TELEGRAM_BOT_TOKEN = props.getProperty('TELEGRAM_BOT_TOKEN');
const TELEGRAM_CHAT_ID = props.getProperty('TELEGRAM_CHAT_ID');
const META_PIXEL_ID = props.getProperty('META_PIXEL_ID');
const META_CAPI_ACCESS_TOKEN = props.getProperty('META_CAPI_ACCESS_TOKEN');
const VIEWCONTENT_RELAY_TOKEN = props.getProperty('VIEWCONTENT_RELAY_TOKEN');
const GGL_STRP_READ_KEY = props.getProperty('GGL_STRP_READ_KEY'); // Stripe restricted key, только Checkout Sessions: Read

function doPost(e) {
  let rowWritten = false; // видна в catch: false = сама оплата не записана
  try {
    const body = JSON.parse(e.postData.contents);

    if (body.type === 'view_content' || body.type === 'initiate_checkout') {
      if (!VIEWCONTENT_RELAY_TOKEN || body.token !== VIEWCONTENT_RELAY_TOKEN) {
        return ContentService.createTextOutput('Forbidden').setMimeType(ContentService.MimeType.TEXT);
      }
      if (body.type === 'initiate_checkout') {
        // Метки покупателя под токеном из client_reference_id (правка 2026-10-18).
        // Ошибка записи не должна мешать отправке InitiateCheckout в CAPI.
        try { saveAttribution(body.attr_token, body.gcid, body.fbc, body.fbp, body); }
        catch (err) { Logger.log('saveAttribution failed: ' + err.message); }
        sendInitiateCheckoutToMetaCAPI(body.event_id, body.content_name, body.value, body.fbc, body.fbp, body.url, body.ip, body.ua);
      } else {
        sendViewContentToMetaCAPI(body.event_id, body.content_name, body.fbc, body.fbp, body.url, body.ip, body.ua);
      }
      return ContentService.createTextOutput('OK').setMimeType(ContentService.MimeType.TEXT);
    }

    if (!e.parameter.token || e.parameter.token !== WEBHOOK_TOKEN) {
      return ContentService.createTextOutput('Forbidden').setMimeType(ContentService.MimeType.TEXT);
    }

    // Revolut: подпись проверяет Worker (infra/revolut-checkout), сюда приходит готовый заказ.
    if (body.type === 'revolut_payment') return handleRevolutPayment(body);

    const event = body; // было: JSON.parse(e.postData.contents) — уже распарсено выше

    if (event.type !== 'checkout.session.completed') {
      return ContentService.createTextOutput('Ignored').setMimeType(ContentService.MimeType.TEXT);
    }

    const session = event.data.object;
    if (session.payment_status !== 'paid') {
      return ContentService.createTextOutput('Not paid').setMimeType(ContentService.MimeType.TEXT);
    }

    const sessionId = session.id;

    // --- дедуп ДО обращения к Stripe API, чтобы ретраи Stripe не тратили лишний вызов ---
    if (paymentRowExists(sessionId)) {
      return ContentService.createTextOutput('OK').setMimeType(ContentService.MimeType.TEXT);
    }

    const amount = (session.amount_total || 0) / 100;
    const currency = (session.currency || 'eur').toUpperCase();
    const email = (session.customer_details && session.customer_details.email) || '';
    const name = (session.customer_details && session.customer_details.name) || '';
    const phone = (session.customer_details && session.customer_details.phone) || '';

    const looked = resolveItemFromStripe(sessionId);
    const resolved = looked || { label: 'Unknown item (€' + amount + ')', slug: 'unknown_item' };
    appendPaymentRow(sessionId, resolved.label, amount, currency, name, email, phone);
    rowWritten = true;
    if (!looked) notifyUnknownItem(sessionId, resolved.label, stripeLookupError);

    // Разбор атрибуции — best effort. Строка уже записана, поэтому бросать здесь
    // нельзя: исключение превратится в 'Error:' → 502 → ретрай → дедуп → 'OK',
    // и CAPI/GA4/Telegram по этой покупке не уйдут уже никогда.
    let attr;
    try {
      attr = parseAttribution(session.client_reference_id);
    } catch (err) {
      Logger.log('parseAttribution failed, continuing without attribution: ' + err.message);
      attr = { gcid: '', fbc: '', fbp: '' };
    }
    const gaClientId = attr.gcid;
    const fbc = attr.fbc;
    const fbp = attr.fbp;

    // CAPI и GA4 — до Telegram, чтобы сбой уведомления не блокировал аналитику
    const capiStatus = sendToMetaCAPI(sessionId, resolved.slug, amount, currency, email, fbc, fbp, session.customer_details, resolved.numItems, attr.ip, attr.ua);
    const ga4Status = sendToGA4(gaClientId, resolved.slug, amount, currency, sessionId, resolved.numItems, attr.gsid);
    // Статус каждого шага — в само уведомление об оплате (правка 2026-10-18): каждая
    // оплата становится сквозной проверкой, тихая поломка видна на первой же покупке.
    const tracking = 'Метки: ' + attributionStatus(session.client_reference_id, attr) + '\n' +
      'Реклама: ' + adLine(attr) + '\n' +
      'Meta CAPI: ' + capiStatus + '\n' +
      'GA4: ' + ga4Status;
    notifyTelegram(resolved.label, amount, currency, name, email, phone, tracking);

    return ContentService.createTextOutput('OK').setMimeType(ContentService.MimeType.TEXT);
  } catch (err) {
    notifyScriptError(rowWritten, err);
    return ContentService.createTextOutput('Error: ' + err.message).setMimeType(ContentService.MimeType.TEXT);
  }
}

// --- Оплаты Revolut ---
// Строка в таблице пишется первой, как у Stripe. Покупка в Meta уходит только за
// предоплату (purchaseValue > 0 = полная цена пакета), остаток вторую не создаёт.
// Метки рекламы — по тому же токену 't-…' из листа Attribution, что и у Stripe.
// Sandbox: только строка и сообщение с пометкой ТЕСТ, в рекламу ничего.
function handleRevolutPayment(p) {
  const id = 'rev_' + p.orderId;
  const ok = ContentService.createTextOutput('OK').setMimeType(ContentService.MimeType.TEXT);
  if (paymentRowExists(id)) return ok;

  const label = (p.sandbox ? 'ТЕСТ ' : '') + (p.description || p.item || 'Revolut');
  appendPaymentRow(id, label, p.amount, p.currency, p.name, p.email, '');

  // Строка уже записана, поэтому сбой разбора меток бросать нельзя.
  let attr = {};
  try { attr = parseAttribution(p.attr); }
  catch (err) { Logger.log('parseAttribution failed: ' + err.message); }

  let capi = '— не нужно (не предоплата с сайта)';
  let ga4 = capi;
  if (p.sandbox) capi = ga4 = '— тест, не отправлено';
  else if (p.purchaseValue > 0) {
    capi = sendToMetaCAPI(id, p.item, p.purchaseValue, p.currency, p.email, attr.fbc, attr.fbp, { name: p.name }, 1, attr.ip, attr.ua);
    ga4 = sendToGA4(attr.gcid, p.item, p.purchaseValue, p.currency, id, 1, attr.gsid);
  }
  notifyTelegram(label, p.amount, p.currency, p.name, p.email, '',
    'Revolut\nРеклама: ' + adLine(attr) + '\nMeta CAPI: ' + capi + '\nGA4: ' + ga4);
  return ok;
}

// --- Оповещение о сбое внутри doPost (правка 2026-09-30) ---
// После перехода Worker на «302 = успех» текст 'Error: ...' до Stripe уже не
// доходит, поэтому о падении скрипта сообщаем сами. Троттлинг обязателен:
// Stripe повторяет доставку до трёх дней, и каждая попытка снова упадёт.

const ERROR_ALERT_LIMIT_PER_HOUR = 3;

function notifyScriptError(rowWritten, err) {
  if (!allowErrorAlert()) { Logger.log('script error (alert suppressed): ' + err.message); return; }
  const how = rowWritten
    ? 'Оплата в Confirmed Payments записана, но CAPI/GA4/Telegram по ней не ушли.'
    : 'Оплата в Confirmed Payments НЕ записана — нужен Resend этого события в Stripe.';
  sendAlert('⚠️ Скрипт вебхука упал\n' + how + '\nПричина: ' + err.message);
}

function allowErrorAlert() {
  const key = 'script_err_' + Math.floor(Date.now() / 3600000);
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(key) || 0);
  cache.put(key, String(n + 1), 3600);
  return n < ERROR_ALERT_LIMIT_PER_HOUR;
}

// --- Ежедневная сверка Stripe ↔ Confirmed Payments (правка 2026-09-30) ---
// Страховка: если оплаченная сессия Stripe не нашлась в таблице, доставка
// потеряна. Сравниваются множества session id, а не количества: границы суток
// в EEST и в Stripe (UTC) не совпадают. В таблицу ничего не пишет.
// Запуск: один раз вручную reconcilePaymentsWithSheet, затем один раз
// setupReconcileTrigger (ежедневно в 9:00).

const RECONCILE_WINDOW_DAYS = 3;
const ALERT_EMAIL = 'thepadelcampcy@gmail.com';

function reconcilePaymentsWithSheet() {
  reconcileRevolut(); // свой try/catch: сбой одной сверки не отменяет другую
  try {
    const to = Math.floor(Date.now() / 1000);
    const paid = listPaidSessions(to - RECONCILE_WINDOW_DAYS * 86400, to);

    const inSheet = new Set(
      getPaymentSheet().getRange('B2:B').getValues()
        .map(function (r) { return r[0]; })
        .filter(function (v) { return typeof v === 'string' && v.indexOf('cs_') === 0; })
    );
    const missing = paid.filter(function (s) { return !inSheet.has(s.id); });

    if (!missing.length) {
      Logger.log('reconcile OK: ' + paid.length + ' paid за ' + RECONCILE_WINDOW_DAYS + ' дн., все в таблице');
      return;
    }
    const when = Utilities.formatDate(new Date(), 'Europe/Nicosia', 'yyyy-MM-dd HH:mm');
    let text = '⚠️ Сверка Stripe и таблицы: оплата не попала в таблицу\n';
    text += 'Окно: ' + RECONCILE_WINDOW_DAYS + ' дн. до ' + when + '\n';
    text += 'Оплат в Stripe: ' + paid.length + ', из них в таблице: ' + (paid.length - missing.length) + '\n\n';
    missing.forEach(function (s) { text += '  ' + s.id + ' — ' + s.amount + ' ' + s.currency + '\n'; });
    text += '\nЧто делать: Stripe Dashboard -> Webhooks -> событие с этой session id -> Resend.\n';
    Logger.log(text);
    sendAlert(text);
  } catch (err) {
    // Сбой самой сверки обязан быть замечен — иначе страховка молчит именно
    // тогда, когда что-то сломалось.
    Logger.log('reconcile failed: ' + err.message);
    sendAlert('⚠️ Сверка Stripe и таблицы не выполнилась.\nПричина: ' + err.message);
  }
}

// --- Сверка Revolut ↔ Confirmed Payments ---
// Revolut повторяет вебхук всего 3 раза с шагом 10 минут, поэтому без сверки
// оплата может не попасть в таблицу. Ключ REVOLUT_READ_KEY: только Orders: Read.
// Пока ключа нет, ничего не делает. В таблицу ничего не пишет.
const REVOLUT_LOOKBACK_DAYS = 35; // заказ или ссылка живут до 30 дней до оплаты

function reconcileRevolut() {
  try {
    const key = props.getProperty('REVOLUT_READ_KEY');
    if (!key) return;
    const from = new Date(Date.now() - REVOLUT_LOOKBACK_DAYS * 86400000).toISOString();
    const recent = Date.now() - RECONCILE_WINDOW_DAYS * 86400000;
    const inSheet = new Set(getPaymentSheet().getRange('B2:B').getValues().map(function (r) { return r[0]; }));
    const missing = [];
    let before = '';
    let page = 0;
    for (; page < 20; page++) {
      const res = UrlFetchApp.fetch('https://merchant.revolut.com/api/orders?state=completed&limit=100&from_created_date=' +
        encodeURIComponent(from) + (before ? '&created_before=' + encodeURIComponent(before) : ''), {
        headers: { Authorization: 'Bearer ' + key, 'Revolut-Api-Version': '2026-10-06' },
        muteHttpExceptions: true
      });
      if (res.getResponseCode() !== 200) {
        throw new Error('Revolut orders ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
      }
      const orders = JSON.parse(res.getContentText()).orders || [];
      orders.forEach(function (o) {
        if (o.type === 'refund') return;
        // updated_at = момент оплаты (или более позднего изменения)
        if (new Date(o.updated_at).getTime() >= recent && !inSheet.has('rev_' + o.id)) missing.push(o);
      });
      if (orders.length < 100) break;
      before = orders[orders.length - 1].created_at;
    }
    if (page === 20) throw new Error('больше 2000 заказов, сверка неполная');
    if (!missing.length) { Logger.log('reconcile Revolut OK'); return; }
    let text = '⚠️ Сверка Revolut: оплата не попала в таблицу\n\n';
    missing.forEach(function (o) {
      text += '  rev_' + o.id + ' — ' + o.amount / 100 + ' ' + o.currency + ' — ' + (o.description || '') + '\n';
    });
    text += '\nЧто делать: добавить строку в Confirmed Payments с этим ID (колонка Session ID).\n';
    sendAlert(text);
  } catch (err) {
    Logger.log('reconcile Revolut failed: ' + err.message);
    sendAlert('⚠️ Сверка Revolut и таблицы не выполнилась.\nПричина: ' + err.message);
  }
}

function setupReconcileTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'reconcilePaymentsWithSheet'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('reconcilePaymentsWithSheet').timeBased().everyDays(1).atHour(9).create();
}

// --- Удаление IP и user-agent из Attribution через 30 дней (правка 2026-11-01) ---
// Этот срок обещан в политике конфиденциальности: менять только вместе с ней.
// Остальные колонки строки не трогает. Сбой или непонятная дата приходят алертом,
// иначе обещание тихо перестанет выполняться.
// Запуск: один раз вручную setupAttributionCleanupTrigger (ежедневно в 4:00).

const ATTRIBUTION_IP_UA_RETENTION_DAYS = 30;

function clearOldAttributionIpUa() {
  try {
    const sheet = getAttributionSheet();
    const rows = sheet.getLastRow() - 1;
    if (rows < 1) return;
    const cutoff = Date.now() - ATTRIBUTION_IP_UA_RETENTION_DAYS * 86400000;
    const stamps = sheet.getRange(2, 1, rows, 1).getValues();
    const ipUa = sheet.getRange(2, 10, rows, 2).getValues();
    let cleared = 0;
    let badDates = 0;
    for (let i = 0; i < rows; i++) {
      if (ipUa[i][0] === '' && ipUa[i][1] === '') continue;
      const ts = stamps[i][0];
      if (Object.prototype.toString.call(ts) !== '[object Date]') { badDates++; continue; }
      if (ts.getTime() < cutoff) {
        sheet.getRange(i + 2, 10, 1, 2).clearContent();
        cleared++;
      }
    }
    Logger.log('clearOldAttributionIpUa: очищено строк ' + cleared + ', непонятных дат ' + badDates);
    if (badDates) sendAlert('⚠️ Attribution: ' + badDates + ' строк с IP и непонятной датой, срок хранения не проверен.');
  } catch (err) {
    Logger.log('clearOldAttributionIpUa failed: ' + err.message);
    sendAlert('⚠️ Очистка IP в Attribution не выполнилась.\nПричина: ' + err.message);
  }
}

function setupAttributionCleanupTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'clearOldAttributionIpUa'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('clearOldAttributionIpUa').timeBased().everyDays(1).atHour(4).create();
}

function listPaidSessions(fromUnix, toUnix) {
  if (!GGL_STRP_READ_KEY) throw new Error('нет GGL_STRP_READ_KEY в Script Properties');
  const out = [];
  let startingAfter = null;
  for (let page = 0; page < 20; page++) {
    // payment_status проверяем в коде, а не фильтром запроса: на поддержку
    // такого фильтра в list не опираемся.
    const qs = [
      'status=complete',
      'created[gte]=' + fromUnix,
      'created[lt]=' + toUnix,
      'limit=100'
    ].join('&') + (startingAfter ? '&starting_after=' + encodeURIComponent(startingAfter) : '');

    const res = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions?' + qs, {
      headers: { Authorization: 'Bearer ' + GGL_STRP_READ_KEY },
      muteHttpExceptions: true
    });
    // throw, а не частичный список: иначе ошибка Stripe выглядела бы как «всё сошлось».
    if (res.getResponseCode() !== 200) {
      throw new Error('Stripe sessions list ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
    }
    const json = JSON.parse(res.getContentText());
    (json.data || []).forEach(function (s) {
      if (s.payment_status !== 'paid') return;
      out.push({ id: s.id, amount: (s.amount_total || 0) / 100, currency: (s.currency || '').toUpperCase() });
    });
    if (!json.has_more || !json.data.length) break;
    startingAfter = json.data[json.data.length - 1].id;
  }
  return out;
}

// Тревога всегда идёт в оба канала: письмо нужно именно тогда, когда Telegram
// не сработал, поэтому успех Telegram не отменяет письмо.
function sendAlert(text) {
  try {
    const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: text, disable_web_page_preview: true }),
      muteHttpExceptions: true
    });
    Logger.log('alert telegram: ' + res.getResponseCode());
  } catch (err) { Logger.log('alert telegram failed: ' + err.message); }

  try {
    MailApp.sendEmail({ to: ALERT_EMAIL, subject: '[Padel Camp] Вебхук Stripe', body: text });
  } catch (err) { Logger.log('alert email failed: ' + err.message); }
}

// --- Дедупликация и запись в лист (заменяет старую logPayment) ---

function getPaymentSheet() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('Confirmed Payments');
  if (!sheet) {
    sheet = ss.insertSheet('Confirmed Payments');
    sheet.appendRow(['Timestamp', 'Session ID', 'Item', 'Amount', 'Currency', 'Name', 'Email', 'Phone']);
  } else if (sheet.getRange(1, 8).getValue() === '') {
    // Sheets created before 06.10 have no Phone column header
    sheet.getRange(1, 8).setValue('Phone');
  }
  return sheet;
}

function paymentRowExists(sessionId) {
  const data = getPaymentSheet().getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][1] === sessionId) return true;
  }
  return false;
}

function appendPaymentRow(sessionId, item, amount, currency, name, email, phone) {
  // Leading apostrophe keeps "+357…" as text instead of a number/formula
  getPaymentSheet().appendRow([new Date(), sessionId, item, amount, currency, name, email, phone ? "'" + phone : '']);
}

// --- Атрибуция по токену (с 18.10) ---
// Stripe ограничивает client_reference_id 200 символами, а _fbc после клика по
// рекламе сам по себе ~180 (≈240 в base64) — сайт выбрасывал метки целиком.
// Теперь в client_reference_id уходит 't-' + токен, а сами метки сайт присылает
// сюда вместе с initiate_checkout при клике на Stripe; лежат во вкладке Attribution.

const ATTR_TOKEN_RE = /^[0-9a-f]{24}$/;

function getAttributionSheet() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('Attribution');
  if (!sheet) {
    sheet = ss.insertSheet('Attribution');
    sheet.appendRow(['Timestamp', 'Token', 'GA4 client_id', 'fbc', 'fbp', 'utm_source', 'utm_campaign', 'utm_content', 'utm_term', 'client_ip', 'client_ua', 'ga_session_id']);
  }
  // utm_* добавили 21.10 — дописываем заголовки в уже существующий лист
  if (sheet.getRange(1, 6).getValue() === '') {
    sheet.getRange(1, 6, 1, 4).setValues([['utm_source', 'utm_campaign', 'utm_content', 'utm_term']]);
  }
  // client_ip/client_ua добавили 01.11 — для Meta CAPI Purchase
  if (sheet.getRange(1, 10).getValue() === '') {
    sheet.getRange(1, 10, 1, 2).setValues([['client_ip', 'client_ua']]);
  }
  // ga_session_id добавили 01.11
  if (sheet.getRange(1, 12).getValue() === '') {
    sheet.getRange(1, 12).setValue('ga_session_id');
  }
  return sheet;
}

// utm приходит от сайта (последнее касание с меткой): utm_content = адсет, utm_term = объявление.
function saveAttribution(token, gcid, fbc, fbp, utm) {
  if (!ATTR_TOKEN_RE.test(String(token || ''))) return;
  // Апостроф: иначе таблица превратит client_id "123.456" (и токен из одних цифр
  // или вида "12e34…") в число и потеряет цифры
  const t = function (v) { return v ? "'" + String(v).slice(0, 500) : ''; };
  utm = utm || {};
  // IP и user-agent сохраняем только если посетитель принял cookies (есть gcid/fbc/fbp);
  // у отказавшихся строка содержит лишь UTM.
  const consented = !!(gcid || fbc || fbp);
  getAttributionSheet().appendRow([new Date(), t(token), t(gcid), t(fbc), t(fbp),
    t(utm.utm_source), t(utm.utm_campaign), t(utm.utm_content), t(utm.utm_term),
    consented ? t(utm.ip) : '', consented ? t(utm.ua) : '',
    consented ? t(utm.gsid) : '']);
}

// Последняя строка с этим токеном (повторный клик на той же странице пишет новую).
function lookupAttribution(token) {
  const empty = { gcid: '', fbc: '', fbp: '' };
  if (!ATTR_TOKEN_RE.test(token)) return empty;
  const data = getAttributionSheet().getDataRange().getValues();
  for (let i = data.length - 1; i >= 1; i--) {
    if (data[i][1] === token) {
      return { gcid: String(data[i][2] || ''), fbc: String(data[i][3] || ''), fbp: String(data[i][4] || ''),
        utm_source: String(data[i][5] || ''), utm_campaign: String(data[i][6] || ''),
        utm_content: String(data[i][7] || ''), utm_term: String(data[i][8] || ''),
        ip: String(data[i][9] || ''), ua: String(data[i][10] || ''),
        gsid: String(data[i][11] || '') };
    }
  }
  Logger.log('attribution token not found: ' + token);
  return empty;
}

// --- Разбор client_reference_id: 't-' токен (с 18.10), base64url (29.09–18.10), старый формат '||' ---

function parseAttribution(raw) {
  if (!raw) return { gcid: '', fbc: '', fbp: '' };
  if (raw.indexOf('t-') === 0) return lookupAttribution(raw.slice(2));
  if (raw.indexOf('||') !== -1) {
    const p = raw.split('||');
    return { gcid: p[0] || '', fbc: p[1] || '', fbp: p[2] || '' };
  }
  const s = raw.replace(/-/g, '+').replace(/_/g, '/');
  const decoded = Utilities.newBlob(
    Utilities.base64Decode(s + '==='.slice((s.length + 3) % 4))
  ).getDataAsString();
  const p = decoded.split('||');
  return { gcid: p[0] || '', fbc: p[1] || '', fbp: p[2] || '' };
}

// Из какой рекламы пришёл покупатель (последнее касание с UTM, см. pixels.js на сайте).
function adLine(attr) {
  if (!attr.utm_source) return 'не определена (нет UTM: прямой заход, органика или не принял cookies)';
  return [attr.utm_source, attr.utm_campaign, 'адсет: ' + (attr.utm_content || '-'), 'объявление: ' + (attr.utm_term || '-')].join(' / ');
}

// Человеческое описание меток покупателя для уведомления об оплате.
function attributionStatus(raw, attr) {
  if (!raw) return '— нет (не принял cookies или оплата не по ссылке с сайта)';
  if (!attr.gcid && !attr.fbc && !attr.fbp && !attr.utm_source) {
    return String(raw).indexOf('t-') === 0
      ? '⚠️ токен не найден во вкладке Attribution (запрос при клике не дошёл)'
      : '⚠️ не удалось разобрать';
  }
  if (attr.fbc) return '✅ fbc (пришёл с рекламы Meta)';
  return 'без fbc (не с рекламы Meta или не принял cookies)';
}

function notifyTelegram(item, amount, currency, name, email, phone, tracking) {
  if (!TELEGRAM_BOT_TOKEN) return;

  const text = '✅ Payment confirmed!\n' +
    'Item: ' + item + '\n' +
    'Amount: ' + amount + ' ' + currency + '\n' +
    'Name: ' + (name || '—') + '\n' +
    'Email: ' + (email || '—') + '\n' +
    'Phone: ' + (phone || '—') +
    (tracking ? '\n\n' + tracking : '');

  const response = UrlFetchApp.fetch('https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/sendMessage', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: text }),
    muteHttpExceptions: true
  });

  const code = response.getResponseCode();
  Logger.log('Telegram response code: ' + code);
  if (code !== 200) {
    MailApp.sendEmail('thepadelcampcy@gmail.com', 'Telegram notification failed', text);
  }
}

// Возвращает статус для уведомления об оплате.
function sendToMetaCAPI(sessionId, item, amount, currency, email, fbc, fbp, customer, numItems, ip, ua) {
  if (!META_CAPI_ACCESS_TOKEN) return '⚠️ не отправлено: нет META_CAPI_ACCESS_TOKEN';

  const userData = {};
  if (email) {
    userData.em = [sha256Hex(email.trim().toLowerCase())];
    userData.external_id = [sha256Hex(email.trim().toLowerCase())];
  }
  if (fbc) userData.fbc = fbc;
  if (fbp) userData.fbp = fbp;
  if (ip) userData.client_ip_address = ip;
  if (ua) userData.client_user_agent = ua;

  // Остальные ключи сопоставления из Stripe (п. 36b: EMQ был 6.07/10).
  // Нормализация по правилам Meta: lowercase, без пробелов; телефон — только
  // цифры с кодом страны (Stripe отдаёт E.164, "+" просто отбрасываем).
  const c = customer || {};
  const addr = c.address || {};
  const hashed = function(v) { return [sha256Hex(v)]; };
  if (c.phone) {
    const digits = String(c.phone).replace(/\D/g, '');
    if (digits) userData.ph = hashed(digits);
  }
  if (c.name) {
    const nameParts = String(c.name).trim().toLowerCase().split(/\s+/);
    if (nameParts[0]) userData.fn = hashed(nameParts[0]);
    if (nameParts.length > 1) userData.ln = hashed(nameParts.slice(1).join(' '));
  }
  if (addr.city) userData.ct = hashed(String(addr.city).toLowerCase().replace(/[^a-zÀ-ɏͰ-ϿЀ-ӿ]/g, ''));
  if (addr.postal_code) userData.zp = hashed(String(addr.postal_code).toLowerCase().replace(/\s/g, ''));
  if (addr.country) userData.country = hashed(String(addr.country).toLowerCase());

  const payload = {
    data: [{
      event_name: 'Purchase',
      event_time: Math.floor(new Date().getTime() / 1000),
      event_id: sessionId,
      action_source: 'website',
      event_source_url: 'https://thepadelcamp.com.cy/thank-you.html',
      user_data: userData,
      custom_data: Object.assign({
        value: amount,
        currency: currency,
        content_name: item
      }, numItems > 1 ? { num_items: numItems } : {})
    }]
  };

  const url = 'https://graph.facebook.com/v26.0/' + META_PIXEL_ID + '/events?access_token=' + META_CAPI_ACCESS_TOKEN;

  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    Logger.log('Meta CAPI response: ' + response.getContentText());
    const code = response.getResponseCode();
    return code === 200 ? '✅' : '❌ ошибка ' + code + ': ' + response.getContentText().slice(0, 200);
  } catch (err) {
    Logger.log('Meta CAPI error: ' + err.message);
    return '❌ ' + err.message;
  }
}

function sendViewContentToMetaCAPI(eventId, contentName, fbc, fbp, sourceUrl, ip, ua) {
  if (!META_CAPI_ACCESS_TOKEN) return;

  const userData = {};
  if (fbc) userData.fbc = fbc;
  if (fbp) userData.fbp = fbp;
  if (!userData.fbc && !userData.fbp) return;
  if (ip) userData.client_ip_address = ip;
  if (ua) userData.client_user_agent = ua;

  const payload = {
    data: [{
      event_name: 'ViewContent',
      event_time: Math.floor(new Date().getTime() / 1000),
      event_id: eventId,
      action_source: 'website',
      event_source_url: sourceUrl || 'https://thepadelcamp.com.cy/',
      user_data: userData,
      custom_data: { content_name: contentName || 'padel_camp', content_category: 'padel_camp' }
    }]
  };

  const url = 'https://graph.facebook.com/v26.0/' + META_PIXEL_ID + '/events?access_token=' + META_CAPI_ACCESS_TOKEN;

  try {
    const response = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true });
    Logger.log('Meta CAPI ViewContent response: ' + response.getContentText());
  } catch (err) {
    Logger.log('Meta CAPI ViewContent error: ' + err.message);
  }
}

function sendInitiateCheckoutToMetaCAPI(eventId, contentName, value, fbc, fbp, sourceUrl, ip, ua) {
  if (!META_CAPI_ACCESS_TOKEN) return;

  const userData = {};
  if (fbc) userData.fbc = fbc;
  if (fbp) userData.fbp = fbp;
  if (!userData.fbc && !userData.fbp) return;
  if (ip) userData.client_ip_address = ip;
  if (ua) userData.client_user_agent = ua;

  const payload = {
    data: [{
      event_name: 'InitiateCheckout',
      event_time: Math.floor(new Date().getTime() / 1000),
      event_id: eventId,
      action_source: 'website',
      event_source_url: sourceUrl || 'https://thepadelcamp.com.cy/',
      user_data: userData,
      custom_data: { content_name: contentName || 'padel_camp', value: Number(value) || 0, currency: 'EUR' }
    }]
  };

  const url = 'https://graph.facebook.com/v26.0/' + META_PIXEL_ID + '/events?access_token=' + META_CAPI_ACCESS_TOKEN;

  try {
    const response = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true });
    Logger.log('Meta CAPI InitiateCheckout response: ' + response.getContentText());
  } catch (err) {
    Logger.log('Meta CAPI InitiateCheckout error: ' + err.message);
  }
}

// Возвращает статус для уведомления об оплате.
function sendToGA4(clientId, item, amount, currency, sessionId, numItems, gaSessionId) {
  if (!GA4_API_SECRET) return '⚠️ не отправлено: нет GA4_API_SECRET';
  if (!clientId) return '— не отправлено: нет GA4 client_id';

  // price в GA4 — за единицу; при нескольких местах делим сумму на количество
  const gaItem = numItems > 1
    ? { item_name: item, price: amount / numItems, quantity: numItems }
    : { item_name: item, price: amount };

  const payload = {
    client_id: clientId,
    events: [{
      name: 'purchase',
      params: Object.assign({
        transaction_id: sessionId,
        value: amount,
        currency: currency,
        items: [gaItem]
      }, gaSessionId ? { session_id: gaSessionId, engagement_time_msec: 100 } : {})
    }]
  };

  const url = 'https://www.google-analytics.com/mp/collect?measurement_id=' + GA4_MEASUREMENT_ID + '&api_secret=' + GA4_API_SECRET;

  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    const code = response.getResponseCode();
    Logger.log('GA4 MP response code: ' + code);
    return code >= 200 && code < 300 ? '✅' : '❌ ошибка ' + code;
  } catch (err) {
    Logger.log('GA4 MP error: ' + err.message);
    return '❌ ' + err.message;
  }
}

function sha256Hex(input) {
  const rawHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input, Utilities.Charset.UTF_8);
  return rawHash.map(function(byte) {
    const v = (byte < 0 ? byte + 256 : byte).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

// Название и slug позиции берутся из Stripe (имя продукта + lookup_key),
// поэтому смена цен/промокодов/новых продуктов не требует правок скрипта.
// label — человекочитаемое имя (таблица, Telegram); slug — короткое стабильное
// имя из lookup_key (Meta content_name, GA4 item_name) — совпадает со слагом
// на самом сайте (morning_camp/evening_camp/weekend_camp/media_package).
// Причина последнего null из resolveItemFromStripe — для алерта «Unknown item»
// (правка 2026-09-30): без неё алерт не даёт ни одной зацепки.
let stripeLookupError = null;

function resolveItemFromStripe(sessionId) {
  stripeLookupError = null;
  if (!GGL_STRP_READ_KEY) {
    stripeLookupError = 'GGL_STRP_READ_KEY не задан в Script Properties';
    return null;
  }
  try {
    const response = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions/' + encodeURIComponent(sessionId) + '/line_items?limit=10', {
      headers: { Authorization: 'Bearer ' + GGL_STRP_READ_KEY },
      muteHttpExceptions: true
    });
    if (response.getResponseCode() !== 200) {
      stripeLookupError = 'Stripe line_items ' + response.getResponseCode() + ': ' + response.getContentText().slice(0, 300);
      Logger.log(stripeLookupError);
      return null;
    }
    const lines = JSON.parse(response.getContentText()).data || [];
    if (!lines.length) {
      stripeLookupError = 'Stripe вернул пустой line_items';
      Logger.log(stripeLookupError);
      return null;
    }

    const parts = lines.map(function(li) {
      const p = li.price || {};
      const qty = li.quantity > 1 ? ' x' + li.quantity : '';
      const label = li.description || p.nickname || p.product || 'Unknown item';
      if (!p.lookup_key) Logger.log('lookup_key missing for price ' + p.id);
      // " xN" только в человеческом названии (таблица, Telegram); slug уходит в
      // Meta/GA4 как content_name/item_name и должен совпадать с data-purchase-item
      const slug = p.lookup_key || label;
      return { label: label + qty, slug: slug, quantity: li.quantity || 1 };
    });

    return {
      label: parts.map(function(x) { return x.label; }).join(', '),
      slug: parts.map(function(x) { return x.slug; }).join(', '),
      numItems: parts.reduce(function(sum, x) { return sum + x.quantity; }, 0)
    };
  } catch (err) {
    stripeLookupError = 'Исключение при обращении к Stripe: ' + err.message;
    Logger.log(stripeLookupError);
    return null;
  }
}

// Алерт: оплата записана, но название позиции из Stripe получить не удалось.
// Без троттлинга: оплат единицы в месяц, а молчание дороже лишнего сообщения.
function notifyUnknownItem(sessionId, label, reason) {
  sendAlert(
    '⚠️ Название позиции не получено из Stripe\n' +
    'Оплата в Confirmed Payments записана как «' + label + '» — деньги и строка на месте.\n' +
    'session: ' + sessionId + '\n' +
    'Причина: ' + (reason || 'неизвестна') + '\n' +
    'Проверить: ключ GGL_STRP_READ_KEY в Script Properties и его права (Checkout Sessions: Read).'
  );
}

// Ручная проверка, что алерты реально доходят в Telegram и на почту.
// Ничего не пишет в таблицу и не обращается к Stripe — безопасно на живом деплое.
function testUnknownItemAlert() {
  notifyUnknownItem('cs_test_не_реальная_сессия', 'Unknown item (€123)', 'тест алерта, реальной ошибки нет');
}

// Ручная проверка разбора client_reference_id. Запускается из редактора Apps
// Script (выбрать функцию → Run). Ничего не пишет в таблицу и не обращается к
// Stripe/Meta/GA4/Telegram, поэтому безопасно запускать на живом деплое.
// Последний случай — тот самый вход, который раньше ронял doPost целиком.
function testParseAttribution() {
  const raw = 'GA1.2.111.222||fb.1.155|abc.def||fb.1.155|xyz.789';
  const b64 = Utilities.base64Encode(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const cases = [
    { name: 'null', raw: null },
    { name: 'legacy ||', raw: raw },
    { name: 'base64url', raw: b64 },
    { name: 'not base64', raw: '!!!not-base64!!!' },
    { name: 'token, not in sheet', raw: 't-000000000000000000000000' }
  ];
  cases.forEach(function (c) {
    let out;
    try { out = JSON.stringify(parseAttribution(c.raw)); }
    catch (e) { out = 'THROWS: ' + e.message; }
    Logger.log(c.name + ' -> ' + out);
  });
}
