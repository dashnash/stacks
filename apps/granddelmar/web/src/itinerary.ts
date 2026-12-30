/** The trip, day by day, in the order it was written down. Edit this file to change the plan. */
export type Theme = 'story' | 'beach' | 'bricks' | 'garden' | 'road';

export interface Plan {
  /** As it should read on the page; left out when no time was given. */
  time?: string;
  title: string;
  note?: string;
  /** A page with live details, e.g. a flight's status. */
  link?: { label: string; url: string };
}

export interface Day {
  /** Calendar date where the trip is (Pacific time), yyyy-mm-dd. */
  date: string;
  weekday: string;
  theme: Theme;
  plans: Plan[];
}

export const TIME_ZONE = 'America/Los_Angeles';

export const days: Day[] = [
  { date: '2026-12-27', weekday: 'Sunday', theme: 'story', plans: [{ time: '6pm', title: 'Storytime' }] },
  {
    date: '2026-12-28',
    weekday: 'Monday',
    theme: 'beach',
    plans: [
      { time: '9am', title: 'Clubhouse Grill' },
      { time: '3:30pm', title: 'Shuttle to Del Mar' },
      { time: '5pm', title: 'Poseidon on the Beach' },
      { time: '6:30pm', title: 'Pickup' },
      { time: '5–9pm', title: 'Winter Wonderland' },
    ],
  },
  {
    date: '2026-12-29',
    weekday: 'Tuesday',
    theme: 'bricks',
    plans: [{ time: '8:15am', title: 'Amaya' }, { title: 'Legoland' }, { time: '6:30pm', title: 'Windmill Food Hall' }],
  },
  {
    date: '2026-12-30',
    weekday: 'Wednesday',
    theme: 'garden',
    plans: [
      { time: '9am', title: 'Amaya' },
      { time: '1–1:30pm', title: 'Horse meet n greet', note: 'Arrive 12:45' },
      { time: '3pm', title: 'Archery' },
      { time: '5–9pm', title: 'Winter Wonderland' },
      { time: '5:30pm', title: 'Amaya' },
    ],
  },
  {
    date: '2026-12-31',
    weekday: 'Thursday',
    theme: 'road',
    plans: [
      { title: 'Checkout' },
      { time: '8:15am', title: 'Amaya' },
      {
        time: '11:21am',
        title: 'Choi-Nashes fly DL 2508',
        note: 'Delta, lands in Seattle 2:40pm',
        // The flight number is used twice that day; flightId picks the leg out of San Diego.
        link: { label: 'DL 2508 flight status', url: 'https://www.flightstats.com/v2/flight-tracker/DL/2508?year=2026&month=12&date=31&flightId=1427796510' },
      },
      {
        time: '12:24pm',
        title: 'Giri-Nashes fly AS 3035',
        note: 'Alaska, lands in Sacramento 2:23pm',
        link: { label: 'AS 3035 flight status', url: 'https://www.flightstats.com/v2/flight-tracker/AS/3035?year=2026&month=12&date=31&flightId=1427783385' },
      },
    ],
  },
];

/** Today's date where the trip is, whatever time zone the phone is set to. */
export function tripDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const dayId = (day: Day) => day.weekday.toLowerCase();
export const dayNumber = (day: Day) => Number(day.date.slice(8));
