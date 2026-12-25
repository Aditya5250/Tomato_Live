const EARTH_RADIUS_KM = 6371;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function estimateEta({
  fromLat,
  fromLng,
  toLat,
  toLng,
  speedKmh = 25,
}) {
  const distanceKm = haversineDistanceKm(fromLat, fromLng, toLat, toLng);
  const effectiveSpeed = Math.max(speedKmh || 25, 15);
  const travelSeconds = Math.round((distanceKm / effectiveSpeed) * 3600);
  const etaSeconds = Math.max(travelSeconds, 30);
  return {
    distanceKm: Math.round(distanceKm * 100) / 100,
    etaSeconds,
    etaMinutes: Math.max(1, Math.ceil(etaSeconds / 60)),
  };
}
