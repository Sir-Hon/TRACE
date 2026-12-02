(function () {
  'use strict';
  TRACE.load();
  if (TRACE.currentUser()) { location.replace('app.html'); return; }

  var $ = function (id) { return document.getElementById(id); };
  var tabIn = $('tab-in'), tabUp = $('tab-up'), formIn = $('form-in'), formUp = $('form-up');

  function show(which) {
    var signIn = which !== 'up';
    formIn.hidden = !signIn; formUp.hidden = signIn;
    tabIn.classList.toggle('on', signIn); tabUp.classList.toggle('on', !signIn);
    tabIn.setAttribute('aria-selected', signIn); tabUp.setAttribute('aria-selected', !signIn);
    $('err-in').textContent = ''; $('err-up').textContent = '';
    try { history.replaceState(null, '', signIn ? location.pathname : '#signup'); } catch (e) { /* file:// */ }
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

  function enter(user, remember) {
    TRACE.setSession(user.id, remember);
    location.href = 'app.html';
  }

  function run(btn, errEl, fn) {
    errEl.textContent = '';
    btn.classList.add('loading');
    setTimeout(function () {
      try { fn(); }
      catch (e) { errEl.textContent = e.userFacing ? e.message : 'Something went wrong. Please try again.'; if (!e.userFacing) console.error(e); }
      btn.classList.remove('loading');
    }, 120);
  }

  formIn.addEventListener('submit', function (e) {
    e.preventDefault();
    run(formIn.querySelector('.submit'), $('err-in'), function () {
      if (!$('in-id').value.trim() || !$('in-pw').value) throw Object.assign(new Error('Enter your ID number or email and your password.'), { userFacing: true });
      enter(TRACE.login($('in-id').value, $('in-pw').value), $('in-remember').checked);
    });
  });

  formUp.addEventListener('submit', function (e) {
    e.preventDefault();
    run(formUp.querySelector('.submit'), $('err-up'), function () {
      if ($('up-pw').value !== $('up-pw2').value) throw Object.assign(new Error('Passwords do not match.'), { userFacing: true });
      var u = TRACE.register({ name: $('up-name').value, idNumber: $('up-id').value, email: $('up-email').value, password: $('up-pw').value });
      enter(u, true);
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

  if (/[?&]demo=(student|instructor)/.test(location.search)) {
    var which = RegExp.$1;
    var btn = document.querySelector('[data-demo="' + (which === 'student' ? 'ashton.notarte' : 'maria.santos') + '@ctu.edu.ph"]');
    if (btn) { $('in-id').value = btn.getAttribute('data-demo'); $('in-pw').value = 'trace123'; }
  }
})();
