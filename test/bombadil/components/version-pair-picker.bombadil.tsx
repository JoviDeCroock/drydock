import { useSignal } from "@preact/signals";
import { callback, choose, defineComponent } from "preact-bombadil";
import { VersionPairPicker, type VersionOption } from "../../../src/components/VersionPicker";

const ALL = ["1.0.0", "1.1.0", "2.0.0", "2.1.0-beta.1"];
const LISTS = {
  all: ALL,
  reversed: [...ALL].reverse(),
  stableOnly: ALL.filter((v) => !v.includes("-")),
  withoutOneOne: ALL.filter((v) => v !== "1.1.0"),
} as const;
type ListName = keyof typeof LISTS;

function options(list: readonly string[]): VersionOption[] {
  return list.map((version) => ({
    version,
    distTags: version === "2.0.0" ? ["latest"] : version.includes("beta") ? ["next"] : [],
  }));
}

// The /diff page owns the pair and feeds each change straight back in.
function DiffPage({
  list,
  onChange,
}: {
  list: ListName;
  onChange: (from: string, to: string) => void;
}) {
  const from = useSignal("1.0.0");
  const to = useSignal("2.0.0");
  return (
    <>
      <VersionPairPicker
        versions={options(LISTS[list])}
        fromVersion={from.value}
        toVersion={to.value}
        onChange={(nextFrom, nextTo) => {
          onChange(nextFrom, nextTo);
          from.value = nextFrom;
          to.value = nextTo;
        }}
      />
      <output aria-label="Pair">{`${from.value}..${to.value}`}</output>
    </>
  );
}

export default defineComponent({
  props: () => ({ list: "all" as ListName, onChange: callback<[string, string]>() }),
  render: (props) => <DiffPage {...props} />,
  actions: ({ screen, user, setProps, props }) => {
    const fromSelect = screen.getByRole("combobox", { name: "From version" }) as HTMLSelectElement;
    const toSelect = screen.getByRole("combobox", { name: "To version" }) as HTMLSelectElement;
    const enabled = (select: HTMLSelectElement) =>
      [...select.options]
        .filter((o) => !o.disabled && o.value !== select.value)
        .map((o) => o.value);
    // The test program also loads @cloudflare/workers-types, whose global
    // `Element` (HTMLRewriter's) shadows the DOM one in user-event's signature.
    const pick = (select: HTMLSelectElement, value: string) =>
      user.selectOptions(select as never, value);
    return {
      pickFrom: choose(enabled(fromSelect), (v) => pick(fromSelect, v)),
      pickTo: choose(enabled(toSelect), (v) => pick(toSelect, v)),
      versionsChange: choose(
        (Object.keys(LISTS) as ListName[]).filter((name) => name !== props.list),
        (list) => setProps({ list }),
      ),
    };
  },
  properties: {
    selectsShowThePair({ screen, props }) {
      const [from, to] = screen.getByRole("status", { name: "Pair" }).textContent!.split("..");
      const list = LISTS[props.list] as readonly string[];
      const shownFrom = (
        screen.getByRole("combobox", { name: "From version" }) as HTMLSelectElement
      ).value;
      const shownTo = (screen.getByRole("combobox", { name: "To version" }) as HTMLSelectElement)
        .value;
      const problems = [];
      if (list.includes(from!) && shownFrom !== from)
        problems.push(`from shows ${shownFrom}, state ${from}`);
      if (list.includes(to!) && shownTo !== to) problems.push(`to shows ${shownTo}, state ${to}`);
      return problems.length === 0 || problems.join("; ");
    },
    neverComparesAVersionWithItself({ props }) {
      const self = props.onChange.calls.find(([from, to]) => from === to);
      return !self || `onChange(${self[0]}, ${self[1]})`;
    },
  },
});
