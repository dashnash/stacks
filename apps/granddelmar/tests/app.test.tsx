import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemo, DemoApp } from '@stacks/demo';
import { personas, seed } from '../api/demo-data';
import { manifest } from '../api/manifest';
import { routes } from '../api/routes';
import { App } from '../web/src/App';
import { days } from '../web/src/itinerary';

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
});
afterEach(() => vi.useRealTimers());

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
      expect(items.map((li) => li.textContent)).toEqual(d.plans.map((p) => `${p.time ?? ''}${p.title}${p.note ?? ''}`));
    }
  });

  it('highlights only today, in the day and in the day links', async () => {
    renderOn('2026-12-29T20:00:00Z');
    const flag = await screen.findByText('Today');
    expect(flag.closest('section')).toHaveAttribute('id', 'tuesday');
    expect(screen.getByRole('link', { name: 'Tuesday 29, today' })).toHaveAttribute('aria-current', 'date');
    expect(screen.getAllByRole('link').filter((a) => a.hasAttribute('aria-current'))).toHaveLength(1);
  });

  it('highlights nothing once the trip is over', async () => {
    renderOn('2027-01-02T20:00:00Z');
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByText('Today')).not.toBeInTheDocument();
  });

  it('has one demo persona per role', () => {
    expect(personas.map((p) => p.role).sort()).toEqual(manifest.roles.map((r) => r.id).sort());
  });
});
