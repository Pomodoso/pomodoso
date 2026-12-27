// Same design tokens as docs/mockups/mobile/*.html — keep in sync until this
// becomes a shared package consumed by more than one native client.
//
// Every colour used for text reaches 4.5:1 on bg, surface and its own soft
// background, and under white. Keep it that way when changing one.
export const colors = {
  bg: '#FBFAF7',
  surface: '#FFFFFF',
  border: '#E8E5DD',
  borderStrong: '#D6D2C8',
  text: '#1A1A17',
  textSecondary: '#5F5D55',
  textTertiary: '#6F6B62',
  accent: '#B44C37',
  // The logo's own colour, for the mark itself: it has to match the static
  // native splash. Too light for text.
  brand: '#C8553D',
  accentSoft: '#FAEEEA',
  success: '#477747',
  successSoft: '#EBF1E9',
  warning: '#92651A',
  warningSoft: '#FAF1DE',
  info: '#486CA1',
  infoSoft: '#E9EFF7',
  delayed: '#795CB1', // matches extension's TaskStatus 'delayed' — no existing token fit
  delayedSoft: '#F1ECF9',
  break: '#287878', // extension's badge color scheme: "break = teal"
  breakSoft: '#E7F3F3',
} as const;

export const fontMono = 'SpaceMono-Regular';

// The text sizes screens share. Touch targets are at least 44x44.
export const type = {
  screenTitle: { fontSize: 27, fontWeight: '700' },
  detailTitle: { fontSize: 23, fontWeight: '700' },
  rowTitle: { fontSize: 16, fontWeight: '500' },
  secondary: { fontSize: 13 },
  sectionHeader: { fontSize: 13, fontWeight: '700' },
  button: { fontSize: 15, fontWeight: '700' },
  tab: { fontSize: 11.5, fontWeight: '500' },
} as const;
