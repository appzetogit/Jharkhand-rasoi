/**
 * Port of DeliveryV2/components/map/LiveMap.jsx on react-native-maps (Google provider):
 * rider marker (heading), restaurant / customer markers, road route to the current target via Google Routes API
 * (one request per target, again only when the rider leaves the route), follow-rider camera.
 * The line is trimmed behind the rider. While no road route could be loaded: dashed straight line + retry.
 * onPolylineReceived(encoded | null) lets the home screen forward the route to the customer tracking map.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import { Bike, Store, MapPin } from "lucide-react-native";
import { ANDROID_CERT_SHA1, ANDROID_PACKAGE, GOOGLE_MAPS_API_KEY } from "../config";
import { useDeliveryStore } from "./store";
import { getHaversineDistance, parseLatLng } from "./orderUtils";
import { decodePolyline, remainingRoute, snapToRoute } from "./routeUtils";
import { palette } from "../theme";

const OFF_ROUTE_M = 60;
const REROUTE_MIN_MS = 10000;
const RETRY_MS = 10000;
const REQUEST_TIMEOUT_MS = 12000;

/** Road route between two { lat, lng } points → encoded polyline. Throws when Google returns no route. */
async function fetchRoadRoute(from, to) {
  if (!GOOGLE_MAPS_API_KEY) throw new Error("Google Maps key missing");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    // Routes API (enabled on the key; legacy Directions API is not). X-Android-* headers let an Android-app-restricted key work.
    const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_MAPS_API_KEY,
        "X-Goog-FieldMask": "routes.polyline.encodedPolyline",
        "X-Android-Package": ANDROID_PACKAGE,
        ...(ANDROID_CERT_SHA1 ? { "X-Android-Cert": ANDROID_CERT_SHA1 } : {}),
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
        destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
        travelMode: "DRIVE",
        polylineQuality: "HIGH_QUALITY", // follows road bends when zoomed in; the default is a coarse overview
      }),
    });
    const json = await res.json();
    const encoded = json?.routes?.[0]?.polyline?.encodedPolyline;
    if (!encoded) throw new Error(json?.error?.message || "No route found");
    return encoded;
  } finally {
    clearTimeout(timer);
  }
}

