// Copy buttons: <button data-copy-target="#element-id">. Loaded as a static
// file because the Content-Security-Policy forbids inline scripts.
document.addEventListener('click', function (event) {
  var button = event.target.closest('[data-copy-target]');
  if (!button) return;
  var source = document.querySelector(button.getAttribute('data-copy-target'));
  if (!source || !navigator.clipboard) return;

  navigator.clipboard.writeText(source.textContent).then(function () {
    var label = button.textContent;
    button.textContent = 'Copied';
    setTimeout(function () {
      button.textContent = label;
    }, 1500);
  });
});
