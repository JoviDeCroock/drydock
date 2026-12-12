import type { ComponentChildren } from "preact";
import { DependencyReviewsModel } from "../../../models/dependency-review";
import {
  DEPENDENCY_REVIEWS_PATH,
  POLICY_SWITCHES,
  RELEASE_RISK_THRESHOLDS,
} from "../../../features/dependency-review/wording";
import {
  MAX_PRIVATE_REGISTRIES,
  MAX_PRIVATE_SCOPES,
  MAX_PUBLIC_MIRRORS,
} from "../../../../server/lib/dependency-review/types";
import type { RiskLevel } from "../../../../server/lib/review/types";
import { Alert } from "../../../components/Alert";
import { Button, LinkButton } from "../../../components/Button";
import { CollapsibleCard, SettingsCardBody, SettingsCardHeader } from "../../../components/Card";
import { Field } from "../../../components/Field";
import { Input } from "../../../components/Input";
import { Select } from "../../../components/Select";
import { LoadingLine, MonoLabel, Muted } from "../../../components/Typography";
import { SETTINGS_SECTION } from "./settings-links";

export function DependencyReviewSection({
  model,
  defaultOpen = false,
}: {
  model: InstanceType<typeof DependencyReviewsModel>;
  defaultOpen?: boolean;
}) {
  const loaded = model.loaded.value;
  const saved = model.saved.value;
  const loadError = model.error.value;

  return (
    <CollapsibleCard
      title="Dependency review"
      defaultOpen={defaultOpen}
      aside={
        saved ? (
          <MonoLabel>
            {!saved.enabled ? "off" : model.githubAppInstalled.value ? "on" : "on · app missing"}
          </MonoLabel>
        ) : null
      }
    >
      <SettingsCardBody>
        <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
          <div class="flex flex-col gap-2 max-w-[600px]">
            <Muted class="text-[13px] m-0">
              Drydock posts a <span class="font-medium text-ink">Drydock dependency review</span>{" "}
              check on pull requests from branches in your repositories (not forks). An npm or PyPI
              update that matches the hold policy below waits until someone with write access
              approves it on the check. An approval covers that exact version change, including on
              later commits.
            </Muted>
            <Muted class="text-[13px] m-0">
              To block merging, make the check a required status check in the repository's branch
              protection or ruleset, with the Drydock App as its source.
            </Muted>
          </div>
          <LinkButton
            href={DEPENDENCY_REVIEWS_PATH}
            variant="secondary"
            class="shrink-0 self-start"
          >
            Recent reviews
          </LinkButton>
        </div>

        {!loaded ? (
          <LoadingLine size="inline">loading dependency review settings</LoadingLine>
        ) : null}
        {loadError ? <Alert tone="critical">{loadError}</Alert> : null}
        {loaded && saved && !model.githubAppInstalled.value ? (
          <Alert tone="warn">
            Dependency review runs through the GitHub App. Install it in the{" "}
            <a
              class="underline text-accent"
              href={`#${SETTINGS_SECTION.githubApp}`}
              onClick={() => {
                const card = document
                  .getElementById(SETTINGS_SECTION.githubApp)
                  ?.querySelector("details");
                if (card) card.open = true;
              }}
            >
              GitHub App section
            </a>{" "}
            first. It needs Checks (write), Pull requests (read), and Contents (read) permissions
            and the Pull request, Check run, and Check suite events.
          </Alert>
        ) : null}
      </SettingsCardBody>

      {saved ? <DependencyReviewForm model={model} /> : null}
    </CollapsibleCard>
  );
}

