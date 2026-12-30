import { describe, expect, it } from 'vitest';
import { days, tripDate } from '../web/src/itinerary';
import { byDate } from '../web/src/weather';

describe('the itinerary', () => {
  it('runs on consecutive days whose weekday names match their dates', () => {
    expect(days.map((d) => d.date)).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']);
    for (const d of days) {
      expect(new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })).toBe(d.weekday);
    }
  });

  it('goes by the date in California, not the phone or UTC', () => {
    expect(tripDate(new Date('2026-12-29T07:59:00Z'))).toBe('2026-12-28');
    expect(tripDate(new Date('2026-12-29T08:00:00Z'))).toBe('2026-12-29');
  });
});

describe('byDate', () => {
  it('counts a period that starts after midnight as the night before', () => {
    const period = { startTime: '2026-12-30T01:00:00-08:00', isDaytime: false, temperature: 50, shortForecast: 'Cloudy' };
    expect(byDate([period])).toEqual({ '2026-12-29': { low: 50, text: 'Cloudy' } });
  });
});
