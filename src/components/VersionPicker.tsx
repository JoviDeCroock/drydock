import type { ComponentChildren } from "preact";
import { useId } from "preact/hooks";
import { Select } from "./Select";

export interface VersionOption {
  version: string;
  distTags: string[];
  publishedAt?: string;
  /** Display override for entries whose value is not a version (a pkg.pr.new URL). */
  label?: string;
}

/**
 * One version dropdown: mono, dist-tags in brackets, and an optional
 * `(default)` marker for returning from a different comparison. Both the scan detail's single "compare against" picker
 * and the public diff's from/to pair are built on it.
 */
function VersionSelect({
  id,
  ariaLabel,
  options,
  selected,
  defaultVersion = null,
  noneLabel,
  disabledVersion = null,
  disabled,
  size,
  onChange,
}: {
  id?: string;
  ariaLabel?: string;
  options: VersionOption[];
  selected: string | null;
  defaultVersion?: string | null;
  /** An option for comparing against no version at all; picking it passes "". */
  noneLabel?: string;
  /** The other side of a pair; a version cannot be compared against itself. */
  disabledVersion?: string | null;
  disabled?: boolean;
  size?: "sm" | "md";
  onChange: (version: string) => void;
}) {
  return (
    <Select
      id={id}
      aria-label={ariaLabel}
      value={selected ?? ""}
      size={size}
      onChange={(value) => {
        if (value !== (selected ?? "")) onChange(value);
      }}
      disabled={disabled || options.length === 0}
      mono
    >
      {/* The version list can come back empty while the review still has a
          persisted baseline (the packument lookup failed, or a gate scan in an
          ecosystem the list does not cover). Name that baseline rather than
          claim nothing was published above a tree of modified files. */}
      {!options.length ? (
        <option value={selected ?? ""}>
          {defaultVersion ? `${defaultVersion} (default)` : "no published versions"}
        </option>
      ) : noneLabel ? (
        <option value="">{noneLabel}</option>
      ) : null}
      {options.map((option) => (
        <option
          key={option.version}
          value={option.version}
          disabled={option.version === disabledVersion}
        >
          {option.label ?? option.version}
          {option.distTags.length ? ` [${option.distTags.join(", ")}]` : ""}
          {option.version === defaultVersion && option.version !== selected ? " (default)" : ""}
        </option>
      ))}
    </Select>
  );
}

export function VersionPicker({
  options,
  selected,
  defaultVersion,
  noneLabel,
  stagedVersion,
  onChange,
  disabled,
  status,
}: {
  options: VersionOption[];
  selected: string | null;
  defaultVersion: string | null;
  noneLabel?: string;
  stagedVersion: string | null;
  onChange: (version: string) => void;
  disabled?: boolean;
  /** The chosen comparison's transient state, kept beside the control it follows. */
  status?: ComponentChildren;
}) {
  const selectId = useId();

  return (
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label
        for={selectId}
        class="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-subtle"
      >
        Compare against
      </label>
      <div class="order-last sm:order-none w-full sm:w-auto sm:min-w-[200px]">
        <VersionSelect
          id={selectId}
          options={options}
          selected={selected}
          defaultVersion={defaultVersion}
          noneLabel={noneLabel}
          disabled={disabled}
          onChange={onChange}
        />
      </div>
      {/* The selected option's text already names its dist-tags; a chip after
          this caption read as tagging the staged version instead. */}
      <span class="font-mono text-[11px] text-ink-muted">→ staged {stagedVersion || "—"}</span>
      {status}
    </div>
  );
}

/** The public diff's from → to pair; each side excludes the other's version. */
export function VersionPairPicker({
  versions,
  fromVersion,
  toVersion,
  onChange,
}: {
  versions: VersionOption[];
  fromVersion: string;
  toVersion: string;
  onChange: (fromVersion: string, toVersion: string) => void;
}) {
  return (
    <div class="flex flex-wrap items-center gap-3">
      <span class="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-subtle">Compare</span>
      <div class="inline-block w-auto min-w-[160px]">
        <VersionSelect
          ariaLabel="From version"
          size="sm"
          options={versions}
          selected={fromVersion}
          disabledVersion={toVersion}
          onChange={(version) => onChange(version, toVersion)}
        />
      </div>
      {/* The arrow travels with the "to" side so a wrap never strands it
          alone on a line. */}
      <div class="flex items-center gap-3">
        <span class="font-mono text-[11px] text-ink-muted" aria-hidden>
          →
        </span>
        <div class="inline-block w-auto min-w-[160px]">
          <VersionSelect
            ariaLabel="To version"
            size="sm"
            options={versions}
            selected={toVersion}
            disabledVersion={fromVersion}
            onChange={(version) => onChange(fromVersion, version)}
          />
        </div>
      </div>
    </div>
  );
}
