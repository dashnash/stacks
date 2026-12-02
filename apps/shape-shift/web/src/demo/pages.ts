/**
 * Extra demo pages for `npm run verify-app` to screenshot, beyond the home page (signed out and as
 * every persona). `waitFor` is a CSS selector to wait for before the picture.
 */
export interface ScreenshotPage {
  name: string;
  hash: string;
  as?: string[];
  waitFor?: string;
}

/**
 * `#/autoplay`: the desktop paired with the pretend phone, which plays a standing game: pictured at
 * its first verdict (the lit-up silhouette). `#/autoplay/results` ends the game after that verdict
 * (the pretend player presses End game), so the results show within the screenshot's wait.
 */
export const screenshotPages: ScreenshotPage[] = [
  { name: 'playing', hash: '#/autoplay', waitFor: '.grade-line' },
  { name: 'results', hash: '#/autoplay/results', waitFor: '[data-game="over"]' },
];
