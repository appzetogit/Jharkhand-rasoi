/** Dish and combo picker for outside orders. A dish with variants opens its variant list from the Add button. */
import React, { useMemo, useState } from "react";
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { ChevronDown, ChevronUp, Minus, Plus, Search } from "lucide-react-native";
import Screen from "../ui/Screen";
import PageHeader from "../ui/PageHeader";
import Button from "../ui/Button";
import Txt from "../ui/Txt";
import { fonts, palette, rt } from "../../theme";

const COMBOS = "Combos";

export const lineFor = (row, variant = null) => ({
  key: `${row.id}:${variant?.id || ""}`,
  itemId: row.id,
  isCombo: row.isCombo === true,
  name: row.name,
  variantId: variant?.id,
  variantName: variant?.name || "",
  codPrice: (variant || row).codPrice,
  prepaidPrice: (variant || row).prepaidPrice,
});

export function Stepper({ quantity, onChange, label }) {
  if (!quantity) {
    return (
      <Pressable onPress={() => onChange(1)} accessibilityLabel={`Add ${label}`} style={styles.add}>
        <Txt weight={700} style={styles.addText}>+ Add</Txt>
      </Pressable>
    );
  }
  return (
    <View style={styles.stepper}>
      <Pressable onPress={() => onChange(-1)} accessibilityLabel={`Remove one ${label}`} style={styles.stepBtn}>
        <Minus size={16} color={palette.white} strokeWidth={3} />
      </Pressable>
      <Txt weight={700} style={styles.qty}>{quantity}</Txt>
      <Pressable onPress={() => onChange(1)} accessibilityLabel={`Add one ${label}`} style={styles.stepBtn}>
        <Plus size={16} color={palette.white} strokeWidth={3} />
      </Pressable>
    </View>
  );
}

