// Booking page: live availability, price with taxes, then Stripe Checkout.
// Falls back to an enquiry (booking service, or FormSubmit if the service is unreachable).
(function () {
  var meta = document.querySelector('meta[name="hp-api"]'), API = meta ? meta.content.replace(/\/$/, '') : '';
  var $ = function (id) { return document.getElementById(id); };
  var form = $('details'), el = function (n) { return form.elements.namedItem(n); };
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DOW = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  var DAY = 864e5;
  function parse(s) { var p = s.split('-'); return Date.UTC(+p[0], p[1] - 1, +p[2]); }
  function fmt(t) { return new Date(t).toISOString().slice(0, 10); }
  function add(s, n) { return fmt(parse(s) + n * DAY); }
  function addMonths(s, n) { var d = new Date(parse(s)); d.setUTCMonth(d.getUTCMonth() + n); return fmt(d.getTime()); }
  function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || ''); }
  function longDate(s) { return new Date(parse(s)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); }
  function money(c) { return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function text(tag, t, cls) { var e = document.createElement(tag); e.textContent = t; if (cls) e.className = cls; return e; }
  var TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  var FIRST = TODAY.slice(0, 8) + '01';

  var qs = new URLSearchParams(location.search);
  var st = { houses: ['rodman'], checkin: '', checkout: '', guests: 4, month: FIRST };
  var cfg = null, apiUp = false, mode = 'enquiry', blocked = {}, connected = {}, lastQuote = null, quoteSeq = 0;
  try { var saved = JSON.parse(sessionStorage.getItem('hp_sel') || 'null'); if (saved) st = Object.assign(st, saved); } catch (e) {}
  if (qs.get('house')) st.houses = qs.get('house').split(',');
  if (isDate(qs.get('checkin'))) st.checkin = qs.get('checkin');
  if (isDate(qs.get('checkout'))) st.checkout = qs.get('checkout');
  if (+qs.get('guests') > 0) st.guests = +qs.get('guests');
  if (st.checkin && st.checkin < TODAY) { st.checkin = ''; st.checkout = ''; }
  if (st.checkin) st.month = st.checkin.slice(0, 8) + '01';
  if (st.month < FIRST) st.month = FIRST;

  function call(path, body, ms) {
    var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, ms || 10000);
    return fetch(API + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal } : { signal: ctl.signal })
      .then(function (r) { clearTimeout(t); return r.json().then(function (d) { d.__status = r.status; return d; }); });
  }
  function track(name) { if (window.plausible) window.plausible(name); }

  // ----- status after returning from Stripe or FormSubmit -----
  (function () {
    var s = qs.get('status'), ref = qs.get('ref') || '', box = $('bkstatus');
    var msgs = {
      paid: ['Thank you for booking', 'Your payment went through. We are confirming your stay now and will email you from stay@historicalphilly.com within a few minutes. If nothing arrives, check your spam folder or reply to any of our emails.'],
      cancelled: ['Payment cancelled', 'You have not been charged, and your dates have been released. You can try again below.'],
      sent: ['Thank you', 'We have your enquiry and will reply soon.']
    };
    if (!msgs[s]) return;
    box.appendChild(text('h2', msgs[s][0])); box.appendChild(text('p', msgs[s][1]));
    if (s === 'paid' && ref) box.appendChild(text('p', 'Booking reference: ' + ref.slice(0, 8).toUpperCase(), 'hint'));
    box.hidden = false;
    if (s === 'paid') { track('Booking paid'); sessionStorage.removeItem('hp_sel'); }
    if (s === 'cancelled' && ref && API) call('/api/release', { ref: ref }).catch(function () {});
  })();

  // ----- availability -----
  var houseSel = $('house');
  function union() { var u = {}; st.houses.forEach(function (h) { Object.keys(blocked[h] || {}).forEach(function (d) { u[d] = 1; }); }); return u; }
  function load() {
    if (!apiUp) return Promise.resolve();
    var from = st.month, to = addMonths(st.month, 2);
    return Promise.all(st.houses.map(function (h) {
      return call('/api/availability?house=' + h + '&from=' + from + '&to=' + to).then(function (d) {
        blocked[h] = blocked[h] || {};
        connected[h] = !!(d.ok && d.airbnb_connected);
        if (d.ok) d.blocked.forEach(function (n) { blocked[h][n] = 1; });
      });
    })).catch(function () { connected = {}; });
  }
  // Without real availability every date would look open, so the calendar stays hidden until
  // the booking service has read the Airbnb calendar of every house chosen.
  function calendarReady() { return apiUp && st.houses.every(function (h) { return connected[h]; }); }
  function freeRange(a, b, u) { for (var d = a; d < b; d = add(d, 1)) if (u[d]) return false; return true; }

  function render() {
    var cal = $('cal'), u = union();
    $('calbox').hidden = !calendarReady();
    cal.innerHTML = '';
    $('prev').disabled = st.month <= FIRST;
    for (var m = 0; m < 2; m++) {
      var first = addMonths(st.month, m), dt = new Date(parse(first));
      var box = document.createElement('div'); box.className = 'mon';
      box.appendChild(text('h3', MONTHS[dt.getUTCMonth()] + ' ' + dt.getUTCFullYear()));
      var g = document.createElement('div'); g.className = 'g'; g.setAttribute('role', 'group'); g.setAttribute('aria-label', MONTHS[dt.getUTCMonth()]);
      DOW.forEach(function (w) { g.appendChild(text('div', w, 'dow')); });
      for (var i = 0; i < dt.getUTCDay(); i++) g.appendChild(document.createElement('span'));
      for (var d = first; d < addMonths(first, 1); d = add(d, 1)) g.appendChild(dayButton(d, u));
      box.appendChild(g); cal.appendChild(box);
    }
  }
  function dayButton(d, u) {
    var b = text('button', String(+d.slice(8))); b.type = 'button';
    var picking = st.checkin && !st.checkout && d > st.checkin;
    var ok = d >= TODAY && (picking ? freeRange(st.checkin, d, u) : !u[d]);
    if (u[d]) b.className = 'x';
    if (d === st.checkin || d === st.checkout) b.className += ' se';
    else if (st.checkin && st.checkout && d > st.checkin && d < st.checkout) b.className += ' in';
    b.disabled = !ok;
    b.setAttribute('aria-label', longDate(d) + (u[d] ? ', booked' : ', open') + (d === st.checkin ? ', check-in' : d === st.checkout ? ', check-out' : ''));
    b.addEventListener('click', function () { pick(d, u); });
    return b;
  }
  function pick(d, u) {
    if (st.checkin && !st.checkout && d > st.checkin && freeRange(st.checkin, d, u)) st.checkout = d;
    else { st.checkin = d; st.checkout = ''; }
    changed();
  }
  function syncInputs() {
    $('checkin').value = st.checkin; $('checkout').value = st.checkout; $('guests').value = st.guests;
    $('checkin').min = TODAY; $('checkout').min = st.checkin ? add(st.checkin, 1) : add(TODAY, 1);
    houseSel.value = st.houses.join(',');
    var max = st.houses.length > 1 ? 16 : st.houses[0] === 'hancock' ? 10 : 8;
    $('guests').max = max;
    $('f-house').value = houseSel.options[houseSel.selectedIndex] ? houseSel.options[houseSel.selectedIndex].text : '';
    $('f-checkin').value = st.checkin; $('f-checkout').value = st.checkout; $('f-guests').value = st.guests;
    try { sessionStorage.setItem('hp_sel', JSON.stringify({ houses: st.houses, checkin: st.checkin, checkout: st.checkout, guests: st.guests })); } catch (e) {}
  }
  function changed() { syncInputs(); render(); quote(); }

  houseSel.addEventListener('change', function () { st.houses = houseSel.value.split(','); load().then(changed); changed(); });
  $('guests').addEventListener('change', function () { st.guests = Math.max(1, parseInt($('guests').value, 10) || 1); changed(); });
  $('checkin').addEventListener('change', function () {
    st.checkin = $('checkin').value; if (st.checkout && st.checkout <= st.checkin) st.checkout = '';
    if (st.checkin) { var m = st.checkin.slice(0, 8) + '01'; if (m !== st.month && m !== addMonths(st.month, 1)) { st.month = m; load().then(changed); } }
    changed();
  });
  $('checkout').addEventListener('change', function () { st.checkout = $('checkout').value; changed(); });
  $('prev').addEventListener('click', function () { st.month = addMonths(st.month, -1); render(); load().then(render); });
  $('next').addEventListener('click', function () { st.month = addMonths(st.month, 1); render(); load().then(render); });

  // ----- price -----
  function quote() {
    var box = $('quote'), seq = ++quoteSeq; lastQuote = null; setMode();
    if (!st.checkin || !st.checkout) { box.innerHTML = ''; box.appendChild(text('p', st.checkin ? 'Now choose your check-out date.' : 'Choose your dates to see the full price, including taxes.', 'hint')); return; }
    if (!apiUp) { box.innerHTML = ''; box.appendChild(text('p', 'Send us your dates below and we will reply with a price.', 'hint')); return; }
    box.innerHTML = ''; box.appendChild(text('p', 'Checking…', 'hint'));
    call('/api/quote', { houses: st.houses, checkin: st.checkin, checkout: st.checkout, guests: st.guests }).then(function (q) {
      if (seq !== quoteSeq) return;
      box.innerHTML = '';
      if (!q.ok) { (q.errors || ['Those dates cannot be booked online. Send us an enquiry.']).forEach(function (e) { box.appendChild(text('p', e, 'err')); }); setMode(); return; }
      lastQuote = q;
      var t = document.createElement('table');
      function row(a, b, cls) { var tr = document.createElement('tr'); if (cls) tr.className = cls; tr.appendChild(text('td', a)); tr.appendChild(text('td', b)); t.appendChild(tr); }
      q.items.forEach(function (i) {
        if (q.items.length > 1) row(i.name, '', 'h');
        row(i.nights.length + (i.nights.length === 1 ? ' night' : ' nights'), money(i.nights_cents));
        row('Cleaning', money(i.cleaning_cents));
        if (i.discount_cents > 0) row('Book-direct discount', '−' + money(i.discount_cents));
        i.taxes.forEach(function (x) { row(x.name + ' (' + x.pct + '%)', money(x.cents), 'sub'); });
        if (q.items.length > 1) row('Subtotal', money(i.total_cents), 'sub');
      });
      row('Total (USD)', money(q.total_cents), 'tot');
      box.appendChild(t);
      if (q.savings_cents > 0) box.appendChild(text('p', 'You save ' + money(q.savings_cents) + ' compared with the same stay on Airbnb, before taxes.', 'save'));
      box.appendChild(text('p', st.checkin && longDate(st.checkin) + ' to ' + longDate(st.checkout) + ' · ' + st.guests + (st.guests === 1 ? ' guest' : ' guests'), 'hint'));
      setMode();
    }).catch(function () { if (seq === quoteSeq) { box.innerHTML = ''; box.appendChild(text('p', 'We could not check the price just now. Send us an enquiry below.', 'hint')); } });
  }

  // ----- book or enquire -----
  function setMode() {
    mode = apiUp && cfg && cfg.booking_enabled && lastQuote ? 'book' : 'enquiry';
    $('termsbox').hidden = mode !== 'book';
    $('go').textContent = mode === 'book' ? 'Continue to secure payment' : 'Send enquiry';
    $('modenote').textContent = mode === 'book'
      ? 'You pay the full amount now through Stripe. Your dates are held for 30 minutes while you pay.'
      : apiUp && cfg && cfg.booking_enabled ? 'Choose open dates above to book now, or send us an enquiry.'
      : 'Online booking opens soon. Send us your dates and we will reply with a price for booking direct.';
  }
  form.addEventListener('submit', function (e) {
    if (form.dataset.fallback) return;
    e.preventDefault();
    var err = $('formerr'); err.textContent = '';
    if (el('_honey').value) return;
    syncInputs();
    var who = { name: el('name').value.trim(), email: el('email').value.trim(), phone: el('phone').value.trim() };
    if (mode === 'book') {
      if (!$('terms').checked) { err.textContent = 'Please accept the rental agreement to continue.'; return; }
      $('go').disabled = true; $('go').textContent = 'Holding your dates…';
      call('/api/hold', Object.assign({ houses: st.houses, checkin: st.checkin, checkout: st.checkout, guests: st.guests, accept_terms: true }, who), 25000).then(function (d) {
        if (d.ok && /^https:\/\/checkout\.stripe\.com\//.test(d.checkout_url)) { track('Checkout started'); location.href = d.checkout_url; return; }
        $('go').disabled = false; setMode();
        err.textContent = (d.errors || ['Something went wrong. Please send us an enquiry instead.']).join(' ');
        load().then(render); quote();
      }).catch(function () { $('go').disabled = false; setMode(); err.textContent = 'We could not reach the booking system. Please try again, or send us an enquiry.'; });
      return;
    }
    if (!apiUp) return fallback();
    $('go').disabled = true;
    call('/api/inquiry', Object.assign({ houses: st.houses, checkin: st.checkin || undefined, checkout: st.checkout || undefined, guests: st.guests, message: el('message').value, page: 'book.html', consent_marketing: $('offers').checked, _honey: el('_honey').value }, who)).then(function (d) {
      $('go').disabled = false;
      if (d.ok) { track('Enquiry'); location.href = 'book.html?status=sent'; return; }
      if (d.__status === 400 || d.__status === 429) err.textContent = (d.errors || []).join(' ');
      else fallback();
    }).catch(function () { $('go').disabled = false; fallback(); });
  });
  function fallback() { form.dataset.fallback = '1'; HTMLFormElement.prototype.submit.call(form); }

  // ----- start -----
  syncInputs(); render(); setMode(); quote();
  if (!API || !window.fetch || !window.AbortController) return;
  call('/api/config', null, 6000).then(function (c) {
    if (!c.ok) throw new Error('config');
    cfg = c; apiUp = true;
    $('rules').textContent = 'Minimum stay: ' + c.min_nights_weekend + ' nights when you arrive on a Friday or Saturday, ' + c.min_nights_weekday + ' nights otherwise. For stays of ' + (c.max_nights_online + 1) + ' nights or more, send us an enquiry.';
    $('policy').textContent = c.cancellation_policy || '';
    return load();
  }).then(changed).catch(function () {
    apiUp = false;
    changed();
  });
})();
