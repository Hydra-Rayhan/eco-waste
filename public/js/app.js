/* EcoWaste shared browser script. Recreates the helpers of the Next.js frontend
   (lib/client-api.ts, components/ui.tsx, components/site-header.tsx, theme-toggle.tsx). */
(function () {
  'use strict';

  var STATUS_LABELS = {
    requested: 'Requested',
    accepted: 'Accepted',
    scheduled: 'Pickup scheduled',
    in_progress: 'In progress',
    collected: 'Collected',
    verified: 'Verified',
    completed: 'Completed',
    cancelled: 'Cancelled'
  };

  var ROLE_LABELS = {
    household: 'Household',
    collector: 'Collector',
    municipal_officer: 'Municipal officer',
    recycler: 'Recycler',
    admin: 'Administrator'
  };

  var NAVIGATION = {
    household: [
      { href: '/household/', label: 'My requests' },
      { href: '/household/new.html', label: 'Submit waste' },
      { href: '/household/shop.html', label: 'Eco shop' },
      { href: '/household/feedback.html', label: 'Give feedback' }
    ],
    collector: [
      { href: '/collector/', label: 'Pickup requests' },
      { href: '/collector/earnings.html', label: 'Deliveries & earnings' }
    ],
    municipal_officer: [
      { href: '/municipal/', label: 'Overview & sales' },
      { href: '/municipal/deliveries.html', label: 'Deliveries & payouts' },
      { href: '/municipal/#payment-verifications', label: 'Payment verifications' },
      { href: '/municipal/feedback.html', label: 'Collector feedback' }
    ],
    recycler: [
      { href: '/recycler/', label: 'Marketplace' },
      { href: '/recycler/purchases.html', label: 'My purchases' },
      { href: '/recycler/products.html', label: 'My products & orders' }
    ],
    admin: [
      { href: '/admin/', label: 'Overview' },
      { href: '/admin/users.html', label: 'Users' },
      { href: '/admin/requests.html', label: 'Requests' },
      { href: '/admin/categories.html', label: 'Categories' }
    ]
  };

  /** Calls the API. Errors come back in the same shape the Next.js client used. */
  async function api(path, options) {
    var opts = options || {};
    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    var response;
    try {
      response = await fetch('/api/v1' + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        credentials: 'same-origin',
        signal: opts.signal
      });
    } catch (networkError) {
      if (networkError && networkError.name === 'AbortError') {
        return { ok: false, aborted: true, status: 0, data: null, message: '', errors: {} };
      }
      return { ok: false, status: 0, data: null, message: 'Could not reach the server. Check your connection and try again.', errors: {} };
    }

    var payload = await response.json().catch(function () { return null; });
    return {
      ok: response.ok,
      status: response.status,
      data: response.ok ? payload : null,
      message: (payload && payload.message) || (response.ok ? '' : 'Something went wrong. Please try again.'),
      errors: (payload && payload.errors) || {}
    };
  }

  /** Returns the signed-in user, or sends the visitor to the login page. */
  async function requireUser(allowedRoles) {
    var result = await api('/auth/me');
    if (!result.ok || !result.data) {
      window.location.replace('/login.html?next=' + encodeURIComponent(window.location.pathname));
      return new Promise(function () {});
    }
    var user = result.data;
    if (allowedRoles && allowedRoles.indexOf(user.role) === -1) {
      window.location.replace('/dashboard.html');
      return new Promise(function () {});
    }
    return user;
  }

  function formatDateTime(value) {
    if (!value) return '—';
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(value));
  }

  function formatDay(value) {
    if (!value) return '—';
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(new Date(value + 'T00:00:00+06:00'));
  }

  function statusBadge(status) {
    return '<span class="badge badge-' + status + '">' + (STATUS_LABELS[status] || status) + '</span>';
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Dark mode: the saved choice wins, otherwise follow the system setting. */
  function applySavedTheme() {
    var saved = null;
    try { saved = localStorage.getItem('ew-theme'); } catch (e) { /* storage unavailable */ }
    var dark = saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  }

  function themeButton() {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-toggle';
    function label() {
      var dark = document.documentElement.classList.contains('dark');
      var text = dark ? 'Light mode' : 'Dark mode';
      var aria = dark ? 'Switch to light theme' : 'Switch to dark theme';
      var icon = dark
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
      button.innerHTML = icon + '<span class="btn-label">' + text + '</span>';
      button.setAttribute('aria-label', aria);
      button.setAttribute('title', text);
    }
    button.addEventListener('click', function () {
      var next = !document.documentElement.classList.contains('dark');
      document.documentElement.classList.toggle('dark', next);
      try { localStorage.setItem('ew-theme', next ? 'dark' : 'light'); } catch (e) { /* ignore */ }
      label();
    });
    label();
    return button;
  }

  /** Builds the signed-in header (mobile hamburger drawer + desktop collapsible sidebar). */
  function navIcon(label) {
    var l = label.toLowerCase();
    if (l.includes('overview')) return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>';
    if (l.includes('user')) return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
    if (l.includes('categor')) return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>';
    if (l.includes('inbox')) return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>';
    if (l.includes('setting')) return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    if (l.includes('submit') || l.includes('new')) return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v8"/><path d="M8 12h8"/></svg>';
    if (l.includes('purchase') || l.includes('market')) return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>';
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6"/><path d="M9 16h6"/></svg>';
  }

  function brandHtml() {
    return '<a class="brand" href="/dashboard.html">' +
      '<span class="brand-mark" aria-hidden="true">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>' +
      '</span>' +
      '<span class="brand-text">EcoWaste</span>' +
    '</a>';
  }

  function renderHeader(container, user) {
    document.body.classList.add('has-sidebar');

    var collapsed = false;
    try { collapsed = localStorage.getItem('ew-sidebar-collapsed') === '1'; } catch (e) { /* ignore */ }
    document.body.classList.toggle('sidebar-collapsed', collapsed);

    var items = (NAVIGATION[user.role] || []).concat([
      { href: '/inbox.html', label: 'Inbox' },
      { href: '/settings.html', label: 'Settings' }
    ]);
    var pathname = window.location.pathname;
    var links = items.map(function (item) {
      var isCurrent = pathname === item.href || (item.href.endsWith('/') && pathname === item.href + 'index.html');
      var current = isCurrent ? ' aria-current="page"' : '';
      var label = escapeHtml(item.label);
      return '<a href="' + item.href + '"' + current + ' title="' + label + '">' +
        '<span class="nav-icon">' + navIcon(item.label) + '</span>' +
        '<span class="nav-label">' + label + '</span>' +
      '</a>';
    }).join('');

    var roleText = ROLE_LABELS[user.role] || user.role;
    var placeText = user.location_address || (user.district ? user.district.name : '');
    var roleMeta = roleText + (placeText ? ' · ' + placeText : '');

    container.innerHTML =
      '<div class="mobile-bar">' +
        '<div class="mobile-bar-start">' +
          '<button type="button" class="nav-toggle-mobile" id="ew-mobile-open" aria-label="Open navigation menu" aria-expanded="false" aria-controls="ew-nav-drawer">' +
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
              '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>' +
            '</svg>' +
          '</button>' +
          brandHtml() +
        '</div>' +
        '<span class="mobile-role-chip">' + escapeHtml(roleText) + '</span>' +
      '</div>' +
      '<div class="nav-backdrop" id="ew-nav-backdrop" hidden></div>' +
      '<div class="nav-drawer" id="ew-nav-drawer">' +
        '<div class="inner">' +
          '<div class="row">' +
            '<div class="sidebar-head">' +
              brandHtml() +
              '<button type="button" class="sidebar-collapse-btn" id="ew-sidebar-toggle" aria-label="' + (collapsed ? 'Expand sidebar' : 'Collapse sidebar') + '" aria-expanded="' + (!collapsed) + '" title="' + (collapsed ? 'Expand sidebar' : 'Collapse sidebar') + '">' +
                '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                  '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path class="collapse-chevron" d="m15 9-3 3 3 3"/>' +
                '</svg>' +
              '</button>' +
              '<button type="button" class="drawer-close-btn" id="ew-mobile-close" aria-label="Close navigation menu">' +
                '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                  '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
                '</svg>' +
              '</button>' +
            '</div>' +
            '<nav class="nav-main" aria-label="Main">' + links + '</nav>' +
          '</div>' +
          '<div class="header-end">' +
            '<div class="who">' +
              '<p class="name">' + escapeHtml(user.name) + '</p>' +
              '<p class="role">' + escapeHtml(roleMeta) + '</p>' +
            '</div>' +
            '<span data-theme-slot></span>' +
            '<button type="button" class="btn btn-secondary signout-btn" data-sign-out title="Sign out" aria-label="Sign out">' +
              '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>' +
              '</svg>' +
              '<span class="btn-label">Sign out</span>' +
            '</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    container.querySelector('[data-theme-slot]').appendChild(themeButton());

    container.querySelector('[data-sign-out]').addEventListener('click', async function () {
      if (window.EcoWasteChatHead && window.EcoWasteChatHead.clearSession) {
        window.EcoWasteChatHead.clearSession(user.id);
      }
      await api('/auth/logout', { method: 'POST' });
      window.location.replace('/login.html');
    });

    // Desktop collapsible sidebar toggle
    var collapseBtn = document.getElementById('ew-sidebar-toggle');
    collapseBtn.addEventListener('click', function () {
      var next = !document.body.classList.contains('sidebar-collapsed');
      document.body.classList.toggle('sidebar-collapsed', next);
      try { localStorage.setItem('ew-sidebar-collapsed', next ? '1' : '0'); } catch (e) { /* ignore */ }
      collapseBtn.setAttribute('aria-expanded', String(!next));
      collapseBtn.setAttribute('aria-label', next ? 'Expand sidebar' : 'Collapse sidebar');
      collapseBtn.setAttribute('title', next ? 'Expand sidebar' : 'Collapse sidebar');
    });

    // Mobile hamburger drawer state & accessibility
    var mobileBar = container.querySelector('.mobile-bar');
    var openBtn = document.getElementById('ew-mobile-open');
    var closeBtn = document.getElementById('ew-mobile-close');
    var drawer = document.getElementById('ew-nav-drawer');
    var backdrop = document.getElementById('ew-nav-backdrop');
    var mainEl = document.querySelector('main');
    var mobileQuery = window.matchMedia('(max-width: 860px)');
    var closeTimer = null;

    function setOutsideInert(isInert) {
      if (mainEl) mainEl.inert = isInert;
      if (mobileBar) mobileBar.inert = isInert;
    }

    function openDrawer() {
      if (!mobileQuery.matches) return;
      clearTimeout(closeTimer);
      backdrop.hidden = false;
      drawer.setAttribute('role', 'dialog');
      drawer.setAttribute('aria-modal', 'true');
      drawer.setAttribute('aria-label', 'Navigation menu');
      setOutsideInert(true);
      openBtn.setAttribute('aria-expanded', 'true');
      document.body.classList.add('drawer-open');
      requestAnimationFrame(function () {
        drawer.classList.add('is-open');
        backdrop.classList.add('is-open');
      });
      closeBtn.focus({ preventScroll: true });
    }

    function closeDrawer(restoreFocus) {
      if (!drawer.classList.contains('is-open') && backdrop.hidden) return;
      drawer.classList.remove('is-open');
      backdrop.classList.remove('is-open');
      drawer.removeAttribute('role');
      drawer.removeAttribute('aria-modal');
      drawer.removeAttribute('aria-label');
      setOutsideInert(false);
      openBtn.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('drawer-open');
      clearTimeout(closeTimer);
      var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      closeTimer = setTimeout(function () {
        if (!drawer.classList.contains('is-open')) backdrop.hidden = true;
      }, reduced ? 0 : 250);
      if (restoreFocus !== false && mobileQuery.matches) {
        openBtn.focus({ preventScroll: true });
      }
    }

    openBtn.addEventListener('click', openDrawer);
    closeBtn.addEventListener('click', function () { closeDrawer(true); });
    backdrop.addEventListener('click', function () { closeDrawer(true); });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && drawer.classList.contains('is-open')) {
        closeDrawer(true);
      }
    });

    // Swipe left inside drawer to dismiss on touch devices
    var touchStartX = null;
    var touchStartY = null;
    drawer.addEventListener('touchstart', function (e) {
      if (!mobileQuery.matches || !drawer.classList.contains('is-open')) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });
    drawer.addEventListener('touchend', function (e) {
      if (touchStartX === null) return;
      var dx = e.changedTouches[0].clientX - touchStartX;
      var dy = e.changedTouches[0].clientY - touchStartY;
      touchStartX = null;
      touchStartY = null;
      if (dx < -50 && Math.abs(dx) > Math.abs(dy)) {
        closeDrawer(true);
      }
    }, { passive: true });

    // Close mobile drawer automatically if viewport widens to desktop
    function handleBreakpoint(e) {
      if (!e.matches) closeDrawer(false);
    }
    if (mobileQuery.addEventListener) {
      mobileQuery.addEventListener('change', handleBreakpoint);
    } else if (mobileQuery.addListener) {
      mobileQuery.addListener(handleBreakpoint);
    }

    // Mount floating Chat Head AI Assistant across all signed-in role pages
    if (window.EcoWasteChatHead && window.EcoWasteChatHead.mount) {
      window.EcoWasteChatHead.mount(user);
    } else if (!document.getElementById('ew-chathead-script')) {
      var chScript = document.createElement('script');
      chScript.id = 'ew-chathead-script';
      chScript.src = '/js/chat-head.js';
      chScript.onload = function () {
        if (window.EcoWasteChatHead && window.EcoWasteChatHead.mount) {
          window.EcoWasteChatHead.mount(user);
        }
      };
      document.head.appendChild(chScript);
    }
  }

  /** Shows a message above a form or section. */
  function showAlert(container, tone, text) {
    container.innerHTML = text ? '<div class="alert alert-' + tone + '" role="' + (tone === 'error' ? 'alert' : 'status') + '">' + escapeHtml(text) + '</div>' : '';
  }

  /** Writes field errors next to inputs named like the API fields. */
  function showFieldErrors(form, errors) {
    form.querySelectorAll('.field-error').forEach(function (node) { node.remove(); });
    Object.keys(errors || {}).forEach(function (field) {
      var input = form.querySelector('[name="' + field + '"]');
      if (!input) return;
      var note = document.createElement('span');
      note.className = 'field-error';
      note.textContent = errors[field][0];
      input.closest('.field').appendChild(note);
    });
  }

  /** Current date in Bangladesh time as YYYY-MM-DD, offset by a number of days. */
  function dhakaDate(offsetDays) {
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(Date.now() + offsetDays * 86400000));
    var value = function (type) {
      var part = parts.find(function (p) { return p.type === type; });
      return part ? part.value : '';
    };
    return value('year') + '-' + value('month') + '-' + value('day');
  }

  window.EcoWaste = {
    api: api,
    requireUser: requireUser,
    renderHeader: renderHeader,
    formatDateTime: formatDateTime,
    formatDay: formatDay,
    statusBadge: statusBadge,
    statusLabels: STATUS_LABELS,
    roleLabels: ROLE_LABELS,
    escapeHtml: escapeHtml,
    showAlert: showAlert,
    showFieldErrors: showFieldErrors,
    dhakaDate: dhakaDate
  };

  applySavedTheme();
})();

