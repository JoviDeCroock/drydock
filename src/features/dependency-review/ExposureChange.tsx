/**
 * The packages a pull request adds to and removes from the installed set, and
 * which of them the lockfile marks as running install scripts. Information
 * only: nothing here holds an update. Names come from repository lockfiles and
 * render as text.
 */
import type { DependencyExposure, ExposureSide } from "../../../server/lib/dependency-review/types";
import { Card } from "../../components/Card";
import { Muted, SectionLabel } from "../../components/Typography";
import { EXPOSURE_SCRIPTS_UNKNOWN_TEXT, exposureCountText, exposureScriptText } from "./wording";

export function ExposureChange({
  exposure: { added, removed },
  partial,
}: {
  exposure: DependencyExposure;
  partial: boolean;
}) {
  return (
    <section class="flex flex-col gap-3">
      <SectionLabel as="h2">Packages added and removed</SectionLabel>
      <Card>
        <Side verb="Adds" side={added} />
        <Side verb="Removes" side={removed} />
        {added.installScriptsUnknown + removed.installScriptsUnknown > 0 ? (
          <Muted class="text-[13px] m-0">{EXPOSURE_SCRIPTS_UNKNOWN_TEXT}</Muted>
        ) : null}
        {partial ? (
          <Muted class="text-[13px] m-0">Counts cover only the lockfiles Drydock read.</Muted>
        ) : null}
      </Card>
    </section>
  );
}

function Side({ verb, side }: { verb: string; side: ExposureSide }) {
  if (side.count === 0) return null;
  const scripts = exposureScriptText(side);
  const more = side.count - side.packages.length;
  return (
    <div class="flex flex-col gap-1">
      <p class="m-0 text-[13px] text-ink">
        {verb} {exposureCountText(side)}
        {scripts ? `, ${scripts}` : ""}.
      </p>
      <ul class="m-0 p-0 list-none font-mono text-[12px] text-ink-muted">
        {side.packages.map((pkg) => (
          <li key={`${pkg.ecosystem}:${pkg.name}`} class="[overflow-wrap:anywhere]">
            {pkg.name}
            {pkg.installScript === "marked" ? " · install script" : ""}
          </li>
        ))}
        {more > 0 ? <li>and {more} more</li> : null}
      </ul>
    </div>
  );
}
