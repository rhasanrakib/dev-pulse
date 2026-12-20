// Password fields (partials/password-input.ejs), on every page through footer.ejs:
// - a Show / Hide button, put back to hidden before the form is sent;
// - errors under the field instead of the browser's bubble: empty, too short,
//   and a confirmation that doesn't match, checked before the form is sent so
//   nothing is retyped after a round trip;
// - an error (from the server too) clears as soon as the field is changed;
// - a form is sent once: its buttons are disabled until the next page.
// Without JS the browser's own checks and the server's messages still apply.
// Static file because the Content-Security-Policy forbids inline scripts.
(function () {
  'use strict';

  var fields = document.querySelectorAll('[data-password] input');
  if (!fields.length) return;

  function errorBox(input) {
    return document.getElementById(input.id + '-error');
  }

  function describedBy(input, add) {
    var ids = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    var errId = input.id + '-error';
    ids = ids.filter(function (id) { return id !== errId; });
    if (add) ids.push(errId);
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' '));
    else input.removeAttribute('aria-describedby');
  }

  function showError(input, message) {
    var box = errorBox(input);
    if (!box) return;
    box.querySelector('[data-field-error-text]').textContent = message;
    box.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    describedBy(input, true);
  }

  function clearError(input) {
    var box = errorBox(input);
    if (box) box.hidden = true;
    input.removeAttribute('aria-invalid');
    describedBy(input, false);
  }

  function label(input) {
    var l = input.labels && input.labels[0];
    return l ? l.childNodes[0].textContent.trim() : 'password';
  }

  function messageFor(input) {
    var v = input.validity;
    if (v.customError) return input.validationMessage;
    if (v.valueMissing) {
      if (input.hasAttribute('data-password-confirm')) return 'Type the new password again';
      var name = label(input);
      return input.hasAttribute('data-1p-ignore') ? 'Enter the ' + name : 'Enter your ' + name.toLowerCase();
    }
    if (v.tooShort) return 'Use at least ' + input.minLength + ' characters';
    if (v.tooLong) return 'Use at most ' + input.maxLength + ' characters';
    return input.validationMessage;
  }

  // The confirmation must match the new password in the same form
  function pairOf(input) {
    var form = input.form;
    if (!form) return null;
    var pw = form.querySelector('[data-password-new]');
    var confirm = form.querySelector('[data-password-confirm]');
    return pw && confirm ? { pw: pw, confirm: confirm } : null;
  }

  function checkMatch(pair) {
    var differs = pair.confirm.value && pair.confirm.value !== pair.pw.value;
    pair.confirm.setCustomValidity(differs ? "The passwords don't match" : '');
  }

  var focusedThisSubmit = false;

  fields.forEach(function (input) {
    var wrap = input.closest('[data-password]');
    var toggle = wrap.querySelector('[data-password-toggle]');
    var toggleText = toggle && toggle.querySelector('[data-password-toggle-text]');

    if (toggle) {
      toggle.hidden = false;
      wrap.classList.add('has-toggle');
      toggle.addEventListener('click', function () {
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggleText.textContent = show ? 'Hide' : 'Show';
        input.focus();
      });
    }

    // Our message under the field, not the browser's bubble
    input.addEventListener('invalid', function (event) {
      event.preventDefault();
      showError(input, messageFor(input));
      if (!focusedThisSubmit) {
        focusedThisSubmit = true;
        input.focus();
        setTimeout(function () { focusedThisSubmit = false; }, 0);
      }
    });

    input.addEventListener('input', function () {
      var pair = pairOf(input);
      if (pair && (input === pair.pw || input === pair.confirm)) checkMatch(pair);
      // Fixed (or being fixed): take the error away; a mismatch waits for blur
      // (validity, not checkValidity(): that fires `invalid` and would focus the field)
      if (input.getAttribute('aria-invalid') === 'true' && (input.validity.valid || !input.validity.customError)) {
        clearError(input);
      }
      if (pair && input === pair.pw && pair.confirm.getAttribute('aria-invalid') === 'true' && pair.confirm.validity.valid) {
        clearError(pair.confirm);
      }
    });

    // Say "don't match" when they leave the confirmation, not while they type it
    if (input.hasAttribute('data-password-confirm')) {
      input.addEventListener('blur', function () {
        var pair = pairOf(input);
        if (!pair) return;
        checkMatch(pair);
        if (input.value && input.validity.customError) showError(input, input.validationMessage);
      });
    }
  });

  // Forms with a password field: hide values again and send once
  var forms = [];
  fields.forEach(function (input) {
    if (input.form && forms.indexOf(input.form) === -1) forms.push(input.form);
  });
  forms.forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (event.defaultPrevented) return;
      form.querySelectorAll('[data-password] input').forEach(function (input) {
        if (input.type !== 'password') {
          input.type = 'password';
          var t = input.closest('[data-password]').querySelector('[data-password-toggle-text]');
          if (t) t.textContent = 'Show';
        }
      });
      setTimeout(function () {
        if (event.defaultPrevented) return; // another script stopped it
        form.querySelectorAll('button[type="submit"], button:not([type])').forEach(function (b) { b.disabled = true; });
      }, 0);
    });
  });
  // Back/forward cache: a page shown again gets working buttons
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    forms.forEach(function (form) {
      form.querySelectorAll('button[type="submit"], button:not([type])').forEach(function (b) { b.disabled = false; });
    });
  });
})();
