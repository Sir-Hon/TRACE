(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var tabIn = $('tab-in'), tabUp = $('tab-up'), formIn = $('form-in'), formUp = $('form-up');

  function show(which) {
    var signIn = which !== 'up';
    formIn.hidden = !signIn; formUp.hidden = signIn;
    tabIn.classList.toggle('on', signIn); tabUp.classList.toggle('on', !signIn);
    tabIn.setAttribute('aria-selected', signIn); tabUp.setAttribute('aria-selected', !signIn);
    $('err-in').textContent = ''; $('err-up').textContent = '';
    try { history.replaceState(null, '', signIn ? location.pathname : '#signup'); } catch (e) { /* ignore */ }
  }
  tabIn.addEventListener('click', function () { show('in'); });
  tabUp.addEventListener('click', function () { show('up'); });
  if (location.hash === '#signup') show('up');

  document.querySelectorAll('[data-toggle]').forEach(function (b) {
    b.addEventListener('click', function () {
      var input = $(b.getAttribute('data-toggle'));
      var hidden = input.type === 'password';
      input.type = hidden ? 'text' : 'password';
      b.textContent = hidden ? 'Hide' : 'Show';
    });
  });

  function enter() { location.href = 'app.html'; }

  /** Run an async action behind a button; show any message the server sends. */
  function run(btn, errEl, fn) {
    errEl.textContent = '';
    btn.classList.add('loading'); btn.disabled = true;
    Promise.resolve().then(fn).then(null, function (e) {
      errEl.textContent = e && e.userFacing ? e.message : 'Something went wrong. Please try again.';
      if (!(e && e.userFacing)) console.error(e);
    }).then(function () { btn.classList.remove('loading'); btn.disabled = false; });
  }

  function userError(msg) { return Object.assign(new Error(msg), { userFacing: true }); }

  formIn.addEventListener('submit', function (e) {
    e.preventDefault();
    run(formIn.querySelector('.submit'), $('err-in'), function () {
      if (!$('in-id').value.trim() || !$('in-pw').value) throw userError('Enter your ID number or email and your password.');
      return TRACE.login($('in-id').value.trim(), $('in-pw').value, $('in-remember').checked).then(enter);
    });
  });

  formUp.addEventListener('submit', function (e) {
    e.preventDefault();
    run(formUp.querySelector('.submit'), $('err-up'), function () {
      if ($('up-pw').value !== $('up-pw2').value) throw userError('Passwords do not match.');
      return TRACE.register({ name: $('up-name').value, idNumber: $('up-id').value, email: $('up-email').value, password: $('up-pw').value }).then(enter);
    });
  });

  document.querySelectorAll('[data-demo]').forEach(function (b) {
    b.addEventListener('click', function () {
      show('in');
      $('in-id').value = b.getAttribute('data-demo');
      $('in-pw').value = 'trace123';
      formIn.requestSubmit ? formIn.requestSubmit() : formIn.dispatchEvent(new Event('submit', { cancelable: true }));
    });
  });

  // Already signed in? Skip the form. In demo mode, reveal the demo shortcuts.
  TRACE.me().then(function (d) {
    if (d.user) { location.replace('app.html'); return; }
    if (/[?&]expired=1/.test(location.search)) $('err-in').textContent = 'Your session ended. Please sign in again.';
    if (d.demo) {
      var box = document.querySelector('.demo');
      if (box) box.hidden = false;
      var m = /[?&]demo=(student|instructor)/.exec(location.search);
      if (m) {
        var btn = document.querySelector('[data-demo="' + (m[1] === 'student' ? 'ashton.notarte' : 'maria.santos') + '@ctu.edu.ph"]');
        if (btn) { $('in-id').value = btn.getAttribute('data-demo'); $('in-pw').value = 'trace123'; }
      }
    }
  }, function (e) {
    if (e && e.userFacing) $('err-in').textContent = e.message;
  });
})();
