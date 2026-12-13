import assert from "node:assert/strict";
import { buildIcs } from "./lib/ics.mjs";
import { applyCachedUids, chooseEvents, mergeEspnAndSofa } from "./lib/merge.mjs";

function event(fields) {
  const start = new Date(fields.start);
  return {
    uid: fields.uid,
    team: "rangers",
    title: fields.title || `Rangers @ ${fields.opponent}`,
    opponent: fields.opponent,
    home: fields.home ?? false,
    competition: fields.competition || "Scottish Premiership",
    session: "",
    start,
    end: new Date(start.getTime() + 2 * 3600_000),
    location: "",
    broadcast: "",
    note: fields.note || "",
    postponed: fields.postponed === true,
    completed: fields.completed === true,
    timeValid: fields.timeValid !== false,
    source: fields.source || "espn",
  };
}

function at(days, hour) {
  const date = new Date(Date.now() + days * 86400_000);
  date.setUTCHours(hour, 0, 0, 0);
  return date.toISOString();
}

const prem = event({
  uid: "espn-rangers-401878317",
  opponent: "Hibernian",
  start: "2026-12-07T20:00:00Z",
});
const cup = event({
  uid: "espn-rangers-401920022",
  opponent: "Hibernian",
  start: "2026-12-13T15:00:00Z",
  competition: "Scottish League Cup",
});
applyCachedUids([prem, cup], [prem]);
assert.equal(prem.uid, "espn-rangers-401878317");
assert.equal(cup.uid, "espn-rangers-401920022", "a second match against the same club in one month keeps its own uid");

const moved = event({
  uid: "espn-rangers-401878309",
  opponent: "St Johnstone",
  start: "2027-01-13T20:00:00Z",
});
const stillDecember = event({
  uid: "sofa-rangers-170000",
  opponent: "St. Johnstone",
  start: "2026-12-13T12:00:00Z",
  source: "sofascore",
});
const cachedDecember = event({
  uid: "espn-rangers-401878309",
  opponent: "St Johnstone",
  start: "2026-12-13T12:00:00Z",
});
applyCachedUids([stillDecember, moved], [cachedDecember]);
assert.equal(moved.uid, "espn-rangers-401878309");
assert.notEqual(stillDecember.uid, moved.uid, "a fixture left on the old date does not inherit the moved match uid");

const cachedCeltic = event({
  uid: "espn-rangers-401800001",
  opponent: "Celtic",
  start: "2026-12-20T12:00:00Z",
});
const retimed = event({
  uid: "sofa-rangers-55",
  opponent: "Celtic",
  start: "2026-12-20T15:30:00Z",
  source: "sofascore",
});
applyCachedUids([retimed], [cachedCeltic]);
assert.equal(retimed.uid, "espn-rangers-401800001", "a same-day kickoff change keeps the published uid");

const fresh = [
  event({ uid: "espn-rangers-401878309", opponent: "St Johnstone", start: at(40, 20) }),
];
const cached = [
  event({ uid: "espn-rangers-401878309", opponent: "St Johnstone", start: at(10, 12) }),
  event({ uid: "espn-rangers-a", opponent: "Celtic", start: at(2, 20) }),
  event({ uid: "espn-rangers-b", opponent: "Aberdeen", start: at(5, 15) }),
  event({ uid: "espn-rangers-c", opponent: "Dundee", start: at(12, 20) }),
  event({ uid: "espn-rangers-d", opponent: "Motherwell", start: at(18, 20) }),
];
const chosen = chooseEvents(fresh, cached);
const uids = chosen.events.map((item) => item.uid);
assert.equal(uids.filter((uid) => uid === "espn-rangers-401878309").length, 1);
assert.equal(chosen.stale, true);

