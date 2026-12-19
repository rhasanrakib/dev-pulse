/*
 * Add a device to the private network. The key pair is made here with
 * WebCrypto (X25519, the curve WireGuard uses); only the public key is
 * sent. The private key goes into the config shown on this page and is
 * never sent anywhere.
 */
(function () {
  'use strict';
  var form = document.getElementById('device-form');
  if (!form) return;
  var errorEl = document.getElementById('device-error');
  var submit = document.getElementById('device-submit');

  function fail(text) {
    errorEl.textContent = text;
    errorEl.hidden = false;
    submit.disabled = false;
  }

  function b64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  function makeKeys() {
    if (!window.crypto || !crypto.subtle) return Promise.reject(new Error('This page needs a secure (https) connection to make keys.'));
    return crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']).then(function (pair) {
      return Promise.all([crypto.subtle.exportKey('raw', pair.publicKey), crypto.subtle.exportKey('pkcs8', pair.privateKey)]);
    }).then(function (out) {
      var pub = new Uint8Array(out[0]);
      var pkcs8 = new Uint8Array(out[1]);
      // PKCS#8 for X25519 ends with the 32-byte private key
      return { publicKey: b64(pub), privateKey: b64(pkcs8.slice(pkcs8.length - 32)) };
    }, function () {
      throw new Error('This browser cannot make WireGuard keys. Use a current Chrome, Edge, Firefox or Safari.');
    });
  }

  function drawQr(el, text) {
    if (typeof window.qrcode !== 'function') return;
    var qr = window.qrcode(0, 'L');
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount();
    var margin = 2;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + (n + margin * 2) + ' ' + (n + margin * 2));
    svg.setAttribute('shape-rendering', 'crispEdges');
    var bg = document.createElementNS(ns, 'rect');
    bg.setAttribute('width', '100%');
    bg.setAttribute('height', '100%');
    bg.setAttribute('fill', '#fff');
    svg.appendChild(bg);
    var d = '';
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + (c + margin) + ' ' + (r + margin) + 'h1v1h-1z';
    }
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', '#000');
    svg.appendChild(path);
    el.textContent = '';
    el.appendChild(svg);
  }

  function fileName(name) {
    var base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 15);
    return (base || 'wireguard') + '.conf';
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    errorEl.hidden = true;
    var name = form.elements.name.value.trim();
    if (!name) return fail('Give the device a name.');
    var tunnel = (form.querySelector('input[name="tunnel"]:checked') || {}).value || 'split';
    submit.disabled = true;
    var privateKey = null;

    makeKeys().then(function (keys) {
      privateKey = keys.privateKey;
      var body = new URLSearchParams();
      body.set('_csrf', form.getAttribute('data-csrf'));
      body.set('name', name);
      body.set('tunnel', tunnel);
      body.set('publicKey', keys.publicKey);
      return fetch(form.getAttribute('action'), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString()
      });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.config) throw new Error(data.message || (res.status === 403 ? 'Your session expired. Reload the page.' : 'The device could not be added.'));
        return data;
      });
    }).then(function (data) {
      var config = data.config.replace('__PRIVATE_KEY__', privateKey);
      privateKey = null;
      document.getElementById('device-result-name').textContent = name;
      document.getElementById('device-result-ip').textContent = data.address;
      document.getElementById('device-config').textContent = config;
      var link = document.getElementById('device-download');
      link.href = URL.createObjectURL(new Blob([config], { type: 'text/plain' }));
      link.setAttribute('download', fileName(name));
      drawQr(document.getElementById('device-qr'), config);
      form.hidden = true;
      var result = document.getElementById('device-result');
      result.hidden = false;
      result.scrollIntoView({ block: 'start' });
    }).catch(function (err) {
      privateKey = null;
      fail(err.message);
    });
  });
})();
