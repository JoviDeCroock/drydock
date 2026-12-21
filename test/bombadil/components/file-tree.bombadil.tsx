import { useSignal } from "@preact/signals";
import { callback, choose, defineComponent } from "preact-bombadil";
import { FileTree } from "../../../src/components/FileTree";

type Status = "added" | "removed" | "modified" | "unchanged";
type Entry = { path: string; status: Status };

const ALL: Entry[] = [
  { path: "package.json", status: "modified" },
  { path: "lib", status: "added" }, // a file and a folder sharing a path, as hostile tarballs can
  { path: "lib/index.js", status: "modified" },
  { path: "lib/util/a.js", status: "unchanged" },
  { path: "lib/util/b.js", status: "added" },
  { path: "scripts/postinstall.js", status: "added" },
  { path: "README.md", status: "unchanged" },
];
const SETS = {
  all: ALL,
  changedOnly: ALL.filter((e) => e.status !== "unchanged"),
  filterLib: ALL.filter((e) => e.path.includes("lib")),
  filterNone: [] as Entry[],
  duplicate: [...ALL, { path: "lib/index.js", status: "modified" as Status }],
};
type SetName = keyof typeof SETS;

// ReviewWorkbench owns the selection and filters entries in place.
function Workbench({ set, onSelect }: { set: SetName; onSelect: (path: string) => void }) {
  const selected = useSignal<string | null>(null);
  return (
    <FileTree
      entries={SETS[set] as never}
      selectedPath={selected.value}
      onSelect={(path) => {
        onSelect(path);
        selected.value = path;
      }}
    />
  );
}

const fileButtons = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>("li > button"),
];

export default defineComponent({
  props: () => ({ set: "all" as SetName, onSelect: callback<[string]>() }),
  render: (props) => <Workbench {...props} />,
  actions: ({ root, clickEach, setProps, props }) => {
    const paths = [...new Set(SETS[props.set].map((e) => e.path))];
    const folders = [...root.querySelectorAll("summary")].map(
      (s) => s.getAttribute("title") ?? s.textContent!,
    );
    return {
      select: clickEach(
        paths,
        (path) =>
          fileButtons(root).find(
            (b) => b.querySelector("[title]")?.getAttribute("title") === path.split("/").pop(),
          ) ?? null,
      ),
      toggleFolder: clickEach(
        folders,
        (name) =>
          [...root.querySelectorAll("summary")].find(
            (s) => (s.getAttribute("title") ?? s.textContent) === name,
          ) ?? null,
      ),
      filter: choose(
        (Object.keys(SETS) as SetName[]).filter((name) => name !== props.set),
        (set) => setProps({ set }),
      ),
    };
  },
  properties: {
    // Every entry is listed once; a hostile tarball must not hide or duplicate files.
    listsEveryEntry({ root, props }) {
      const shown = fileButtons(root)
        .map((b) => b.querySelector("[title]")!.getAttribute("title"))
        .sort();
      const expected = SETS[props.set].map((e) => e.path.split("/").pop()!).sort();
      return (
        JSON.stringify(shown) === JSON.stringify(expected) ||
        `shown ${JSON.stringify(shown)}, expected ${JSON.stringify(expected)}`
      );
    },
    atMostOneCurrentPath({ root }) {
      const current = new Set(
        [...root.querySelectorAll("[aria-current=true] [title]")].map((n) =>
          n.getAttribute("title"),
        ),
      );
      return current.size <= 1 || `${[...current].join(", ")} all marked current`;
    },
    selectionReportsClickedPath({ props }) {
      const bad = props.onSelect.calls.find(([path]) => !ALL.some((e) => e.path === path));
      return !bad || `onSelect(${bad[0]})`;
    },
  },
});
