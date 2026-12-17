// Browser terminal to a Server (static file: the CSP forbids inline scripts).
//   <div data-terminal data-ticket-url data-ws-path data-csrf>
// Gets a one-time ticket with the page's CSRF token, opens the WebSocket,
// sends keystrokes and resizes as JSON text frames, and writes the binary
// frames it receives (terminal output) into xterm.js.
(function () {
  var el = document.querySelector('[data-terminal]');
  if (!el || !window.Terminal) return;

  var statusEl = document.getElementById('terminal-status');
  var reconnectBtn = document.getElementById('terminal-reconnect');
  var TONES = { connecting: ['', 'Connecting'], live: ['is-live', 'Connected'], closed: ['is-off', 'Disconnected'], error: ['is-error', 'Failed'] };

  function setStatus(state) {
    var s = TONES[state];
    statusEl.classList.remove('is-live', 'is-warn', 'is-error', 'is-off');
    if (s[0]) statusEl.classList.add(s[0]);
    statusEl.textContent = s[1];
    reconnectBtn.hidden = state === 'live' || state === 'connecting';
  }

  var term = new window.Terminal({
    cursorBlink: true,
    fontFamily: '"Geist Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontSize: 13,
    lineHeight: 1.2,
    scrollback: 5000,
    theme: {
      background: '#0b0f17', foreground: '#e5e7eb', cursor: '#e5e7eb', selectionBackground: '#334155',
      black: '#1f2937', red: '#f87171', green: '#4ade80', yellow: '#fbbf24', blue: '#60a5fa', magenta: '#c084fc', cyan: '#22d3ee', white: '#e5e7eb',
      brightBlack: '#6b7280', brightRed: '#fca5a5', brightGreen: '#86efac', brightYellow: '#fde68a', brightBlue: '#93c5fd',
      brightMagenta: '#d8b4fe', brightCyan: '#67e8f9', brightWhite: '#ffffff'
    }
  });
  var fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(el);
  fit.fit();

  var ws = null;

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  term.onData(function (data) { send({ type: 'input', data: data }); });
  term.onResize(function (size) { send({ type: 'resize', cols: size.cols, rows: size.rows }); });

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { fit.fit(); }, 80);
  });

  function line(text) {
    term.write('\r\n\x1b[90m[dev pulse] ' + text + '\x1b[0m\r\n');
  }

  function connect() {
    setStatus('connecting');
    var body = new URLSearchParams();
    body.set('_csrf', el.getAttribute('data-csrf'));
    fetch(el.getAttribute('data-ticket-url'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString()
    })
      .then(function (res) {
        if (!res.ok) throw new Error(res.status === 403 ? 'Your session expired. Reload the page.' : 'Could not start the terminal (' + res.status + ')');
        return res.json();
      })
      .then(function (data) {
        var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
        var url = proto + location.host + el.getAttribute('data-ws-path') +
          '?ticket=' + encodeURIComponent(data.ticket) + '&cols=' + term.cols + '&rows=' + term.rows;
        ws = new WebSocket(url);
        ws.binaryType = 'arraybuffer';
        var ready = false;
        ws.addEventListener('message', function (e) {
          if (typeof e.data !== 'string') { term.write(new Uint8Array(e.data)); return; }
          var msg;
          try { msg = JSON.parse(e.data); } catch (err) { return; }
          if (msg.type === 'ready') { ready = true; setStatus('live'); term.focus(); }
          else if (msg.type === 'exit') line(msg.reason);
          else if (msg.type === 'error') { line(msg.message); setStatus('error'); }
        });
        var failed = false;
        ws.addEventListener('error', function () { failed = true; });
        ws.addEventListener('close', function () {
          if (ready) { setStatus('closed'); return; }
          // Refused before the shell started (no 'error' message came): say so
          if (statusEl.textContent !== 'Failed') line(failed ? 'Could not connect.' : 'The connection closed.');
          setStatus('error');
        });
      })
      .catch(function (err) {
        line(err.message);
        setStatus('error');
      });
  }

  reconnectBtn.addEventListener('click', function () {
    term.reset();
    connect();
  });

  connect();
})();
