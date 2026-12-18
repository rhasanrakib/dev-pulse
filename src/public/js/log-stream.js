// Live logs over Server-Sent Events, loaded as a static file because the
// Content-Security-Policy forbids inline scripts.
//   <div data-log-viewer data-src="/…/stream">  streams `log` events into [data-log-output]
//   [data-log-follow]                             keeps the view scrolled to the end
//   [data-log-source="/…/stream"] links           switch the viewer to another stream
//   [data-step-key] / [data-target-id] / [data-deploy-status] update from `state` events
(function () {
  var MAX_CHARS = 2000000;
  // Terminal colour/cursor codes left in logs saved before the server removed them
  var ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -\/]*[@-~]|\x1b[ -\/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
  var STEP = {
    pending: ['', 'Waiting'], running: ['is-warn', 'Running'], succeeded: ['is-live', 'Done'],
    failed: ['is-error', 'Failed'], skipped: ['is-off', 'Skipped'], cancelled: ['is-off', 'Cancelled']
  };
  var STATUS = {
    queued: ['', 'Queued'], building: ['is-warn', 'Building'], transferring: ['is-warn', 'Moving image'],
    deploying: ['is-warn', 'Deploying'], succeeded: ['is-live', 'Succeeded'], failed: ['is-error', 'Failed'],
    cancelled: ['is-off', 'Cancelled']
  };

  function setStatus(el, map, value) {
    var s = map[value] || ['', value];
    el.classList.remove('is-live', 'is-warn', 'is-error', 'is-off');
    if (s[0]) el.classList.add(s[0]);
    el.textContent = s[1];
  }

  function applyState(state) {
    document.querySelectorAll('[data-deploy-status]').forEach(function (el) { setStatus(el, STATUS, state.status); });
    (state.steps || []).forEach(function (step) {
      var el = document.querySelector('[data-step-key="' + step.key + '"] .status');
      if (el) setStatus(el, STEP, step.status);
    });
    (state.targets || []).forEach(function (t) {
      var el = document.querySelector('[data-target-id="' + t.serverId + '"] .status');
      if (el) setStatus(el, STEP, t.status);
    });
    var err = document.querySelector('[data-deploy-error]');
    if (err && state.error) { err.textContent = state.error; err.closest('[hidden]') && err.closest('[hidden]').removeAttribute('hidden'); }
  }

  function connect(viewer, src) {
    if (viewer._source) viewer._source.close();
    var out = viewer.querySelector('[data-log-output]');
    var pre = out.parentElement;
    var follow = viewer.querySelector('[data-log-follow]');
    var stateLabel = viewer.querySelector('[data-log-state]');
    var started = false;
    out.textContent = out.getAttribute('data-empty') || '';
    stateLabel.textContent = 'Connecting…';

    var source = new EventSource(src);
    viewer._source = source;

    function scroll() {
      if (follow && follow.checked) pre.scrollTop = pre.scrollHeight;
    }

    source.addEventListener('open', function () { stateLabel.textContent = 'Live'; });
    source.addEventListener('log', function (e) {
      var data = JSON.parse(e.data);
      if (!started || data.replace) { out.textContent = ''; started = true; }
      out.appendChild(document.createTextNode(String(data.text).replace(ANSI, '')));
      if (out.textContent.length > MAX_CHARS) out.textContent = out.textContent.slice(-MAX_CHARS * 0.8);
      scroll();
    });
    source.addEventListener('state', function (e) { applyState(JSON.parse(e.data)); });
    source.addEventListener('end', function () {
      source.close();
      stateLabel.textContent = 'Finished';
      if (!started) out.textContent = 'No output.';
      if (viewer.hasAttribute('data-reload-on-end')) setTimeout(function () { location.reload(); }, 800);
    });
    source.addEventListener('error', function () {
      if (source.readyState === EventSource.CLOSED) stateLabel.textContent = 'Disconnected';
      else stateLabel.textContent = 'Reconnecting…';
    });

    if (!viewer._bound) {
      viewer._bound = true;
      // Scrolling up to read stops following; ticking Follow jumps back to the end
      pre.addEventListener('scroll', function () {
        if (!follow) return;
        var atEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
        if (!atEnd && follow.checked) follow.checked = false;
      });
      if (follow) follow.addEventListener('change', function () { if (follow.checked) pre.scrollTop = pre.scrollHeight; });
    }
  }

  document.querySelectorAll('[data-log-viewer]').forEach(function (viewer) {
    if (typeof EventSource === 'undefined') {
      viewer.querySelector('[data-log-state]').textContent = 'Live logs need a newer browser';
      return;
    }
    connect(viewer, viewer.getAttribute('data-src'));
  });

  document.addEventListener('click', function (event) {
    var link = event.target.closest('[data-log-source]');
    if (!link) return;
    event.preventDefault();
    var group = link.parentElement;
    group.querySelectorAll('[data-log-source]').forEach(function (a) { a.removeAttribute('aria-current'); });
    link.setAttribute('aria-current', 'page');
    var viewer = link.closest('section').querySelector('[data-log-viewer]');
    if (viewer) connect(viewer, link.getAttribute('data-log-source'));
  });
})();
