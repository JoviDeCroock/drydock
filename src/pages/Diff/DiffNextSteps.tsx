import type { ReadonlySignal } from "@preact/signals";
import { Show } from "@preact/signals/utils";
import { LinkButton } from "../../components/Button";
import { Muted, SectionLabel } from "../../components/Typography";
import { packageDiffPath, type DiffSpec } from "../../lib/package-diff-path";

interface Props {
  spec: DiffSpec;
  authed: ReadonlySignal<boolean>;
  hasPreview: boolean;
  isStagedReview: boolean;
}

export function DiffNextSteps({ spec, authed, hasPreview, isStagedReview }: Props) {
  const { ecosystem, packageName, fromVersion, toVersion } = spec;
  if (ecosystem === "atpm") {
    return (
      <section class="flex flex-col gap-2 items-start">
        <SectionLabel as="h2">Review on atpm</SectionLabel>
        <Muted class="m-0 max-w-[680px]">
          {isStagedReview
            ? "This candidate is still unpublished. Approve or withdraw it on atpm."
            : "Open the Drydock review link from the atpm dashboard before approving your next release there."}
        </Muted>
        <LinkButton href="/package-tarball-diff" variant="secondary">
          Read how the diff works
        </LinkButton>
      </section>
    );
  }

  const npm = ecosystem === "npm";
  // A native navigation lets the Worker count an explicit setup choice without
  // a tracking request. Return only to this public pair after registration.
  const register =
    "/register?setup=" +
    ecosystem +
    "&returnTo=" +
    encodeURIComponent(packageDiffPath(ecosystem, packageName, fromVersion, toVersion));
  return (
    <section aria-label="Next steps" class="grid gap-6 md:grid-cols-2 border-t border-border pt-6">
      <div class="flex flex-col gap-3 items-start">
        <SectionLabel as="h2">I publish this package</SectionLabel>
        <Muted class="m-0 leading-[1.6]">
          {hasPreview ? "This comparison includes a pkg.pr.new preview. " : null}
          {npm
            ? "Review the private tarball before your next release. Drydock gives advice. You approve or reject on npm with 2FA."
            : "Review built wheels and source distributions before publication. GitHub holds only the configured publish job."}
        </Muted>
        <div class="mt-auto flex flex-wrap gap-2">
          <Show when={() => !authed.value}>
            <LinkButton href={register} target="_top">
              Review my next release
            </LinkButton>
          </Show>
          {npm ? (
            <LinkButton href="/docs?setup=npm#staged-setup" target="_top" variant="secondary">
              Set up npm staging
            </LinkButton>
          ) : (
            <LinkButton href="/pypi-release-security?setup=pypi" target="_top" variant="secondary">
              Protect a PyPI workflow
            </LinkButton>
          )}
        </div>
      </div>
      {!hasPreview ? (
        <div class="flex flex-col gap-3 items-start">
          <SectionLabel as="h2">I depend on this package</SectionLabel>
          <Muted class="m-0 leading-[1.6]">
            Open comparisons like this one from dependency update PRs. Add links with Renovate or a
            summary comment with the PR workflow. No Drydock account needed.
          </Muted>
          <div class="mt-auto flex flex-wrap gap-2">
            <LinkButton
              href="/docs?setup=renovate#renovate-diff-links"
              target="_top"
              variant="secondary"
            >
              Add to Renovate
            </LinkButton>
            <LinkButton
              href="/docs?setup=dependabot#dependabot-diff-links"
              target="_top"
              variant="secondary"
            >
              Add to Dependabot
            </LinkButton>
          </div>
        </div>
      ) : null}
    </section>
  );
}
