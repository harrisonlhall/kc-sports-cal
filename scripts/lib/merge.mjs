import { PAST_WINDOW_MS } from "./teams.mjs";
import { similar, stableKeys } from "./match.mjs";

const SAME_SLOT_MS = 6 * 3600_000;
const FINAL_NOTE = /^Final:/;

export function competitionCompatible(left, right) {
  const a = String(left || "").trim().toLowerCase();
  const b = String(right || "").trim().toLowerCase();
  if (!a || !b) return true;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  return similar(a, b);
}

function sameFixture(left, right) {
  if (left.session && right.session && left.session !== right.session) return false;
  if (Boolean(left.postponed) !== Boolean(right.postponed)) return false;
  const delta = Math.abs(left.start.getTime() - right.start.getTime());
  const alike = similar(left.opponent, right.opponent) || similar(left.title, right.title);
  if (!alike) return false;
  // Sources often disagree on the cup's display name for one kickoff.
  // A different competition days later is a different match.
  if (delta <= 2 * 3600_000) return true;
  if (!competitionCompatible(left.competition, right.competition)) return false;
  if (delta <= 3 * 3600_000) return true;
  if (left.home != null && right.home != null && left.home !== right.home) return false;
  return delta <= 7 * 86400_000;
}

function bestMatch(event, candidates, used) {
  let best = null;
  let bestDelta = Infinity;
  for (const candidate of candidates) {
    if (!candidate?.uid || used.has(candidate.uid)) continue;
    if (!sameFixture(event, candidate)) continue;
    const delta = Math.abs(event.start.getTime() - candidate.start.getTime());
    if (delta < bestDelta) {
      best = candidate;
      bestDelta = delta;
    }
  }
  return best;
}

function adoptNote(event, match) {
  if (event.note || !match.note) return;
  if (FINAL_NOTE.test(match.note)) {
    const close = Math.abs(event.start.getTime() - match.start.getTime()) <= 3 * 3600_000;
    // A result belongs to the match that produced it. An unplayed or
    // different kickoff must not inherit "Final:" from a nearby fixture.
    if (!close || (event.start.getTime() > Date.now() && event.completed !== true)) return;
  }
  event.note = match.note;
}

/** True when `event` is the listing a source has marked postponed or cancelled. */
export function samePostponedSlot(event, postponed) {
  if (!postponed) return false;
  if (event.uid && postponed.uid && event.uid === postponed.uid) return true;
  const delta = Math.abs(event.start.getTime() - postponed.start.getTime());
  if (delta > SAME_SLOT_MS) return false;
  if (event.home != null && postponed.home != null && event.home !== postponed.home) return false;
  const alike = similar(event.opponent, postponed.opponent) || similar(event.title, postponed.title);
  if (!alike) return false;
  return competitionCompatible(event.competition, postponed.competition);
}

export function omitSuperseded(events, postponed) {
  const blocked = (postponed || []).filter((event) => event?.postponed && event.start);
  return events.filter((event) => {
    if (event.postponed) return false;
    return !blocked.some((gone) => samePostponedSlot(event, gone));
  });
}

export function mergeEspnAndSofa(team, espnEvents, sofaEvents) {
  const postponed = [...(espnEvents || []), ...(sofaEvents || [])].filter((event) => event?.postponed);
  const primary = (espnEvents || []).filter((event) => !event.postponed);
  const secondary = (sofaEvents || []).filter((event) => !event.postponed);
  const used = new Set();
  const fresh = [];
  let corrected = 0;
  for (const event of primary) {
    const match = bestMatch(event, secondary, used);
    if (match) {
      used.add(match.uid);
      if (event.timeValid === false) {
        event.start = match.start;
        event.end = match.end;
        event.timeCorrected = true;
        corrected += 1;
      }
      if (!event.location && match.location) event.location = match.location;
      adoptNote(event, match);
      if (!event.competition && match.competition) event.competition = match.competition;
      if (match.completed && event.completed !== true) event.completed = true;
    } else if (event.timeValid === false) {
      event.note = [event.note, "Kickoff time not confirmed yet"].filter(Boolean).join(" · ");
    }
    fresh.push(event);
  }
  for (const event of secondary) {
    if (used.has(event.uid)) continue;
    if (fresh.some((candidate) => sameFixture(candidate, event))) continue;
    fresh.push(event);
  }
  return { events: omitSuperseded(fresh, postponed), corrected, postponed };
}

export function applyCachedUids(events, cached) {
  const exact = new Map();
  for (const event of cached || []) {
    const [dayKey] = stableKeys(event);
    // First cached fixture for this day wins. A later cache entry for the same
    // day must not steal a uid that already identifies a different match.
    if (!exact.has(dayKey)) exact.set(dayKey, event.uid);
  }
  const used = new Set(events.map((event) => event.uid));
  for (const event of events) {
    const [dayKey] = stableKeys(event);
    const cachedUid = exact.get(dayKey);
    if (!cachedUid || cachedUid === event.uid) continue;
    // The cached uid may belong to a match that has since moved. Reusing it
    // here would publish two different fixtures with one UID.
    if (used.has(cachedUid)) continue;
    used.delete(event.uid);
    event.uid = cachedUid;
    used.add(cachedUid);
  }
  return events;
}

export function inWindow(event, now = Date.now()) {
  return event.start.getTime() > now - PAST_WINDOW_MS;
}

export function chooseEvents(fresh, cached, postponed = []) {
  const now = Date.now();
  const blocked = (postponed || []).filter((event) => event?.postponed && event.start);
  const publishable = (event) => inWindow(event, now) && !event.postponed && !blocked.some((gone) => samePostponedSlot(event, gone));
  const freshKept = fresh.filter(publishable);
  const cachedKept = (cached || []).filter(publishable);
  const freshUpcoming = freshKept.filter((event) => event.start.getTime() >= now).length;
  const cachedUpcoming = cachedKept.filter((event) => event.start.getTime() >= now).length;
  if (freshKept.length === 0 && cachedKept.length > 0) {
    return { events: cachedKept, stale: true, reason: "live fetch was empty" };
  }
  if (cachedUpcoming >= 4 && freshUpcoming < cachedUpcoming * 0.5) {
    const seen = new Set(freshKept.map((event) => stableKeys(event)[0]));
    const freshUids = new Set(freshKept.map((event) => event.uid));
    const extras = cachedKept.filter((event) => {
      if (event.start.getTime() < now) return false;
      if (freshUids.has(event.uid)) return false;
      return !seen.has(stableKeys(event)[0]);
    });
    return { events: [...freshKept, ...extras], stale: true, reason: "live fetch shrunk" };
  }
  return { events: freshKept, stale: false, reason: "" };
}
