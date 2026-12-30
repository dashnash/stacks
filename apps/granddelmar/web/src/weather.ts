import { useEffect, useState } from 'react';
import { tripDate } from './itinerary';

/**
 * The official US forecast (National Weather Service: free, no key) for the resort's grid square, as
 * https://api.weather.gov/points/32.94,-117.20 names it. The browser asks for it directly, so the
 * origin is in the manifest's `csp.connectSrc`.
 */
export const FORECAST_URL = 'https://api.weather.gov/gridpoints/SGX/57,24/forecast';
const REFRESH_MS = 60 * 60_000;

export interface DayWeather {
  /** Missing in the evening, when only tonight is left. */
  high?: number;
  low?: number;
  /** In the forecaster's words, e.g. "Rain Showers Likely". */
  text: string;
  /** Highest chance of rain left that day, in percent. */
  rain?: number;
}

interface Period {
  startTime: string;
  isDaytime: boolean;
  temperature: number;
  shortForecast: string;
  probabilityOfPrecipitation?: { value: number | null };
}

/** Forecast periods (a day, then its night) by trip date. A period after midnight belongs to the night before. */
export function byDate(periods: Period[]): Record<string, DayWeather> {
  const out: Record<string, DayWeather> = {};
  for (const p of periods) {
    const start = new Date(p.startTime);
    const date = tripDate(p.isDaytime ? start : new Date(start.getTime() - 6 * 3_600_000));
    const before = out[date];
    const rain = Math.max(before?.rain ?? 0, p.probabilityOfPrecipitation?.value ?? 0);
    out[date] = {
      ...before,
      ...(p.isDaytime ? { high: p.temperature } : { low: p.temperature }),
      text: before?.text ?? p.shortForecast,
      ...(rain ? { rain } : {}),
    };
  }
  return out;
}

/** The forecast by date; empty until it loads. The plan matters more, so a failure just leaves the weather out. */
export function useForecast(): Record<string, DayWeather> {
  const [forecast, setForecast] = useState<Record<string, DayWeather>>({});
  useEffect(() => {
    let live = true;
    let loadedAt = 0;
    const load = async () => {
      if (Date.now() - loadedAt < REFRESH_MS) return;
      try {
        const res = await fetch(FORECAST_URL);
        if (!res.ok) return;
        const next = byDate(((await res.json()) as { properties: { periods: Period[] } }).properties.periods);
        loadedAt = Date.now();
        if (live) setForecast(next);
      } catch {
        // Offline or the service is down: the next tick tries again.
      }
    };
    void load();
    const timer = setInterval(() => void load(), 60_000);
    const onShow = () => void load();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, []);
  return forecast;
}
