/* Shared Leaflet location picker, reverse geocoder, and distance helpers for EcoWaste. */
(function () {
  'use strict';

  function haversineKm(lat1, lon1, lat2, lon2) {
    if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
    var toRad = function (deg) { return (deg * Math.PI) / 180; };
    var R = 6371;
    var dLat = toRad(Number(lat2) - Number(lat1));
    var dLon = toRad(Number(lon2) - Number(lon1));
    var a =
      Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) * Math.pow(Math.sin(dLon / 2), 2);
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
    return Math.round(R * c * 100) / 100;
  }

  function formatDistance(km) {
    if (km === null || km === undefined || !Number.isFinite(Number(km))) return '';
    var val = Number(km);
    if (val < 1) return Math.max(10, Math.round(val * 1000)) + ' m away';
    return val.toFixed(1) + ' km away';
  }

  function shortPlaceName(data) {
    if (!data) return '';
    var a = data.address || {};
    var parts = [];
    var houseRoad = [a.house_number, a.road].filter(Boolean).join(' ').trim();
    if (houseRoad) parts.push(houseRoad);
    var area = a.neighbourhood || a.suburb || a.quarter || a.village || a.town || a.city_district;
    if (area && parts.indexOf(area) === -1) parts.push(area);
    var city = a.city || a.state_district || a.county;
    if (city && parts.indexOf(city) === -1) parts.push(city);
    var label = parts.join(', ').trim();
    if (!label && data.display_name) label = String(data.display_name);
    return label.slice(0, 255);
  }

  async function reverseGeocode(lat, lng) {
    try {
      var url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' +
        encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng);
      var res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      var data = await res.json();
      return {
        shortName: shortPlaceName(data),
        displayName: data && data.display_name ? String(data.display_name).slice(0, 255) : '',
        raw: data
      };
    } catch (err) {
      return null;
    }
  }

  async function searchAddress(query, contextName) {
    var q = String(query || '').trim();
    if (!q) return null;
    var ctx = String(contextName || '').trim();
    var searchQuery = ctx && !q.toLowerCase().includes(ctx.toLowerCase()) ? (q + ', ' + ctx) : q;
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=bd&q=' + encodeURIComponent(searchQuery);
    var res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    var rows = await res.json();
    if (!rows || !rows[0]) return null;
    return {
      latitude: Number(rows[0].lat),
      longitude: Number(rows[0].lon),
      displayName: String(rows[0].display_name || '').slice(0, 255)
    };
  }

  function findNearestDistrict(lat, lng, divisions) {
    var best = null;
    var bestKm = Infinity;
    (divisions || []).forEach(function (div) {
      (div.districts || []).forEach(function (d) {
        if (d.latitude == null || d.longitude == null) return;
        var km = haversineKm(lat, lng, d.latitude, d.longitude);
        if (km !== null && km < bestKm) {
          bestKm = km;
          best = d;
        }
      });
    });
    return best;
  }

  function createPicker(opts) {
    var EW = window.EcoWaste || {};
    var addressInput = opts.addressInput;
    var latInput = opts.latInput;
    var lngInput = opts.lngInput;
    var coordsEl = opts.coordsEl;
    var clearBtn = opts.clearBtn;
    var mapEl = opts.mapEl;
    var findBtn = opts.findBtn;
    var geoBtn = opts.geoBtn;
    var contextName = opts.searchContextName || '';
    var defaultPrompt = opts.emptyText || 'Click map to drop exact pin';

    var map = null;
    var marker = null;
    var currentPin = null;

    if (addressInput) {
      addressInput.addEventListener('input', function () {
        addressInput.dataset.autofilled = '0';
      });
    }

    function updateCoordsUI(lat, lng, label) {
      if (lat == null || lng == null) {
        currentPin = null;
        if (latInput) latInput.value = '';
        if (lngInput) lngInput.value = '';
        if (coordsEl) {
          coordsEl.textContent = defaultPrompt;
          coordsEl.classList.remove('has-pin');
        }
        if (clearBtn) clearBtn.hidden = true;
        return;
      }
      currentPin = { latitude: Number(lat), longitude: Number(lng) };
      var latFixed = currentPin.latitude.toFixed(5);
      var lngFixed = currentPin.longitude.toFixed(5);
      if (latInput) latInput.value = String(lat);
      if (lngInput) lngInput.value = String(lng);
      if (coordsEl) {
        coordsEl.textContent = label ? (label + ' (' + latFixed + ', ' + lngFixed + ')') : ('Pin: ' + latFixed + ', ' + lngFixed);
        coordsEl.classList.add('has-pin');
      }
      if (clearBtn) clearBtn.hidden = false;
    }

    async function doReverse(lat, lng) {
      var info = await reverseGeocode(lat, lng);
      if (!info) return;
      var text = info.shortName || info.displayName;
      if (text && addressInput && (!addressInput.value.trim() || addressInput.dataset.autofilled === '1')) {
        addressInput.value = text;
        addressInput.dataset.autofilled = '1';
      }
      if (currentPin && Math.abs(currentPin.latitude - lat) < 1e-6 && Math.abs(currentPin.longitude - lng) < 1e-6) {
        updateCoordsUI(lat, lng, info.shortName ? info.shortName.split(',')[0] : '');
      }
      if (typeof opts.onPinChange === 'function') {
        opts.onPinChange({ latitude: lat, longitude: lng, place: info });
      }
    }

    function setPin(lat, lng, pinOpts) {
      var pOpts = pinOpts || {};
      updateCoordsUI(lat, lng);
      if (map && window.L) {
        if (!marker) {
          marker = window.L.marker([lat, lng], { draggable: true }).addTo(map);
          marker.on('dragend', function () {
            var pos = marker.getLatLng();
            updateCoordsUI(pos.lat, pos.lng);
            if (typeof opts.onPinChange === 'function') {
              opts.onPinChange({ latitude: pos.lat, longitude: pos.lng, place: null });
            }
            doReverse(pos.lat, pos.lng);
          });
        } else {
          marker.setLatLng([lat, lng]);
        }
        if (pOpts.pan !== false) {
          map.setView([lat, lng], Math.max(map.getZoom(), 15));
        }
      }
      if (typeof opts.onPinChange === 'function') {
        opts.onPinChange({ latitude: lat, longitude: lng, place: null });
      }
      if (pOpts.reverse !== false) {
        doReverse(lat, lng);
      }
    }

    function clearPin() {
      updateCoordsUI(null, null);
      if (marker && map) {
        map.removeLayer(marker);
        marker = null;
      }
      if (typeof opts.onPinChange === 'function') {
        opts.onPinChange(null);
      }
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', clearPin);
    }

    if (mapEl) {
      if (window.L) {
        var center = opts.initialCenter || [23.8103, 90.4125];
        map = window.L.map(mapEl, { scrollWheelZoom: false }).setView(center, opts.initialZoom || 13);
        window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap contributors'
        }).addTo(map);
        map.on('click', function (e) {
          setPin(e.latlng.lat, e.latlng.lng, { pan: false, reverse: true });
        });
      } else {
        mapEl.innerHTML = '<div class="location-map-fallback">Map tiles unavailable offline. Enter your address or click <strong>Use my location</strong> to attach GPS coordinates.</div>';
      }
    }

    if (findBtn && addressInput) {
      findBtn.addEventListener('click', async function () {
        var q = addressInput.value.trim();
        if (!q) {
          addressInput.focus();
          return;
        }
        findBtn.disabled = true;
        var prev = findBtn.textContent;
        findBtn.textContent = 'Finding…';
        try {
          var hit = await searchAddress(q, contextName);
          if (hit) {
            setPin(hit.latitude, hit.longitude, { pan: true, reverse: false });
          } else if (EW.showToast) {
            EW.showToast('warn', 'Could not find that address on the map. Click the map to drop a pin manually.');
          }
        } catch (err) {
          if (EW.showToast) EW.showToast('warn', 'Address lookup unavailable right now. Click the map to drop a pin manually.');
        } finally {
          findBtn.disabled = false;
          findBtn.textContent = prev;
        }
      });
    }

    if (geoBtn) {
      geoBtn.addEventListener('click', function () {
        if (!navigator.geolocation) {
          if (EW.showToast) EW.showToast('error', 'Location services are not supported in this browser.');
          return;
        }
        geoBtn.disabled = true;
        if (coordsEl) coordsEl.textContent = 'Getting GPS location…';
        navigator.geolocation.getCurrentPosition(
          function (pos) {
            geoBtn.disabled = false;
            setPin(pos.coords.latitude, pos.coords.longitude, { pan: true, reverse: true });
          },
          function () {
            geoBtn.disabled = false;
            if (currentPin) updateCoordsUI(currentPin.latitude, currentPin.longitude);
            else updateCoordsUI(null, null);
            if (EW.showToast) EW.showToast('warn', 'Could not access your GPS location. Tap the map to place a pin.');
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
        );
      });
    }

    if (opts.initialPin && opts.initialPin.latitude != null && opts.initialPin.longitude != null) {
      setPin(opts.initialPin.latitude, opts.initialPin.longitude, { pan: true, reverse: false });
    }

    return {
      setPin: setPin,
      clearPin: clearPin,
      setSearchContext: function (name) { contextName = name || ''; },
      setCenter: function (lat, lng, zoom) {
        if (map && !marker) map.setView([lat, lng], zoom || 13);
      },
      invalidateSize: function () {
        if (map) setTimeout(function () { map.invalidateSize(); }, 50);
      },
      getPin: function () { return currentPin; }
    };
  }

  function renderPreviewMap(container, opts) {
    if (!container || opts.lat == null || opts.lng == null) return null;
    if (!window.L) {
      container.innerHTML = '<div class="location-map-fallback">Pin: ' + Number(opts.lat).toFixed(5) + ', ' + Number(opts.lng).toFixed(5) + '</div>';
      return null;
    }
    var map = window.L.map(container, { scrollWheelZoom: false }).setView([opts.lat, opts.lng], 15);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);

    var targetMarker = window.L.marker([opts.lat, opts.lng]).addTo(map);
    if (opts.label) targetMarker.bindPopup(opts.label).openPopup();

    if (opts.originLat != null && opts.originLng != null) {
      var originCircle = window.L.circleMarker([opts.originLat, opts.originLng], {
        radius: 8,
        color: '#2563eb',
        fillColor: '#3b82f6',
        fillOpacity: 0.9,
        weight: 2
      }).addTo(map);
      originCircle.bindPopup(opts.originLabel || 'Your location');
      window.L.polyline(
        [[opts.originLat, opts.originLng], [opts.lat, opts.lng]],
        { color: '#16a34a', weight: 2, dashArray: '6 6', opacity: 0.85 }
      ).addTo(map);
      var bounds = window.L.latLngBounds([[opts.originLat, opts.originLng], [opts.lat, opts.lng]]);
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    }
    return map;
  }

  window.EcoWasteLocation = {
    haversineKm: haversineKm,
    formatDistance: formatDistance,
    shortPlaceName: shortPlaceName,
    reverseGeocode: reverseGeocode,
    searchAddress: searchAddress,
    findNearestDistrict: findNearestDistrict,
    createPicker: createPicker,
    renderPreviewMap: renderPreviewMap
  };
})();
