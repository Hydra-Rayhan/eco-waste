/* EcoWaste Floating Chat Head AI Assistant (UC-29).
   Mounted automatically for all signed-in roles by window.EcoWaste.renderHeader. */
(function () {
  'use strict';

  var HEAD_SIZE = 58;
  var EDGE_MARGIN = 14;
  var TOP_MIN = 72;
  var BOTTOM_MARGIN = 18;
  var EXPANDED_Y = 26;
  var EXPANDED_GAP = 68;
  var DRAG_THRESHOLD = 6;
  var MAX_THREADS = 4;

  var ROLE_CONFIG = {
    household: {
      roleLabel: 'Household',
      greeting: 'Hi! Ask me about waste sorting, pickup scheduling, or your current requests.',
      chips: [
        'How do I sort recyclable waste?',
        'Check my pickup status',
        'How do I cancel or schedule a pickup?'
      ]
    },
    collector: {
      roleLabel: 'Collector',
      greeting: 'Hi! Ask me about open district pickups, collection steps, or recording weights.',
      chips: [
        'How many open pickups are in my district?',
        'Walk me through the pickup steps',
        'How does declining a request work?'
      ]
    },
    municipal_officer: {
      roleLabel: 'Municipal officer',
      greeting: 'Hi! Ask me about district stock, marketplace listings, feedback, or reports.',
      chips: [
        'Summarize my district stock and listings',
        'How does withdrawing a listing affect stock?',
        'How do I generate CSV reports?'
      ]
    },
    recycler: {
      roleLabel: 'Recycler',
      greeting: 'Hi! Ask me about active marketplace listings, purchasing lots, or your orders.',
      chips: [
        'Summarize current marketplace availability',
        'How do I filter listings by nearest location?',
        'How do simulated purchases work?'
      ]
    },
    admin: {
      roleLabel: 'Administrator',
      greeting: 'Hi! Ask me about platform stats, user roles, or waste category management.',
      chips: [
        'Give me a platform overview summary',
        'How do I assign municipal officer or recycler roles?',
        'How do I manage waste categories?'
      ]
    }
  };

  var supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS || !window.CSS.supports || !window.CSS.supports('transition-behavior', 'allow-discrete') || !document.body) {
      supportsDisplayTransition = false;
      return false;
    }
    var probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = 'none';
    supportsDisplayTransition = getComputedStyle(probe).display === 'block';
    probe.remove();
    return supportsDisplayTransition;
  }

  function showElement(el) {
    el.removeAttribute('data-closing');
    el.hidden = false;
  }

  async function hideElement(el) {
    if (el.hidden) return;
    if (canTransitionDisplay()) {
      el.hidden = true;
    } else {
      el.setAttribute('data-closing', '');
    }
    var animations = el.getAnimations ? el.getAnimations() : [];
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map(function (a) { return a.finished; })),
        new Promise(function (resolve) { setTimeout(resolve, 350); })
      ]);
    }
    if (el.hasAttribute('data-closing')) {
      el.removeAttribute('data-closing');
      el.hidden = true;
    }
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function storageKey(userId) {
    return 'ew-chathead-u-' + String(userId);
  }

  function makeThread(index, pos) {
    var defaultYRatio = clamp(0.78 - (index - 1) * 0.11, 0.15, 0.85);
    return {
      id: 't-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      label: String(index),
      messages: [],
      unread: 0,
      pos: pos || { side: 'right', yRatio: defaultYRatio }
    };
  }

  function defaultState() {
    var first = makeThread(1);
    return {
      threads: [first],
      activeId: first.id,
      dismissed: false
    };
  }

  function normalizePos(pos, fallbackIndex) {
    var defaultYRatio = clamp(0.78 - fallbackIndex * 0.11, 0.15, 0.85);
    if (pos && (pos.side === 'left' || pos.side === 'right')) {
      return { side: pos.side, yRatio: Number(pos.yRatio) || defaultYRatio };
    }
    return { side: 'right', yRatio: defaultYRatio };
  }

  function loadPersistedState(userId) {
    try {
      var raw = sessionStorage.getItem(storageKey(userId));
      if (!raw) return defaultState();
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.threads) || parsed.threads.length === 0) {
        return defaultState();
      }
      var threads = parsed.threads.slice(0, MAX_THREADS).map(function (t, idx) {
        return {
          id: t.id || ('t-' + Date.now() + '-' + idx),
          dbThreadId: t.dbThreadId || null,
          label: t.label || String(idx + 1),
          messages: Array.isArray(t.messages) ? t.messages : [],
          unread: Number(t.unread) || 0,
          pos: normalizePos(t.pos || parsed.pos, idx)
        };
      });
      var activeId = threads.some(function (t) { return t.id === parsed.activeId; })
        ? parsed.activeId
        : threads[0].id;
      return {
        threads: threads,
        activeId: activeId,
        dismissed: Boolean(parsed.dismissed)
      };
    } catch (e) {
      return defaultState();
    }
  }

  var ROUTE_LABELS = {
    '/household/': 'Household Dashboard',
    '/household/index.html': 'Household Dashboard',
    '/household/new.html': 'New Waste Request',
    '/household/detail.html': 'Request Details',
    '/household/feedback.html': 'Feedback',
    '/collector/': 'Collector Dashboard',
    '/collector/index.html': 'Collector Dashboard',
    '/collector/detail.html': 'Pickup Details',
    '/municipal/': 'Municipal Dashboard',
    '/municipal/index.html': 'Municipal Dashboard',
    '/municipal/feedback.html': 'Municipal Feedback',
    '/recycler/': 'Recycler Marketplace',
    '/recycler/index.html': 'Recycler Marketplace',
    '/recycler/purchases.html': 'My Purchases',
    '/admin/': 'Admin Dashboard',
    '/admin/index.html': 'Admin Dashboard',
    '/admin/users.html': 'User Management',
    '/admin/categories.html': 'Waste Categories',
    '/admin/requests.html': 'All Requests',
    '/inbox.html': 'Inbox',
    '/settings.html': 'Settings',
    '/dashboard.html': 'Dashboard',
    '/login.html': 'Sign In',
    '/register.html': 'Create Account'
  };

  function friendlyRouteLabel(href) {
    var clean = String(href || '').split(/[?#]/)[0];
    if (ROUTE_LABELS[clean]) return ROUTE_LABELS[clean];
    var parts = clean.replace(/\.html$/i, '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    if (!parts.length) return 'Home';
    return parts.map(function (p) {
      return p.replace(/[-_]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
    }).join(' ');
  }

  function formatReplyHtml(EW, text) {
    var escaped = EW.escapeHtml(text || '');
    return escaped
      .replace(/`(\/[A-Za-z0-9_./?#=&%-]*)`/g, function (_, href) {
        return '<a class="chathead-link" href="' + href + '">' + EW.escapeHtml(friendlyRouteLabel(href)) + '</a>';
      })
      .replace(/`([^`]+)`/g, '<code class="chathead-code">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\n/g, '<br>');
  }

  var mascotUidCounter = 0;

  function avatarImgHtml(className) {
    var uid = 'ewm-' + (++mascotUidCounter);
    return (
      '<svg class="' + className + ' chathead-mascot-svg" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="headGrad-' + uid + '" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="#f4fff8"/>' +
            '<stop offset="65%" stop-color="#d2fae2"/>' +
            '<stop offset="100%" stop-color="#86efac"/>' +
          '</linearGradient>' +
          '<linearGradient id="visorGrad-' + uid + '" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="#113c29"/>' +
            '<stop offset="100%" stop-color="#061c12"/>' +
          '</linearGradient>' +
          '<linearGradient id="leafGrad-' + uid + '" x1="0" y1="1" x2="1" y2="0">' +
            '<stop offset="0%" stop-color="#15803d"/>' +
            '<stop offset="55%" stop-color="#22c55e"/>' +
            '<stop offset="100%" stop-color="#86efac"/>' +
          '</linearGradient>' +
          '<linearGradient id="earGrad-' + uid + '" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="#bbf7d0"/>' +
            '<stop offset="50%" stop-color="#22c55e"/>' +
            '<stop offset="100%" stop-color="#15803d"/>' +
          '</linearGradient>' +
          '<filter id="glow-' + uid + '" x="-35%" y="-35%" width="170%" height="170%">' +
            '<feGaussianBlur stdDeviation="2.6" result="blur"/>' +
            '<feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>' +
          '</filter>' +
        '</defs>' +
        '<g class="mascot-recycle-ring">' +
          '<path d="M 92 162 A 62 62 0 0 1 86 40" fill="none" stroke="#16a34a" stroke-width="11" stroke-linecap="round"/>' +
          '<path d="M 92 162 A 62 62 0 0 1 86 40" fill="none" stroke="#dcfce7" stroke-width="5.5" stroke-linecap="round"/>' +
          '<polygon points="81,28 100,40 83,52" fill="#dcfce7"/>' +
          '<path d="M 129 45 A 62 62 0 0 1 106 162" fill="none" stroke="#16a34a" stroke-width="11" stroke-linecap="round"/>' +
          '<path d="M 129 45 A 62 62 0 0 1 106 162" fill="none" stroke="#dcfce7" stroke-width="5.5" stroke-linecap="round"/>' +
          '<polygon points="109,150 91,162 109,174" fill="#dcfce7"/>' +
        '</g>' +
        '<g class="mascot-robot-head">' +
          '<g class="mascot-leaf-group">' +
            '<path d="M 98 67 C 96 46, 108 32, 130 29 C 127 52, 114 64, 98 67 Z" fill="url(#leafGrad-' + uid + ')" stroke="#dcfce7" stroke-width="1.4" stroke-linejoin="round"/>' +
            '<path d="M 98 67 C 103 53, 113 42, 126 33" fill="none" stroke="#0d4b26" stroke-width="2.2" stroke-linecap="round"/>' +
            '<path d="M 105 56 L 103 45 M 112 48 L 111 39 M 108 53 L 118 52" fill="none" stroke="#dcfce7" stroke-width="1.3" stroke-linecap="round" opacity="0.85"/>' +
          '</g>' +
          '<rect x="49" y="88" width="10" height="28" rx="5" fill="url(#earGrad-' + uid + ')"/>' +
          '<rect x="141" y="88" width="10" height="28" rx="5" fill="url(#earGrad-' + uid + ')"/>' +
          '<circle cx="100" cy="102" r="44" fill="url(#headGrad-' + uid + ')"/>' +
          '<path d="M 86 59 Q 100 71 114 59" fill="#0d4b26"/>' +
          '<path d="M 76 64 Q 80 76 82 82" fill="none" stroke="#16a34a" stroke-width="2.2" stroke-linecap="round" opacity="0.7"/>' +
          '<path d="M 124 64 Q 120 76 118 82" fill="none" stroke="#16a34a" stroke-width="2.2" stroke-linecap="round" opacity="0.7"/>' +
          '<path d="M 82 124 Q 84 134 86 143" fill="none" stroke="#16a34a" stroke-width="2.2" stroke-linecap="round" opacity="0.7"/>' +
          '<path d="M 118 124 Q 116 134 114 143" fill="none" stroke="#16a34a" stroke-width="2.2" stroke-linecap="round" opacity="0.7"/>' +
          '<rect class="mascot-visor-rect" x="64" y="81" width="72" height="44" rx="20" fill="url(#visorGrad-' + uid + ')" stroke="#14532d" stroke-width="2.5"/>' +
          '<path d="M 80 84 L 118 84 Q 130 84 132 95 L 104 95 Q 92 95 80 84 Z" fill="#ffffff" opacity="0.07"/>' +
          '<g class="mascot-eyes-group" filter="url(#glow-' + uid + ')">' +
            '<path class="mascot-eyes-path" d="M 77 104 Q 84 94 91 104" fill="none" stroke="#d1fae5" stroke-width="4.2" stroke-linecap="round"/>' +
            '<path class="mascot-eyes-path" d="M 109 104 Q 116 94 123 104" fill="none" stroke="#d1fae5" stroke-width="4.2" stroke-linecap="round"/>' +
          '</g>' +
          '<g class="mascot-smile-group">' +
            '<path class="mascot-smile-path" d="M 95 111 Q 100 117 105 111" fill="none" stroke="#a7f3d0" stroke-width="3.2" stroke-linecap="round" filter="url(#glow-' + uid + ')"/>' +
          '</g>' +
        '</g>' +
      '</svg>'
    );
  }

  var mountedInstance = null;

  function mount(user) {
    if (!user || !user.id || mountedInstance) return;
    var EW = window.EcoWaste;
    if (!EW) return;
    mountedInstance = true;

    var cfg = ROLE_CONFIG[user.role] || ROLE_CONFIG.household;
    var persisted = loadPersistedState(user.id);

    var state = {
      threads: persisted.threads,
      activeId: persisted.activeId,
      expanded: false,
      dismissed: persisted.dismissed,
      coords: {},
      sending: false
    };

    function saveState() {
      try {
        sessionStorage.setItem(storageKey(user.id), JSON.stringify({
          threads: state.threads,
          activeId: state.activeId,
          dismissed: state.dismissed
        }));
      } catch (e) { /* storage unavailable */ }
    }

    function activeThread() {
      return state.threads.find(function (t) { return t.id === state.activeId; }) || state.threads[0];
    }

    function computeEdgeCoords(pos) {
      var minY = TOP_MIN;
      var maxY = Math.max(minY, window.innerHeight - HEAD_SIZE - BOTTOM_MARGIN);
      var p = pos || { side: 'right', yRatio: 0.78 };
      var x = p.side === 'left'
        ? EDGE_MARGIN
        : Math.max(EDGE_MARGIN, window.innerWidth - HEAD_SIZE - EDGE_MARGIN);
      var y = clamp(Math.round(p.yRatio * window.innerHeight), minY, maxY);
      return { x: x, y: y };
    }

    function ensureThreadCoords(thread) {
      if (!state.coords[thread.id]) {
        var edge = computeEdgeCoords(thread.pos);
        state.coords[thread.id] = { x: edge.x, y: edge.y, fly: 0 };
      }
      return state.coords[thread.id];
    }

    state.threads.forEach(ensureThreadCoords);

    var root = document.createElement('div');
    root.id = 'eco-chathead-root';
    root.dataset.mascotState = 'idle';

    var mascotTimer = null;
    function setMascotState(nextState, autoResetMs, followUpState) {
      if (mascotTimer) {
        clearTimeout(mascotTimer);
        mascotTimer = null;
      }
      root.dataset.mascotState = nextState;
      if (autoResetMs && autoResetMs > 0) {
        mascotTimer = setTimeout(function () {
          mascotTimer = null;
          if (state.sending) return;
          if (followUpState) {
            setMascotState(followUpState, 1600);
          } else {
            root.dataset.mascotState = (document.activeElement === inputEl) ? 'listening' : 'idle';
          }
        }, autoResetMs);
      }
    }
    root.innerHTML =
      '<div id="chathead-veil" hidden></div>' +
      '<div id="chathead-del" aria-hidden="true">' +
        '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
          '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
        '</svg>' +
      '</div>' +
      '<button type="button" id="chathead-restore" hidden>' +
        avatarImgHtml('chathead-restore-avatar') +
        '<span>AI Assistant</span>' +
      '</button>' +
      '<div id="chathead-bubbles"></div>' +
      '<section id="chathead-panel" role="dialog" aria-modal="false" aria-labelledby="chathead-panel-title" hidden>' +
        '<header class="chathead-panel-head">' +
          '<div class="chathead-panel-title-wrap">' +
            avatarImgHtml('chathead-header-avatar') +
            '<span class="chathead-panel-title" id="chathead-panel-title">EcoWaste AI</span>' +
            '<span class="chathead-role-pill">' + EW.escapeHtml(cfg.roleLabel) + '</span>' +
          '</div>' +
          '<div class="chathead-panel-actions">' +
            '<button type="button" class="chathead-icon-btn" id="chathead-history-btn" title="Conversation history">History</button>' +
            '<button type="button" class="chathead-icon-btn" id="chathead-clear-btn" title="Clear conversation">Clear</button>' +
            '<button type="button" class="chathead-icon-btn" id="chathead-min-btn" aria-label="Minimize chat">' +
              '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>' +
            '</button>' +
          '</div>' +
        '</header>' +
        '<div class="chathead-history-view" id="chathead-history-view" hidden></div>' +
        '<div class="chathead-messages" id="chathead-messages" aria-live="polite"></div>' +
        '<div class="chathead-chips" id="chathead-chips"></div>' +
        '<form class="chathead-form" id="chathead-form">' +
          '<label for="chathead-input" class="sr-only">Ask EcoWaste AI Assistant</label>' +
          '<textarea id="chathead-input" class="chathead-input" rows="1" maxlength="1000" placeholder="Ask about EcoWaste…"></textarea>' +
          '<button type="submit" class="btn btn-primary chathead-send-btn" id="chathead-send-btn">Send</button>' +
        '</form>' +
      '</section>';

    document.body.appendChild(root);

    var veilEl = document.getElementById('chathead-veil');
    var delEl = document.getElementById('chathead-del');
    var restoreBtn = document.getElementById('chathead-restore');
    var bubblesEl = document.getElementById('chathead-bubbles');
    var panelEl = document.getElementById('chathead-panel');
    var historyBtn = document.getElementById('chathead-history-btn');
    var historyViewEl = document.getElementById('chathead-history-view');
    var clearBtn = document.getElementById('chathead-clear-btn');
    var minBtn = document.getElementById('chathead-min-btn');
    var messagesEl = document.getElementById('chathead-messages');
    var chipsEl = document.getElementById('chathead-chips');
    var formEl = document.getElementById('chathead-form');
    var inputEl = document.getElementById('chathead-input');
    var sendBtn = document.getElementById('chathead-send-btn');

    var drag = null;
    var suppressNextClick = false;
    var lastDragEndAt = 0;

    function isNearDismiss(centerX, centerY) {
      return Math.hypot(centerX - window.innerWidth / 2, centerY - (window.innerHeight - 60)) < 76;
    }

    function totalUnread() {
      return state.threads.reduce(function (sum, t) { return sum + (t.unread || 0); }, 0);
    }

    function renderBubbles() {
      if (drag) return;
      bubblesEl.innerHTML = '';

      if (state.dismissed) {
        restoreBtn.hidden = false;
        return;
      }
      restoreBtn.hidden = true;

      if (!state.expanded) {
        // Collapsed: one independently draggable .chathead bubble per thread
        var mainAssigned = false;
        state.threads.forEach(function (thread, idx) {
          ensureThreadCoords(thread);
          var isAct = thread.id === state.activeId;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'chathead' + (isAct && state.threads.length > 1 ? ' act' : '');
          if (isAct || (!mainAssigned && idx === 0)) {
            btn.id = 'chathead-main-btn';
            mainAssigned = true;
          }
          btn.dataset.threadId = thread.id;
          btn.setAttribute('aria-label', 'Open EcoWaste AI Assistant (' + cfg.roleLabel + ', chat ' + (idx + 1) + ')');
          btn.setAttribute('aria-expanded', 'false');

          var badgeCount = thread.unread > 0 ? thread.unread : 0;
          var numHtml = state.threads.length > 1 ? '<span class="chathead-num">' + (idx + 1) + '</span>' : '';
          btn.innerHTML =
            '<span class="chathead-avatar">' + avatarImgHtml('chathead-avatar-img') + '</span>' +
            numHtml +
            '<span class="pulse-dot" aria-hidden="true"></span>' +
            '<span class="chathead-badge"' + (badgeCount > 0 ? '' : ' hidden') + '>' + badgeCount + '</span>';

          attachBubbleHandlers(btn, thread, false, idx);
          bubblesEl.appendChild(btn);
        });
      } else {
        // Expanded top horizontal row of thread bubbles (also hold-draggable to X to close!) + '+' bubble
        state.threads.forEach(function (thread, idx) {
          var isAct = thread.id === state.activeId;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'chathead' + (isAct ? ' act' : '');
          btn.dataset.threadId = thread.id;
          btn.setAttribute('aria-label', 'Chat thread ' + (idx + 1) + (isAct ? ' (active)' : '') + ' — click to switch, hold and drag to close');
          btn.innerHTML =
            '<span class="chathead-avatar">' + avatarImgHtml('chathead-avatar-img') + '</span>' +
            '<span class="chathead-num">' + (idx + 1) + '</span>' +
            '<span class="pulse-dot" aria-hidden="true"></span>';
          attachBubbleHandlers(btn, thread, true, idx);
          bubblesEl.appendChild(btn);
        });

        if (state.threads.length < MAX_THREADS) {
          var addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'chathead chathead-add';
          addBtn.id = 'chathead-new-btn';
          addBtn.setAttribute('aria-label', 'Start new chat thread');
          addBtn.innerHTML = '<span style="font-size:1.35rem;line-height:1;">+</span>';
          addBtn.addEventListener('click', function () {
            if (state.threads.length >= MAX_THREADS) return;
            var nextThread = makeThread(state.threads.length + 1);
            state.threads.push(nextThread);
            state.activeId = nextThread.id;
            saveState();
            renderBubbles();
            layoutChatheads();
            renderMessages();
            inputEl.focus();
          });
          bubblesEl.appendChild(addBtn);
        }
      }

      layoutChatheads();
    }

    function expandedBubbleOrigin(idx) {
      var buttons = bubblesEl.querySelectorAll('.chathead');
      var count = buttons.length || (state.threads.length + (state.threads.length < MAX_THREADS ? 1 : 0));
      var totalWidth = (count - 1) * EXPANDED_GAP + HEAD_SIZE;
      var startX = Math.max(12, Math.round((window.innerWidth - totalWidth) / 2));
      return { x: startX + idx * EXPANDED_GAP, y: EXPANDED_Y };
    }

    function layoutChatheads() {
      if (state.dismissed) return;
      if (!state.expanded) {
        state.threads.forEach(function (thread) {
          var c = ensureThreadCoords(thread);
          var btn = bubblesEl.querySelector('.chathead[data-thread-id="' + thread.id + '"]');
          if (btn) {
            btn.style.transform = 'translate3d(' + c.x + 'px, ' + c.y + 'px, 0)';
          }
        });
      } else {
        var buttons = bubblesEl.querySelectorAll('.chathead');
        var totalWidth = (buttons.length - 1) * EXPANDED_GAP + HEAD_SIZE;
        var startX = Math.max(12, Math.round((window.innerWidth - totalWidth) / 2));
        buttons.forEach(function (btn, idx) {
          if (drag && drag.expanded && drag.moved && drag.btn === btn) {
            btn.style.transform = 'translate3d(' + drag.curX + 'px, ' + drag.curY + 'px, 0)';
          } else {
            var x = startX + idx * EXPANDED_GAP;
            btn.style.transform = 'translate3d(' + x + 'px, ' + EXPANDED_Y + 'px, 0)';
          }
        });
      }
    }

    function cancelAllFlights() {
      state.threads.forEach(function (t) {
        var c = state.coords[t.id];
        if (c && c.fly) {
          cancelAnimationFrame(c.fly);
          c.fly = 0;
        }
      });
      document.body.classList.remove('chathead-flying');
    }

    function anyFlying() {
      return state.threads.some(function (t) {
        var c = state.coords[t.id];
        return c && c.fly;
      });
    }

    function springToThread(thread, targetX, targetY, vx, vy) {
      var c = ensureThreadCoords(thread);
      if (c.fly) cancelAnimationFrame(c.fly);
      c.fly = 0;
      var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced) {
        c.x = targetX;
        c.y = targetY;
        layoutChatheads();
        return;
      }

      document.body.classList.add('chathead-flying');
      var k = 230;
      var damp = 22;
      var lastTime = performance.now();

      var step = function (now) {
        var dt = Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        vx += (-k * (c.x - targetX) - damp * vx) * dt;
        vy += (-k * (c.y - targetY) - damp * vy) * dt;
        c.x += vx * dt;
        c.y += vy * dt;
        layoutChatheads();

        if (Math.abs(vx) + Math.abs(vy) < 10 && Math.abs(c.x - targetX) + Math.abs(c.y - targetY) < 0.6) {
          c.x = targetX;
          c.y = targetY;
          c.fly = 0;
          layoutChatheads();
          if (!anyFlying()) {
            document.body.classList.remove('chathead-flying');
          }
          return;
        }
        c.fly = requestAnimationFrame(step);
      };
      c.fly = requestAnimationFrame(step);
    }

    function dismissThread(threadId) {
      var c = state.coords[threadId];
      if (c && c.fly) cancelAnimationFrame(c.fly);
      delete state.coords[threadId];

      if (state.threads.length > 1) {
        state.threads = state.threads.filter(function (t) { return t.id !== threadId; });
        if (state.activeId === threadId) {
          state.activeId = state.threads[0].id;
        }
        saveState();
        renderBubbles();
        if (state.expanded) {
          renderMessages();
        }
      } else {
        state.expanded = false;
        document.body.classList.remove('chathead-open');
        hideElement(veilEl);
        hideElement(panelEl);
        state.dismissed = true;
        state.threads = [makeThread(1)];
        state.activeId = state.threads[0].id;
        ensureThreadCoords(state.threads[0]);
        saveState();
        renderBubbles();
      }
    }

    function engageDragVisuals(current) {
      if (!current || current.engaged) return;
      current.engaged = true;
      current.btn.classList.add('is-dragging-bubble');
      document.body.classList.add('chathead-dragging');
      delEl.classList.add('on');
    }

    function attachBubbleHandlers(btn, thread, isExpanded, idx) {
      btn.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
      });
      btn.addEventListener('dragstart', function (ev) {
        ev.preventDefault();
      });

      btn.addEventListener('pointerdown', function (ev) {
        if (ev.button !== undefined && ev.button !== 0) return;
        ev.preventDefault();
        var c = ensureThreadCoords(thread);
        if (c.fly) {
          cancelAnimationFrame(c.fly);
          c.fly = 0;
        }
        if (!anyFlying()) {
          document.body.classList.remove('chathead-flying');
        }
        var origin = isExpanded ? expandedBubbleOrigin(idx) : { x: c.x, y: c.y };
        try { btn.setPointerCapture(ev.pointerId); } catch (e) { /* synthetic pointer */ }
        var currentDrag = {
          btn: btn,
          thread: thread,
          expanded: isExpanded,
          pointerId: ev.pointerId,
          startX: ev.clientX,
          startY: ev.clientY,
          originX: origin.x,
          originY: origin.y,
          curX: origin.x,
          curY: origin.y,
          moved: false,
          engaged: false,
          holdTimer: 0,
          samples: [{ t: performance.now(), x: ev.clientX, y: ev.clientY }]
        };
        currentDrag.holdTimer = setTimeout(function () {
          if (drag === currentDrag) {
            engageDragVisuals(currentDrag);
          }
        }, 160);
        drag = currentDrag;
      });

      btn.addEventListener('click', function () {
        if (suppressNextClick || (Date.now() - lastDragEndAt < 350)) return;
        if (isExpanded) {
          if (thread.id === state.activeId) {
            minimize();
            return;
          }
          state.activeId = thread.id;
          thread.unread = 0;
          saveState();
          renderBubbles();
          layoutChatheads();
          renderMessages();
          inputEl.focus();
        } else {
          state.activeId = thread.id;
          thread.unread = 0;
          expand();
        }
      });
    }

    window.addEventListener('pointermove', function (ev) {
      if (!drag || (drag.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== drag.pointerId)) return;
      var dx = ev.clientX - drag.startX;
      var dy = ev.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        drag.moved = true;
        engageDragVisuals(drag);
      }
      if (drag.moved) {
        var nextX = clamp(drag.originX + dx, 8, Math.max(8, window.innerWidth - HEAD_SIZE - 8));
        var nextY = clamp(drag.originY + dy, 8, Math.max(8, window.innerHeight - HEAD_SIZE - 8));
        drag.curX = nextX;
        drag.curY = nextY;
        if (!drag.expanded) {
          var c = ensureThreadCoords(drag.thread);
          c.x = nextX;
          c.y = nextY;
        }
        var now = performance.now();
        drag.samples.push({ t: now, x: ev.clientX, y: ev.clientY });
        while (drag.samples.length > 1 && now - drag.samples[0].t > 100) drag.samples.shift();

        var hot = isNearDismiss(nextX + HEAD_SIZE / 2, nextY + HEAD_SIZE / 2) || isNearDismiss(ev.clientX, ev.clientY);
        delEl.classList.toggle('hot', hot);
        layoutChatheads();
      }
    });

    function endDrag(ev) {
      if (!drag) return;
      if (ev && drag.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== drag.pointerId) return;
      var current = drag;
      drag = null;
      if (current.holdTimer) clearTimeout(current.holdTimer);
      try {
        if (current.btn && ev && ev.pointerId !== undefined) current.btn.releasePointerCapture(ev.pointerId);
      } catch (e) { /* synthetic pointer */ }
      if (current.btn) current.btn.classList.remove('is-dragging-bubble');
      document.body.classList.remove('chathead-dragging');
      var wasHot = delEl.classList.contains('hot');
      delEl.classList.remove('on', 'hot');

      if (current.engaged || current.moved) {
        lastDragEndAt = Date.now();
        suppressNextClick = true;
        setTimeout(function () { suppressNextClick = false; }, 350);
      }

      if (!current.moved) return;

      if (wasHot) {
        dismissThread(current.thread.id);
        return;
      }

      if (current.expanded) {
        // Release outside trash zone in expanded mode: return bubble cleanly to top row
        layoutChatheads();
        return;
      }

      var vx = 0;
      var vy = 0;
      var first = current.samples[0];
      var last = current.samples[current.samples.length - 1];
      if (first && last && last.t > first.t) {
        vx = ((last.x - first.x) / (last.t - first.t)) * 1000;
        vy = ((last.y - first.y) / (last.t - first.t)) * 1000;
      }
      vx = clamp(vx, -3000, 3000);
      vy = clamp(vy, -3000, 3000);

      var c = ensureThreadCoords(current.thread);
      var projX = c.x + vx * 0.14;
      var side = (projX + HEAD_SIZE / 2 < window.innerWidth / 2) ? 'left' : 'right';
      var minY = TOP_MIN;
      var maxY = Math.max(minY, window.innerHeight - HEAD_SIZE - BOTTOM_MARGIN);
      var targetX = side === 'left' ? EDGE_MARGIN : Math.max(EDGE_MARGIN, window.innerWidth - HEAD_SIZE - EDGE_MARGIN);
      var targetY = clamp(c.y + vy * 0.08, minY, maxY);

      current.thread.pos = { side: side, yRatio: window.innerHeight > 0 ? targetY / window.innerHeight : 0.78 };
      saveState();
      springToThread(current.thread, targetX, targetY, vx, vy);
    }

    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    function renderMessages() {
      var thread = activeThread();
      var html = '<div class="chathead-msg chathead-msg--assistant">' + EW.escapeHtml(cfg.greeting) + '</div>';
      thread.messages.forEach(function (msg) {
        if (msg.role === 'user') {
          html += '<div class="chathead-msg chathead-msg--user">' + EW.escapeHtml(msg.text) + '</div>';
        } else if (msg.role === 'error') {
          html += '<div class="chathead-msg chathead-msg--error">' + EW.escapeHtml(msg.text) + '</div>';
        } else {
          html += '<div class="chathead-msg chathead-msg--assistant">' + formatReplyHtml(EW, msg.text) + '</div>';
        }
      });
      if (state.sending) {
        html += '<div class="chathead-msg chathead-msg--assistant chathead-msg--typing">' +
          '<progress class="ai-spinner ai-spinner--sm" aria-label="AI assistant is typing"></progress>' +
          '<span>Thinking…</span>' +
        '</div>';
      }
      messagesEl.innerHTML = html;
      messagesEl.scrollTop = messagesEl.scrollHeight;

      // Show starter chips only when thread has no user messages yet
      var hasUserMsg = thread.messages.some(function (m) { return m.role === 'user'; });
      chipsEl.hidden = hasUserMsg || state.sending;
      if (!chipsEl.hidden) {
        chipsEl.innerHTML = cfg.chips.map(function (prompt) {
          return '<button type="button" class="chathead-chip" data-chip>' + EW.escapeHtml(prompt) + '</button>';
        }).join('');
      }
    }

    function expand() {
      if (state.expanded) return;
      cancelAllFlights();
      state.dismissed = false;
      state.expanded = true;
      var thread = activeThread();
      thread.unread = 0;
      saveState();

      document.body.classList.add('chathead-open');
      showElement(veilEl);
      showElement(panelEl);
      renderBubbles();
      renderMessages();
      inputEl.focus();
    }

    function minimize() {
      if (!state.expanded) return;
      state.expanded = false;
      document.body.classList.remove('chathead-open');
      hideElement(veilEl);
      hideElement(panelEl);
      renderBubbles();
      var mainBtn = document.getElementById('chathead-main-btn');
      if (mainBtn) mainBtn.focus({ preventScroll: true });
    }

    async function sendMessage(rawText) {
      var text = String(rawText || '').trim();
      if (!text || state.sending) return;

      var thread = activeThread();
      var history = thread.messages
        .filter(function (m) { return m.role === 'user' || m.role === 'assistant'; })
        .slice(-8)
        .map(function (m) { return { role: m.role, text: m.text }; });

      thread.messages.push({ role: 'user', text: text });
      saveState();

      inputEl.value = '';
      inputEl.style.height = '';
      state.sending = true;
      setMascotState('thinking');
      sendBtn.disabled = true;
      sendBtn.setAttribute('aria-busy', 'true');
      messagesEl.setAttribute('aria-live', 'off');
      renderMessages();

      try {
        var reqBody = { message: text, history: history };
        if (thread.dbThreadId) reqBody.thread_id = thread.dbThreadId;
        var res = await EW.api('/ai/chat', {
          method: 'POST',
          body: reqBody
        });

        messagesEl.setAttribute('aria-live', 'polite');
        if (!res.ok) {
          thread.messages.push({
            role: 'error',
            text: res.message || 'AI assistant is currently unavailable.'
          });
          setMascotState('error', 2600);
        } else {
          var payload = res.data && (res.data.data || res.data);
          if (payload && payload.thread_id) {
            thread.dbThreadId = payload.thread_id;
          }
          var reply = (payload && payload.reply) || 'I could not generate a reply.';
          thread.messages.push({ role: 'assistant', text: reply });
          setMascotState('replying', 900, 'happy');
        }

        if (!state.expanded || state.activeId !== thread.id) {
          thread.unread = (thread.unread || 0) + 1;
        }
        saveState();
      } finally {
        state.sending = false;
        sendBtn.disabled = false;
        sendBtn.setAttribute('aria-busy', 'false');
        messagesEl.setAttribute('aria-live', 'polite');
        if (state.expanded) {
          renderMessages();
        } else {
          renderBubbles();
        }
      }
    }

    var historyOpen = false;

    function formatHistoryDate(iso) {
      if (!iso) return '';
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      var diffMs = Date.now() - d.getTime();
      var mins = Math.floor(diffMs / 60000);
      if (mins < 1) return 'Just now';
      if (mins < 60) return mins + 'm ago';
      var hrs = Math.floor(mins / 60);
      if (hrs < 24) return hrs + 'h ago';
      return d.toLocaleDateString();
    }

    function setHistoryOpen(open) {
      historyOpen = !!open;
      historyViewEl.hidden = !historyOpen;
      messagesEl.hidden = historyOpen;
      chipsEl.hidden = historyOpen;
      formEl.hidden = historyOpen;
      historyBtn.classList.toggle('is-active', historyOpen);
    }

    async function loadHistoryList() {
      historyViewEl.innerHTML = '<div class="chathead-history-empty">Loading history…</div>';
      var res = await EW.api('/ai/chat/history');
      if (!res.ok) {
        historyViewEl.innerHTML = '<div class="chathead-history-empty">Could not load history.</div>';
        return;
      }
      var items = (res.data && (res.data.data || res.data)) || [];
      if (!Array.isArray(items) || items.length === 0) {
        historyViewEl.innerHTML = '<div class="chathead-history-empty">No saved conversations yet.</div>';
        return;
      }
      historyViewEl.innerHTML = items.map(function (item) {
        var countLabel = item.message_count + ' ' + (item.message_count === 1 ? 'msg' : 'msgs');
        return (
          '<button type="button" class="chathead-history-item" data-history-id="' + EW.escapeHtml(String(item.id)) + '">' +
            '<span class="chathead-history-title">' + EW.escapeHtml(item.title || 'Untitled conversation') + '</span>' +
            '<span class="chathead-history-meta">' +
              '<span>' + EW.escapeHtml(formatHistoryDate(item.updated_at)) + '</span>' +
              '<span>' + EW.escapeHtml(countLabel) + '</span>' +
            '</span>' +
          '</button>'
        );
      }).join('');
    }

    async function resumeHistoryThread(id) {
      var res = await EW.api('/ai/chat/history/' + encodeURIComponent(id));
      if (!res.ok) return;
      var payload = res.data && (res.data.data || res.data);
      if (!payload || !payload.thread) return;
      var thread = activeThread();
      thread.dbThreadId = payload.thread.id;
      thread.messages = (payload.messages || []).map(function (m) {
        return { role: m.role, text: m.content };
      });
      thread.unread = 0;
      saveState();
      setHistoryOpen(false);
      renderMessages();
    }

    historyBtn.addEventListener('click', function () {
      if (state.sending) return;
      if (historyOpen) {
        setHistoryOpen(false);
      } else {
        setHistoryOpen(true);
        loadHistoryList();
      }
    });

    historyViewEl.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-history-id]');
      if (!btn) return;
      resumeHistoryThread(btn.getAttribute('data-history-id'));
    });

    veilEl.addEventListener('click', minimize);
    minBtn.addEventListener('click', minimize);
    clearBtn.addEventListener('click', function () {
      if (state.sending) return;
      var thread = activeThread();
      thread.dbThreadId = null;
      if (historyOpen) setHistoryOpen(false);
      thread.messages = [];
      thread.unread = 0;
      saveState();
      renderMessages();
      inputEl.focus();
    });

    restoreBtn.addEventListener('click', function () {
      state.dismissed = false;
      state.threads.forEach(function (t) {
        var edge = computeEdgeCoords(t.pos);
        state.coords[t.id] = { x: edge.x, y: edge.y, fly: 0 };
      });
      saveState();
      expand();
    });

    chipsEl.addEventListener('click', function (ev) {
      var chip = ev.target.closest('[data-chip]');
      if (!chip) return;
      sendMessage(chip.textContent);
    });

    formEl.addEventListener('submit', function (ev) {
      ev.preventDefault();
      sendMessage(inputEl.value);
    });

    inputEl.addEventListener('focus', function () {
      if (!state.sending) setMascotState('listening');
    });

    inputEl.addEventListener('blur', function () {
      if (!state.sending && root.dataset.mascotState === 'listening') {
        setMascotState('idle');
      }
    });

    inputEl.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        sendMessage(inputEl.value);
      }
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && state.expanded) {
        minimize();
      }
    });

    window.addEventListener('resize', function () {
      if (!state.expanded && !drag) {
        state.threads.forEach(function (t) {
          var edge = computeEdgeCoords(t.pos);
          var c = ensureThreadCoords(t);
          c.x = edge.x;
          c.y = edge.y;
        });
      }
      layoutChatheads();
    });

    renderBubbles();
  }

  function clearSession(userId) {
    try {
      if (userId) sessionStorage.removeItem(storageKey(userId));
    } catch (e) { /* ignore */ }
  }

  window.EcoWasteChatHead = {
    mount: mount,
    clearSession: clearSession
  };
})();
