// Users form: picking a Role fills in the access grid; changing a cell makes
// the Role "Custom" (or the preset it now matches). Static file because the
// Content-Security-Policy forbids inline scripts.
(function () {
  var role = document.querySelector('[data-access-role]');
  var grid = document.getElementById('access-grid');
  if (!role || !grid) return;

  function presetOf(option) {
    try { return JSON.parse(option.getAttribute('data-preset') || 'null'); } catch (e) { return null; }
  }

  function current() {
    var access = {};
    grid.querySelectorAll('[data-access-cell]:checked').forEach(function (cell) {
      access[cell.name.slice(7, -1)] = cell.value;
    });
    return access;
  }

  function same(a, b) {
    return Object.keys(b).every(function (k) { return a[k] === b[k]; });
  }

  role.addEventListener('change', function () {
    var preset = presetOf(role.options[role.selectedIndex]);
    if (!preset) return;
    Object.keys(preset).forEach(function (area) {
      var cell = grid.querySelector('[name="access[' + area + ']"][value="' + preset[area] + '"]');
      if (cell && !cell.disabled) cell.checked = true;
    });
  });

  grid.addEventListener('change', function () {
    var access = current();
    var match = null;
    Array.prototype.forEach.call(role.options, function (option) {
      var preset = presetOf(option);
      if (!match && preset && option.value !== 'owner' && same(access, preset)) match = option.value;
    });
    var selected = role.value === 'owner' && same(access, presetOf(role.options[role.selectedIndex]) || {}) ? 'owner' : match || 'custom';
    role.value = selected;
  });
})();
