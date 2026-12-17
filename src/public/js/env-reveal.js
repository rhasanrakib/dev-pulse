// Env files: "Show values" asks for the password every time, fetches the
// values with the page's CSRF token, and forgets them when the dialog closes.
// Static file because the Content-Security-Policy forbids inline scripts.
(function () {
  document.querySelectorAll('[data-env-reveal]').forEach(function (dialog) {
    var form = dialog.querySelector('[data-env-reveal-form]');
    var ask = dialog.querySelector('[data-env-reveal-ask]');
    var password = form.querySelector('input[name="password"]');
    var error = dialog.querySelector('[data-env-reveal-error]');
    var result = dialog.querySelector('[data-env-reveal-result]');
    var values = dialog.querySelector('[data-env-reveal-values]');
    var copy = dialog.querySelector('[data-env-reveal-copy]');
    var submit = dialog.querySelector('[data-env-reveal-submit]');

    function reset() {
      values.textContent = '';
      password.value = '';
      result.hidden = true;
      copy.hidden = true;
      error.hidden = true;
      ask.hidden = false;
      submit.hidden = false;
      submit.disabled = false;
    }

    function show() {
      if (!password.value) {
        password.focus();
        return;
      }
      submit.disabled = true;
      error.hidden = true;
      var body = new URLSearchParams(new FormData(form));
      fetch(form.getAttribute('action'), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString()
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok || typeof data.content !== 'string') {
            throw new Error(data.message || (res.status === 403 ? 'Your session expired or you lack access. Reload the page.' : 'Could not show the values.'));
          }
          password.value = '';
          values.textContent = data.content;
          ask.hidden = true;
          submit.hidden = true;
          result.hidden = false;
          copy.hidden = false;
        });
      }).catch(function (e) {
        error.textContent = e.message;
        error.hidden = false;
        password.select();
      }).then(function () {
        submit.disabled = false;
      });
    }

    submit.addEventListener('click', show);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      show();
    });
    dialog.addEventListener('close', reset);
  });
})();