export default function ItemPicker({ visible, onClose, menu, cart, onChange, priceOf }) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [expanded, setExpanded] = useState(null);

  const categories = useMemo(() => ["All", ...(menu.combos.length ? [COMBOS] : []), ...new Set(menu.items.map((i) => i.category))], [menu]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const combos = menu.combos.map((c) => ({ ...c, isCombo: true, category: COMBOS, variants: [] }));
    return [...combos, ...menu.items].filter((r) => (category === "All" || r.category === category) && (!q || r.name.toLowerCase().includes(q)));
  }, [menu, search, category]);

  const qtyOf = (key) => cart.find((l) => l.key === key)?.quantity || 0;
  const count = cart.reduce((s, l) => s + l.quantity, 0);

  const renderItem = ({ item: row }) => {
    const hasVariants = row.variants.length > 0;
    const isOpen = expanded === row.id;
    const added = row.variants.reduce((s, v) => s + qtyOf(`${row.id}:${v.id}`), 0);
    const line = lineFor(row);
    return (
      <View style={styles.row}>
        <View style={styles.rowMain}>
          <View style={[styles.veg, { borderColor: row.isVeg ? palette.green600 : palette.red600 }]}>
            <View style={[styles.vegDot, { backgroundColor: row.isVeg ? palette.green600 : palette.red600 }]} />
          </View>
          <View style={{ flex: 1 }}>
            <Txt weight={600} style={{ fontSize: 14, color: palette.gray900 }}>{row.name}</Txt>
            {row.isCombo ? (
              <Txt style={{ fontSize: 12, color: palette.gray500 }}>
                Combo: {row.items.map((i) => `${i.quantity} x ${i.name}${i.variantName ? ` (${i.variantName})` : ""}`).join(", ")}
              </Txt>
            ) : null}
            <Txt weight={700} style={{ fontSize: 13, color: palette.gray700 }}>
              {hasVariants ? `From ₹${Math.min(...row.variants.map(priceOf))}` : `₹${priceOf(row)}`}
              {row.isCombo && row.originalPrice > priceOf(row) ? <Txt style={styles.strike}>{`  ₹${row.originalPrice}`}</Txt> : null}
            </Txt>
          </View>
          {hasVariants ? (
            <Pressable onPress={() => setExpanded(isOpen ? null : row.id)} accessibilityState={{ expanded: isOpen }} style={[styles.add, added > 0 && styles.addActive]}>
              <Txt weight={700} style={[styles.addText, added > 0 && { color: palette.white }]}>{added > 0 ? `${added} added` : "+ Add"}</Txt>
              {isOpen ? <ChevronUp size={14} color={added > 0 ? palette.white : rt.primary} /> : <ChevronDown size={14} color={added > 0 ? palette.white : rt.primary} />}
            </Pressable>
          ) : (
            <Stepper quantity={qtyOf(line.key)} onChange={(d) => onChange(line, d)} label={row.name} />
          )}
        </View>
        {hasVariants && isOpen ? (
          <View style={styles.variants}>
            {row.variants.map((v, i) => {
              const vLine = lineFor(row, v);
              return (
                <View key={v.id} style={[styles.variant, i > 0 && { borderTopWidth: 1, borderTopColor: rt.border }]}>
                  <View style={{ flex: 1 }}>
                    <Txt weight={500} style={{ fontSize: 13, color: palette.gray800 }}>{v.name}</Txt>
                    <Txt weight={700} style={{ fontSize: 13, color: palette.gray900 }}>₹{priceOf(v)}</Txt>
                  </View>
                  <Stepper quantity={qtyOf(vLine.key)} onChange={(d) => onChange(vLine, d)} label={`${row.name} ${v.name}`} />
                </View>
              );
            })}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <Screen bg={palette.white} edges={["top", "bottom"]}>
        <PageHeader title="Add items" onBack={onClose} />
        <View style={styles.search}>
          <Search size={18} color={palette.gray400} />
          <TextInput value={search} onChangeText={setSearch} placeholder="Search dish or combo..." placeholderTextColor={palette.gray400} style={styles.searchInput} />
        </View>
        {categories.length > 2 ? (
          <View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingBottom: 10 }}>
              {categories.map((c) => (
                <Pressable key={c} onPress={() => setCategory(c)} style={[styles.chip, category === c && styles.chipActive]}>
                  <Txt weight={category === c ? 700 : 500} style={{ fontSize: 13, color: category === c ? palette.white : palette.gray700 }}>{c}</Txt>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}
        <FlatList
          data={rows}
          keyExtractor={(r) => `${r.isCombo ? "c" : "d"}${r.id}`}
          renderItem={renderItem}
          extraData={[cart, expanded, priceOf]}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.list}
          ListEmptyComponent={<Txt style={{ textAlign: "center", paddingVertical: 40, color: palette.gray500 }}>No available dishes found</Txt>}
        />
        <View style={styles.footer}>
          <Button title={count ? `Done • ${count} item${count > 1 ? "s" : ""}` : "Done"} size="lg" rounded="xl" style={{ backgroundColor: rt.primary }} textStyle={{ color: palette.white }} onPress={onClose} />
        </View>
      </Screen>
    </Modal>
  );
}

const styles = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", gap: 8, height: 48, margin: 12, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: palette.gray200 },
  searchInput: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: palette.gray900, paddingVertical: 0 },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: palette.gray200, backgroundColor: palette.white },
  chipActive: { backgroundColor: rt.primary, borderColor: rt.primary },
  list: { paddingHorizontal: 16, paddingBottom: 16, width: "100%", maxWidth: 720, alignSelf: "center" },
  row: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: palette.gray100 },
  rowMain: { flexDirection: "row", alignItems: "center", gap: 10 },
  veg: { width: 14, height: 14, borderWidth: 1, borderRadius: 3, alignItems: "center", justifyContent: "center" },
  vegDot: { width: 6, height: 6, borderRadius: 3 },
  strike: { fontSize: 12, color: palette.gray400, textDecorationLine: "line-through" },
  add: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, minWidth: 84, height: 36, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: rt.primary, backgroundColor: palette.white },
  addActive: { backgroundColor: rt.primary },
  addText: { fontSize: 13, color: rt.primary },
  stepper: { flexDirection: "row", alignItems: "center", minWidth: 84, height: 36, borderRadius: 10, backgroundColor: rt.primary },
  stepBtn: { width: 34, height: 36, alignItems: "center", justifyContent: "center" },
  qty: { flex: 1, minWidth: 16, textAlign: "center", fontSize: 14, color: palette.white },
  variants: { marginTop: 10, marginLeft: 24, borderRadius: 12, backgroundColor: rt.primarySoft, paddingHorizontal: 12 },
  variant: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  footer: { padding: 12, borderTopWidth: 1, borderTopColor: palette.gray100 },
});
