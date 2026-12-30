import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemo, DemoApp } from '@stacks/demo';
import { personas, seed } from '../api/demo-data';
import { manifest } from '../api/manifest';
import { routes } from '../api/routes';
import { App } from '../web/src/App';
import { days } from '../web/src/itinerary';

const periods = [
  { startTime: '2026-12-29T18:00:00-08:00', isDaytime: false, temperature: 51, shortForecast: 'Chance Rain Showers', probabilityOfPrecipitation: { value: 40 } },
  { startTime: '2026-12-30T06:00:00-08:00', isDaytime: true, temperature: 65, shortForecast: 'Rain Showers Likely', probabilityOfPrecipitation: { value: 70 } },
  { startTime: '2026-12-30T18:00:00-08:00', isDaytime: false, temperature: 54, shortForecast: 'Rain Showers', probabilityOfPrecipitation: { value: null } },
];
const fetchForecast = vi.fn();

beforeEach(() => {
  fetchForecast.mockReset().mockResolvedValue({ ok: true, json: async () => ({ properties: { periods } }) });
  vi.stubGlobal('fetch', fetchForecast);
  localStorage.clear();
  window.location.hash = '';
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const renderOn = (iso: string) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });
  const demo = createDemo({ manifest, routes, personas, seed, storageKey: false });
  render(
    <DemoApp demo={demo}>
      <App />
    </DemoApp>,
  );
};

describe(`${manifest.name} UI (on the demo backend)`, () => {
  it('shows every plan to a signed-out visitor', async () => {
    renderOn('2026-12-27T20:00:00Z');
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    for (const d of days) {
      const items = within(screen.getByRole('region', { name: new RegExp(d.weekday) })).getAllByRole('listitem');
      expect(items.map((li) => li.textContent)).toEqual(d.plans.map((p) => `${p.time ?? ''}${p.title}${p.note ?? ''}${p.link?.label ?? ''}`));
    }
  });

  it('highlights only today, in the day and in the day links', async () => {
    renderOn('2026-12-29T20:00:00Z');
    const flag = await screen.findByText('Today');
    expect(flag.closest('section')).toHaveAttribute('id', 'tuesday');
    expect(screen.getByRole('link', { name: 'Tuesday 29, today' })).toHaveAttribute('aria-current', 'date');
    expect(screen.getAllByRole('link').filter((a) => a.hasAttribute('aria-current'))).toHaveLength(1);
  });

  it('links each flight to its status page', async () => {
    renderOn('2026-12-31T16:00:00Z');
    expect(await screen.findByRole('link', { name: 'DL 2508 flight status' })).toHaveAttribute('href', expect.stringContaining('/DL/2508?year=2026&month=12&date=31'));
    expect(screen.getByRole('link', { name: 'AS 3035 flight status' })).toHaveAttribute('href', expect.stringContaining('/AS/3035?year=2026&month=12&date=31'));
  });

  it('highlights nothing once the trip is over', async () => {
    renderOn('2027-01-02T20:00:00Z');
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByText('Today')).not.toBeInTheDocument();
  });

  it('shows the forecast for tonight and the days ahead', async () => {
    renderOn('2026-12-30T03:30:00Z'); // Tuesday evening in California
    const day = (name: string) => within(screen.getByRole('region', { name: new RegExp(name) }));
    expect(await screen.findByText('Tonight: Chance Rain Showers')).toBeInTheDocument();
    expect(day('Tuesday').getByText('Low 51° · 40% rain')).toBeInTheDocument();
    expect(day('Wednesday').getByText('Rain Showers Likely')).toBeInTheDocument();
    expect(day('Wednesday').getByText('High 65° · Low 54° · 70% rain')).toBeInTheDocument();
  });

  it('still shows the plan when the forecast cannot load', async () => {
    fetchForecast.mockRejectedValue(new Error('offline'));
    renderOn('2026-12-30T03:30:00Z');
    expect(await screen.findByText('Windmill Food Hall')).toBeInTheDocument();
    expect(screen.queryByText(/% rain|Tonight/)).not.toBeInTheDocument();
  });

  it('has one demo persona per role', () => {
    expect(personas.map((p) => p.role).sort()).toEqual(manifest.roles.map((r) => r.id).sort());
  });
});
