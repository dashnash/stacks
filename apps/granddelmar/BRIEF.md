# Grand Del Mar

## What it is for

One page with the family's trip itinerary, day by day, quick to read on a phone.

## Who uses it

The family. The owner chose to make it public: anyone with the link can read it without signing in.

## Roles

- Owner: manages access.
- Member: anyone who signs in. Sees the same page as everyone else.

## What it tracks (entities and fields)

Nothing is stored. The itinerary is code, in `web/src/itinerary.ts`: days (date, theme) with items
(time as written, title, optional note). To change the plan, edit that file.
Each day still to come also shows the National Weather Service forecast, fetched live by the browser
(`web/src/weather.ts`); if it can't load, the page simply leaves it out.

## What signed-out visitors see

The whole itinerary.

## Look and feel

Mediterranean estate (warm stone, gardens), San Diego coast (beach, sunset), and bright toy bricks for
the theme-park day. Original SVG and CSS art only: no logos, trademarks used as artwork, or photos.

## User stories

- I open the page on my phone and today's day is highlighted and in view.
- I can jump to any other day.
- I can see at a glance what time each thing is.
- I can see the forecast for today and the days ahead, and who is on which flight home.
