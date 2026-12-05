// Tank colours: one fixed colour per player slot (room number), so a tank keeps its colour for the whole game.
// Slots are never reshuffled when players leave. Light Gray is the 16th entry (spare) and is only reached if the player cap is raised to 16.
export const TANK_COLORS = [
  { name: 'White', hex: '#F9FFFE' }, { name: 'Gray', hex: '#474F52' }, { name: 'Black', hex: '#1D1D21' }, { name: 'Brown', hex: '#835432' },
  { name: 'Red', hex: '#B02E26' }, { name: 'Orange', hex: '#F9801D' }, { name: 'Yellow', hex: '#FED83D' }, { name: 'Lime', hex: '#80C71F' },
  { name: 'Green', hex: '#5E7C16' }, { name: 'Cyan', hex: '#169C9C' }, { name: 'Light Blue', hex: '#3AB3DA' }, { name: 'Blue', hex: '#3C44AA' },
  { name: 'Purple', hex: '#8932B8' }, { name: 'Magenta', hex: '#C74EBD' }, { name: 'Pink', hex: '#F38BAA' }, { name: 'Light Gray', hex: '#9D9D97' }, // the 16th (spare) colour
];

/** Colour of slot n (1-based). */
export const colorForSlot = (n) => TANK_COLORS[(((Number(n) || 1) - 1) % TANK_COLORS.length + TANK_COLORS.length) % TANK_COLORS.length];

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** WCAG relative luminance, 0 (black) to 1 (white). */
export const lum = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const rgba = (hex, a) => { const [r, g, b] = rgb(hex); return `rgba(${r},${g},${b},${a})`; };
/** Readable label colour on top of a fill. */
export const textOn = (hex) => (lum(hex) > 0.35 ? '#111111' : '#ffffff');
/** Discord embed colour (pure black reads as "no colour" in Discord, so it is nudged). */
export const embedColor = (c) => (c.name === 'Black' ? 0x010101 : parseInt(c.hex.slice(1), 16));
