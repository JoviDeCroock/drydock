import type { ComponentChildren } from "preact";
import { Show } from "@preact/signals/utils";
import { homePageSeo, PageSeo, StructuredData } from "../../lib/seo";
import { AikidoPartnerStrip } from "../../components/AikidoPartner";
import { LinkButton } from "../../components/Button";
import { Card } from "../../components/Card";
import { PageShell } from "../../components/PageShell";
import { StatusStrip, StatusStripItem } from "../../components/StatusStrip";
import { MonoDetail, SectionLabel } from "../../components/Typography";
import { IncidentDiffCards } from "../../features/incident-diffs/IncidentDiffCards";
import { DependencyPrIntegrations } from "../../features/dependency-pr-integrations/DependencyPrIntegrations";
import { MarketingHeaderActions } from "../MarketingHeaderActions";
import { useAuthedSession } from "../useAuthedSession";
import { LatestNpmDiff } from "./LatestNpmDiff";
import { ScanPreview } from "./ScanPreview";
import { UsedBy } from "./UsedBy";

export default function LandingPage() {
  const authed = useAuthedSession();

  return (
    <PageShell class="gap-9 md:gap-12" headerActions={<MarketingHeaderActions authed={authed} />}>
      <PageSeo metadata={homePageSeo} />
      <StructuredData />
      <section class="pt-7 md:pt-12 border-t border-border flex flex-col gap-4 md:gap-5">
        <h1
          id="landing-hero-title"
          class="text-[34px] md:text-[50px] text-balance font-semibold tracking-[-0.03em] leading-[1.05] max-w-[760px] m-0"
        >
          See what changed in the package your users will install.
        </h1>
        <p
          id="landing-hero-description"
          class="text-[17px] text-ink-muted max-w-[620px] leading-[1.6] m-0"
        >
          {homePageSeo.description}
        </p>
        <LatestNpmDiff />
        <div class="flex flex-wrap gap-4 text-[13px]">
          <a id="landing-diff-action" href="/diff" class="underline">
            Choose versions, PyPI or atpm
          </a>
          <Show
            when={authed}
            fallback={
              <a href="/npm-staged-publishing" class="underline">
                Review my next release
              </a>
            }
          >
            <a href="/dashboard" class="underline">
              Open reviews
            </a>
          </Show>
        </div>
      </section>

      <ScanPreview />

      <div class="grid gap-5 md:grid-cols-[1fr_3fr] md:gap-10">
        <AikidoPartnerStrip placement="landing" compact />
        <UsedBy />
      </div>

      <section aria-label="Live incident diffs" class="flex flex-col gap-3">
        <SectionLabel as="h2">Open a live diff</SectionLabel>
        <p class="m-0 text-[13px] text-ink-muted leading-[1.55] max-w-[680px]">
          Try the review on two real supply-chain incidents or a demo package. These reports run
          Drydock's checks on the published artifacts; the preview above uses example data.
        </p>
        <IncidentDiffCards />
        <LinkButton href="/diff" variant="ghost" size="sm" class="self-start -ml-2.5">
          Diff a package
        </LinkButton>
      </section>

      <DependencyPrIntegrations compact />

      <section aria-label="Why review the package" class="flex flex-col gap-4">
        <SectionLabel as="p">Why review the package</SectionLabel>
        <h2 class="text-2xl font-semibold tracking-[-0.015em] m-0 max-w-[680px]">
          Packaging can introduce changes a pull request never showed.
        </h2>
        <p class="m-0 text-[14px] text-ink-muted leading-[1.65] max-w-[680px]">
          Build output, bundled dependencies, and install scripts determine what users receive.
          Reviewing the finished package lets you inspect those changes before publication. These
          incidents show why the published files deserve their own review.
        </p>
        <IncidentLog />
      </section>

      <section aria-label="Provenance and review" class="flex flex-col gap-4">
        <SectionLabel as="p">Provenance and review</SectionLabel>
        <h2 class="text-2xl font-semibold tracking-[-0.015em] m-0 max-w-[680px]">
          Check where the release came from and what it contains.
        </h2>
        <p class="m-0 text-[14px] text-ink-muted leading-[1.65] max-w-[680px]">
          Provenance can identify the repository and workflow that built a release. Drydock checks
          available provenance evidence alongside the package diff. A compromised build dependency
          can still produce an attested release, so reviewers need to inspect the contents too.
        </p>
      </section>

      <section aria-label="How it works" class="flex flex-col gap-5">
        <SectionLabel as="h2">Review your next npm release</SectionLabel>
        <HowSteps
          items={[
            {
              title: "Stage a private candidate",
              body: (
                <>
                  Connect read-only npm access to Drydock. Run{" "}
                  <code class="font-mono text-ink">npm stage publish</code> in your package
                  directory to send the candidate to npm for approval.
                </>
              ),
            },
            {
              title: "Inspect what changed",
              body: "Drydock compares the staged tarball with the published release without running package code. Open a finding to check the relevant files and lines.",
            },
            {
              title: "Decide on npm",
              body: "Record your recommendation in Drydock. The review is advisory. Approve or reject the release separately on npm with 2FA.",
            },
          ]}
        />
      </section>

      <section aria-label="Safeguards" class="flex flex-col gap-4">
        <SectionLabel as="h2">Safeguards</SectionLabel>
        <StatusStrip>
          <StatusStripItem label="credentials" status="scoped" tone="ok">
            Drydock uses scoped tokens to fetch release evidence. Publish credentials stay in npm or
            GitHub Actions.
          </StatusStripItem>
          <StatusStripItem label="retention" status="redacted" tone="ok">
            Reports keep redacted review evidence instead of raw release archives.
          </StatusStripItem>
          <StatusStripItem label="approval" status="human" tone="neutral">
            Only a maintainer can approve a staged release on npm. Drydock never publishes.
          </StatusStripItem>
        </StatusStrip>
      </section>

      <section aria-label="Get started" class="flex flex-col gap-4">
        <SectionLabel as="p">Get started</SectionLabel>
        <h2 class="text-[32px] font-semibold tracking-[-0.02em] leading-[1.15] m-0 max-w-[680px]">
          Add a review to your next release.
        </h2>
        <p class="m-0 text-[14px] text-ink-muted leading-[1.65] max-w-[620px]">
          Read the diff while your package is still private on npm. You keep the publish credential.
        </p>
        <div class="flex gap-3 mt-1">
          <Show
            when={authed}
            fallback={
              <>
                <LinkButton href="/register">Set up release reviews</LinkButton>
                <LinkButton href="/docs" variant="secondary">
                  Read the docs
                </LinkButton>
              </>
            }
          >
            <LinkButton href="/dashboard">Open reviews</LinkButton>
          </Show>
        </div>
        <a
          class="text-[13px] text-ink-muted underline self-start"
          href="/github-actions-package-gate"
        >
          Publishing from GitHub Actions?
        </a>
      </section>
    </PageShell>
  );
}

