import { dayIn, dayStart } from '../server/zone.js';

// Triggers the GitHub Actions sync workflows on Cloudflare's cron schedule,
// because GitHub's own schedule trigger is best-effort and drops hourly runs.

// Every 15 minutes: the full hourly pull on the hour's first, the quick pull (everything
// but the store listing, whose iTunes calls Apple limits) on the other three.
// Cloudflare schedules in UTC. Dispatch one extra quick pull at midnight
// Chicago time, including the two dates on which the UTC offset changes.
const MIDNIGHT = '0 5,6 * * *';
export const SCHEDULE = {
  [MIDNIGHT]: ['sync-hourly.yml', { what: 'quick' }],
  '7 * * * *': ['sync-hourly.yml'],
  '22,37,52 * * * *': ['sync-hourly.yml', { what: 'quick' }],
  '20 2,14 * * *': ['sync-daily.yml'],
};

export async function dispatchWorkflow(workflow, env, fetchImpl = fetch, inputs = null) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  const repo = String(env.GITHUB_REPO || '').trim();
  const ref = String(env.GITHUB_REF || 'main').trim();
  if (!token) throw new Error('Missing GITHUB_TOKEN secret');
  if (!repo) throw new Error('Missing GITHUB_REPO variable');

  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'abyssol-sync-cron',
      'x-github-api-version': '2022-11-28',
    },
    body: JSON.stringify(inputs ? { ref, inputs } : { ref }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`GitHub dispatch for ${workflow} failed (${res.status}): ${detail}`);
  }
  return { workflow, repo, ref, status: res.status };
}

export default {
  async scheduled(controller, env) {
    const job = SCHEDULE[controller.cron];
    if (!job) throw new Error(`Unknown cron expression: ${controller.cron}`);
    if (controller.cron === MIDNIGHT) {
      const at = controller.scheduledTime;
      if (Math.floor(at / 60000) !== dayStart(dayIn(at)) / 60000) return;
    }
    await dispatchWorkflow(job[0], env, fetch, job[1] || null);
  },
  fetch() {
    return new Response('Not found', { status: 404 });
  },
};
