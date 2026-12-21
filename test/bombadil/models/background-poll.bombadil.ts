// The poll calls the global setTimeout and Date.now, so the scenario installs a
// virtual clock for the fixture instead of injecting one.
import { choose, clock, defineModel, requests } from "@preact-bombadil/signals";
import { POLL_STALL_AFTER_MS, startBackgroundPoll } from "../../../src/models/background-poll";

export default defineModel({
  create(scope) {
    const time = clock(scope, { install: true });
    const polls = requests<number, boolean>();
    const log = { started: [] as number[], stalls: 0, stopped: false, pollsAfterStop: 0 };
    let n = 0;
    const stop = startBackgroundPoll(
      () => {
        if (log.stopped) log.pollsAfterStop += 1;
        log.started.push(Date.now());
        return polls.send(++n);
      },
      () => {
        log.stalls += 1;
      },
    );
    scope.onCleanup(stop);
    return { time, polls, log, stop };
  },
  // Stopping ends the interesting part of a run, so prefer time and replies.
  weights: { tick: 10, ok: 10, failed: 10 },
  actions: ({ time, polls, log, stop }) => ({
    tick: choose([1_000, 10_000, 30_000, 300_000], (ms) => time.advance(ms)),
    ok: polls.pending.length > 0 && (() => polls.resolve(polls.pending[0]!.id, true)),
    failed: polls.pending.length > 0 && (() => polls.resolve(polls.pending[0]!.id, false)),
    stop:
      !log.stopped &&
      (() => {
        log.stopped = true;
        stop();
      }),
  }),
  properties: {
    atMostOnePollInFlight: ({ polls }) =>
      polls.pending.length <= 1 || `${polls.pending.length} polls in flight`,
    noPollAfterStop: ({ log }) =>
      log.pollsAfterStop === 0 || `${log.pollsAfterStop} polls after stop`,
    stallsOnce: ({ log }) => log.stalls <= 1 || `stalled ${log.stalls} times`,
    // The clock starts at zero, so a poll's start time is its offset from setup.
    noPollAfterStallWindow: ({ log }) => {
      const late = log.started.filter((t) => t >= POLL_STALL_AFTER_MS);
      return (
        late.length === 0 ||
        `poll at +${late[0]}ms, after the ${POLL_STALL_AFTER_MS}ms stall window`
      );
    },
  },
});
