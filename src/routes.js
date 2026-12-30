// One set of destinations for the dashboard, saved links and regression pushes.
export const slugs = ['pearl-tide', 'chillwater-lake', 'silvermoss'];
export const reportPages = ['checkout', 'breakdown', 'diagnostics', 'loads', 'graphics', 'portfolio'];
export const focusPages = { store: 'checkout', funnel: 'breakdown', load: 'loads', gfx: 'graphics' };

export function dashboardRoute(hash) {
  const match = /^#\/(overview|game\/([a-z0-9-]+))(?:\?(.*))?$/.exec(hash);
  const query = new URLSearchParams(match?.[3]);
  const platform = query.get('platform');
  const range = query.get('range');
  const focus = query.get('focus');
  const page = match?.[1] === 'overview' ? 'portfolio'
    : reportPages.includes(focus) ? focus
    : Object.hasOwn(focusPages, focus) ? focusPages[focus] : 'home';
  return {
    slug: slugs.includes(match?.[2]) ? match[2] : slugs[0],
    days: ['7d', '30d', '90d'].includes(range) ? parseInt(range, 10) : 7,
    platform: ['ios', 'android'].includes(platform) ? platform : 'all',
    page,
  };
}
