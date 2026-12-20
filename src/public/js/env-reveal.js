// Env files: "Show values" asks for the password every time, fetches the
// values with the page's CSRF token, and forgets them when the dialog closes.
// The values show as Plain text or as an Attributes table (parsed by
// env-editor.js, loaded first); the choice is shared with the editor.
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
    var views = dialog.querySelector('[data-env-reveal-views]');
    var attrs = dialog.querySelector('[data-env-reveal-attrs]');
    var rows = dialog.querySelector('[data-env-reveal-rows]');

    function showView(view) {
      views.querySelectorAll('[data-env-reveal-view]').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-env-reveal-view') === view));
      });
      values.hidden = view !== 'plain';
      attrs.hidden = view !== 'attrs';
    }

    function fillRows(content) {
      rows.textContent = '';
      var env = window.DevPulseEnv;
      var vars = env ? env.parse(content).filter(env.isVar) : [];
      vars.forEach(function (it) {
        var tr = document.createElement('tr');
        var key = document.createElement('td');
        key.className = 'mono name';
        key.textContent = it.key;
        var value = document.createElement('td');
        value.className = 'mono env-value-cell';
        value.textContent = it.value;
        tr.appendChild(key);
        tr.appendChild(value);
        rows.appendChild(tr);
      });
      if (!vars.length) {
        var empty = document.createElement('tr');
        var cell = document.createElement('td');
        cell.colSpan = 2;
        cell.className = 'muted';
        cell.textContent = 'No KEY=value lines in this file. See Plain.';
        empty.appendChild(cell);
        rows.appendChild(empty);
      }
    }

    views.addEventListener('click', function (event) {
      var button = event.target.closest('[data-env-reveal-view]');
      if (!button) return;
      var view = button.getAttribute('data-env-reveal-view');
      try { localStorage.setItem('devpulse.envView', view); } catch (e) { /* private mode */ }
      showView(view);
    });

    function reset() {
      values.textContent = '';
      rows.textContent = '';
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
        error.textContent = 'Type your password to show the values.';
        error.hidden = false;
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
          fillRows(data.content);
          var stored = 'attrs';
          try { stored = localStorage.getItem('devpulse.envView') === 'plain' ? 'plain' : 'attrs'; } catch (e) { /* private mode */ }
          showView(stored);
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
