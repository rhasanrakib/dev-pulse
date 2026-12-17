// Copy buttons: <button data-copy-target="#element-id">. Loaded as a static
// file because the Content-Security-Policy forbids inline scripts. When the
// button has a <span> label (next to an icon), only that label changes.
document.addEventListener('click', function (event) {
  var button = event.target.closest('[data-copy-target]');
  if (!button) return;
  var source = document.querySelector(button.getAttribute('data-copy-target'));
  if (!source || !navigator.clipboard) return;

  navigator.clipboard.writeText(source.textContent.trim()).then(function () {
    var label = button.querySelector('span') || button;
    var original = label.textContent;
    label.textContent = 'Copied';
    button.setAttribute('data-copied', 'true');
    setTimeout(function () {
      label.textContent = original;
      button.removeAttribute('data-copied');
    }, 1500);
  });
});