const LiveMap = forwardRef(function LiveMap({ onPolylineReceived, onMapPress }, ref) {
  const mapRef = useRef(null);
  const riderLocation = useDeliveryStore((s) => s.riderLocation);
  const activeOrder = useDeliveryStore((s) => s.activeOrder);
  const tripStatus = useDeliveryStore((s) => s.tripStatus);
  const [route, setRoute] = useState(null); // { key, points } — road route for target `key`
  const [failedKey, setFailedKey] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const [follow, setFollow] = useState(true);
  const requestRef = useRef({ key: "", id: 0, loading: false, at: 0, from: null });
  const retryTimer = useRef(null);
  const onPolylineRef = useRef(onPolylineReceived);
  useEffect(() => {
    onPolylineRef.current = onPolylineReceived;
  }, [onPolylineReceived]);

  const restaurant = useMemo(() => parseLatLng(activeOrder?.restaurantLocation) || parseLatLng(activeOrder?.restaurantId?.location), [activeOrder]);
  const customer = useMemo(() => parseLatLng(activeOrder?.customerLocation) || parseLatLng(activeOrder?.deliveryAddress?.location) || parseLatLng(activeOrder?.deliveryAddress), [activeOrder]);
  const target = ["PICKED_UP", "REACHED_DROP"].includes(tripStatus) ? customer : ["PICKING_UP", "REACHED_PICKUP"].includes(tripStatus) ? restaurant : null;
  const targetKey = target ? `${target.lat},${target.lng}` : "";

  useImperativeHandle(ref, () => ({
    recenter: () => {
      setFollow(true);
      if (riderLocation) mapRef.current?.animateCamera({ center: { latitude: riderLocation.lat, longitude: riderLocation.lng }, zoom: 16 }, { duration: 400 });
    },
    focus: (p) => p && mapRef.current?.animateCamera({ center: { latitude: p.lat, longitude: p.lng }, zoom: 16 }, { duration: 400 }),
    zoomBy: async (d) => {
      const cam = await mapRef.current?.getCamera();
      if (cam) mapRef.current?.animateCamera({ zoom: Math.max(8, Math.min(20, (cam.zoom || 15) + d)) }, { duration: 200 });
    },
  }));

  // follow rider
  useEffect(() => {
    if (follow && riderLocation) mapRef.current?.animateCamera({ center: { latitude: riderLocation.lat, longitude: riderLocation.lng } }, { duration: 500 });
  }, [riderLocation, follow]);

  // New target (or trip over): drop the old line and any request still running for it.
  useEffect(() => {
    requestRef.current = { key: targetKey, id: requestRef.current.id + 1, loading: false, at: 0, from: null };
    setRoute(null);
    setFailedKey("");
    onPolylineRef.current?.(null);
    return () => {
      requestRef.current.id += 1;
      clearTimeout(retryTimer.current);
    };
  }, [targetKey]);

  // Load the road route. GPS fixes arrive every few seconds, so a fix must never cancel a request in progress.
  useEffect(() => {
    const req = requestRef.current;
    if (!riderLocation || !target || req.loading) return;
    const now = Date.now();
    if (route?.key === targetKey) {
      if (now - req.at < REROUTE_MIN_MS) return;
      if (snapToRoute(route.points, riderLocation).distance <= OFF_ROUTE_M) return;
      // e.g. parked inside a compound away from any road: asking again from the same spot gives the same route
      if (req.from && getHaversineDistance(req.from.lat, req.from.lng, riderLocation.lat, riderLocation.lng) < OFF_ROUTE_M) return;
    } else if (req.at && now - req.at < RETRY_MS) return;

    const id = ++req.id;
    req.loading = true;
    req.at = now;
    req.from = { lat: riderLocation.lat, lng: riderLocation.lng };
    const isFirst = route?.key !== targetKey;
    fetchRoadRoute(riderLocation, target)
      .then((encoded) => {
        if (requestRef.current.id !== id) return;
        const points = decodePolyline(encoded);
        if (points.length < 2) throw new Error("Empty route");
        req.loading = false;
        setFailedKey("");
        setRoute({ key: targetKey, points });
        onPolylineRef.current?.(encoded);
        // show the whole route once per target; after that the camera follows the rider at that zoom
        if (isFirst) mapRef.current?.fitToCoordinates(points, { edgePadding: { top: 110, right: 50, bottom: 260, left: 50 }, animated: true });
      })
      .catch((e) => {
        if (requestRef.current.id !== id) return;
        console.warn("[LiveMap] route failed:", e?.message);
        req.loading = false;
        req.at = Date.now();
        setFailedKey(targetKey);
        // a parked rider gets no new GPS fix, so retry on a timer
        clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(() => setRetryTick((t) => t + 1), RETRY_MS + 100);
      });
  }, [riderLocation, target, targetKey, route, retryTick]);

  const roadLine = useMemo(() => (route && route.key === targetKey ? remainingRoute(route.points, riderLocation) : []), [route, targetKey, riderLocation]);
  const fallbackLine =
    !roadLine.length && targetKey && failedKey === targetKey && riderLocation
      ? [
          { latitude: riderLocation.lat, longitude: riderLocation.lng },
          { latitude: target.lat, longitude: target.lng },
        ]
      : [];

  const initial = riderLocation || restaurant || { lat: 23.3441, lng: 85.3096 };
  return (
    <View style={StyleSheet.absoluteFill}>
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        userInterfaceStyle="light"
        style={StyleSheet.absoluteFill}
        initialRegion={{ latitude: initial.lat, longitude: initial.lng, latitudeDelta: 0.02, longitudeDelta: 0.02 }}
        showsCompass={false}
        toolbarEnabled={false}
        showsMyLocationButton={false}
        onPanDrag={() => setFollow(false)}
        onPress={onMapPress}
      >
        {roadLine.length > 1 ? <Polyline key="road" coordinates={roadLine} strokeColor="#2563EB" strokeWidth={6} zIndex={5} /> : null}
        {fallbackLine.length > 1 ? <Polyline key="fallback" coordinates={fallbackLine} strokeColor="#93C5FD" strokeWidth={4} lineDashPattern={[12, 10]} zIndex={4} /> : null}
        {restaurant ? (
          <Marker coordinate={{ latitude: restaurant.lat, longitude: restaurant.lng }} anchor={{ x: 0.5, y: 1 }} tracksViewChanges={false}>
            <View style={[styles.pin, { backgroundColor: "#ea580c" }]}>
              <Store size={16} color={palette.white} />
            </View>
          </Marker>
        ) : null}
        {customer ? (
          <Marker coordinate={{ latitude: customer.lat, longitude: customer.lng }} anchor={{ x: 0.5, y: 1 }} tracksViewChanges={false}>
            <View style={[styles.pin, { backgroundColor: "#16a34a" }]}>
              <MapPin size={16} color={palette.white} />
            </View>
          </Marker>
        ) : null}
        {riderLocation ? (
          <Marker coordinate={{ latitude: riderLocation.lat, longitude: riderLocation.lng }} anchor={{ x: 0.5, y: 0.5 }} flat rotation={riderLocation.heading || 0} tracksViewChanges={false}>
            <View style={styles.rider}>
              <Bike size={18} color={palette.white} />
            </View>
          </Marker>
        ) : null}
      </MapView>
    </View>
  );
});

export default LiveMap;

const styles = StyleSheet.create({
  pin: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: palette.white, elevation: 4 },
  rider: { width: 36, height: 36, borderRadius: 18, backgroundColor: "#111827", alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: palette.white, elevation: 6 },
});
