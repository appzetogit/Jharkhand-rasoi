/** Route geometry for the rider map. Points are { latitude, longitude } (react-native-maps shape). */
export function decodePolyline(encoded) {
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let b;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    points.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return points;
}

const M_PER_DEG = 111320;

/** Closest point ON the route line (not just its vertices) to `pos` { lat, lng }: { index of segment start, point, distance in m }. */
export function snapToRoute(points, pos) {
  const kx = M_PER_DEG * Math.cos((pos.lat * Math.PI) / 180);
  let best = { index: 0, point: points[0], distance: Infinity };
  for (let i = 0; i < points.length - 1; i++) {
    const ax = (points[i].longitude - pos.lng) * kx;
    const ay = (points[i].latitude - pos.lat) * M_PER_DEG;
    const dx = (points[i + 1].longitude - points[i].longitude) * kx;
    const dy = (points[i + 1].latitude - points[i].latitude) * M_PER_DEG;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const distance = Math.hypot(ax + t * dx, ay + t * dy);
    if (distance < best.distance) {
      best = {
        index: i,
        distance,
        point: {
          latitude: points[i].latitude + t * (points[i + 1].latitude - points[i].latitude),
          longitude: points[i].longitude + t * (points[i + 1].longitude - points[i].longitude),
        },
      };
    }
  }
  return best;
}

/** The part of the route still ahead of the rider. */
export function remainingRoute(points, pos) {
  if (!pos || points.length < 2) return points;
  const { index, point } = snapToRoute(points, pos);
  return [{ latitude: pos.lat, longitude: pos.lng }, point, ...points.slice(index + 1)];
}
