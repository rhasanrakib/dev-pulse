// Admin UI behaviour, loaded as a static file because the Content-Security-
// Policy forbids inline scripts.
//   <button data-dialog-open="#id">     opens a native <dialog>
//   <button data-dialog-close>          closes the enclosing dialog
//   <button data-toggle-row="#id">      shows/hides an inline edit row
//   <button data-dismiss>               removes the enclosing [data-dismissible]
//   <nav data-snippet-tabs>             marks the tab whose #hash is shown (CSS does the showing)
//   <select data-auto-submit>           submits its form when the choice changes
//   <textarea data-count="#id">         writes its length into #id
(function () {
  document.addEventListener('click', function (event) {
    var opener = event.target.closest('[data-dialog-open]');
    if (opener) {
      var dialog = document.querySelector(opener.getAttribute('data-dialog-open'));
      if (dialog && typeof dialog.showModal === 'function') {
        dialog.showModal();
        var focusTarget = dialog.querySelector('[autofocus], .dialog-foot .btn');
        if (focusTarget) focusTarget.focus();
      }
      return;
    }

    var closer = event.target.closest('[data-dialog-close]');
    if (closer) {
      var open = closer.closest('dialog');
      if (open) open.close();
      return;
    }

    // Click on the backdrop (the dialog element itself) closes it
    if (event.target.tagName === 'DIALOG' && event.target.open) {
      var rect = event.target.getBoundingClientRect();
      var inside =
        event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (!inside) event.target.close();
      return;
    }

    var toggler = event.target.closest('[data-toggle-row]');
    if (toggler) {
      var row = document.querySelector(toggler.getAttribute('data-toggle-row'));
      if (!row) return;
      var show = row.hidden;
      row.hidden = !show;
      toggler.setAttribute('aria-expanded', String(show));
      if (show) {
        var input = row.querySelector('input:not([type="hidden"])');
        if (input) input.focus();
      }
      return;
    }

    var dismiss = event.target.closest('[data-dismiss]');
    if (dismiss) {
      var box = dismiss.closest('[data-dismissible]');
      if (box) box.remove();
    }
  });

  function syncSnippetTabs() {
    document.querySelectorAll('[data-snippet-tabs]').forEach(function (nav) {
      var tabs = Array.prototype.slice.call(nav.querySelectorAll('a[href^="#"]'));
      var current = tabs.filter(function (a) { return a.getAttribute('href') === location.hash; })[0] || tabs[0];
      tabs.forEach(function (a) {
        if (a === current) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      });
    });
  }
  window.addEventListener('hashchange', syncSnippetTabs);
  syncSnippetTabs();

  document.addEventListener('change', function (event) {
    var select = event.target.closest('[data-auto-submit]');
    if (select && select.form) select.form.requestSubmit ? select.form.requestSubmit() : select.form.submit();
  });

  function syncCount(field) {
    var out = document.querySelector(field.getAttribute('data-count'));
    if (out) out.textContent = String(field.value.length);
  }
  document.addEventListener('input', function (event) {
    var field = event.target.closest('[data-count]');
    if (field) syncCount(field);
  });
  document.querySelectorAll('[data-count]').forEach(syncCount);
})();
