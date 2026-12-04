/**
 * Port of pages/restaurant/ZoneSetup.jsx — pick the outlet location on a map, check it against active service zones
 * (zoneAPI.detectZone), save location + zoneId. The map is Google Maps JS inside an embedded WebView (the restaurant
 * app has no native maps module); search, tap-to-pin, drag marker and zone polygons work like web.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, PermissionsAndroid, Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";
import { MapPin, Navigation, Save, Search } from "lucide-react-native";
import Screen from "../src/components/ui/Screen";
import PageHeader from "../src/components/ui/PageHeader";
import Txt from "../src/components/ui/Txt";
import Spinner from "../src/components/ui/Spinner";
import { restaurantAPI, zoneAPI } from "../src/api";
import { dispatchAppEvent } from "../src/utils/events";
import { GOOGLE_MAPS_API_KEY } from "../src/config";
import { toast } from "../src/utils/toast";
import { fonts, palette, rt } from "../src/theme";

const toPath = (z) => {
  const raw = z?.coordinates || z?.polygon || z?.boundary?.coordinates?.[0] || [];
  return (Array.isArray(raw) ? raw : [])
    .map((p) => (Array.isArray(p) ? { lat: Number(p[1]), lng: Number(p[0]) } : { lat: Number(p?.latitude ?? p?.lat), lng: Number(p?.longitude ?? p?.lng) }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
};

const buildHtml = (key, zones, initial) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>html,body,#map{height:100%;margin:0;padding:0}</style></head><body><div id="map"></div>
<script>
var map, marker, geocoder, places;
var ZONES = ${JSON.stringify(zones)};
var INITIAL = ${JSON.stringify(initial)};
function post(o){ window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(o)); }
function place(lat,lng,address){
  var pos={lat:lat,lng:lng};
  if(!marker){ marker=new google.maps.Marker({position:pos,map:map,draggable:true}); marker.addListener('dragend',function(e){ pick(e.latLng.lat(),e.latLng.lng()); }); }
  else marker.setPosition(pos);
  if(address){ post({type:'pick',lat:lat,lng:lng,address:address}); return; }
  geocoder.geocode({location:pos},function(r,s){ post({type:'pick',lat:lat,lng:lng,address:(s==='OK'&&r&&r[0])?r[0].formatted_address:(lat.toFixed(6)+', '+lng.toFixed(6))}); });
}
function pick(lat,lng){ place(lat,lng,null); }
window.searchPlace=function(q){
  if(!q) return;
  geocoder.geocode({address:q,componentRestrictions:{country:'IN'}},function(r,s){
    if(s==='OK'&&r&&r[0]){ var l=r[0].geometry.location; map.setCenter(l); map.setZoom(17); place(l.lat(),l.lng(),r[0].formatted_address); }
    else post({type:'error',message:'Location not found'});
  });
};
function init(){
  var start = INITIAL || {lat:20.5937,lng:78.9629};
  map=new google.maps.Map(document.getElementById('map'),{center:start,zoom:INITIAL?16:5,mapTypeControl:true,streetViewControl:false,fullscreenControl:false,clickableIcons:false});
  geocoder=new google.maps.Geocoder();
  var bounds=new google.maps.LatLngBounds(), any=false;
  ZONES.forEach(function(z){ if(!z.path.length) return; new google.maps.Polygon({paths:z.path,map:map,strokeColor:'#10b981',strokeWeight:2,fillColor:'#10b981',fillOpacity:0.12,clickable:false}); z.path.forEach(function(p){bounds.extend(p);any=true;}); });
  if(!INITIAL && any) map.fitBounds(bounds);
  if(INITIAL) { marker=new google.maps.Marker({position:INITIAL,map:map,draggable:true}); marker.addListener('dragend',function(e){ pick(e.latLng.lat(),e.latLng.lng()); }); }
  map.addListener('click',function(e){ pick(e.latLng.lat(),e.latLng.lng()); });
  post({type:'ready'});
}
window.useCurrentLocation=function(){
  if(!navigator.geolocation){ post({type:'locError',message:'Location is not available on this device'}); return; }
  navigator.geolocation.getCurrentPosition(function(pos){ var lat=pos.coords.latitude,lng=pos.coords.longitude; map.setCenter({lat:lat,lng:lng}); map.setZoom(17); place(lat,lng,null); post({type:'locDone'}); },
    function(err){ post({type:'locError',message:(err&&err.code===1)?'Location permission denied':'Unable to get your current location'}); },
    {enableHighAccuracy:true,timeout:15000,maximumAge:0});
};
window.gm_authFailure=function(){ post({type:'mapError',message:'Google Maps key rejected'}); };
</script>
<script src="https://maps.googleapis.com/maps/api/js?key=${key}&callback=init" async defer onerror="post({type:'mapError',message:'Unable to load map'})"></script>
</body></html>`;

export default function ZoneSetupScreen() {
  const web = useRef(null);
  const [restaurant, setRestaurant] = useState(null);
  const [zones, setZones] = useState(null);
  const [mapLoading, setMapLoading] = useState(true);
  const [mapError, setMapError] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null);
  const [currentZone, setCurrentZone] = useState(null);
  const [isInZone, setIsInZone] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    restaurantAPI
      .getCurrentRestaurant({ noCache: true })
      .then((res) => setRestaurant(res?.data?.data?.restaurant || res?.data?.restaurant || {}))
      .catch(() => setRestaurant({}));
    zoneAPI
      .getPublicZones()
      .then((res) => {
        const list = res?.data?.data?.zones || res?.data?.zones || res?.data?.data || [];
        setZones((Array.isArray(list) ? list : []).map((z) => ({ id: String(z._id || z.id), name: z.name || z.zoneName || z.serviceLocation, path: toPath(z) })));
      })
      .catch(() => setZones([]));
  }, []);

  const checkZone = useCallback(async (lat, lng) => {
    try {
      setChecking(true);
      const res = await zoneAPI.detectZone(lat, lng);
      const z = res?.data?.data?.zone || res?.data?.zone;
      setCurrentZone(z || null);
      setIsInZone(Boolean(z));
    } catch {
      setCurrentZone(null);
      setIsInZone(false);
    } finally {
      setChecking(false);
    }
  }, []);

  const initial = useMemo(() => {
    const l = restaurant?.location;
    const lat = Number(l?.latitude ?? l?.coordinates?.[1]);
    const lng = Number(l?.longitude ?? l?.coordinates?.[0]);
    return Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? { lat, lng } : null;
  }, [restaurant]);

  useEffect(() => {
    if (initial && !selected) {
      setSelected({ ...initial, address: restaurant?.location?.formattedAddress || restaurant?.address || "" });
      checkZone(initial.lat, initial.lng);
    }
  }, [initial, selected, restaurant, checkZone]);

  const html = useMemo(() => (restaurant && zones ? buildHtml(GOOGLE_MAPS_API_KEY, zones, initial) : null), [restaurant, zones, initial]);

  const onMessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.type === "ready") setMapLoading(false);
    else if (m.type === "mapError") {
      setMapLoading(false);
      setMapError(m.message);
    } else if (m.type === "error") toast.error(m.message);
    else if (m.type === "locDone") setLocating(false);
    else if (m.type === "locError") {
      setLocating(false);
      toast.error(m.message);
    }
    else if (m.type === "pick") {
      setSelected({ lat: m.lat, lng: m.lng, address: m.address });
      checkZone(m.lat, m.lng);
    }
  };
  // web handleUseCurrentLocation: ask for (foreground) location, then the map centres + pins the device position
  const useCurrentLocation = async () => {
    if (locating || mapLoading || mapError) return;
    if (Platform.OS === "android") {
      const res = await PermissionsAndroid.requestMultiple([PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION, PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION]).catch(() => ({}));
      const ok = Object.values(res || {}).some((v) => v === PermissionsAndroid.RESULTS.GRANTED);
      if (!ok) return toast.error("Location permission denied. Allow location to use your current position.");
    }
    setLocating(true);
    web.current?.injectJavaScript("window.useCurrentLocation(); true;");
    setTimeout(() => setLocating(false), 20000);
    return undefined;
  };
  const doSearch = () => {
    if (!search.trim()) return;
    web.current?.injectJavaScript(`window.searchPlace(${JSON.stringify(search.trim())}); true;`);
  };

  const persist = async () => {
    try {
      setSaving(true);
      const { lat, lng, address } = selected;
      const payload = { location: { ...(restaurant?.location || {}), latitude: lat, longitude: lng, coordinates: [lng, lat], formattedAddress: address } };
      if (currentZone && (currentZone._id || currentZone.id)) payload.zoneId = currentZone._id || currentZone.id;
      const res = await restaurantAPI.updateProfile(payload);
      if (res?.data?.data?.restaurant) setRestaurant(res.data.data.restaurant);
      toast.success("Location saved successfully!");
      dispatchAppEvent("addressUpdated");
      dispatchAppEvent("restaurantProfileRefresh");
    } catch (e) {
      toast.error(e?.response?.data?.message || "Failed to save location. Please try again.");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    if (!selected) return toast.error("Please select a location on the map first");
    if (!isInZone) {
      Alert.alert("Outside service zones", "The selected location is outside all active service zones. Your restaurant may not receive orders in this location. Do you still want to save?", [
        { text: "Cancel", style: "cancel" },
        { text: "Save anyway", onPress: persist },
      ]);
      return undefined;
    }
    persist();
    return undefined;
  };

  return (
    <Screen bg={palette.gray50} edges={["top", "bottom"]}>
      <PageHeader title="Zone Setup" subtitle="Set your restaurant location on the map" />
      <View style={{ padding: 12, gap: 10 }}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={styles.search}>
            <Search size={18} color={palette.gray400} />
            <TextInput value={search} onChangeText={setSearch} onSubmitEditing={doSearch} returnKeyType="search" placeholder="Search for your restaurant location..." placeholderTextColor={palette.gray400} style={styles.searchInput} />
          </View>
          <Pressable disabled={locating || mapLoading} onPress={useCurrentLocation} style={[styles.locBtn, (locating || mapLoading) && { opacity: 0.5 }]} accessibilityLabel="Use current location">
            {locating ? <Spinner color={palette.white} /> : <Navigation size={18} color={palette.white} />}
          </Pressable>
          <Pressable disabled={!selected || saving} onPress={save} style={[styles.saveBtn, (!selected || saving) && { opacity: 0.5 }]}>
            {saving ? <Spinner color={palette.white} /> : <Save size={16} color={palette.white} />}
            <Txt weight={600} style={{ color: palette.white, fontSize: 13 }}>{saving ? "Saving..." : "Save"}</Txt>
          </Pressable>
        </View>
        {selected ? (
          <View style={styles.selected}>
            <Txt style={{ fontSize: 12, color: "#1e3a8a" }} numberOfLines={2}>
              <Txt weight={700} style={{ fontSize: 12, color: "#1e3a8a" }}>Selected Location: </Txt>
              {selected.address}
            </Txt>
            <Txt style={{ fontSize: 11, color: "#1d4ed8", marginTop: 2 }}>Coordinates: {selected.lat.toFixed(6)}, {selected.lng.toFixed(6)}</Txt>
          </View>
        ) : null}
        {selected ? (
          <View style={[styles.zone, isInZone ? { backgroundColor: "#f0fdf4", borderColor: "#bbf7d0" } : { backgroundColor: "#fef2f2", borderColor: "#fecaca" }]}>
            <View style={[styles.zoneIcon, { backgroundColor: isInZone ? "#dcfce7" : "#fee2e2" }]}>
              <MapPin size={18} color={isInZone ? palette.green600 : palette.red600} />
            </View>
            <View style={{ flex: 1 }}>
              <Txt weight={700} style={{ fontSize: 13, color: isInZone ? "#14532d" : "#7f1d1d" }}>{checking ? "Checking service zone..." : isInZone ? `Operating in ${currentZone?.name || "Service Zone"}` : "Outside Service Area"}</Txt>
              <Txt style={{ fontSize: 11, color: isInZone ? "#15803d" : "#b91c1c" }}>{isInZone ? "Your selected location is within a serviced area. You can proceed with this setup." : "Orders cannot be placed from this location as it's outside all active zones."}</Txt>
            </View>
            {checking ? <Spinner color={palette.gray500} /> : null}
          </View>
        ) : (
          <Txt style={{ fontSize: 12, color: palette.gray500 }}>Tap the map, search, or use your current location to place your outlet pin. Drag the pin to adjust.</Txt>
        )}
      </View>
      <View style={styles.mapWrap}>
        {html && !mapError ? (
          <WebView ref={web} originWhitelist={["*"]} source={{ html, baseUrl: "https://jharkhandrasoi.com" }} onMessage={onMessage} javaScriptEnabled domStorageEnabled geolocationEnabled style={{ flex: 1 }} onError={() => setMapError("Unable to load map")} />
        ) : null}
        {mapLoading && !mapError ? (
          <View style={styles.overlay}>
            <Spinner color={rt.primary} />
            <Txt weight={600} style={{ fontSize: 13, color: palette.gray700, marginTop: 8 }}>Loading map...</Txt>
          </View>
        ) : null}
        {mapError ? (
          <View style={styles.overlay}>
            <Txt weight={700} style={{ fontSize: 14, color: palette.red600 }}>Unable to load map</Txt>
            <Txt style={{ fontSize: 12, color: palette.gray500, marginTop: 4 }}>{mapError}</Txt>
          </View>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  search: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, height: 46, borderRadius: 12, borderWidth: 1, borderColor: palette.gray200, backgroundColor: palette.white, paddingHorizontal: 12 },
  searchInput: { flex: 1, fontFamily: fonts.regular, fontSize: 13, color: palette.gray900, paddingVertical: 0 },
  locBtn: { width: 46, height: 46, borderRadius: 12, backgroundColor: palette.blue600, alignItems: "center", justifyContent: "center" },
  saveBtn: { flexDirection: "row", alignItems: "center", gap: 6, height: 46, paddingHorizontal: 14, borderRadius: 12, backgroundColor: palette.green600 },
  selected: { padding: 10, borderRadius: 10, backgroundColor: "#eff6ff", borderWidth: 1, borderColor: "#bfdbfe" },
  zone: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 10, borderWidth: 1 },
  zoneIcon: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  mapWrap: { flex: 1, marginHorizontal: 12, marginBottom: 12, borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: palette.gray200, backgroundColor: palette.gray100 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: palette.gray100 },
});
