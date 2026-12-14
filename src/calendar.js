import { dayIn, nextMidnight } from '../server/zone.js';

// A mobile browser can suspend timers while the display is off. Check the
// date on resume as well, without interrupting navigation during the day.
export function watchCalendar(refresh) {
  let day = dayIn(Date.now()), timer;
  function check() {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = Date.now(), current = dayIn(now);
    timer = setTimeout(check, nextMidnight(now) - now);
    if (day !== current) {
      day = current;
      refresh();
    }
  }
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  check();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('pageshow', check);
  };
}