// === Hydra UI Generic UI Primitives (EcoWaste) ===
(function () {
  function showToast(type, message) {
    var stack = document.getElementById('eco-toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'eco-toast-stack';
      stack.className = 'eco-toast-stack';
      document.body.appendChild(stack);
    }
    var toast = document.createElement('div');
    toast.className = 'eco-toast' + (type ? ' ' + type : '');
    toast.textContent = message;
    toast.addEventListener('click', function () { toast.remove(); });
    stack.appendChild(toast);
    setTimeout(function () { toast.remove(); }, 3500);
  }

  function autoResize(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }

  function initAutoResizeTextareas() {
    document.querySelectorAll('textarea').forEach(function (el) {
      if (el.dataset.ecoResize) return;
      el.dataset.ecoResize = '1';
      el.addEventListener('input', function () { autoResize(el); });
      autoResize(el);
    });
  }

  function buildCustomSelect(select) {
    if (!select || select.dataset.ecoSelect) return;
    select.dataset.ecoSelect = '1';

    var wrapper = document.createElement('div');
    wrapper.className = 'eco-select';
    select.parentNode.insertBefore(wrapper, select);
    select.classList.add('eco-select-native');
    wrapper.appendChild(select);

    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'eco-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    var labelSpan = document.createElement('span');
    var chevron = document.createElement('span');
    chevron.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>';
    trigger.appendChild(labelSpan);
    trigger.appendChild(chevron);
    wrapper.appendChild(trigger);

    var popover = document.createElement('div');
    popover.className = 'eco-select-popover';
    popover.setAttribute('role', 'listbox');
    wrapper.appendChild(popover);

    function syncLabel() {
      var opt = select.options[select.selectedIndex];
      labelSpan.textContent = opt ? opt.textContent : 'Select...';
    }

    function renderOptions(filterText) {
      popover.innerHTML = '';
      var q = (filterText || '').toLowerCase();
      if (select.options.length > 8) {
        var search = document.createElement('input');
        search.type = 'search';
        search.className = 'eco-select-search';
        search.placeholder = 'Search...';
        search.value = filterText || '';
        search.addEventListener('click', function (e) { e.stopPropagation(); });
        search.addEventListener('input', function () {
          renderOptions(search.value);
          var newSearch = popover.querySelector('.eco-select-search');
          if (newSearch) { newSearch.focus(); newSearch.setSelectionRange(search.value.length, search.value.length); }
        });
        popover.appendChild(search);
      }

      Array.from(select.children).forEach(function (child) {
        if (child.tagName === 'OPTGROUP') {
          var groupOpts = Array.from(child.children).filter(function (o) {
            return !q || o.textContent.toLowerCase().includes(q);
          });
          if (groupOpts.length === 0) return;
          var grp = document.createElement('div');
          grp.className = 'eco-select-group';
          grp.textContent = child.label;
          popover.appendChild(grp);
          groupOpts.forEach(addOption);
        } else if (child.tagName === 'OPTION') {
          if (!q || child.textContent.toLowerCase().includes(q)) addOption(child);
        }
      });
    }

    function addOption(opt) {
      var item = document.createElement('div');
      item.className = 'eco-select-option';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', opt.selected ? 'true' : 'false');
      item.textContent = opt.textContent;
      item.addEventListener('click', function (e) {
        e.stopPropagation();
        select.value = opt.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        syncLabel();
        wrapper.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
      });
      popover.appendChild(item);
    }

    trigger.addEventListener('click', function (e) {
      e.stopPropagation();
      var wasOpen = wrapper.classList.contains('open');
      document.querySelectorAll('.eco-select.open').forEach(function (el) {
        el.classList.remove('open');
      });
      if (!wasOpen) {
        renderOptions('');
        var rect = wrapper.getBoundingClientRect();
        var spaceBelow = window.innerHeight - rect.bottom;
        wrapper.classList.toggle('open-up', spaceBelow < 240 && rect.top > spaceBelow);
        wrapper.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
      } else {
        trigger.setAttribute('aria-expanded', 'false');
      }
    });

    select.addEventListener('change', syncLabel);
    new MutationObserver(function () { syncLabel(); }).observe(select, { childList: true, subtree: true });
    syncLabel();
  }

  function initCustomSelects() {
    document.querySelectorAll('select').forEach(buildCustomSelect);
  }

  document.addEventListener('click', function (e) {
    document.querySelectorAll('.eco-select.open').forEach(function (el) {
      if (!el.contains(e.target)) {
        el.classList.remove('open');
        var btn = el.querySelector('.eco-select-trigger');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      }
    });
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      document.querySelectorAll('.eco-select.open').forEach(function (el) {
        el.classList.remove('open');
      });
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    initCustomSelects();
    initAutoResizeTextareas();
  });

  if (window.EcoWaste) {
    window.EcoWaste.showToast = showToast;
    window.EcoWaste.initCustomSelects = initCustomSelects;
    window.EcoWaste.initAutoResizeTextareas = initAutoResizeTextareas;
  }
})();