const played = event({
  uid: "espn-rangers-401878317",
  opponent: "Hibernian",
  start: at(-5, 20),
  competition: "Scottish Premiership",
});
const leagueCup = event({
  uid: "espn-rangers-401920022",
  opponent: "Hibernian",
  start: at(1, 15),
  competition: "Scottish League Cup",
});
const stalePrem = event({
  uid: "espn-rangers-401878309",
  opponent: "St Johnstone",
  start: at(1, 12),
  competition: "Scottish Premiership",
});
const movedPrem = event({
  uid: "espn-rangers-401878309-new",
  opponent: "St Johnstone",
  start: at(32, 20),
  competition: "Scottish Premiership",
});
const merged = mergeEspnAndSofa({}, [leagueCup, played, stalePrem, movedPrem], [
  event({
    uid: "sofa-rangers-16362085",
    opponent: "Hibernian",
    start: at(-7, 15),
    competition: "Scottish Premiership",
    postponed: true,
    source: "sofascore",
  }),
  event({
    uid: "sofa-rangers-17322456",
    opponent: "Hibernian",
    start: at(-5, 20),
    competition: "Scottish Premiership",
    note: "Final: 2-1",
    completed: true,
    source: "sofascore",
  }),
  event({
    uid: "sofa-rangers-16362096",
    opponent: "St. Johnstone",
    start: at(1, 12),
    competition: "Scottish Premiership",
    postponed: true,
    source: "sofascore",
  }),
  event({
    uid: "sofa-rangers-17487394",
    opponent: "Hibernian",
    start: at(1, 15),
    competition: "Scottish League Cup",
    source: "sofascore",
  }),
  event({
    uid: "sofa-rangers-17495340",
    opponent: "St. Johnstone",
    start: at(32, 20),
    competition: "Scottish Premiership",
    source: "sofascore",
  }),
]);
const byUid = Object.fromEntries(merged.events.map((item) => [item.uid, item]));
assert.equal(byUid[leagueCup.uid].note, "", "an unplayed cup tie does not inherit the league result");
assert.equal(byUid[played.uid].note, "Final: 2-1", "the played league match keeps its own final score");
assert.equal(byUid["sofa-rangers-16362085"], undefined, "a postponed kickoff is not published");
assert.equal(byUid["sofa-rangers-16362096"], undefined, "a postponed listing is not kept beside its reschedule");
assert.equal(byUid[stalePrem.uid], undefined, "a source that still lists the postponed kickoff is dropped");
assert.ok(byUid[movedPrem.uid], "the rescheduled kickoff stays on the calendar");
assert.equal(
  merged.events.filter((item) => item.opponent.replace(".", "") === "St Johnstone" && item.competition === "Scottish Premiership").length,
  1,
);

const postponedSlot = event({
  uid: "sofa-rangers-16362096",
  opponent: "St. Johnstone",
  start: at(3, 12),
  postponed: true,
  source: "sofascore",
});
const restored = chooseEvents(
  [event({ uid: "espn-rangers-401878309", opponent: "St Johnstone", start: at(34, 20) })],
  [
    postponedSlot,
    event({ uid: "espn-rangers-a", opponent: "Celtic", start: at(2, 20) }),
    event({ uid: "espn-rangers-b", opponent: "Aberdeen", start: at(5, 15) }),
    event({ uid: "espn-rangers-c", opponent: "Dundee", start: at(12, 20) }),
    event({ uid: "espn-rangers-d", opponent: "Motherwell", start: at(18, 20) }),
  ],
  [postponedSlot],
);
assert.equal(restored.stale, true);
assert.ok(!restored.events.some((item) => item.uid === postponedSlot.uid), "a shrunk fetch does not restore the postponed kickoff");

const upcoming = event({
  uid: "espn-rangers-401920022",
  opponent: "Hibernian",
  start: at(1, 15),
  competition: "Scottish League Cup",
  note: "Final: 2-1",
});
const finished = event({
  uid: "espn-rangers-401878317",
  opponent: "Hibernian",
  start: at(-5, 20),
  note: "Final: 2-1",
});
const rendered = buildIcs([upcoming, finished], "Rangers");
const unfolded = rendered.replace(/\r\n[ \t]/g, "");
const upcomingBlock = unfolded.split("BEGIN:VEVENT").find((block) => block.includes(upcoming.uid));
const finishedBlock = unfolded.split("BEGIN:VEVENT").find((block) => block.includes(finished.uid));
assert.ok(!upcomingBlock.includes("Final:"), "an upcoming event description never includes Final:");
assert.ok(finishedBlock.includes("Final: 2-1"), "a played match still shows its final score");

console.log("merge uid tests passed");
