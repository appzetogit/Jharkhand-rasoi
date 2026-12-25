/** Outside order: a phone / walk-in order the restaurant types in itself. Cash on delivery, or prepaid by UPI QR. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { Banknote, ChevronRight, CircleCheck, CircleX, MapPin, Plus, QrCode } from "lucide-react-native";
import Screen from "../src/components/ui/Screen";
import PageHeader from "../src/components/ui/PageHeader";
import Button from "../src/components/ui/Button";
import Field from "../src/components/ui/Field";
import Spinner from "../src/components/ui/Spinner";
import Txt from "../src/components/ui/Txt";
import AddressMapModal from "../src/components/orders/AddressMapModal";
import ItemPicker, { Stepper } from "../src/components/orders/ItemPicker";
import { restaurantAPI } from "../src/api";
import { dispatchAppEvent } from "../src/utils/events";
import { toast } from "../src/utils/toast";
import { palette, rt } from "../src/theme";

const EMPTY_MENU = { items: [], combos: [] };
const errorText = (e, fallback) => e?.response?.data?.message || e?.message || fallback;
const refreshOrders = () => {
  restaurantAPI.invalidateOrders();
  dispatchAppEvent("restaurantOrderStatusUpdate", { orderStatus: "preparing" });
};

export default function OutsideOrderScreen() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [recentAddresses, setRecentAddresses] = useState([]);
  const [spot, setSpot] = useState(null); // { lat, lng, city, state, zipCode }
  const [street, setStreet] = useState("");
  const [details, setDetails] = useState("");
  const [center, setCenter] = useState(null);
  const [menu, setMenu] = useState(EMPTY_MENU);
  const [menuState, setMenuState] = useState("loading"); // loading | ready | error
  const [cart, setCart] = useState([]);
  const [note, setNote] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash"); // cash | qr
  const [pricing, setPricing] = useState(null);
  const [pricingError, setPricingError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [showItems, setShowItems] = useState(false);
  const [qr, setQr] = useState(null); // { orderId, imageUrl, amount }

  const loadMenu = useCallback(async () => {
    setMenuState("loading");
    try {
      const res = await restaurantAPI.getOutsideOrderMenu();
      const data = res?.data?.data || {};
      setMenu({ items: data.items || [], combos: data.combos || [] });
      setMenuState("ready");
    } catch {
      setMenuState("error");
    }
  }, []);

  useEffect(() => {
    loadMenu();
    restaurantAPI
      .getCurrentRestaurant()
      .then((res) => {
        const l = (res?.data?.data?.restaurant || res?.data?.restaurant)?.location;
        const lat = Number(l?.latitude ?? l?.coordinates?.[1]);
        const lng = Number(l?.longitude ?? l?.coordinates?.[0]);
        if (lat && lng) setCenter({ lat, lng });
      })
      .catch(() => {});
  }, [loadMenu]);

  // Known customer of this restaurant → prefill the name and offer earlier addresses
  useEffect(() => {
    setRecentAddresses([]);
    if (phone.length !== 10) return undefined;
    let stale = false;
    restaurantAPI
      .lookupOutsideOrderCustomer(phone)
      .then((res) => {
        const customer = res?.data?.data?.customer;
        if (stale || !customer) return;
        setName((current) => current || customer.name || "");
        setRecentAddresses(customer.recentAddresses || []);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [phone]);

  const applyRecentAddress = (a) => {
    const [lng, lat] = a.location.coordinates;
    setSpot({ lat, lng, city: a.city, state: a.state, zipCode: a.zipCode });
    setStreet(a.street || "");
    setDetails(a.additionalDetails || "");
  };

  const priceOf = useCallback((entry) => (paymentMethod === "qr" ? entry.prepaidPrice : entry.codPrice), [paymentMethod]);
  const changeQty = useCallback((line, delta) => {
    setCart((prev) => {
      if (!prev.some((l) => l.key === line.key)) return delta > 0 ? [...prev, { ...line, quantity: delta }] : prev;
      return prev.map((l) => (l.key === line.key ? { ...l, quantity: l.quantity + delta } : l)).filter((l) => l.quantity > 0);
    });
  }, []);

  const items = useMemo(
    () => cart.map((l) => ({ itemId: l.itemId, quantity: l.quantity, ...(l.variantId ? { variantId: l.variantId } : {}), ...(l.isCombo ? { isCombo: true } : {}) })),
    [cart],
  );
  const location = useMemo(() => (spot ? { type: "Point", coordinates: [spot.lng, spot.lat] } : null), [spot]);

  // Bill always comes from the server
  useEffect(() => {
    setPricing(null);
    setPricingError("");
    if (!location || !items.length) return undefined;
    let stale = false;
    const t = setTimeout(async () => {
      try {
        const res = await restaurantAPI.calculateOutsideOrder({ items, paymentMethod, address: { location } });
        if (!stale) setPricing(res?.data?.data || null);
      } catch (e) {
        if (!stale) setPricingError(errorText(e, "Could not calculate the bill"));
      }
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [items, location, paymentMethod]);

  const submit = async () => {
    if (!/^[6-9]\d{9}$/.test(phone)) return toast.error("Please enter a valid 10-digit mobile number");
    if (!name.trim()) return toast.error("Please enter the customer name");
    if (!spot) return toast.error("Please pick the delivery location on the map");
    if (!street.trim()) return toast.error("Please enter the address");
    if (!items.length) return toast.error("Please add at least one item");
    if (!pricing) return toast.error(pricingError || "Please wait for the bill");
    try {
      setSubmitting(true);
      const res = await restaurantAPI.createOutsideOrder({
        customerName: name.trim(),
        customerPhone: phone,
        items,
        paymentMethod,
        note: note.trim(),
        address: { street: street.trim(), additionalDetails: details.trim(), city: spot.city, state: spot.state, zipCode: spot.zipCode, location },
      });
      const { order, qr: created } = res?.data?.data || {};
      if (created) setQr({ orderId: order._id, imageUrl: created.imageUrl, amount: created.amount });
      else {
        toast.success("Order added (Cash on delivery)");
        refreshOrders();
        router.back();
      }
    } catch (e) {
      toast.error(errorText(e, "Failed to add the order"));
    } finally {
      setSubmitting(false);
    }
    return undefined;
  };

  if (qr) return <QrPayment qr={qr} phone={phone} name={name.trim()} onBackToForm={() => setQr(null)} onLeave={() => router.back()} />;

  return (
    <Screen bg={rt.pageBg} edges={["top", "bottom"]}>
      <PageHeader title="Add outside order" subtitle="Phone or walk-in order for delivery" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Card title="Customer">
            <Field label="Mobile number" required accent={rt.primary} value={phone} onChangeText={(t) => setPhone(t.replace(/\D/g, "").slice(0, 10))} keyboardType="phone-pad" placeholder="10-digit number" />
            <Field label="Name" required accent={rt.primary} value={name} onChangeText={setName} placeholder="Customer name" />
          </Card>

          <Card title="Delivery address">
            {recentAddresses.map((a, i) => (
              <Pressable key={i} onPress={() => applyRecentAddress(a)} style={styles.recent}>
                <MapPin size={14} color={rt.primary} />
                <Txt numberOfLines={1} style={{ flex: 1, fontSize: 13, color: palette.gray700 }}>{[a.additionalDetails, a.street].filter(Boolean).join(", ")}</Txt>
              </Pressable>
            ))}
            <Pressable onPress={() => setShowMap(true)} style={styles.mapBtn}>
              <MapPin size={18} color={rt.primary} />
              <Txt weight={600} style={{ flex: 1, fontSize: 14, color: rt.primary }}>{spot ? "Location set. Tap to change" : "Pick location on map *"}</Txt>
              <ChevronRight size={18} color={rt.primary} />
            </Pressable>
            <Field label="Address" required accent={rt.primary} value={street} onChangeText={setStreet} placeholder="Filled in from the map" />
            <Field label="House no. / directions" accent={rt.primary} value={details} onChangeText={setDetails} placeholder="e.g. House 14, opposite temple" />
          </Card>

          <Card title="Items">
            {cart.map((l) => (
              <View key={l.key} style={styles.line}>
                <View style={{ flex: 1 }}>
                  <Txt weight={600} style={{ fontSize: 14, color: palette.gray900 }}>{l.name}{l.variantName ? ` (${l.variantName})` : ""}</Txt>
                  <Txt style={{ fontSize: 12, color: palette.gray500 }}>₹{priceOf(l)} x {l.quantity} = ₹{priceOf(l) * l.quantity}</Txt>
                </View>
                <Stepper quantity={l.quantity} onChange={(d) => changeQty(l, d)} label={l.name} />
              </View>
            ))}
            {menuState === "error" ? (
              <Button title="Could not load menu. Tap to retry" variant="outline" rounded="xl" onPress={loadMenu} />
            ) : (
              <Pressable disabled={menuState !== "ready"} onPress={() => setShowItems(true)} style={styles.mapBtn}>
                {menuState === "ready" ? <Plus size={18} color={rt.primary} /> : <Spinner />}
                <Txt weight={600} style={{ flex: 1, fontSize: 14, color: rt.primary }}>{cart.length ? "Add more items" : "Add dishes and combos"}</Txt>
                <ChevronRight size={18} color={rt.primary} />
              </Pressable>
            )}
            <Field label="Note" accent={rt.primary} value={note} onChangeText={setNote} placeholder="Optional" />
          </Card>

          <Card title="Payment">
            <View style={{ flexDirection: "row", gap: 10 }}>
              <PayOption active={paymentMethod === "cash"} Icon={Banknote} label="Cash on delivery" onPress={() => setPaymentMethod("cash")} />
              <PayOption active={paymentMethod === "qr"} Icon={QrCode} label="Prepaid QR" onPress={() => setPaymentMethod("qr")} />
            </View>
            {pricingError ? <Txt weight={500} style={{ fontSize: 13, color: palette.red600 }}>{pricingError}</Txt> : null}
            {pricing ? (
              <View style={{ gap: 4 }}>
                <BillRow label="Items" value={pricing.subtotal} />
                <BillRow label="Delivery" value={pricing.deliveryFee} />
                <BillRow label="Packaging" value={pricing.packagingFee} />
                <BillRow label="Platform fee" value={pricing.platformFee} />
                <BillRow label="Taxes" value={pricing.tax} />
              </View>
            ) : pricingError ? null : (
              <Txt style={{ fontSize: 13, color: palette.gray500 }}>{items.length && spot ? "Calculating bill..." : "Add a location and items to see the bill."}</Txt>
            )}
          </Card>
        </ScrollView>
        <View style={styles.footer}>
          <View style={styles.footerInner}>
            <View style={{ minWidth: 72 }}>
              <Txt style={{ fontSize: 12, color: palette.gray500 }}>Total</Txt>
              <Txt weight={700} style={{ fontSize: 18, color: palette.gray900 }}>{pricing ? `₹${pricing.total}` : "-"}</Txt>
            </View>
            <Button title={paymentMethod === "qr" ? "Show payment QR" : "Add order"} size="lg" rounded="xl" loading={submitting} onPress={submit} style={styles.primary} textStyle={{ color: palette.white }} />
          </View>
        </View>
      </KeyboardAvoidingView>

      <AddressMapModal
        visible={showMap}
        center={center}
        value={spot}
        onClose={() => setShowMap(false)}
        onSelect={(p) => {
          setSpot(p);
          if (p.address) setStreet(p.address);
          setShowMap(false);
        }}
      />
      <ItemPicker visible={showItems} onClose={() => setShowItems(false)} menu={menu} cart={cart} onChange={changeQty} priceOf={priceOf} />
    </Screen>
  );
}

/** Shows the QR and waits for the payment. The order reaches the kitchen only after it is paid. */
function QrPayment({ qr, phone, name, onBackToForm, onLeave }) {
  const [status, setStatus] = useState("pending"); // pending | paid | cancelled | expired
  const [cancelling, setCancelling] = useState(false);
  const pending = status === "pending";

  useEffect(() => {
    if (!pending) return undefined;
    let stopped = false;
    let timer;
    const poll = async () => {
      try {
        const res = await restaurantAPI.getOutsideOrderPayment(qr.orderId);
        const next = res?.data?.data?.status;
        if (!stopped && next) setStatus(next);
      } catch {
        // keep polling: a dropped request must not hide a payment
      }
      if (!stopped) timer = setTimeout(poll, 4000);
    };
    timer = setTimeout(poll, 4000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pending, qr.orderId]);

  const notified = useRef(false);
  useEffect(() => {
    if (status !== "paid" || notified.current) return;
    notified.current = true;
    refreshOrders();
  }, [status]);

  const cancel = async () => {
    try {
      setCancelling(true);
      const res = await restaurantAPI.cancelOutsideOrderPayment(qr.orderId);
      if (res?.data?.data?.status === "paid") setStatus("paid");
      else {
        toast.info("QR payment cancelled");
        onBackToForm();
      }
    } catch (e) {
      toast.error(errorText(e, "Could not cancel the payment"));
      setCancelling(false);
    }
  };
  const share = () => {
    const text = `Hello ${name}, please pay ₹${qr.amount} for your order. Open this QR and scan it with any UPI app: ${qr.imageUrl}`;
    Linking.openURL(`https://wa.me/91${phone}?text=${encodeURIComponent(text)}`).catch(() => toast.error("Could not open WhatsApp"));
  };

  return (
    <Screen bg={palette.white} edges={["top", "bottom"]}>
      <PageHeader title="Payment QR" onBack={onLeave} />
      <ScrollView contentContainerStyle={styles.qrContent}>
        {status === "paid" ? (
          <>
            <CircleCheck size={72} color={palette.green600} />
            <Txt weight={700} style={styles.qrTitle}>₹{qr.amount} received</Txt>
            <Txt style={styles.qrText}>The order is prepaid and is now in Preparing.</Txt>
            <Button title="Done" size="lg" rounded="xl" fullWidth onPress={onLeave} style={{ backgroundColor: rt.primary }} textStyle={{ color: palette.white }} />
          </>
        ) : pending ? (
          <>
            <Txt weight={700} style={styles.qrTitle}>₹{qr.amount}</Txt>
            <Txt style={styles.qrText}>Ask the customer to scan with any UPI app. The QR works for 30 minutes.</Txt>
            <Image source={{ uri: qr.imageUrl }} style={styles.qrImage} resizeMode="contain" accessibilityLabel="UPI payment QR" />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Spinner />
              <Txt weight={600} style={{ fontSize: 14, color: palette.gray700 }}>Waiting for payment...</Txt>
            </View>
            <Button title="Send on WhatsApp" size="lg" rounded="xl" fullWidth onPress={share} style={{ backgroundColor: palette.green600 }} textStyle={{ color: palette.white }} />
            <Button title="Cancel payment" variant="outline" size="lg" rounded="xl" fullWidth loading={cancelling} onPress={cancel} />
            <Txt style={[styles.qrText, { fontSize: 12 }]}>The order appears in your list after payment. If it is not paid, it is cancelled automatically.</Txt>
          </>
        ) : (
          <>
            <CircleX size={72} color={palette.red600} />
            <Txt weight={700} style={styles.qrTitle}>{status === "expired" ? "QR expired" : "Payment cancelled"}</Txt>
            <Button title="Back to order" size="lg" rounded="xl" fullWidth onPress={onBackToForm} style={{ backgroundColor: rt.primary }} textStyle={{ color: palette.white }} />
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

const Card = ({ title, children }) => (
  <View style={styles.card}>
    <Txt weight={700} style={{ fontSize: 15, color: palette.gray900 }}>{title}</Txt>
    {children}
  </View>
);
const PayOption = ({ active, Icon, label, onPress }) => (
  <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: active }} style={[styles.pay, active && { borderColor: rt.primary, backgroundColor: rt.primarySoft }]}>
    <Icon size={20} color={active ? rt.primary : palette.gray500} />
    <Txt weight={active ? 700 : 500} style={{ fontSize: 13, color: active ? rt.primary : palette.gray700, textAlign: "center" }}>{label}</Txt>
  </Pressable>
);
const BillRow = ({ label, value }) => (
  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
    <Txt style={{ fontSize: 13, color: palette.gray600 }}>{label}</Txt>
    <Txt weight={600} style={{ fontSize: 13, color: palette.gray900 }}>₹{value || 0}</Txt>
  </View>
);

const styles = StyleSheet.create({
  content: { padding: 12, gap: 12, width: "100%", maxWidth: 720, alignSelf: "center" },
  card: { backgroundColor: palette.white, borderRadius: 16, padding: 14, gap: 12 },
  recent: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 10, backgroundColor: palette.gray50, borderWidth: 1, borderColor: palette.gray200 },
  mapBtn: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: rt.border, backgroundColor: rt.primarySoft },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  pay: { flex: 1, minHeight: 68, alignItems: "center", justifyContent: "center", gap: 6, padding: 10, borderRadius: 12, borderWidth: 1.5, borderColor: palette.gray200 },
  footer: { backgroundColor: palette.white, borderTopWidth: 1, borderTopColor: palette.gray200, padding: 12 },
  footerInner: { flexDirection: "row", alignItems: "center", gap: 12, width: "100%", maxWidth: 696, alignSelf: "center" },
  primary: { flex: 1, backgroundColor: rt.primary },
  qrContent: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 14, width: "100%", maxWidth: 440, alignSelf: "center" },
  qrTitle: { fontSize: 24, color: palette.gray900 },
  qrText: { fontSize: 14, color: palette.gray600, textAlign: "center" },
  qrImage: { width: "100%", height: 380 },
});
