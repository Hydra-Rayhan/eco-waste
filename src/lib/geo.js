// Geographic helpers and coordinates for all 64 districts of Bangladesh.

const DISTRICT_COORDS = {
  // Barishal Division
  barguna: [22.1591, 90.1262],
  barishal: [22.7010, 90.3535],
  bhola: [22.6859, 90.6482],
  jhalokati: [22.6406, 90.1987],
  patuakhali: [22.3596, 90.3299],
  pirojpur: [22.5841, 89.9720],

  // Chattogram Division
  bandarban: [22.1953, 92.2184],
  brahmanbaria: [23.9571, 91.1119],
  chandpur: [23.2333, 90.6713],
  chattogram: [22.3569, 91.7832],
  cumilla: [23.4607, 91.1809],
  "cox's bazar": [21.4272, 92.0058],
  feni: [23.0159, 91.3976],
  khagrachhari: [23.1193, 91.9847],
  lakshmipur: [22.9425, 90.8412],
  noakhali: [22.8696, 91.0994],
  rangamati: [22.6533, 92.1789],

  // Dhaka Division
  dhaka: [23.8103, 90.4125],
  faridpur: [23.6071, 89.8429],
  gazipur: [23.9999, 90.4203],
  gopalganj: [23.0051, 89.8266],
  kishoreganj: [24.4449, 90.7766],
  madaripur: [23.1641, 90.1897],
  manikganj: [23.8644, 90.0047],
  munshiganj: [23.5422, 90.5305],
  narayanganj: [23.6238, 90.5000],
  narsingdi: [23.9322, 90.7154],
  rajbari: [23.7574, 89.6445],
  shariatpur: [23.2423, 90.4348],
  tangail: [24.2513, 89.9167],

  // Khulna Division
  bagerhat: [22.6516, 89.7859],
  chuadanga: [23.6402, 88.8418],
  jashore: [23.1664, 89.2081],
  jhenaidah: [23.5448, 89.1539],
  khulna: [22.8456, 89.5403],
  kushtia: [23.9013, 89.1205],
  magura: [23.4873, 89.4199],
  meherpur: [23.7622, 88.6318],
  narail: [23.1725, 89.5127],
  satkhira: [22.7185, 89.0705],

  // Mymensingh Division
  jamalpur: [24.9375, 89.9378],
  mymensingh: [24.7471, 90.4203],
  netrokona: [24.8710, 90.7279],
  sherpur: [25.0205, 90.0153],

  // Rajshahi Division
  bogura: [24.8465, 89.3773],
  joypurhat: [25.0968, 89.0227],
  naogaon: [24.7936, 88.9318],
  natore: [24.4206, 89.0003],
  'chapai nawabganj': [24.5965, 88.2775],
  pabna: [24.0063, 89.2372],
  rajshahi: [24.3745, 88.6042],
  sirajganj: [24.4534, 89.7007],

  // Rangpur Division
  dinajpur: [25.6217, 88.6355],
  gaibandha: [25.3288, 89.5281],
  kurigram: [25.8054, 89.6362],
  lalmonirhat: [25.9923, 89.2847],
  nilphamari: [25.9318, 88.8560],
  panchagarh: [26.3411, 88.5542],
  rangpur: [25.7439, 89.2752],
  thakurgaon: [26.0337, 88.4617],

  // Sylhet Division
  habiganj: [24.3749, 91.4155],
  moulvibazar: [24.4829, 91.7774],
  sunamganj: [25.0658, 91.3950],
  sylhet: [24.8949, 91.8687],
};

function districtCoords(name) {
  if (!name) return null;
  const pair = DISTRICT_COORDS[String(name).trim().toLowerCase()];
  return pair ? { latitude: pair[0], longitude: pair[1] } : null;
}

/** Parses an optional lat/lng pair. Returns { provided, valid, latitude, longitude }. */
function parseCoords(latRaw, lngRaw) {
  const hasLat = latRaw !== undefined && latRaw !== null && latRaw !== '';
  const hasLng = lngRaw !== undefined && lngRaw !== null && lngRaw !== '';
  if (!hasLat && !hasLng) {
    return { provided: false, valid: true, latitude: null, longitude: null };
  }
  if (hasLat !== hasLng) {
    return { provided: true, valid: false, latitude: null, longitude: null };
  }
  const latitude = Number(latRaw);
  const longitude = Number(lngRaw);
  const valid =
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180;
  return {
    provided: true,
    valid,
    latitude: valid ? latitude : null,
    longitude: valid ? longitude : null,
  };
}

/** Great-circle distance between two coordinates in kilometers, rounded to 2 decimal places. */
function haversineKm(lat1, lon1, lat2, lon2) {
  if (
    lat1 === null || lat1 === undefined ||
    lon1 === null || lon1 === undefined ||
    lat2 === null || lat2 === undefined ||
    lon2 === null || lon2 === undefined
  ) {
    return null;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(Number(lat2) - Number(lat1));
  const dLon = toRad(Number(lon2) - Number(lon1));
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(R * c * 100) / 100;
}

/** Finds the closest district row from a list of { id, name } using DISTRICT_COORDS. */
function findNearestDistrict(lat, lng, districtRows) {
  let best = null;
  let bestKm = Infinity;
  for (const row of districtRows) {
    const coords = districtCoords(row.name);
    if (!coords) continue;
    const km = haversineKm(lat, lng, coords.latitude, coords.longitude);
    if (km !== null && km < bestKm) {
      bestKm = km;
      best = row;
    }
  }
  return best;
}

module.exports = {
  DISTRICT_COORDS,
  districtCoords,
  parseCoords,
  haversineKm,
  findNearestDistrict,
};
