import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { LanternTheme } from "../theme";
import type { ThemePreference } from "../../storage/localProfile";

const LANTERN_BRAND_MARK = require("../../../assets/brand-mark.png");

interface HeaderProps {
  theme: LanternTheme;
  emergencyNumber: string;
  onChangeTheme: (mode: ThemePreference) => void;
  onPressEmergency: () => void;
}

export function Header({
  theme,
  emergencyNumber,
  onChangeTheme,
  onPressEmergency,
}: HeaderProps) {
  return (
    <View style={styles.row}>
      {/* Left: Compact Apple-style Dark / Light Segmented Pill */}
      <View
        style={[
          styles.themePill,
          { backgroundColor: theme.surface, borderColor: theme.border },
        ]}
      >
        <Pressable
          onPress={() => onChangeTheme("dark")}
          accessibilityRole="button"
          accessibilityLabel="Dark mode"
          accessibilityState={{ selected: theme.mode === "dark" }}
          style={[
            styles.themeBtn,
            theme.mode === "dark" && { backgroundColor: theme.surface3 },
          ]}
        >
          <Ionicons
            name="moon"
            size={13}
            color={theme.mode === "dark" ? theme.text : theme.text3}
          />
        </Pressable>
        <Pressable
          onPress={() => onChangeTheme("light")}
          accessibilityRole="button"
          accessibilityLabel="Light mode"
          accessibilityState={{ selected: theme.mode === "light" }}
          style={[
            styles.themeBtn,
            theme.mode === "light" && { backgroundColor: theme.surface2 },
          ]}
        >
          <Ionicons
            name="sunny"
            size={14}
            color={theme.mode === "light" ? theme.text : theme.text3}
          />
        </Pressable>
      </View>

      {/* Center: Minimal Lantern Wordmark */}
      <View style={styles.brand}>
        <Image
          source={LANTERN_BRAND_MARK}
          style={styles.brandMark}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
        />
        <Text style={[styles.brandText, { color: theme.text }]}>Lantern</Text>
      </View>

      {/* Right: Understated Persistent Emergency Call Pill */}
      <Pressable
        onPress={onPressEmergency}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Call emergency ${emergencyNumber}`}
        style={({ pressed }) => [
          styles.sosBtn,
          {
            backgroundColor: theme.redSoft,
            borderColor: theme.redSoft,
            opacity: pressed ? 0.72 : 1,
          },
        ]}
      >
        <Ionicons name="call" size={13} color={theme.red} />
        <Text style={[styles.sosText, { color: theme.red }]}>
          {emergencyNumber}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 10,
  },
  themePill: {
    flexDirection: "row",
    alignItems: "center",
    padding: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  themeBtn: {
    width: 28,
    height: 24,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  brandMark: {
    width: 22,
    height: 22,
    borderRadius: 6,
  },
  brandText: {
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.3,
  },
  sosBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    minWidth: 64,
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
  },
  sosText: {
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
});
