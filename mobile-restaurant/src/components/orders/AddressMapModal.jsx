/** Full-screen map to pick a delivery spot: search, tap or drag the pin. Google Maps JS in a WebView, like Zone Setup. */
import React, { useMemo, useRef, useState } from "react";
import { Modal, StyleSheet, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";
import { Search } from "lucide-react-native";
import Screen from "../ui/Screen";
import PageHeader from "../ui/PageHeader";
import Button from "../ui/Button";
import Spinner from "../ui/Spinner";
import Txt from "../ui/Txt";
import { GOOGLE_MAPS_API_KEY } from "../../config";
import { toast } from "../../utils/toast";
import { fonts, palette, rt } from "../../theme";

const buildHtml = (key, start, hasPin) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>html,body,#map{height:100%;margin:0;padding:0}</style></head><body><div id="map"></div>
<script>
var map, marker, geocoder;
function post(o){ window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(o)); }
function part(r,type){ var c=((r&&r.address_components)||[]).filter(function(x){ return x.types.indexOf(type)>-1; })[0]; return c?c.long_name:''; }
function send(lat,lng,r){ post({type:'pick',lat:lat,lng:lng,address:r?r.formatted_address:'',city:part(r,'locality'),state:part(r,'administrative_area_level_1'),zipCode:part(r,'postal_code')}); }
function pick(lat,lng,known){
  marker.setPosition({lat:lat,lng:lng}); marker.setVisible(true);
  if(known){ send(lat,lng,known); return; }
  geocoder.geocode({location:{lat:lat,lng:lng}},function(r,s){ send(lat,lng,s==='OK'&&r?r[0]:null); });
}
window.searchPlace=function(q){
  geocoder.geocode({address:q,bounds:map.getBounds(),componentRestrictions:{country:'IN'}},function(r,s){
    if(s==='OK'&&r&&r[0]){ var l=r[0].geometry.location; map.setCenter(l); map.setZoom(17); pick(l.lat(),l.lng(),r[0]); }
    else post({type:'error',message:'Location not found'});
  });
};
function init(){
  var start=${JSON.stringify(start)};
  map=new google.maps.Map(document.getElementById('map'),{center:start,zoom:15,mapTypeControl:false,streetViewControl:false,fullscreenControl:false,clickableIcons:false,gestureHandling:'greedy'});
  geocoder=new google.maps.Geocoder();
  marker=new google.maps.Marker({position:start,map:map,draggable:true,visible:${hasPin}});
  marker.addListener('dragend',function(e){ pick(e.latLng.lat(),e.latLng.lng()); });
  map.addListener('click',function(e){ pick(e.latLng.lat(),e.latLng.lng()); });
  post({type:'ready'});
}
window.gm_authFailure=function(){ post({type:'mapError',message:'Google Maps key rejected'}); };
</script>
<script src="https://maps.googleapis.com/maps/api/js?key=${key}&callback=init" async defer onerror="post({type:'mapError',message:'Unable to load map'})"></script>
</body></html>`;

/** `center` = where to open the map; `value` = the current pin, if any. onSelect gets { lat, lng, address, city, state, zipCode }. */
export default function AddressMapModal({ visible, ...props }) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={props.onClose}>
      {visible ? <MapContent {...props} /> : null}
    </Modal>
  );
}

function MapContent({ center, value, onSelect, onClose }) {
  const web = useRef(null);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState(null);
  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState("");
  // Built once: a new html string would reload the map
  const [start] = useState(value || center || { lat: 23.3441, lng: 85.3096 });
  const html = useMemo(() => buildHtml(GOOGLE_MAPS_API_KEY, { lat: start.lat, lng: start.lng }, Boolean(value)), [start]); // eslint-disable-line react-hooks/exhaustive-deps

  const onMessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.type === "ready") setReady(true);
    else if (m.type === "mapError") setMapError(m.message);
    else if (m.type === "error") toast.error(m.message);
    else if (m.type === "pick") setPicked(m);
  };
  const doSearch = () => {
    if (search.trim() && ready) web.current?.injectJavaScript(`window.searchPlace(${JSON.stringify(search.trim())}); true;`);
  };

  return (
    <Screen bg={palette.white} edges={["top", "bottom"]}>
      <PageHeader title="Delivery location" onBack={onClose} />
      <View style={styles.search}>
        <Search size={18} color={palette.gray400} />
        <TextInput value={search} onChangeText={setSearch} onSubmitEditing={doSearch} returnKeyType="search" placeholder="Search landmark, colony, road..." placeholderTextColor={palette.gray400} style={styles.searchInput} />
      </View>
      <View style={styles.map}>
        {mapError ? null : (
          <WebView ref={web} originWhitelist={["*"]} source={{ html, baseUrl: "https://jharkhandrasoi.com" }} onMessage={onMessage} javaScriptEnabled domStorageEnabled style={{ flex: 1 }} onError={() => setMapError("Unable to load map")} />
        )}
        {mapError || !ready ? (
          <View style={styles.overlay}>
            {mapError ? <Txt weight={600} style={{ color: palette.red600 }}>{mapError}</Txt> : <Spinner size="large" />}
          </View>
        ) : null}
      </View>
      <View style={styles.footer}>
        <Txt numberOfLines={2} style={{ fontSize: 13, color: palette.gray700 }}>{picked?.address || "Tap the map or search to place the pin. Drag it to adjust."}</Txt>
        <Button title="Use this location" size="lg" rounded="xl" disabled={!picked} style={{ backgroundColor: rt.primary }} textStyle={{ color: palette.white }} onPress={() => onSelect(picked)} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", gap: 8, height: 48, margin: 12, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: palette.gray200 },
  searchInput: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: palette.gray900, paddingVertical: 0 },
  map: { flex: 1, backgroundColor: palette.gray100 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: palette.gray100 },
  footer: { padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: palette.gray100 },
});
