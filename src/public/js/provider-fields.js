// Integration form: shows only the sections for the selected Provider
// (<div data-provider-fields="discord">, or a space-separated list such as
// "smtp sms_http"). Fields in hidden sections are disabled so the browser
// neither validates nor submits them. Loaded as a static file because the
// Content-Security-Policy forbids inline scripts. Without JS every section
// stays visible and the server keeps only the selected Provider's fields.
(function () {
  var select = document.querySelector('select[data-provider-select]');
  if (!select) return;

  function sync() {
    var sections = document.querySelectorAll('[data-provider-fields]');
    for (var i = 0; i < sections.length; i++) {
      var providers = sections[i].getAttribute('data-provider-fields').split(/\s+/);
      var show = providers.indexOf(select.value) !== -1;
      sections[i].hidden = !show;
      var fields = sections[i].querySelectorAll('input, select, textarea');
      for (var j = 0; j < fields.length; j++) fields[j].disabled = !show;
    }
  }

  select.addEventListener('change', sync);
  sync();
})();
