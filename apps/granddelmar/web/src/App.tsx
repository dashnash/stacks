import { useEffect, useRef, useState } from 'react';
import { AccountMenu, BuildVersion } from '@stacks/web';
import { manifest } from '../../api/manifest';
import { dayId, dayNumber, days, tripDate, type Day } from './itinerary';
import { HeroScene, Scene } from './scenes';
import { useForecast, type DayWeather } from './weather';

/** Today's trip date, kept right when the page is left open overnight or reopened from the background. */
function useTripDate(): string {
  const [date, setDate] = useState(() => tripDate(new Date()));
  useEffect(() => {
    const update = () => setDate(tripDate(new Date()));
    const timer = setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return date;
}

function Weather({ weather }: { weather: DayWeather }) {
  const { high, low, text, rain } = weather;
  const temps = [high !== undefined && `High ${high}°`, low !== undefined && `Low ${low}°`, rain && `${rain}% rain`].filter(Boolean);
  return (
    <p className="weather">
      <b>{high === undefined ? `Tonight: ${text}` : text}</b> <span>{temps.join(' · ')}</span>
    </p>
  );
}

function DaySection({ day, today, weather }: { day: Day; today: boolean; weather?: DayWeather }) {
  const id = dayId(day);
  return (
    <section id={id} className={`day ${day.theme}${today ? ' today' : ''}`} aria-labelledby={`${id}-title`}>
      <Scene theme={day.theme} />
      <div className="plan">
        <div className="day-head">
          <h2 id={`${id}-title`}>
            {day.weekday} <span className="date">December {dayNumber(day)}</span>
          </h2>
          {today && <p className="today-flag">Today</p>}
        </div>
        {weather && <Weather weather={weather} />}
        <ol>
          {day.plans.map((p, i) => (
            <li key={i} className={p.time ? undefined : 'untimed'}>
              {p.time && <span className="time">{p.time}</span>}
              <span className="what">
                {p.title}
                {p.note && <span className="note">{p.note}</span>}
                {p.link && (
                  <a className="more" href={p.link.url} target="_blank" rel="noreferrer">
                    {p.link.label}
                  </a>
                )}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function App() {
  const today = useTripDate();
  const forecast = useForecast();
  const opened = useRef(false);

  // Open on today's plan, unless the link points at a day. Sunday is already just under the title.
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const target = days.find((d) => `#${dayId(d)}` === window.location.hash) ?? days.slice(1).find((d) => d.date === today);
    if (!target) return;
    const show = () => document.getElementById(dayId(target))?.scrollIntoView?.({ behavior: 'instant' });
    show();
    // The fonts change the height of the days above, so line it up again once they are in.
    void document.fonts?.ready.then(show);
  }, [today]);

  return (
    <div className="page">
      {/* Platform rule: the account menu sits at the top right of the header (tools/app-conformance). */}
      <header className="top">
        <HeroScene />
        <div className="bar">
          <h1>{manifest.name}</h1>
          <AccountMenu className="account" />
        </div>
        <p className="dates">December 27–31</p>
      </header>
      <nav className="days" aria-label="Days">
        {days.map((d) => (
          <a key={d.date} href={`#${dayId(d)}`} aria-label={`${d.weekday} ${dayNumber(d)}${d.date === today ? ', today' : ''}`} aria-current={d.date === today ? 'date' : undefined}>
            <span>{d.weekday.slice(0, 3)}</span>
            <b>{dayNumber(d)}</b>
          </a>
        ))}
      </nav>
      <main>
        {days.map((d) => (
          <DaySection key={d.date} day={d} today={d.date === today} weather={d.date >= today ? forecast[d.date] : undefined} />
        ))}
      </main>
      {/* Platform rule: the build is shown on every screen (tools/app-conformance). */}
      <footer className="foot">
        Forecast: National Weather Service · <BuildVersion className="build" />
      </footer>
    </div>
  );
}
