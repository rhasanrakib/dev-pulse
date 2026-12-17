// Integration form: shows only the bot identity section of the selected
// Provider (<div data-provider-fields="discord|slack">). Loaded as a static
// file because the Content-Security-Policy forbids inline scripts. Without
// JS every section stays visible; each Provider's fields have distinct names
// and the server keeps only the selected Provider's.
(function () {
  var select = document.querySelector('select[data-provider-select]');
  if (!select) return;

  function sync() {
    var sections = document.querySelectorAll('[data-provider-fields]');
    for (var i = 0; i < sections.length; i++) {
      sections[i].hidden =
        sections[i].getAttribute('data-provider-fields') !== select.value;
    }
  }

  select.addEventListener('change', sync);
  sync();
})();
