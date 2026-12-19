/*
 * Refreshes each peer's status and traffic on the Private network page
 * every 30 seconds, from the hub's handshakes.
 */
(function () {
  'use strict';
  var panel = document.getElementById('devices');
  if (!panel) return;
  var url = panel.getAttribute('data-stats-url');
  var errorEl = document.getElementById('stats-error');

  function kb(n) { return Math.round(n / 1024).toLocaleString() + ' KB'; }

  function apply(data) {
    if (errorEl) {
      errorEl.hidden = !data.error;
      errorEl.textContent = data.error ? 'Could not read the hub: ' + data.error : '';
    }
    (data.peers || []).forEach(function (p) {
      var row = panel.querySelector('tr[data-peer-id="' + p.id + '"]');
      if (!row) return;
      var status = row.querySelector('[data-peer-status] .status');
      if (status) {
        status.classList.toggle('is-live', p.online);
        status.classList.toggle('is-off', !p.online);
        status.textContent = p.online ? 'Online' : 'Offline';
      }
      var seen = row.querySelector('[data-peer-seen]');
      if (seen) seen.textContent = p.lastHandshakeAt ? 'Last handshake ' + new Date(p.lastHandshakeAt).toLocaleString() : 'Never connected';
      var traffic = row.querySelector('[data-peer-traffic]');
      if (traffic) traffic.textContent = '↓ ' + kb(p.rxBytes) + ' · ↑ ' + kb(p.txBytes);
    });
  }

  function poll() {
    if (document.hidden) return;
    fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) { if (data) apply(data); })
      .catch(function () { /* try again next time */ });
  }

  poll();
  setInterval(poll, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
})();
