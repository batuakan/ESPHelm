import { describe, expect, it } from 'vitest';
import { switchButtonText, switchLed } from '../src/switchButton.js';
import { SWITCH_BUTTON_CASES } from './fixtures.js';

describe('switch buttons (ADR-0065)', () => {
  for (const c of SWITCH_BUTTON_CASES.text)
    it(`label ${JSON.stringify(c.label)} on ${c.path} reads ${c.expected}`, () =>
      expect(switchButtonText(c.label ?? undefined, c.path)).toBe(c.expected));
  for (const { expected, ...state } of SWITCH_BUTTON_CASES.led)
    it(`${JSON.stringify(state)} lights ${expected}`, () =>
      expect(switchLed(state)).toBe(expected));
});
