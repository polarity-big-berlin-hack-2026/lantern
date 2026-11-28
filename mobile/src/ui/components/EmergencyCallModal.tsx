import React, { useEffect, useRef } from "react";
import {
  Animated,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { LanternTheme } from "../theme";

interface EmergencyCallModalProps {
  visible: boolean;
  emergencyNumber: string;
  theme: LanternTheme;
  onClose: () => void;
}

const SAFE_PHONE_RE = /^[0-9+*#]{2,15}$/;

function sanitizeDialNumber(raw: string): string {
  const cleaned = raw.replace(/[\s\-().]/g, "");
  return SAFE_PHONE_RE.test(cleaned) ? cleaned : "112";
}

export function EmergencyCallModal({
  visible,
  emergencyNumber,
  theme,
  onClose,
}: EmergencyCallModalProps) {
  const safeNumber = sanitizeDialNumber(emergencyNumber);
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(24)).current;

  useEffect(() => {
    if (Platform.OS !== "web" || !visible) return;
    fadeAnim.setValue(0);
    slideAnim.setValue(24);
    const anim = Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 160,
        useNativeDriver: false,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 190,
        useNativeDriver: false,
      }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [visible, fadeAnim, slideAnim]);

  useEffect(() => {
    if (Platform.OS !== "web" || !visible || typeof window === "undefined") {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [visible, onClose]);

  const handleDial = async () => {
    onClose();
    const url = `tel:${safeNumber}`;
    try {
      await Linking.openURL(url);
    } catch {
      // Ignore if running in simulator without dialer
    }
  };

  const sheetContent = (
    <Pressable
      style={[
        styles.sheet,
        { backgroundColor: theme.surface, borderColor: theme.border },
      ]}
      onPress={(e) => e.stopPropagation()}
    >
      <View style={[styles.iconWrap, { backgroundColor: theme.redSoft }]}>
        <Ionicons name="call" size={26} color={theme.red} />
      </View>
      <Text style={[styles.title, { color: theme.text }]}>
        Emergency Call {safeNumber}
      </Text>
      <Text style={[styles.subtitle, { color: theme.text2 }]}>
        Emergency calls route over any available cell tower—even without your
        carrier&apos;s signal.
      </Text>

      <Pressable
        onPress={handleDial}
        style={({ pressed }) => [
          styles.dialBtn,
          { backgroundColor: theme.red, opacity: pressed ? 0.85 : 1 },
        ]}
      >
        <Text style={styles.dialText}>Dial {safeNumber} Now</Text>
      </Pressable>

      <Pressable
        onPress={onClose}
        style={({ pressed }) => [
          styles.cancelBtn,
          { backgroundColor: theme.surface2, opacity: pressed ? 0.8 : 1 },
        ]}
      >
        <Text style={[styles.cancelText, { color: theme.text }]}>Cancel</Text>
      </Pressable>
    </Pressable>
  );

  // On web, avoid React Native Web's full-viewport Modal portal so the overlay
  // stays clipped inside AndroidSimulatorFrame's portrait screen container.
  if (Platform.OS === "web") {
    if (!visible) return null;
    return (
      <View
        style={[StyleSheet.absoluteFillObject, styles.webModalLayer]}
        accessibilityViewIsModal
      >
        <Animated.View style={[styles.flex, { opacity: fadeAnim }]}>
          <Pressable
            style={[styles.backdrop, { backgroundColor: theme.overlay }]}
            onPress={onClose}
          >
            <Animated.View
              style={[
                styles.sheetWrap,
                { transform: [{ translateY: slideAnim }] },
              ]}
            >
              {sheetContent}
            </Animated.View>
          </Pressable>
        </Animated.View>
      </View>
    );
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable
        style={[styles.backdrop, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      >
        {sheetContent}
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  webModalLayer: {
    zIndex: 1000,
    elevation: 1000,
  },
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    padding: 16,
  },
  sheetWrap: {
    width: "100%",
  },
  sheet: {
    width: "100%",
    borderRadius: 28,
    borderWidth: 1,
    padding: 22,
    alignItems: "center",
  },
  iconWrap: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  title: {
    fontSize: 20,
    fontWeight: "700",
    letterSpacing: -0.3,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
    marginTop: 6,
    marginBottom: 20,
  },
  dialBtn: {
    width: "100%",
    paddingVertical: 15,
    borderRadius: 16,
    alignItems: "center",
    marginBottom: 10,
  },
  dialText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
  },
  cancelBtn: {
    width: "100%",
    paddingVertical: 14,
    borderRadius: 16,
    alignItems: "center",
  },
  cancelText: {
    fontSize: 15,
    fontWeight: "600",
  },
});