function DependencyReviewForm({ model }: { model: InstanceType<typeof DependencyReviewsModel> }) {
  const canManage = model.canManage.value;
  const saving = model.saving.value;
  const disabled = !canManage || saving;
  const enabled = model.draftEnabled.value;
  const policy = model.draftPolicy.value;
  const dirty = model.dirty.value;
  const saveError = model.saveError.value;
  const savedPolicy = model.saved.value?.policy;
  const registriesConfigured = Boolean(
    savedPolicy &&
    savedPolicy.publicMirrors.length +
      savedPolicy.privateRegistries.length +
      savedPolicy.privateScopes.length >
      0,
  );

  const onSubmit = (event: Event) => {
    event.preventDefault();
    if (canManage && dirty) void model.save();
  };

  return (
    <form onSubmit={onSubmit}>
      <SettingsCardBody inset="belowHeader" gap="compact">
        {!canManage ? (
          <Muted class="text-[13px] m-0">
            Only organization owners and admins can change dependency review settings.
          </Muted>
        ) : null}
        <Checkbox
          checked={enabled}
          disabled={disabled}
          onChange={(value) => model.setEnabled(value)}
        >
          <span class="text-ink">Review dependency update pull requests</span>
          {model.saved.value && enabled !== model.saved.value.enabled ? (
            <span class="ml-2 font-mono text-[11px] text-ink-subtle">unsaved</span>
          ) : null}
        </Checkbox>
      </SettingsCardBody>

      <SettingsCardHeader title="Hold an update that" />
      <SettingsCardBody inset="belowHeader" gap="compact">
        {!enabled ? (
          <Muted class="text-[12px] m-0">Applies once dependency review is on.</Muted>
        ) : null}
        <div role="group" aria-label="Hold an update that" class="flex flex-col gap-3">
          {POLICY_SWITCHES.map((entry) => (
            <Checkbox
              key={entry.key}
              checked={policy[entry.key]}
              disabled={disabled}
              onChange={(value) => model.setPolicy(entry.key, value)}
            >
              <span class="text-ink">{entry.label}</span>
              {entry.hint ? (
                <span class="block text-[12px] text-ink-muted">{entry.hint}</span>
              ) : null}
            </Checkbox>
          ))}
        </div>
        <Field label="Or reaches release risk" for="dependencyReviewRisk" class="max-w-[260px]">
          <Select
            id="dependencyReviewRisk"
            value={policy.holdAtReleaseRisk ?? ""}
            disabled={disabled}
            onChange={(value) =>
              model.setPolicy("holdAtReleaseRisk", value ? (value as RiskLevel) : null)
            }
          >
            {RELEASE_RISK_THRESHOLDS.map((option) => (
              <option key={option.value ?? "off"} value={option.value ?? ""}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Minimum age for unread updates" for="dependencyReviewMinimumAge">
          <div class="flex items-center gap-2">
            <Input
              id="dependencyReviewMinimumAge"
              mono
              inputMode="numeric"
              class="max-w-[96px]"
              value={model.draftMinimumAge.value}
              placeholder="off"
              autocomplete="off"
              aria-describedby="dependencyReviewMinimumAgeHint"
              aria-invalid={model.minimumAgeError.value ? true : undefined}
              disabled={disabled}
              onInput={(e) => model.setMinimumAge((e.target as HTMLInputElement).value)}
            />
            <span class="text-[13px] text-ink-muted">days</span>
          </div>
        </Field>
        <p id="dependencyReviewMinimumAgeHint" class="text-[12px] m-0 max-w-[600px] text-ink-muted">
          An update Drydock could not fully read (no diff, a package the PR adds, a git or URL
          source, native binaries no rule reads, or files no rule read) holds until its version is
          this old on the public registry, or until someone approves it. An unknown publish time
          holds too, and so does a lockfile or registry config Drydock could not read. Updates from
          a listed private registry follow "has no Drydock verdict" instead. Leave empty to turn
          this off.
        </p>
        {model.minimumAgeError.value ? (
          <Alert tone="critical">{model.minimumAgeError.value}</Alert>
        ) : null}
      </SettingsCardBody>

      {/* Specialist settings: folded unless one of them is already set. */}
      <details class="group/registries border-t border-border" open={registriesConfigured}>
        <summary class="cursor-pointer list-none px-5 py-4 text-[13px] font-medium text-ink-muted hover:text-ink">
          <span aria-hidden class="mr-1.5 font-mono text-ink-subtle">
            <span class="group-open/registries:hidden">▸</span>
            <span class="hidden group-open/registries:inline">▾</span>
          </span>
          Registries other than public npm and PyPI
        </summary>
        <SettingsCardBody inset="belowHeader" gap="compact">
          <Field label="Mirrors of npm or PyPI" for="dependencyReviewMirrors">
            <Input
              id="dependencyReviewMirrors"
              mono
              value={model.draftMirrors.value}
              placeholder="https://artifacts.example.com/api/npm/npm-remote/"
              spellcheck={false}
              autocomplete="off"
              disabled={disabled}
              onInput={(e) => model.setMirrors((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Muted class="text-[12px] m-0">
            URL prefixes of registries that only proxy the public one, up to {MAX_PUBLIC_MIRRORS}.
            An update resolved under one is reviewed like a public update once its lockfile hashes
            match the public registry's; one whose hashes don't match is treated like a git or URL
            source. Drydock sends the names and versions resolved from a mirror to the public npm
            registry or PyPI. For pnpm lockfiles, which record no URL, that is every name the
            repository routes to the mirror, so list scopes your organization hosts itself behind
            the mirror, or whose registry is set outside the repository, under private npm scopes.
            Yarn Berry entries from a mirror record no hash Drydock can compare, so they are treated
            like a git or URL source.
          </Muted>
          <Field label="Private registries" for="dependencyReviewPrivateRegistries">
            <Input
              id="dependencyReviewPrivateRegistries"
              mono
              value={model.draftPrivateRegistries.value}
              placeholder="https://npm.example.com/"
              spellcheck={false}
              autocomplete="off"
              disabled={disabled}
              onInput={(e) => model.setPrivateRegistries((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Muted class="text-[12px] m-0">
            URL prefixes of your organization's own registries, up to {MAX_PRIVATE_REGISTRIES}.
            Updates from them are not reviewed and are exempt from the minimum age; they hold only
            under "has no Drydock verdict". An update from any other registry is treated like a git
            or URL source.
          </Muted>
          <Field label="Private npm scopes" for="dependencyReviewPrivateScopes">
            <Input
              id="dependencyReviewPrivateScopes"
              mono
              value={model.draftPrivateScopes.value}
              placeholder="@your-company"
              spellcheck={false}
              autocomplete="off"
              disabled={disabled}
              onInput={(e) => model.setPrivateScopes((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Muted class="text-[12px] m-0">
            Scopes whose names Drydock never sends to the public registry, up to{" "}
            {MAX_PRIVATE_SCOPES}. Needed when a scope's registry is set outside the repository, such
            as in a CI or user .npmrc. Separate entries in each field with commas.
          </Muted>
        </SettingsCardBody>
      </details>

      {/* Specialist setting: folded unless it already holds logins. */}
      <details
        class="group/bots border-t border-border"
        open={(model.saved.value?.extraBotLogins.length ?? 0) > 0}
      >
        <summary class="cursor-pointer list-none px-5 py-4 text-[13px] font-medium text-ink-muted hover:text-ink">
          <span aria-hidden class="mr-1.5 font-mono text-ink-subtle">
            <span class="group-open/bots:hidden">▸</span>
            <span class="hidden group-open/bots:inline">▾</span>
          </span>
          Self-hosted Renovate or other dependency bots
        </summary>
        <SettingsCardBody inset="belowHeader" gap="compact">
          <Field label="Extra bot logins" for="dependencyReviewBots">
            <Input
              id="dependencyReviewBots"
              mono
              value={model.draftBotLogins.value}
              placeholder="my-renovate[bot]"
              spellcheck={false}
              autocomplete="off"
              disabled={disabled}
              onInput={(e) => model.setBotLogins((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Muted class="text-[12px] m-0">
            dependabot[bot] and renovate[bot] are recognized already. Listed logins skip the
            write-access check on a pull request's author and pusher, so list only automation your
            organization controls. Separate with commas, up to 10. People with write access need no
            entry.
          </Muted>
        </SettingsCardBody>
      </details>

      <SettingsCardBody gap="compact">
        {saveError ? <Alert tone="critical">{saveError}</Alert> : null}

        {canManage ? (
          <div class="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saving || !dirty}>
              {saving ? "Saving…" : "Save dependency review"}
            </Button>
            {dirty && !saving ? (
              <Button variant="ghost" onClick={() => model.discard()}>
                Discard changes
              </Button>
            ) : null}
            {model.justSaved.value && !dirty ? (
              <span class="font-mono text-[12px] text-ink-muted">Saved.</span>
            ) : null}
          </div>
        ) : null}
      </SettingsCardBody>
    </form>
  );
}

function Checkbox({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  children: ComponentChildren;
}) {
  return (
    <label class="flex items-start gap-2 text-[13px] cursor-pointer has-[:disabled]:cursor-not-allowed">
      <input
        type="checkbox"
        class="mt-0.5"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
      />
      <span>{children}</span>
    </label>
  );
}