if (window.EcoWaste) {
  window.EcoWaste.typewriter = function (el, text, speed) {
    if (!el) return;
    var i = 0;
    el.textContent = '';
    var cursor = document.createElement('span');
    cursor.className = 'eco-typewriter-cursor';
    el.appendChild(cursor);
    var timer = setInterval(function () {
      if (i < text.length) {
        cursor.insertAdjacentText('beforebegin', text.charAt(i));
        i++;
      } else {
        clearInterval(timer);
      }
    }, speed || 35);
  };
}

// === Custom Confirm Modal & Dynamic MutationObserver for Select/Textarea ===
(function () {
  function showConfirm(opts) {
    var cfg = typeof opts === 'string' ? { message: opts } : (opts || {});
    return new Promise(function (resolve) {
      var backdrop = document.createElement('div');
      backdrop.className = 'eco-modal-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      backdrop.innerHTML =
        '<div class="eco-modal">' +
          '<h3>' + (cfg.title || 'Please confirm') + '</h3>' +
          '<p>' + (cfg.message || 'Are you sure you want to continue?') + '</p>' +
          '<div class="eco-modal-actions">' +
            '<button type="button" class="btn btn-secondary" data-cancel>' + (cfg.cancelLabel || 'Cancel') + '</button>' +
            '<button type="button" class="btn btn-primary" data-confirm>' + (cfg.confirmLabel || 'Confirm') + '</button>' +
          '</div>' +
        '</div>';

      function close(result) {
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        resolve(result);
      }
      function onKey(e) {
        if (e.key === 'Escape') close(false);
      }
      document.addEventListener('keydown', onKey);
      backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(false); });
      backdrop.querySelector('[data-cancel]').addEventListener('click', function () { close(false); });
      backdrop.querySelector('[data-confirm]').addEventListener('click', function () { close(true); });
      document.body.appendChild(backdrop);
      backdrop.querySelector('[data-confirm]').focus();
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (!window.EcoWaste) return;
    window.EcoWaste.showConfirm = showConfirm;
    var scheduled = false;
    var obs = new MutationObserver(function () {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(function () {
        scheduled = false;
        if (window.EcoWaste.initCustomSelects) window.EcoWaste.initCustomSelects();
        if (window.EcoWaste.initAutoResizeTextareas) window.EcoWaste.initAutoResizeTextareas();
      });
    });
    obs.observe(document.body, { childList: true, subtree: true });
  });
})();
