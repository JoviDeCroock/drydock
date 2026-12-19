// Timers under the scenario's control with Vitest fake timers. This ties the
// scenario to Vitest: it cannot be bundled for Chrome.
import { vi } from "vitest";
import { choose, defineModel, requests } from "@preact-bombadil/signals";
import { POLL_STALL_AFTER_MS, startBackgroundPoll } from "../../../src/models/background-poll";

export default defineModel({
  create(scope) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    scope.onCleanup(() => vi.useRealTimers());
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
    return { polls, log, stop, t0: Date.now() };
  },
  actions: ({ polls, log, stop }) => ({
    tick: choose([1_000, 10_000, 30_000, 300_000], (ms) => vi.advanceTimersByTimeAsync(ms)),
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
    noPollAfterStallWindow: ({ log, t0 }) => {
      const late = log.started.filter((t) => t - t0 >= POLL_STALL_AFTER_MS);
      return (
        late.length === 0 ||
        `poll at +${late[0]! - t0}ms, after the ${POLL_STALL_AFTER_MS}ms stall window`
      );
    },
  },
});
