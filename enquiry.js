// Website enquiry forms: send to the Historical Philly booking service so each enquiry becomes a lead.
// If the service is not reachable (not deployed yet, or down), the form submits to FormSubmit as before,
// so no enquiry is ever lost. The service address comes from <meta name="hp-api">.
(function () {
  var meta = document.querySelector('meta[name="hp-api"]');
  if (!meta || !window.fetch || !window.AbortController) return;
  var API = meta.content.replace(/\/$/, '');
  var page = location.pathname.split('/').pop() || 'index.html';
  var house = (page.match(/^(rodman|hancock|catharine)-house\.html$/) || [])[1];
  if (house === 'catharine') house = 'catherine'; // the booking service's id for this house

  document.querySelectorAll('form.sign[action*="formsubmit.co"]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (form.dataset.fallback) return; // second pass: let the browser post to FormSubmit
      e.preventDefault();
      var el = function (n) { return form.elements.namedItem(n); }, btn = form.querySelector('button[type=submit]');
      var trip = el('trip') && el('trip').value ? 'Trip: ' + el('trip').value + '\n' : '';
      var body = {
        name: el('name').value, email: el('email').value, message: trip + (el('message') ? el('message').value : ''),
        page: page, house: house, _honey: el('_honey') ? el('_honey').value : '', consent_marketing: !!(el('consent_marketing') && el('consent_marketing').checked)
      };
      var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 8000);
      if (btn) btn.disabled = true;
      fetch(API + '/api/inquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal })
        .then(function (r) { return r.json().then(function (d) { return { status: r.status, d: d }; }); })
        .then(function (res) {
          clearTimeout(timer); if (btn) btn.disabled = false;
          if (res.d && res.d.ok) {
            form.reset();
            var sent = form.parentNode.querySelector('.sent');
            if (sent) { sent.style.display = 'block'; sent.scrollIntoView({ block: 'center' }); }
            if (window.plausible) window.plausible('Enquiry', { props: { page: page } });
          } else if (res.status === 400 || res.status === 429) {
            alert((res.d.errors || ['Please check the form and try again.']).join('\n'));
          } else { fallback(); }
        })
        .catch(function () { clearTimeout(timer); if (btn) btn.disabled = false; fallback(); });
      function fallback() { form.dataset.fallback = '1'; HTMLFormElement.prototype.submit.call(form); }
    });
  });
})();
