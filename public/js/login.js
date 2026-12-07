/* EcoWaste sign-in page behavior: theme toggle, 9-step circular recovery animation, validation, and login API. */
(function () {
  'use strict';

  var EW = window.EcoWaste;
  var form = document.getElementById('login-form');
  var alertBox = document.getElementById('alert');
  var loginInput = document.getElementById('login');
  var passwordInput = document.getElementById('password');
  var submitBtn = form.querySelector('button[type="submit"]');
  var submitLabel = submitBtn.querySelector('span');
  var next = new URLSearchParams(window.location.search).get('next');
  var announcer = document.getElementById('aria-announcer');

  function syncThemeUI() {
    var isDark = document.documentElement.classList.contains('dark');
    document.querySelectorAll('.js-icon-moon').forEach(function (el) {
      el.classList.toggle('is-hidden', isDark);
    });
    document.querySelectorAll('.js-icon-sun').forEach(function (el) {
      el.classList.toggle('is-hidden', !isDark);
    });
    document.querySelectorAll('.js-theme-label').forEach(function (el) {
      el.textContent = isDark ? 'Light' : 'Dark';
    });
  }

  document.querySelectorAll('.js-theme-toggle').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var nextDark = !document.documentElement.classList.contains('dark');
      document.documentElement.classList.toggle('dark', nextDark);
      try { localStorage.setItem('ew-theme', nextDark ? 'dark' : 'light'); } catch (e) {}
      syncThemeUI();
    });
  });
  syncThemeUI();

  var ROLE_DETAILS = {
    household: {
      title: 'Household workspace',
      route: 'Request & reuse',
      desc: 'Schedule waste pickups up to 30 days ahead and buy recycled goods.'
    },
    collector: {
      title: 'Collector workspace',
      route: 'Collect & weigh',
      desc: 'Claim open requests in your district, record weights, and receive payouts.'
    },
    municipal: {
      title: 'Municipal workspace',
      route: 'Verify & list',
      desc: 'Monitor district stock, pay verified collectors, and publish listings.'
    },
    recycler: {
      title: 'Recycler workspace',
      route: 'Recycle & sell',
      desc: 'Purchase verified stock, process materials, and sell goods for reuse.'
    }
  };

  var NODE_BOUNDS = {
    household: { x: 10, y: 14 },
    collector: { x: 224, y: 14 },
    municipal: { x: 224, y: 140 },
    recycler: { x: 10, y: 140 }
  };

  var FLOW_STEPS = [
    {
      from: 'household',
      to: 'collector',
      connId: 'conn-hc',
      arrowId: 'arrow-hc',
      icon: '<path d="M3 2h6l2 2v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 6h3M4.5 8.5h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
      title: '1/9 · Pickup requested',
      route: 'Household → Collector',
      desc: 'Household submits a waste pickup request to district collectors.'
    },
    {
      from: 'collector',
      to: 'household',
      connId: 'conn-ch',
      arrowId: 'arrow-ch',
      icon: '<rect x="1.5" y="2.5" width="9" height="8" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4 1.5v2M8 1.5v2M1.5 5h9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M4.5 7.5l1.2 1.2 2.2-2.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
      title: '2/9 · Pickup scheduled',
      route: 'Collector → Household',
      desc: 'Collector accepts the request and confirms the pickup window.'
    },
    {
      from: 'household',
      to: 'collector',
      connId: 'conn-hc',
      arrowId: 'arrow-hc',
      icon: '<rect x="1" y="3" width="6.5" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M7.5 5h2.3l1.2 1.8V9H7.5V5Z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="3.2" cy="10" r="1" fill="currentColor"/><circle cx="9.2" cy="10" r="1" fill="currentColor"/>',
      title: '3/9 · Waste collected',
      route: 'Household → Collector',
      desc: 'Collector picks up the waste and records the collected weight.'
    },
    {
      from: 'collector',
      to: 'municipal',
      connId: 'conn-cm',
      arrowId: 'arrow-cm',
      icon: '<path d="M6 1.5l4 1.8v3c0 2.4-1.7 4.1-4 4.7-2.3-.6-4-2.3-4-4.7v-3L6 1.5Z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.2 6.2l1.3 1.3 2.5-2.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
      title: '4/9 · Verified & listed',
      route: 'Collector → Municipal',
      desc: 'Collector delivers waste to the Municipal center; Officer verifies weight and lists stock.'
    },
    {
      from: 'municipal',
      to: 'collector',
      connId: 'conn-mc',
      arrowId: 'arrow-mc',
      icon: '<circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 3.5v5M4.7 4.8c0-.5.6-.8 1.3-.8s1.3.3 1.3.8-.6.8-1.3.8-1.3.3-1.3.9.6.8 1.3.8 1.3-.3 1.3-.8" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
      title: '5/9 · Paid to Collector',
      route: 'Municipal → Collector',
      desc: 'Municipal Officer pays the Collector for the verified waste delivery.'
    },
    {
      from: 'recycler',
      to: 'municipal',
      connId: 'conn-rm',
      arrowId: 'arrow-rm',
      icon: '<circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 3.5v5M4.7 4.8c0-.5.6-.8 1.3-.8s1.3.3 1.3.8-.6.8-1.3.8-1.3.3-1.3.9.6.8 1.3.8 1.3-.3 1.3-.8" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
      title: '6/9 · Paid to Municipal',
      route: 'Recycler → Municipal',
      desc: 'Recycler buys the listed waste and submits payment to the Municipal Officer.'
    },
    {
      from: 'municipal',
      to: 'recycler',
      connId: 'conn-mr',
      arrowId: 'arrow-mr',
      icon: '<path d="M2 4l4-2 4 2v4l-4 2-4-2V4Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M2 4l4 2 4-2M6 6v4" fill="none" stroke="currentColor" stroke-width="1.2"/>',
      title: '7/9 · Material recycled',
      route: 'Municipal → Recycler',
      desc: 'Municipal releases the verified stock; Recycler processes it into new material.'
    },
    {
      from: 'recycler',
      to: 'household',
      connId: 'conn-rh',
      arrowId: 'arrow-rh',
      icon: '<path d="M2.5 4h7l-.7 6.2a1 1 0 0 1-1 .8H4.2a1 1 0 0 1-1-.8L2.5 4Z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.3 4V3a1.7 1.7 0 0 1 3.4 0v1" fill="none" stroke="currentColor" stroke-width="1.3"/>',
      title: '8/9 · Sold for reuse',
      route: 'Recycler → Household',
      desc: 'Recycler sells the newly crafted reusable goods back to households.'
    },
    {
      from: 'household',
      to: 'recycler',
      connId: 'conn-hr',
      arrowId: 'arrow-hr',
      icon: '<circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 3.5v5M4.7 4.8c0-.5.6-.8 1.3-.8s1.3.3 1.3.8-.6.8-1.3.8-1.3.3-1.3.9.6.8 1.3.8 1.3-.3 1.3-.8" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
      title: '9/9 · Paid to Recycler',
      route: 'Household → Recycler',
      desc: 'Household pays Recycler for the recycled goods, closing the circular economy.'
    }
  ];

  var roleNodes = document.querySelectorAll('[data-role-node]');
  var stepPills = document.querySelectorAll('[data-step-btn]');
  var flowPacket = document.getElementById('ew-flow-packet');
  var packetIcon = document.getElementById('ew-packet-icon');
  var arriveRing = document.getElementById('ew-arrive-ring');
  var allConns = document.querySelectorAll('.ew-flow-line');
  var allArrows = document.querySelectorAll('.ew-flow-arrow');
  var captionTitle = document.getElementById('role-caption-title');
  var captionRoute = document.getElementById('role-caption-route');
  var captionDesc = document.getElementById('role-caption-desc');

  var pauseUntil = 0;
  var stepIndex = 0;
  var lastIconStep = -1;
  var stepStart = performance.now();
  var HOLD_MS = 550;
  var TRAVEL_MS = 1450;
  var ARRIVE_HOLD_MS = 650;
  var STEP_TOTAL_MS = HOLD_MS + TRAVEL_MS + ARRIVE_HOLD_MS;

  function highlightNode(roleKey) {
    roleNodes.forEach(function (node) {
      node.setAttribute('aria-pressed', node.getAttribute('data-role-node') === roleKey ? 'true' : 'false');
    });
  }

  function highlightStepPill(idx) {
    stepPills.forEach(function (pill) {
      pill.classList.toggle('is-active', Number(pill.getAttribute('data-step-btn')) === idx);
    });
  }

  function clearConnectors() {
    allConns.forEach(function (el) { el.classList.remove('is-active'); });
    allArrows.forEach(function (el) { el.classList.remove('is-active'); });
  }

  function selectRoleNode(roleKey, isManual) {
    var info = ROLE_DETAILS[roleKey];
    if (!info) return;
    if (isManual) {
      pauseUntil = Date.now() + 10000;
      clearConnectors();
      if (flowPacket) flowPacket.setAttribute('opacity', '0');
      if (arriveRing) arriveRing.setAttribute('opacity', '0');
    }
    highlightNode(roleKey);
    captionTitle.textContent = info.title;
    captionRoute.textContent = info.route;
    captionDesc.textContent = info.desc;
  }

  stepPills.forEach(function (pill) {
    pill.addEventListener('click', function () {
      stepIndex = Number(pill.getAttribute('data-step-btn')) || 0;
      stepStart = performance.now();
      pauseUntil = 0;
      lastIconStep = -1;
    });
  });

  roleNodes.forEach(function (node) {
    node.addEventListener('click', function () {
      selectRoleNode(node.getAttribute('data-role-node'), true);
    });
    node.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectRoleNode(node.getAttribute('data-role-node'), true);
      }
    });
  });

  function tickFlow(now) {
    if (Date.now() >= pauseUntil) {
      var elapsed = now - stepStart;
      if (elapsed >= STEP_TOTAL_MS) {
        stepIndex = (stepIndex + 1) % FLOW_STEPS.length;
        stepStart = now;
        elapsed = 0;
      }

      var step = FLOW_STEPS[stepIndex];
      if (lastIconStep !== stepIndex) {
        lastIconStep = stepIndex;
        packetIcon.innerHTML = step.icon;
        highlightStepPill(stepIndex);
        captionTitle.textContent = step.title;
        captionRoute.textContent = step.route;
        captionDesc.textContent = step.desc;
      }

      clearConnectors();
      var activeConn = document.getElementById(step.connId);
      var activeArrow = document.getElementById(step.arrowId);
      if (activeConn) activeConn.classList.add('is-active');
      if (activeArrow) activeArrow.classList.add('is-active');

      if (elapsed < HOLD_MS) {
        highlightNode(step.from);
        flowPacket.setAttribute('opacity', '0');
        arriveRing.setAttribute('opacity', '0');
      } else if (elapsed < HOLD_MS + TRAVEL_MS && activeConn && activeConn.getTotalLength) {
        highlightNode(step.from);
        arriveRing.setAttribute('opacity', '0');
        var t = (elapsed - HOLD_MS) / TRAVEL_MS;
        var eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        var len = activeConn.getTotalLength();
        var pt = activeConn.getPointAtLength(len * eased);
        var scale = 0.85 + Math.sin(t * Math.PI) * 0.25;
        flowPacket.setAttribute('transform', 'translate(' + pt.x.toFixed(1) + ',' + pt.y.toFixed(1) + ') scale(' + scale.toFixed(2) + ')');
        flowPacket.setAttribute('opacity', '1');
      } else {
        highlightNode(step.to);
        flowPacket.setAttribute('opacity', '0');
        var at = Math.min(1, (elapsed - HOLD_MS - TRAVEL_MS) / ARRIVE_HOLD_MS);
        var bounds = NODE_BOUNDS[step.to];
        if (bounds) {
          var pad = at * 5;
          arriveRing.setAttribute('x', (bounds.x - pad).toFixed(1));
          arriveRing.setAttribute('y', (bounds.y - pad).toFixed(1));
          arriveRing.setAttribute('width', (126 + pad * 2).toFixed(1));
          arriveRing.setAttribute('height', (66 + pad * 2).toFixed(1));
          arriveRing.setAttribute('opacity', (1 - at).toFixed(2));
        }
      }
    }
    requestAnimationFrame(tickFlow);
  }
  requestAnimationFrame(tickFlow);

  // Password reveal toggle
  var pwToggle = document.getElementById('pw-toggle');
  var pwIconShow = document.getElementById('pw-icon-show');
  var pwIconHide = document.getElementById('pw-icon-hide');

  pwToggle.addEventListener('click', function () {
    var showing = passwordInput.type === 'text';
    passwordInput.type = showing ? 'password' : 'text';
    pwToggle.setAttribute('aria-pressed', showing ? 'false' : 'true');
    pwToggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    pwIconShow.classList.toggle('is-hidden', !showing);
    pwIconHide.classList.toggle('is-hidden', showing);
  });

  // After-interaction validation & ARIA sync
  var dirty = new WeakMap();
  var announced = new WeakSet();
  var announceTimer;
  var announcedField;
  var supportsUserInvalid = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('selector(:user-invalid)');

  function linkError(el, shown) {
    var errorId = el.dataset.error;
    if (!errorId) return;
    var ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (id) {
      return id && id !== errorId;
    });
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  }

  function announceFieldError(el) {
    var errorEl = document.getElementById(el.dataset.error);
    if (!errorEl) return;
    var labelEl = el.labels && el.labels[0] ? el.labels[0].textContent.trim() + ': ' : '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(function () {
      announcer.textContent = labelEl + errorEl.textContent.replace(/\s+/g, ' ').trim();
    }, 400);
  }

  function syncFieldAria(el, shouldAnnounce, forceCheck) {
    if (!el || !el.matches('input')) return;
    if (el === loginInput) {
      el.setCustomValidity(el.value.length > 0 && el.value.trim().length === 0 ? 'Enter a non-empty email address or mobile number.' : '');
    }
    var stateRec = dirty.get(el) || { interacted: false, blurred: false };
    var showInvalid = false;

    if (forceCheck) {
      stateRec.interacted = true;
      stateRec.blurred = true;
      dirty.set(el, stateRec);
      showInvalid = !el.validity.valid;
    } else if (supportsUserInvalid) {
      showInvalid = el.matches(':user-invalid');
    } else if (stateRec.interacted && stateRec.blurred) {
      showInvalid = !el.validity.valid;
    }

    if (!supportsUserInvalid && ((stateRec.interacted && stateRec.blurred) || forceCheck)) {
      el.classList.toggle('ew-user-invalid', showInvalid);
      el.classList.toggle('ew-user-valid', !showInvalid);
    } else if (forceCheck) {
      el.classList.toggle('ew-user-invalid', showInvalid);
    } else if (!showInvalid) {
      el.classList.remove('ew-user-invalid');
    }

    var errorEl = document.getElementById(el.dataset.error);
    if (errorEl) errorEl.classList.toggle('is-visible', showInvalid);

    if (showInvalid) {
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      if (shouldAnnounce && !announced.has(el)) {
        announceFieldError(el);
        announced.add(el);
      }
    } else {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  }

  [loginInput, passwordInput].forEach(function (el) {
    el.setAttribute('aria-invalid', 'false');
    el.addEventListener('input', function () {
      var rec = dirty.get(el) || { interacted: false, blurred: false };
      rec.interacted = true;
      dirty.set(el, rec);
      syncFieldAria(el, false, false);
    });
    el.addEventListener('blur', function () {
      var rec = dirty.get(el) || { interacted: false, blurred: false };
      rec.blurred = true;
      dirty.set(el, rec);
      syncFieldAria(el, true, false);
    });
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    EW.showAlert(alertBox, 'error', '');
    EW.showFieldErrors(form, {});

    var firstInvalid = null;
    [loginInput, passwordInput].forEach(function (el) {
      syncFieldAria(el, false, true);
      if (!el.validity.valid && !firstInvalid) firstInvalid = el;
    });
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    submitBtn.disabled = true;
    submitLabel.textContent = 'Signing in…';

    var result = await EW.api('/auth/login', {
      method: 'POST',
      body: {
        login: loginInput.value.trim(),
        password: passwordInput.value
      }
    });

    if (!result.ok) {
      EW.showAlert(alertBox, 'error', (result.errors.login && result.errors.login[0]) || result.message || 'Sign in failed. Please try again.');
      submitBtn.disabled = false;
      submitLabel.textContent = 'Sign in';
      return;
    }

    // Only follow same-site relative paths to avoid open redirects.
    var target = next && next.charAt(0) === '/' && next.charAt(1) !== '/' ? next : '/dashboard.html';
    window.location.replace(target);
  });
})();
