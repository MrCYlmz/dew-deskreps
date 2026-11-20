import { describe, expect, it } from 'vitest';
import { formatClockTime } from '../../src/logic/formatClockTime';
import { isoFromLocalTime } from '../helpers/state';

describe('formatClockTime', () => {
  it('shows a morning time as zero-padded local HH:MM', () => {
    expect(formatClockTime(isoFromLocalTime(8, 5))).toBe('08:05');
  });

  it('shows an afternoon time in 24-hour form', () => {
    expect(formatClockTime(isoFromLocalTime(14, 30))).toBe('14:30');
  });

  it('shows midnight as 00:00', () => {
    expect(formatClockTime(isoFromLocalTime(0, 0))).toBe('00:00');
  });
});
