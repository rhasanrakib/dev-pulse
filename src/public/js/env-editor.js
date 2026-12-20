// Env file editor: a Plain / Attributes switch over one env file. The textarea
// (name="content") is what the form submits; the Attributes table edits the
// same text, so both views always agree. Lines nobody changed are written back
// exactly as they were, comments and blank lines included.
//
// A saved file's values are not in the page: its editor starts locked, and the
// password loads them from the reveal endpoint (logged there). Hiding the form
// forgets them again. Without JS the textarea works alone: blank keeps the
// saved values, a pasted file replaces them.
//
// Also exposes window.DevPulseEnv = { parse, serialize } for env-reveal.js.
// Static file because the Content-Security-Policy forbids inline scripts.
(function () {
  'use strict';

  var KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
  var ASSIGN_RE = /^\s*(export\s+)?([^=#\s][^=]*?)\s*=\s*([\s\S]*)$/;
  var VIEW_STORE = 'devpulse.envView';

  // ---- Parsing and writing env text ----------------------------------------

  function closingQuote(s, q) {
    for (var i = 0; i < s.length; i++) {
      if (q === '"' && s.charAt(i) === '\\') { i++; continue; }
      if (s.charAt(i) === q) return i;
    }
    return -1;
  }

  function unescapeDouble(s) {
    return s.replace(/\\([\\"nrt$])/g, function (_, c) {
      return c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c;
    });
  }

  /**
   * Env text as items: { key, value, exp, raw } for an assignment, { raw } for
   * any other line. A quoted value may span lines; its item's raw holds them all.
   */
  function parse(text) {
    var lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    var items = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var m = /^\s*#/.test(line) ? null : ASSIGN_RE.exec(line);
      if (!m) { items.push({ raw: line }); continue; }
      var rest = m[3];
      var value;
      var raw = line;
      var q = rest.charAt(0);
      if (q === '"' || q === "'") {
        var body = rest.slice(1);
        var end = closingQuote(body, q);
        var j = i;
        while (end === -1 && j + 1 < lines.length) {
          j++;
          body += '\n' + lines[j];
          end = closingQuote(body, q);
        }
        if (end === -1) {
          value = rest.trim(); // no closing quote: keep what was typed
        } else {
          value = body.slice(0, end);
          if (q === '"') value = unescapeDouble(value);
          raw = lines.slice(i, j + 1).join('\n');
          i = j;
        }
      } else {
        value = rest.replace(/\s+#.*$/, '').trim();
      }
      items.push({ key: m[2].trim(), value: value, exp: !!m[1], raw: raw });
    }
    return items;
  }

  function quote(value) {
    if (/^[^\s#"'\\$`]*$/.test(value)) return value;
    if (value.indexOf("'") === -1 && value.indexOf('\n') === -1) return "'" + value + "'";
    return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
  }

  function isVar(item) {
    return item.key !== undefined;
  }

  /** Items back to text; an empty new row is left out. */
  function serialize(items) {
    return items
      .filter(function (it) { return !(isVar(it) && it.dirty && !it.key && !it.value); })
      .map(function (it) {
        if (!isVar(it) || !it.dirty) return it.raw;
        return (it.exp ? 'export ' : '') + it.key.trim() + '=' + quote(it.value);
      })
      .join('\n');
  }

  window.DevPulseEnv = { parse: parse, serialize: serialize, isVar: isVar };

  // ---- The editor ----------------------------------------------------------

  function storedView() {
    try { return localStorage.getItem(VIEW_STORE) === 'plain' ? 'plain' : 'attrs'; } catch (e) { return 'attrs'; }
  }

  function storeView(view) {
    try { localStorage.setItem(VIEW_STORE, view); } catch (e) { /* private mode */ }
  }

  function fitRows(textarea) {
    textarea.rows = Math.min(8, Math.max(1, textarea.value.split('\n').length));
  }

  function setUp(root) {
    var form = root.closest('form');
    var textarea = root.querySelector('textarea[name="content"]');
    var label = root.querySelector('[data-env-label]');
    var views = root.querySelector('[data-env-views]');
    var plain = root.querySelector('[data-env-plain]');
    var attrs = root.querySelector('[data-env-attrs]');
    var rows = root.querySelector('[data-env-rows]');
    var template = root.querySelector('template[data-env-row]');
    var count = root.querySelector('[data-env-count]');
    var error = root.querySelector('[data-env-error]');
    var unlock = root.querySelector('[data-env-unlock]');
    var unlockUrl = root.getAttribute('data-env-unlock-url');
    var isNew = !unlockUrl;
    var unlocked = isNew;
    var view = storedView();
    var items = [];

    // The form checks content itself: a required textarea inside a hidden view
    // would block submitting with no visible message
    textarea.required = false;
    label.textContent = 'Variables';
    if (isNew) {
      var req = document.createElement('span');
      req.className = 'req';
      req.setAttribute('aria-hidden', 'true');
      req.textContent = '*';
      label.appendChild(req);
    }

    // Writes into the error's text span, keeping its icon
    function say(box, message) {
      box.querySelector('[data-field-error-text]').textContent = message || '';
      box.hidden = !message;
    }

    function showError(message) {
      say(error, message);
    }

    function sync() {
      textarea.value = serialize(items);
      showError('');
      describe();
    }

    function describe() {
      var vars = items.filter(isVar).filter(function (it) { return it.key || it.value; });
      var seen = {};
      var twice = [];
      vars.forEach(function (it) {
        var k = (it.key || '').trim();
        if (!k) return;
        if (seen[k] && twice.indexOf(k) === -1) twice.push(k);
        seen[k] = true;
      });
      var text = vars.length + (vars.length === 1 ? ' variable' : ' variables');
      if (twice.length) text += ' · set twice, the last one wins: ' + twice.join(', ');
      count.textContent = text;
      rows.querySelectorAll('[data-env-key]').forEach(function (input) {
        var k = input.value.trim();
        input.classList.toggle('is-invalid', !!k && !KEY_RE.test(k));
      });
    }

    function addRow(item, focus) {
      var row = template.content.firstElementChild.cloneNode(true);
      var key = row.querySelector('[data-env-key]');
      var value = row.querySelector('[data-env-value]');
      key.value = item.key || '';
      value.value = item.value || '';
      fitRows(value);
      key.addEventListener('input', function () {
        item.key = key.value;
        item.dirty = true;
        sync();
      });
      value.addEventListener('input', function () {
        item.value = value.value;
        item.dirty = true;
        fitRows(value);
        sync();
      });
      // Pasting KEY=value lines (a whole file, even) into a key makes rows of them
      key.addEventListener('paste', function (event) {
        var text = (event.clipboardData || window.clipboardData).getData('text');
        if (!text || text.indexOf('=') === -1) return;
        var pasted = parse(text).filter(isVar);
        if (!pasted.length) return;
        event.preventDefault();
        pasted.forEach(function (it) { it.dirty = true; });
        var at = items.indexOf(item);
        var replace = !item.key && !item.value;
        items.splice.apply(items, [replace ? at : at + 1, replace ? 1 : 0].concat(pasted));
        sync();
        render(pasted[pasted.length - 1]);
      });
      row.querySelector('[data-env-remove]').addEventListener('click', function () {
        var next = row.nextElementSibling || row.previousElementSibling;
        items.splice(items.indexOf(item), 1);
        row.remove();
        sync();
        var target = next && next.querySelector('[data-env-key]');
        (target || root.querySelector('[data-env-add]')).focus();
      });
      row.envItem = item;
      rows.appendChild(row);
      if (focus) (item.key ? value : key).focus();
    }

    function render(focusItem) {
      rows.textContent = '';
      items.filter(isVar).forEach(function (it) { addRow(it, it === focusItem); });
      describe();
    }

    function newItem() {
      var item = { key: '', value: '', exp: false, dirty: true };
      // Before the file's trailing newline, so the file keeps ending with one
      var last = items[items.length - 1];
      if (last && !isVar(last) && last.raw === '') items.splice(items.length - 1, 0, item);
      else items.push(item);
      return item;
    }

    function show(next) {
      view = next;
      views.querySelectorAll('[data-env-view]').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-env-view') === view));
      });
      if (!unlocked) return;
      plain.hidden = view !== 'plain';
      attrs.hidden = view !== 'attrs';
      if (view === 'attrs') {
        items = parse(textarea.value);
        if (!items.some(isVar)) newItem();
        render();
      }
      showError('');
    }

    function lock() {
      unlocked = false;
      textarea.value = '';
      items = [];
      rows.textContent = '';
      plain.hidden = true;
      attrs.hidden = true;
      views.hidden = true;
      unlock.hidden = false;
      showError('');
      var pw = unlock.querySelector('[data-env-unlock-password]');
      pw.value = '';
      pw.removeAttribute('aria-invalid');
      say(unlock.querySelector('[data-env-unlock-error]'), '');
    }

    function open(content) {
      unlocked = true;
      textarea.value = content;
      textarea.placeholder = '';
      textarea.rows = Math.max(6, Math.min(20, content.split('\n').length + 1));
      if (unlock) unlock.hidden = true;
      views.hidden = false;
      show(view);
      var first = view === 'attrs' ? rows.querySelector('[data-env-value], [data-env-key]') : textarea;
      if (first && !isNew) first.focus();
    }

    views.addEventListener('click', function (event) {
      var button = event.target.closest('[data-env-view]');
      if (!button) return;
      storeView(button.getAttribute('data-env-view'));
      show(button.getAttribute('data-env-view'));
    });

    root.querySelector('[data-env-add]').addEventListener('click', function () {
      var item = newItem();
      sync();
      addRow(item, true);
      // addRow appends at the end, which is where newItem put it among the variables
    });

    form.addEventListener('submit', function (event) {
      if (!unlocked) return; // name or targets only: blank content keeps the values
      if (view === 'attrs') {
        var bad = Array.prototype.find.call(rows.querySelectorAll('tr'), function (row) {
          var it = row.envItem;
          return it && (it.key || it.value) && !KEY_RE.test((it.key || '').trim());
        });
        if (bad) {
          event.preventDefault();
          var k = bad.envItem.key.trim();
          showError(k ? '"' + k + '" is not a valid key: letters, digits and _ . -, not starting with a digit.' : 'A value needs a key.');
          bad.querySelector('[data-env-key]').focus();
          return;
        }
      }
      if (!textarea.value.trim()) {
        event.preventDefault();
        showError(isNew ? 'Add at least one variable.' : 'An env file needs at least one variable. To remove the file, delete it instead.');
      }
    });

    if (isNew) {
      views.hidden = false;
      show(view);
      return;
    }

    // A saved file: locked until the password loads its values
    var password = unlock.querySelector('[data-env-unlock-password]');
    var submit = unlock.querySelector('[data-env-unlock-submit]');
    var unlockError = unlock.querySelector('[data-env-unlock-error]');
    var csrf = form.querySelector('input[name="_csrf"]');

    function load() {
      if (!password.value) {
        say(unlockError, 'Type your password to load the values.');
        password.setAttribute('aria-invalid', 'true');
        password.focus();
        return;
      }
      submit.disabled = true;
      say(unlockError, '');
      password.removeAttribute('aria-invalid');
      var body = new URLSearchParams();
      body.set('_csrf', csrf ? csrf.value : '');
      body.set('password', password.value);
      body.set('purpose', 'edit');
      fetch(unlockUrl, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString()
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok || typeof data.content !== 'string') {
            throw new Error(data.message || (res.status === 403 ? 'Your session expired or you lack access. Reload the page.' : 'Could not load the values.'));
          }
          password.value = '';
          open(data.content);
        });
      }).catch(function (e) {
        say(unlockError, e.message);
        password.setAttribute('aria-invalid', 'true');
        password.select();
      }).then(function () {
        submit.disabled = false;
      });
    }

    submit.addEventListener('click', load);
    password.addEventListener('input', function () {
      if (password.getAttribute('aria-invalid') !== 'true') return;
      password.removeAttribute('aria-invalid');
      say(unlockError, '');
    });
    password.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault(); // not the Save button
        load();
      }
    });

    // Closing the edit row forgets the values, like closing "Show values"
    new MutationObserver(function () {
      if (form.hidden && unlocked) lock();
    }).observe(form, { attributes: true, attributeFilter: ['hidden'] });

    lock();
  }

  document.querySelectorAll('[data-env-editor]').forEach(setUp);
})();