function HowSteps({ items }: { items: Array<{ title: string; body: ComponentChildren }> }) {
  return (
    <ol class="list-none p-0 m-0 flex flex-col">
      {items.map((item, index) => (
        <li key={index} class="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3">
          <div class="flex flex-col items-center">
            <span class="font-mono text-[11px] font-medium text-ink-subtle tabular-nums leading-none pt-[3px]">
              {String(index + 1).padStart(2, "0")}
            </span>
            {index < items.length - 1 ? (
              <span class="w-px flex-1 bg-border mt-2" aria-hidden />
            ) : null}
          </div>
          <div
            class={`flex flex-col gap-1.5 min-w-0 max-w-[680px] ${
              index < items.length - 1 ? "pb-6" : ""
            }`}
          >
            <h3 class="text-base font-medium tracking-[-0.005em] m-0">{item.title}</h3>
            <p class="m-0 text-[13px] text-ink-muted leading-[1.6]">{item.body}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ---------------------------------------------------------------- *
 * Incident log — the publish-time attacks the artifact gap enabled *
 * ---------------------------------------------------------------- */

const INCIDENTS: Array<{ name: string; year: string; vector: string; shipped: string }> = [
  {
    name: "event-stream",
    year: "2018",
    vector: "publish rights handed over",
    shipped:
      "A volunteer co-maintainer published a wallet-drainer aimed at Copay. The payload existed only in the npm tarball — the GitHub repository never showed it.",
  },
  {
    name: "ua-parser-js",
    year: "2021",
    vector: "hijacked npm account",
    shipped:
      "Three malicious versions carried a cryptominer and a credential stealer. The repository was untouched; only the published artifacts were compromised.",
  },
  {
    name: "node-ipc",
    year: "2022",
    vector: "maintainer's own publish",
    shipped:
      "A legitimate credential shipped a payload that overwrote files based on the installer's IP address. Nothing about the account looked wrong.",
  },
  {
    name: "chalk & debug",
    year: "2025",
    vector: "phished maintainer",
    shipped:
      "One phishing email compromised 18 packages with about two billion combined weekly downloads. The crypto-stealing versions were live for hours before anyone diffed them.",
  },
];

function IncidentLog() {
  return (
    <Card as="div" padding="none" class="overflow-hidden">
      <ul class="list-none m-0 p-0">
        {INCIDENTS.map((incident) => (
          <li
            key={incident.name}
            class="border-b border-border grid grid-cols-1 md:grid-cols-[220px_minmax(0,1fr)] gap-x-6 gap-y-1.5 px-5 py-4"
          >
            <div class="flex flex-col gap-1 min-w-0">
              <span class="font-mono text-[13px] text-ink">{incident.name}</span>
              <MonoDetail parts={[incident.year, incident.vector]} />
            </div>
            <p class="m-0 text-[13px] text-ink-muted leading-[1.55]">{incident.shipped}</p>
          </li>
        ))}
      </ul>
      <p class="m-0 px-5 py-4 text-[13px] leading-[1.55] text-ink">
        None of these appeared in a pull request. Every one shipped through a publish nobody
        reviewed.
      </p>
    </Card>
  );
}
