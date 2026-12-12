import { useSignal } from "@preact/signals";
import { Show } from "@preact/signals/utils";
import { useLocation } from "preact-iso";
import { isValidNpmPackageName } from "../../../server/lib/ecosystems/npm/registry";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { Input } from "../../components/Input";
import { packageDiffIndexPath } from "../../lib/package-diff-path";

export function LatestNpmDiff() {
  const location = useLocation();
  const invalid = useSignal(false);

  return (
    <form
      class="flex flex-col gap-2 max-w-[620px]"
      onSubmit={(event) => {
        event.preventDefault();
        const field = event.currentTarget.querySelector("input");
        if (!field) return;
        const name = field.value.trim();
        if (!isValidNpmPackageName(name)) {
          invalid.value = true;
          field.focus();
          return;
        }
        location.route(packageDiffIndexPath("npm", name));
      }}
    >
      <div class="flex flex-col sm:flex-row sm:items-end gap-2">
        <Field label="Public npm package" for="landing-package" class="min-w-0 flex-1">
          <Input
            id="landing-package"
            placeholder="react or @scope/package"
            type="text"
            required
            spellcheck={false}
            autoCapitalize="none"
            autoComplete="off"
            aria-invalid={invalid}
            aria-describedby="landing-package-hint"
            onInput={() => (invalid.value = false)}
          />
        </Field>
        <Button type="submit" class="shrink-0">
          Compare latest releases
        </Button>
      </div>
      <div id="landing-package-hint" class="text-[13px] text-ink-muted" aria-live="polite">
        <Show when={invalid} fallback="No account or installation needed.">
          <span class="text-danger-text">
            Enter a public npm package name without a version or URL.
          </span>
        </Show>
      </div>
    </form>
  );
}
