/**
 * Switch buttons (ADR-0065): the text a switch tile shows as a button and its status LED, the one
 * definition shared by the editor preview and the firmware
 * (firmware/components/esphelm_runtime/esphelm_switch.h mirrors it; fixtures/switch-button.cases.json
 * proves they agree). The label's font and lines are the display's business (SWITCH_BUTTON_FIT).
 */

/**
 * The button's text: the tile's label, else a name from its path: the last part that isn't
 * `state` or `value`, split at capitals, digits, `_` and `-`, lower case except words in
 * capitals, the first letter capitalised ("electrical.switches.anchorLight.state" → "Anchor light",
 * "bank1.relay_2" → "Relay 2", "electrical.switches.AIS.state" → "AIS").
 */
export function switchButtonText(label: string | undefined, path: string): string {
  const own = (label ?? '').trim();
  if (own !== '') return own;
  const parts = path.split('.').filter((p) => p !== '');
  while (
    parts.length > 1 &&
    (parts[parts.length - 1] === 'state' || parts[parts.length - 1] === 'value')
  )
    parts.pop();
  const last = parts[parts.length - 1] ?? '';
  const words: string[] = [];
  let word = '';
  const kind = (c: string) =>
    c >= '0' && c <= '9' ? 'digit' : c >= 'A' && c <= 'Z' ? 'upper' : 'lower';
  for (let i = 0; i < last.length; i++) {
    const c = last.charAt(i);
    if (c === '_' || c === '-') {
      if (word !== '') words.push(word);
      word = '';
      continue;
    }
    if (word !== '') {
      const prev = kind(word.charAt(word.length - 1));
      const now = kind(c);
      // A new word at a capital after a small letter or digit, and where digits start or end.
      if ((now === 'upper' && prev !== 'upper') || (now === 'digit') !== (prev === 'digit')) {
        words.push(word);
        word = '';
      }
    }
    word += c;
  }
  if (word !== '') words.push(word);
  if (words.length === 0) return 'Switch';
  // Words in capitals stay so ("AIS"); the rest are lower case.
  const acronym = (w: string) => w.length > 1 && w === w.toUpperCase() && w !== w.toLowerCase();
  const text = words.map((w) => (acronym(w) ? w : w.toLowerCase())).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What the status LED shows (SWITCH_LEDS order, mirrored by esphelm::switch_button::Led). */
export const SWITCH_LEDS = ['unknown', 'off', 'on', 'pending', 'failed'] as const;
export type SwitchLed = (typeof SWITCH_LEDS)[number];

export interface SwitchState {
  /** Connected to SignalK (a tap can be sent). */
  online: boolean;
  /** The path has had a boolean. */
  known: boolean;
  /** Its last boolean. */
  on: boolean;
  /** A tap was sent and the path hasn't confirmed it yet. */
  pending: boolean;
  /** The last tap was never confirmed. */
  failed: boolean;
}

/**
 * The LED: amber (blinking) while a tap waits for confirmation; a hollow ring when the state is
 * unknown or the display is offline; red when the last tap wasn't confirmed; else green (on) or
 * dark (off).
 */
export function switchLed(s: SwitchState): SwitchLed {
  if (s.pending) return 'pending';
  if (!s.online || !s.known) return 'unknown';
  if (s.failed) return 'failed';
  return s.on ? 'on' : 'off';
}
