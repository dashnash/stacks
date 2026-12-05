import type { AppDeps, AppRoutes } from '@stacks/api';

/**
 * Conductor keeps no data of its own (`docs/specs/198-conductor.md`): rooms, joining and a game's results
 * come from the platform's `gameServer` module (`POST /rooms`, `GET /rooms/:id`, `GET
 * /rooms/by-code/:code`), and the room's server is `game/server.ts`. No picture or coordinate is
 * ever stored.
 */
export function routes(_api: AppRoutes<AppDeps>) {}
