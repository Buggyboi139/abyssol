// The games the tests run on: the real config, with Chillwater Lake held in review so the tests keep one game of each
// state (live, in review, before launch) whatever the config says today.
import { loadGames } from '../sync/lib/config.mjs';

const IN_REVIEW = new Set(['chillwater-lake', 'silvermoss']);
export const fixtureGames = () => loadGames().map((g) => (!IN_REVIEW.has(g.slug) ? g : {
  ...g, status: 'in_review',
  platforms: Object.fromEntries(Object.entries(g.platforms || {}).map(([p, v]) => [p, { ...v, status: 'in_review', launched: undefined }])),
}));
