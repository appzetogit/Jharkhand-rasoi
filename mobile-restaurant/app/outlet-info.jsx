/** Port of pages/restaurant/OutletInfo.jsx — banner, logo change, rating, info cards (name / basic / compliance / bank) with edit sheet. */
import React, { useCallback, useEffect, useState } from "react";
import { Image, Modal, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { useRouter } from "expo-router";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Star, ChevronRight, X, Calendar } from "lucide-react-native";
import Screen from "../src/components/ui/Screen";
import PageHeader from "../src/components/ui/PageHeader";
import Txt from "../src/components/ui/Txt";
import Spinner from "../src/components/ui/Spinner";
import Field from "../src/components/ui/Field";
import BottomSheet from "../src/components/ui/BottomSheet";
import { restaurantAPI } from "../src/api";
import { addAppListener, dispatchAppEvent } from "../src/utils/events";
import { pickImage } from "../src/utils/pickImage";
import { toast } from "../src/utils/toast";
import { palette, rt } from "../src/theme";

const BLUE = "#2563eb";
const imgUrl = (v) => (typeof v === "string" ? v : v?.url) || "";
const formatDate = (s) => {
  const d = s ? new Date(s) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "N/A";
};
const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "");
const TITLES = { restaurantName: "Restaurant Name", basic: "Basic Details", compliance: "Compliance Details" };

function InfoCard({ title, status, onEdit, children }) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Txt weight={600} style={{ fontSize: 13, color: palette.gray900 }}>{title}</Txt>
          <View style={styles.status}>
            <Txt weight={600} style={{ fontSize: 10, color: "#047857" }}>{status}</Txt>
          </View>
        </View>
        <Pressable onPress={onEdit} hitSlop={8}>
          <Txt weight={600} style={{ fontSize: 13, color: BLUE }}>Edit</Txt>
        </Pressable>
      </View>
      <View style={{ padding: 14, gap: 12 }}>{children}</View>
    </View>
  );
}
function Row({ label, value, children }) {
  return (
    <View>
      <Txt style={{ fontSize: 11, color: palette.gray500 }}>{label}</Txt>
      {children || <Txt weight={500} style={{ fontSize: 14, color: palette.gray900, marginTop: 1 }}>{value}</Txt>}
    </View>
  );
}

