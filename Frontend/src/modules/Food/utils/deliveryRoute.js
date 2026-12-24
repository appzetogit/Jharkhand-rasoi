/**
 * Google Maps driving directions from the outlet to the customer (Google draws the route line).
 * Returns null when the order has no customer pin. Without outlet coordinates Google Maps
 * starts from the device's current location.
 */
const toLatLng = (coordinates) => {
  if (!Array.isArray(coordinates) || coordinates.length !== 2) return null;
  const [lng, lat] = coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return `${lat},${lng}`;
};

export const getDeliveryRouteUrl = (order) => {
  const drop = toLatLng(order?.deliveryAddress?.location?.coordinates);
  if (!drop) return null;
  const outlet = toLatLng((order.restaurantLocation || order.restaurantId?.location)?.coordinates);
  const origin = outlet ? `&origin=${encodeURIComponent(outlet)}` : "";
  return `https://www.google.com/maps/dir/?api=1${origin}&destination=${encodeURIComponent(drop)}&travelmode=driving`;
};
