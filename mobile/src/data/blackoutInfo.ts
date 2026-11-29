/**
 * Verified offline Berlin blackout, emergency contact, and civil-defense
 * radio reference data.
 *
 * Pure TypeScript module with zero React Native imports or runtime network
 * calls so it can be shared cleanly across mobile UI, web builds, and Node
 * verification scripts.
 */

export interface BlackoutPhoneEntry {
  id: string;
  label: string;
  subtitle: string;
  displayNumber: string;
  dialNumber: string;
  tone: "critical" | "urgent" | "utility";
}

export interface EmergencyRadioFrequency {
  id: string;
  station: string;
  fmMhz: string;
  dabChannel: string;
  role: string;
  primary?: boolean;
}

const VALID_TEL_PATTERN = /^[0-9+*#]{2,15}$/;

/**
 * Strips common formatting punctuation from a phone string and validates that
 * it is safe for a `tel:` URI. Returns the sanitized dial string or `null`.
 */
export function sanitizeTelNumber(raw: string): string | null {
  const cleaned = raw.replace(/[\s\-().]/g, "");
  return VALID_TEL_PATTERN.test(cleaned) ? cleaned : null;
}

export const BERLIN_BLACKOUT_NUMBERS: readonly BlackoutPhoneEntry[] = [
  {
    id: "fire-ambulance",
    label: "Fire & Ambulance",
    subtitle: "Feuerwehr & Rettungsdienst \u00B7 24/7",
    displayNumber: "112",
    dialNumber: "112",
    tone: "critical",
  },
  {
    id: "police",
    label: "Police",
    subtitle: "Polizei \u00B7 24/7",
    displayNumber: "110",
    dialNumber: "110",
    tone: "urgent",
  },
  {
    id: "medical-on-call",
    label: "Medical On-Call",
    subtitle: "\u00C4rztlicher Bereitschaftsdienst \u00B7 Non-urgent",
    displayNumber: "116 117",
    dialNumber: "116117",
    tone: "urgent",
  },
  {
    id: "poison-control",
    label: "Poison Control",
    subtitle: "Giftnotruf Charit\u00E9 Berlin \u00B7 24/7",
    displayNumber: "030 19240",
    dialNumber: "03019240",
    tone: "urgent",
  },
  {
    id: "power-grid",
    label: "Power Grid Outages",
    subtitle: "Stromnetz Berlin \u00B7 24/7 Free",
    displayNumber: "0800 211 25 25",
    dialNumber: "08002112525",
    tone: "utility",
  },
  {
    id: "gas-leak",
    label: "Gas Leak / Odor",
    subtitle: "GASAG / NBB \u00B7 24/7 Emergency",
    displayNumber: "030 7872 72",
    dialNumber: "030787272",
    tone: "utility",
  },
  {
    id: "water-sewage",
    label: "Water & Sewage",
    subtitle: "Berliner Wasserbetriebe \u00B7 24/7 Free",
    displayNumber: "0800 292 75 87",
    dialNumber: "08002927587",
    tone: "utility",
  },
] as const;

export const BERLIN_EMERGENCY_RADIO: readonly EmergencyRadioFrequency[] = [
  {
    id: "rbb24-inforadio",
    station: "rbb24 Inforadio",
    fmMhz: "93.1 MHz",
    dabChannel: "DAB+ 7D / 10B",
    role: "24/7 Berlin breaking crisis news & district alerts",
    primary: true,
  },
  {
    id: "rbb-88-8",
    station: "rbb 88.8",
    fmMhz: "88.8 MHz",
    dabChannel: "DAB+ 7D / 10B",
    role: "Official Berlin Senate & civil-defense broadcasts",
    primary: true,
  },
  {
    id: "dlf",
    station: "Deutschlandfunk (Dlf)",
    fmMhz: "97.7 MHz",
    dabChannel: "DAB+ 5C",
    role: "National BBK civil-protection alerts & directives",
    primary: true,
  },
  {
    id: "dlf-kultur",
    station: "Deutschlandfunk Kultur",
    fmMhz: "89.6 MHz",
    dabChannel: "DAB+ 5C",
    role: "National public emergency backup broadcast",
  },
] as const;

export const BLACKOUT_COMM_NOTES = {
  noSignalTip:
    "No cell signal? Walk to any 24/7 Feuerwache or Kat-Leuchtturm on the map above to relay 112 via BOS radio.",
  radioTip:
    "Keep a battery or hand-crank FM radio ready \u2014 UKW transmitters run on backup diesel generators when mobile networks fail.",
} as const;