export default function OutletInfoScreen() {
  const router = useRouter();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [editSection, setEditSection] = useState(null);
  const [edit, setEdit] = useState({});
  const [saving, setSaving] = useState(false);
  const [viewImage, setViewImage] = useState(null);
  const [showDate, setShowDate] = useState(false);

  const fetchData = useCallback(async (opts = {}) => {
    try {
      const res = await restaurantAPI.getCurrentRestaurant(opts);
      const d = res?.data?.data?.restaurant || res?.data?.restaurant;
      if (d) setData(d);
    } catch {
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    fetchData();
    const refresh = () => fetchData({ noCache: true });
    const offs = ["ownerDataUpdated", "cuisinesUpdated", "addressUpdated"].map((n) => addAppListener(n, refresh));
    return () => offs.forEach((o) => o());
  }, [fetchData]);

  const name = data?.name || data?.restaurantName || "";
  const mongoId = String(data?.id || data?._id || "");
  const logo = imgUrl(data?.profileImage);
  const covers = Array.isArray(data?.coverImages) ? data.coverImages : [];
  const banner = imgUrl(covers[0]) || logo;
  const status = capitalize(data?.status || "Approved");

  const changeLogo = async () => {
    const file = await pickImage({ title: "Update Profile Photo", aspect: [1, 1] });
    if (!file) return;
    try {
      setUploading(true);
      await restaurantAPI.uploadProfileImage(file);
      await fetchData({ noCache: true });
      dispatchAppEvent("restaurantProfileRefresh");
    } catch (e) {
      toast.error(e?.response?.data?.message || "Failed to upload image.");
    } finally {
      setUploading(false);
    }
  };

  const openEdit = (section) => {
    if (section === "bank") return router.push("/bank-details");
    setEdit({ ...data });
    setEditSection(section);
    return undefined;
  };
  const saveEdit = async () => {
    try {
      setSaving(true);
      const p = {};
      if (editSection === "restaurantName") p.restaurantName = edit.restaurantName || edit.name;
      else if (editSection === "basic") Object.assign(p, { ownerName: edit.ownerName, primaryContactNumber: edit.primaryContactNumber, ownerEmail: edit.ownerEmail || edit.email, pureVegRestaurant: edit.pureVegRestaurant });
      else if (editSection === "compliance") Object.assign(p, { panNumber: edit.panNumber, gstNumber: edit.gstNumber, fssaiNumber: edit.fssaiNumber, fssaiExpiry: edit.fssaiExpiry });
      await restaurantAPI.updateProfile(p);
      toast.success("Details updated successfully!");
      await fetchData({ noCache: true });
      setEditSection(null);
      dispatchAppEvent("ownerDataUpdated");
      dispatchAppEvent("restaurantProfileRefresh");
    } catch {
      toast.error("Failed to update details.");
    } finally {
      setSaving(false);
    }
  };
  const e = (k) => (v) => setEdit((p) => ({ ...p, [k]: v }));

  const docRow = (label, value) => (
    <Row label={label}>
      {imgUrl(value) ? (
        <Pressable onPress={() => setViewImage(imgUrl(value))} hitSlop={6}>
          <Txt weight={600} style={{ fontSize: 13, color: BLUE, marginTop: 2 }}>View image</Txt>
        </Pressable>
      ) : (
        <Txt weight={500} style={{ fontSize: 14, color: palette.gray400, marginTop: 1 }}>Not uploaded</Txt>
      )}
    </Row>
  );

  return (
    <Screen bg={palette.gray50} edges={["top", "bottom"]}>
      <PageHeader title="Outlet info" subtitle={`Restaurant id: ${loading ? "..." : mongoId.length >= 5 ? mongoId.slice(-5) : data?.restaurantId || "N/A"}`} />
      {loading ? (
        <Spinner full color={rt.primary} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: 48 }}>
          <View style={{ backgroundColor: palette.white, padding: 16, gap: 14 }}>
            <View style={styles.banner}>
              {banner ? <Image source={{ uri: banner }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
              <View style={styles.bannerShade} />
              <View style={{ position: "absolute", left: 14, bottom: 12, right: 14 }}>
                <Txt weight={500} style={{ fontSize: 11, color: "rgba(255,255,255,0.85)" }}>Outlet Photo</Txt>
                <Txt weight={700} numberOfLines={1} style={{ fontSize: 16, color: palette.white }}>{name || "Outlet Banner"}</Txt>
              </View>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              <View style={styles.logo}>{logo ? <Image source={{ uri: logo }} style={{ width: "100%", height: "100%" }} /> : <Txt weight={800} style={{ fontSize: 22, color: rt.primary }}>{name.charAt(0) || "R"}</Txt>}</View>
              <View style={{ flex: 1 }}>
                <Txt weight={600} style={{ fontSize: 13, color: palette.gray700 }}>Logo / Profile Photo</Txt>
                <Pressable disabled={uploading} onPress={changeLogo} style={[styles.logoBtn, uploading && { opacity: 0.6 }]}>
                  <Txt weight={600} style={{ fontSize: 12, color: BLUE }}>{uploading ? "Uploading..." : "Change Logo"}</Txt>
                </Pressable>
              </View>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View style={styles.rating}>
                <Txt weight={700} style={{ fontSize: 14, color: palette.white }}>{data?.rating ? Number(data.rating).toFixed(1) : "5.0"}</Txt>
                <Star size={13} color={palette.white} fill={palette.white} />
              </View>
              <Pressable onPress={() => router.push("/(tabs)/feedback")} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                <Txt weight={700} style={{ fontSize: 12, color: BLUE, letterSpacing: 0.4 }}>{data?.totalRatings || 1} DELIVERY REVIEWS</Txt>
                <ChevronRight size={14} color={BLUE} />
              </Pressable>
            </View>
          </View>

          <View style={{ padding: 16, gap: 12 }}>
            <View>
              <Txt weight={700} style={{ fontSize: 16, color: palette.gray900 }}>Restaurant Information</Txt>
              <Txt style={{ fontSize: 12, color: palette.gray500 }}>All onboarding and profile details at one place.</Txt>
            </View>
            <InfoCard title="Restaurant name" status={status} onEdit={() => openEdit("restaurantName")}>
              <Txt weight={600} style={{ fontSize: 15, color: palette.gray900 }}>{name || "N/A"}</Txt>
            </InfoCard>
            <InfoCard title="Basic details" status={status} onEdit={() => openEdit("basic")}>
              <Row label="Owner name" value={data?.ownerName || "N/A"} />
              <Row label="Primary contact" value={data?.primaryContactNumber || data?.ownerPhone || "N/A"} />
              <Row label="Email" value={data?.email || data?.ownerEmail || "N/A"} />
              <Row label="Restaurant type" value={data?.pureVegRestaurant ? "Pure Veg" : "Veg & Non-Veg"} />
            </InfoCard>
            <InfoCard title="Compliance details" status={status} onEdit={() => openEdit("compliance")}>
              <Row label="PAN number" value={data?.panNumber || "N/A"} />
              <Row label="GST registered" value={data?.gstNumber ? "Yes" : "No"} />
              <Row label="FSSAI number" value={data?.fssaiNumber || "N/A"} />
              <Row label="FSSAI expiry" value={formatDate(data?.fssaiExpiry)} />
              {docRow("FSSAI document", data?.fssaiImage)}
              {docRow("PAN document", data?.panImage)}
            </InfoCard>
            <InfoCard title="Bank and UPI details" status={status} onEdit={() => openEdit("bank")}>
              <Row label="Account holder" value={data?.accountHolderName || data?.nameOnPan || "N/A"} />
              <Row label="Account number" value={data?.accountNumber ? `.... .... ${String(data.accountNumber).slice(-4)}` : "N/A"} />
              <Row label="IFSC code" value={data?.ifscCode || "N/A"} />
              <Row label="UPI ID" value={data?.upiId || "N/A"} />
              <Row label="UPI QR image" value={data?.upiQrImage || data?.upiImage ? "Uploaded" : "Not uploaded"} />
            </InfoCard>
          </View>
        </ScrollView>
      )}

      <BottomSheet visible={Boolean(editSection)} onClose={() => setEditSection(null)}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Txt weight={700} style={{ fontSize: 17, color: palette.gray900 }}>Edit {TITLES[editSection] || ""}</Txt>
            <Pressable onPress={() => setEditSection(null)} hitSlop={8}>
              <X size={20} color={palette.gray500} />
            </Pressable>
          </View>
          {editSection === "restaurantName" ? <Field label="Restaurant Name" value={edit.restaurantName ?? edit.name ?? ""} onChangeText={e("restaurantName")} placeholder="Enter restaurant name" accent={BLUE} /> : null}
          {editSection === "basic" ? (
            <>
              <Field label="Owner Name" value={edit.ownerName || ""} onChangeText={e("ownerName")} placeholder="Enter owner name" accent={BLUE} />
              <Field label="Primary Contact" value={edit.primaryContactNumber ?? edit.ownerPhone ?? ""} onChangeText={(t) => e("primaryContactNumber")(t.replace(/[^\d+]/g, ""))} keyboardType="phone-pad" placeholder="Enter contact number" accent={BLUE} />
              <Field label="Email" value={edit.email ?? edit.ownerEmail ?? ""} onChangeText={(t) => setEdit((p) => ({ ...p, email: t, ownerEmail: t }))} keyboardType="email-address" autoCapitalize="none" placeholder="Enter email address" accent={BLUE} />
              <View style={styles.switchRow}>
                <Txt weight={600} style={{ fontSize: 14, color: palette.gray800, flex: 1 }}>Pure Veg Restaurant</Txt>
                <Switch value={!!edit.pureVegRestaurant} onValueChange={e("pureVegRestaurant")} trackColor={{ true: palette.green500, false: palette.gray300 }} thumbColor={palette.white} />
              </View>
            </>
          ) : null}
          {editSection === "compliance" ? (
            <>
              <Field label="PAN Number" value={edit.panNumber || ""} onChangeText={(t) => e("panNumber")(t.toUpperCase())} autoCapitalize="characters" placeholder="Enter PAN number" accent={BLUE} />
              <Field label="GST Number" value={edit.gstNumber || ""} onChangeText={(t) => e("gstNumber")(t.toUpperCase())} autoCapitalize="characters" placeholder="Enter GST number (if any)" accent={BLUE} />
              <Field label="FSSAI Number" value={edit.fssaiNumber || ""} onChangeText={e("fssaiNumber")} keyboardType="number-pad" placeholder="Enter FSSAI number" accent={BLUE} />
              <View>
                <Txt weight={600} style={{ fontSize: 13, color: palette.gray700, marginBottom: 6 }}>FSSAI Expiry</Txt>
                <Pressable onPress={() => setShowDate(true)} style={styles.dateBtn}>
                  <Txt weight={500} style={{ fontSize: 14, color: edit.fssaiExpiry ? palette.gray900 : palette.gray400, flex: 1 }}>{edit.fssaiExpiry ? formatDate(edit.fssaiExpiry) : "Select date"}</Txt>
                  <Calendar size={18} color={palette.gray400} />
                </Pressable>
              </View>
            </>
          ) : null}
          <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
            <Pressable onPress={() => setEditSection(null)} style={[styles.footBtn, { backgroundColor: palette.gray100 }]}>
              <Txt weight={600} style={{ color: palette.gray700 }}>Cancel</Txt>
            </Pressable>
            <Pressable disabled={saving} onPress={saveEdit} style={[styles.footBtn, { backgroundColor: BLUE }, saving && { opacity: 0.6 }]}>
              <Txt weight={600} style={{ color: palette.white }}>{saving ? "Saving..." : "Save Changes"}</Txt>
            </Pressable>
          </View>
        </ScrollView>
        {showDate ? (
          <DateTimePicker
            value={edit.fssaiExpiry && !Number.isNaN(new Date(edit.fssaiExpiry).getTime()) ? new Date(edit.fssaiExpiry) : new Date()}
            mode="date"
            onChange={(ev, d) => {
              setShowDate(false);
              if (ev?.type === "set" && d) e("fssaiExpiry")(d.toISOString().split("T")[0]);
            }}
          />
        ) : null}
      </BottomSheet>

      <Modal visible={Boolean(viewImage)} transparent animationType="fade" onRequestClose={() => setViewImage(null)}>
        <View style={styles.viewer}>
          <Pressable onPress={() => setViewImage(null)} style={styles.viewerClose} hitSlop={10}>
            <X size={24} color={palette.white} />
          </Pressable>
          {viewImage ? <Image source={{ uri: viewImage }} style={{ width: "100%", height: "80%" }} resizeMode="contain" /> : null}
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  banner: { height: 160, borderRadius: 16, overflow: "hidden", backgroundColor: palette.gray200 },
  bannerShade: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.35)" },
  logo: { width: 64, height: 64, borderRadius: 14, overflow: "hidden", backgroundColor: rt.primarySoft, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: palette.gray200 },
  logoBtn: { alignSelf: "flex-start", marginTop: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: "#bfdbfe", backgroundColor: "#eff6ff" },
  rating: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: palette.green600, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  card: { backgroundColor: palette.white, borderRadius: 14, borderWidth: 1, borderColor: palette.gray200, overflow: "hidden" },
  cardHead: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 10, backgroundColor: palette.gray50, borderBottomWidth: 1, borderBottomColor: palette.gray100 },
  status: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: "#ecfdf5" },
  switchRow: { flexDirection: "row", alignItems: "center", padding: 12, borderRadius: 12, backgroundColor: palette.gray50 },
  dateBtn: { flexDirection: "row", alignItems: "center", height: 48, borderRadius: 12, borderWidth: 1, borderColor: palette.gray200, paddingHorizontal: 14 },
  footBtn: { flex: 1, height: 48, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  viewer: { flex: 1, backgroundColor: "rgba(0,0,0,0.92)", alignItems: "center", justifyContent: "center" },
  viewerClose: { position: "absolute", top: 48, right: 20, padding: 6 },
});
