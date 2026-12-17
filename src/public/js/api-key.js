// Project API key: Show and Copy (static file: the CSP forbids inline scripts).
// The key is not in the page; it is fetched with the page's CSRF token
// when Show or Copy is pressed, and never cached.
(function () {
  var code = document.querySelector('[data-api-key]');
  if (!code) return;
  var toggle = document.querySelector('[data-api-key-toggle]');
  var copy = document.querySelector('[data-api-key-copy]');
  var error = document.querySelector('[data-api-key-error]');
  var masked = code.getAttribute('data-masked');
  var key = null;

  function fail(message) {
    error.textContent = message;
    error.hidden = false;
  }

  function load() {
    if (key) return Promise.resolve(key);
    var body = new URLSearchParams();
    body.set('_csrf', code.getAttribute('data-csrf'));
    return fetch(code.getAttribute('data-api-key'), {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString()
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.apiKey) throw new Error(data.message || (res.status === 403 ? 'Your session expired. Reload the page.' : 'Could not load the key.'));
        error.hidden = true;
        key = data.apiKey;
        return key;
      });
    });
  }

  function label(button, text) {
    (button.querySelector('span') || button).textContent = text;
  }

  toggle.addEventListener('click', function () {
    if (toggle.getAttribute('aria-pressed') === 'true') {
      code.textContent = masked;
      toggle.setAttribute('aria-pressed', 'false');
      label(toggle, 'Show');
      return;
    }
    load().then(function (k) {
      code.textContent = k;
      toggle.setAttribute('aria-pressed', 'true');
      label(toggle, 'Hide');
    }).catch(function (e) { fail(e.message); });
  });

  copy.addEventListener('click', function () {
    load().then(function (k) {
      if (!navigator.clipboard) throw new Error('Copying needs a secure (https) page; press Show and copy it by hand.');
      return navigator.clipboard.writeText(k);
    }).then(function () {
      label(copy, 'Copied');
      setTimeout(function () { label(copy, 'Copy key'); }, 1500);
    }).catch(function (e) { fail(e.message); });
  });
})();
