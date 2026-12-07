(function (window) {
  'use strict';

  function buildPageWindow(totalPages, centerPage, isMobile) {
    var safeTotal = Math.max(1, totalPages);
    var maxSlots = isMobile ? 5 : 7;

    if (safeTotal <= maxSlots) {
      var all = [];
      for (var i = 1; i <= safeTotal; i++) all.push(i);
      return all;
    }

    var center = Math.max(1, Math.min(safeTotal, centerPage));
    var slots = [1];
    var range = isMobile ? 1 : 2;
    var start = Math.max(2, center - range);
    var end = Math.min(safeTotal - 1, center + range);

    if (center <= range + 2) {
      end = Math.min(safeTotal - 1, 2 + range * 2);
    } else if (center >= safeTotal - (range + 1)) {
      start = Math.max(2, safeTotal - (1 + range * 2));
    }

    if (start > 2) slots.push('...');
    for (var p = start; p <= end; p++) slots.push(p);
    if (end < safeTotal - 1) slots.push('...');
    slots.push(safeTotal);

    return slots;
  }

  function mount(container, options) {
    if (!container) return null;

    var opts = options || {};
    var currentPage = Math.max(1, Number(opts.currentPage) || 1);
    var totalPages = Math.max(1, Number(opts.totalPages) || 1);
    var totalItems = Math.max(0, Number(opts.totalItems) || 0);
    var pageSize = Math.max(1, Number(opts.pageSize) || 6);
    var onPageChange = typeof opts.onPageChange === 'function' ? opts.onPageChange : function () {};
    var scrollTarget = opts.scrollTarget || null;

    if (totalPages <= 1) {
      container.innerHTML = '';
      return {
        destroy: function () { container.innerHTML = ''; }
      };
    }

    var isMobile = window.innerWidth < 640;
    var isScrubbing = false;
    var isCancelled = false;
    var scrubbedPage = currentPage;
    var activePointerId = null;
    var pointerStart = { x: 0, y: 0 };
    var longPressTimer = null;
    var rafId = null;

    container.innerHTML = '';
    var root = document.createElement('nav');
    root.className = 'ew-fluid-pagination';
    root.setAttribute('aria-label', 'Pagination');

    var hud = document.createElement('div');
    hud.className = 'ew-fp-hud';
    hud.hidden = true;
    root.appendChild(hud);

    var bar = document.createElement('div');
    bar.className = 'ew-fp-bar';

    var prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'ew-fp-nav';
    prevBtn.setAttribute('aria-label', 'Previous page');
    prevBtn.innerHTML = '<span aria-hidden="true">&#8249;</span> Prev';
    prevBtn.disabled = currentPage <= 1;
    prevBtn.addEventListener('click', function () {
      navigateTo(currentPage - 1);
    });

    var strip = document.createElement('div');
    strip.className = 'ew-fp-strip';
    strip.setAttribute('title', 'Click a page or press and drag to scrub');

    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'ew-fp-nav';
    nextBtn.setAttribute('aria-label', 'Next page');
    nextBtn.innerHTML = 'Next <span aria-hidden="true">&#8250;</span>';
    nextBtn.disabled = currentPage >= totalPages;
    nextBtn.addEventListener('click', function () {
      navigateTo(currentPage + 1);
    });

    bar.appendChild(prevBtn);
    bar.appendChild(strip);
    bar.appendChild(nextBtn);
    root.appendChild(bar);

    var meta = document.createElement('div');
    meta.className = 'ew-fp-meta';
    var startItem = Math.min(totalItems, (currentPage - 1) * pageSize + 1);
    var endItem = Math.min(totalItems, currentPage * pageSize);
    meta.textContent = 'Showing ' + startItem + '–' + endItem + ' of ' + totalItems + ' · Page ' + currentPage + ' of ' + totalPages;
    root.appendChild(meta);

    container.appendChild(root);

    function renderSlots(centerPage) {
      strip.innerHTML = '';
      var slots = buildPageWindow(totalPages, centerPage, isMobile);
      slots.forEach(function (slot) {
        if (slot === '...') {
          var dots = document.createElement('span');
          dots.className = 'ew-fp-ellipsis';
          dots.textContent = '…';
          dots.setAttribute('aria-hidden', 'true');
          strip.appendChild(dots);
        } else {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ew-fp-page' + (slot === currentPage ? ' is-active' : '');
          btn.textContent = String(slot);
          btn.setAttribute('aria-label', 'Page ' + slot);
          if (slot === currentPage) btn.setAttribute('aria-current', 'page');
          btn.addEventListener('click', function (e) {
            if (isScrubbing) {
              e.preventDefault();
              return;
            }
            navigateTo(slot);
          });
          strip.appendChild(btn);
        }
      });
    }

    function navigateTo(targetPage) {
      var clamped = Math.max(1, Math.min(totalPages, targetPage));
      if (clamped === currentPage) return;
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      onPageChange(clamped);
      if (scrollTarget && typeof scrollTarget.getBoundingClientRect === 'function') {
        requestAnimationFrame(function () {
          var rect = scrollTarget.getBoundingClientRect();
          var currentScrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
          var targetY = Math.max(0, Math.floor(rect.top + currentScrollY - 24));
          window.scrollTo({ top: targetY, behavior: 'smooth' });
        });
      }
    }

    function calculateFromPointer(clientX) {
      var rect = strip.getBoundingClientRect();
      var padding = 16;
      var stripWidth = Math.max(1, rect.width - padding * 2);
      var relativeX = clientX - rect.left - padding;
      var ratio = Math.max(0, Math.min(1, relativeX / stripWidth));
      var target = Math.round(1 + ratio * (totalPages - 1));
      return {
        page: Math.max(1, Math.min(totalPages, target)),
        ratio: ratio,
        pixelX: Math.max(padding, Math.min(rect.width - padding, clientX - rect.left))
      };
    }

    function updateHud(pixelX, page, cancelled) {
      hud.hidden = false;
      hud.style.left = pixelX + 'px';
      hud.classList.toggle('is-cancelled', cancelled);
      if (cancelled) {
        hud.textContent = 'Release to cancel';
      } else {
        hud.textContent = 'Page ' + page + ' / ' + totalPages + ' (drag up to cancel)';
      }
    }

    function updateScrub(clientX, clientY) {
      if (!isScrubbing) return;
      var calc = calculateFromPointer(clientX);
      scrubbedPage = calc.page;
      var deltaY = clientY - pointerStart.y;
      isCancelled = deltaY <= -45;
      updateHud(calc.pixelX, scrubbedPage, isCancelled);
      renderSlots(scrubbedPage);
    }

    function endScrub(applyNavigation) {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      var wasActive = isScrubbing;
      var target = scrubbedPage;
      var cancelled = isCancelled;

      isScrubbing = false;
      isCancelled = false;
      hud.hidden = true;
      strip.classList.remove('is-scrubbing');

      if (activePointerId !== null) {
        try {
          strip.releasePointerCapture(activePointerId);
        } catch (err) {
          // Ignore if already released
        }
      }
      activePointerId = null;

      if (wasActive) {
        if (!cancelled && applyNavigation) {
          navigateTo(target);
        } else {
          scrubbedPage = currentPage;
          renderSlots(currentPage);
        }
      }
    }

    function onPointerDown(e) {
      if (totalPages <= 1) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      activePointerId = e.pointerId;
      pointerStart = { x: e.clientX, y: e.clientY };
      isCancelled = false;

      var delay = e.pointerType === 'touch' ? 280 : 200;
      var startX = e.clientX;
      var startY = e.clientY;

      longPressTimer = setTimeout(function () {
        isScrubbing = true;
        strip.classList.add('is-scrubbing');
        try {
          strip.setPointerCapture(activePointerId);
        } catch (err) {
          // Ignore if pointer capture is unavailable
        }
        updateScrub(startX, startY);
      }, delay);
    }

    function onPointerMove(e) {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      var deltaX = e.clientX - pointerStart.x;
      var deltaY = e.clientY - pointerStart.y;

      if (!isScrubbing && longPressTimer) {
        if (Math.abs(deltaY) > 9 && Math.abs(deltaY) > Math.abs(deltaX)) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
          activePointerId = null;
          return;
        }
      }

      if (isScrubbing) {
        if (rafId !== null) cancelAnimationFrame(rafId);
        var cx = e.clientX;
        var cy = e.clientY;
        rafId = requestAnimationFrame(function () {
          updateScrub(cx, cy);
        });
      }
    }

    function onPointerUp(e) {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      endScrub(true);
    }

    function onPointerCancel(e) {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      endScrub(false);
    }

    function onResize() {
      var nextMobile = window.innerWidth < 640;
      if (nextMobile !== isMobile) {
        isMobile = nextMobile;
        renderSlots(isScrubbing ? scrubbedPage : currentPage);
      }
    }

    strip.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('resize', onResize);

    renderSlots(currentPage);

    return {
      destroy: function () {
        if (longPressTimer) clearTimeout(longPressTimer);
        if (rafId !== null) cancelAnimationFrame(rafId);
        strip.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('resize', onResize);
        container.innerHTML = '';
      }
    };
  }

  window.EcoWasteFluidPagination = {
    buildPageWindow: buildPageWindow,
    mount: mount
  };
})(window);
