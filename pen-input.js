/* Pencil dwell / release classification. Screen positions are CSS pixels;
 * saved points are unrounded image coordinates. No DOM, smoothing or coordinate writes. */
const PenInput = (() => {
  const defaults = Object.freeze({
    dwellMs: 150,
    steadyRadiusPx: 1,
    releaseMs: 80,
    releaseRadiusPx: 2,
    jitterMarginPx: 0.1, // Margin around the jitter actually observed during dwell.
    driftPx: 0.2,       // Maximum shift between the first and last thirds of a dwell window.
    directionSamples: 3,
    straightness: 0.9,  // Net travel / path length: reject persistent directional motion.
    pollMs: 20,
    ringRadiusPx: 11
  });
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const different = (a, b) => a[0] !== b[0] || a[1] !== b[1];

  function create(time, screen, point, options = {}) {
    const cfg = {...defaults, ...options};
    let samples = [{time, screen: screen.slice()}], current = point.slice(), last = screen.slice();
    let candidate = null, tail = null, run = null, lastChange = time, acquireAfter = time + cfg.dwellMs;
    let active = true;

    // Piecewise-held samples include the position at the beginning of the window.
    // A timer need not invent move events when the pen is completely still.
    function windowAt(now) {
      const start = now - cfg.dwellMs;
      while (samples.length > 1 && samples[1].time <= start) samples.shift();
      return [{time: start, screen: samples[0].screen}, ...samples.filter(p => p.time > start)];
    }
    function mean(window, begin, end) {
      const total = [0, 0];
      window.forEach((p, i) => {
        const dt = Math.max(0, Math.min(end, window[i + 1]?.time ?? end) - Math.max(begin, p.time));
        total[0] += dt * p.screen[0]; total[1] += dt * p.screen[1];
      });
      return total.map(v => v / (end - begin));
    }
    function coherent(window) {
      let length = 0, changes = 0;
      for (let i = 1; i < window.length; i++) {
        const step = distance(window[i].screen, window[i - 1].screen);
        length += step;
        if (step > 0) changes++;
      }
      return changes >= cfg.directionSamples && length > cfg.jitterMarginPx &&
          distance(window[0].screen, window.at(-1).screen) > cfg.straightness * length;
    }
    function stable(window, now) {
      const begin = now - cfg.dwellMs, third = cfg.dwellMs / 3;
      const center = mean(window, begin, now);
      return window.every(p => distance(p.screen, center) <= cfg.steadyRadiusPx) &&
          distance(mean(window, begin, begin + third), mean(window, now - third, now)) <= cfg.driftPx &&
          !coherent(window);
    }
    function capture(window, now) {
      candidate = {point: current.slice(), screen: last.slice(), time: now,
        low: [0, 1].map(j => Math.min(...window.map(p => p.screen[j]))),
        high: [0, 1].map(j => Math.max(...window.map(p => p.screen[j])))};
      tail = null;
      run = null;
    }
    function invalidate(now, since = now) {
      candidate = null;
      tail = null;
      // Reacquisition needs a fresh dwell after departure, not a second dwell after the grace period.
      acquireAfter = Math.max(acquireAfter, since + cfg.dwellMs);
    }
    function check(now, acquire) {
      if (!active) return;
      const window = windowAt(now);
      if (candidate) {
        const offset = distance(last, candidate.screen);
        if (offset > cfg.releaseRadiusPx) invalidate(now);
        else {
          const outside = last.some((v, j) => v < candidate.low[j] - cfg.jitterMarginPx ||
                                              v > candidate.high[j] + cfg.jitterMarginPx);
          const motion = candidate.time >= now - cfg.dwellMs ?
              [{time: candidate.time, screen: candidate.screen}, ...window.filter(p => p.time > candidate.time)] : window;
          if (!tail && (outside || coherent(motion) || !stable(window, now)))
            tail = {since: Math.max(candidate.time, run?.since ?? lastChange), max: offset};
          if (tail) {
            tail.max = Math.max(tail.max, offset);
            if (tail.max > cfg.releaseRadiusPx || now - tail.since > cfg.releaseMs)
              invalidate(now, tail.since);
          }
        }
      }
      if (!acquire || now < acquireAfter || !stable(window, now)) return;
      if (!candidate) capture(window, now);
      // Even a sub-jitter-radius correction is retained after an exact quiet dwell.
      // During jitter, keep the existing ring rather than chase every incoming sample.
      else if (!tail && now - lastChange >= cfg.dwellMs && different(current, candidate.point))
        capture(window, now);
    }
    function sample(now, screen, point) {
      if (!active) return;
      if (different(screen, last)) {
        const delta = screen.map((v, i) => v - last[i]);
        // Track the beginning of a directional excursion, including small leading steps.
        if (!run || now - lastChange >= cfg.dwellMs ||
            delta[0] * run.delta[0] + delta[1] * run.delta[1] <= 0)
          run = {since: now, delta};
        else run.delta = delta;
        lastChange = now;
        last = screen.slice();
        samples.push({time: now, screen: last.slice()});
      }
      if (point) current = point.slice();
    }
    return {
      get candidate() { return candidate; },
      move(now, screen, point) { sample(now, screen, point); check(now, false); },
      tick(now) { check(now, true); },
      release(now, screen) {
        // Up coordinates classify the tail only. They cannot overwrite the final point.
        sample(now, screen, null);
        check(now, false);
        const final = (candidate?.point ?? current).slice();
        this.cancel();
        return final;
      },
      cancel() { active = false; candidate = tail = run = null; samples = []; }
    };
  }
  return {defaults, create};
})();
if (typeof module !== "undefined") module.exports = PenInput;
