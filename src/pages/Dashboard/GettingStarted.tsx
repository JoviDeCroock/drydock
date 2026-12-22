import { useModel, useSignal } from "@preact/signals";
import { Show } from "@preact/signals/utils";
import { useLocation } from "preact-iso";
import { scanDetailPath } from "../../lib/scan-detail-path";
import { activeOrganizationId } from "../../models/active-organization";
import { parsePackageSpec, PublishedReviewModel } from "../../models/published-review";
import { Alert } from "../../components/Alert";
import { Badge } from "../../components/Badge";
import { Button, LinkButton } from "../../components/Button";
import { Card } from "../../components/Card";
import { CopyButton } from "../../components/CopyButton";
import { Input } from "../../components/Input";
import { InlineCode, Muted, SectionLabel } from "../../components/Typography";

// The one command that starts a staged publish. It takes no package argument —
// npm reads the package from the directory it runs in — so the package name
// belongs in the sentence next to it, never inside the copied text.
const STAGE_COMMAND = "npm stage publish";

export function GettingStarted({
  npmConnected,
  npmScope,
  onDismiss,
}: {
  npmConnected: boolean;
  /** The connection's own npm scope, when there is one, to prefill step 1. */
  npmScope: string | null;
  onDismiss: () => void;
}) {
  return (
    <Card as="section" padding="compact" class="flex flex-col gap-4">
      <div class="flex flex-col gap-1.5">
        <SectionLabel
          as="h2"
          aside={
            <Button variant="ghost" size="sm" onClick={onDismiss} title="Hide this panel">
              Dismiss
            </Button>
          }
        >
          Get your first review
        </SectionLabel>
        <Muted class="text-[13px] m-0">
          Review a published npm package first, without connecting a token. Then inspect your next
          release before it goes live.
        </Muted>
      </div>

      <ol class="list-none p-0 m-0 flex flex-col gap-3">
        <Step
          index={1}
          title="Review one of your published packages"
          action={<PublishedReviewForm npmScope={npmScope} />}
        >
          Enter an npm package name. Drydock compares its latest release with the previous version
          and saves the report in this organization.
        </Step>
        <Step
          index={2}
          title="Connect npm to watch staged releases"
          done={npmConnected}
          action={
            !npmConnected ? null : (
              <div class="flex flex-wrap items-center gap-2">
                {/* Selectable next to the copy control: clipboard access is
                    denied outside secure contexts, and the fallback is to
                    select the command by hand. */}
                <code class="font-mono text-[12px] leading-[1.6] text-ink bg-surface-2 border border-border rounded px-2.5 py-1.5 whitespace-pre-wrap break-words">
                  {STAGE_COMMAND}
                </code>
                <CopyButton text={STAGE_COMMAND} label="Copy command" />
              </div>
            )
          }
        >
          {npmConnected ? (
            <>
              This organization has a stored read-only token. Run{" "}
              <InlineCode>{STAGE_COMMAND}</InlineCode> from your package directory to stage a
              release, then use <strong class="font-medium text-ink">Check npm for releases</strong>{" "}
              below to start its review.
            </>
          ) : (
            <>
              To review private npm staged releases, connect a granular token from an npm account
              that maintains your packages, with{" "}
              <strong class="font-medium text-ink">Packages and scopes: Read-only</strong> and{" "}
              <strong class="font-medium text-ink">Organizations: No access</strong>. Then run{" "}
              <InlineCode>{STAGE_COMMAND}</InlineCode> from your package directory.{" "}
              <a href="/dashboard/settings?tab=integrations#npm-access" class="underline">
                Connect npm in settings
              </a>
              .
            </>
          )}
        </Step>
        <Step index={3} title="Review and decide">
          Read the diff and record your decision in Drydock. Approve or reject the staged release
          separately in npm with your own 2FA.
        </Step>
      </ol>

      <Muted class="text-[13px] m-0">
        Publishing from CI?{" "}
        <a class="underline" href="/dashboard/settings?tab=integrations#github-app">
          Set up a GitHub Actions workflow
        </a>
      </Muted>
    </Card>
  );
}

export function NextReleasePrompt({
  connected,
  onDismiss,
}: {
  connected: boolean;
  onDismiss: () => void;
}) {
  return (
    <Card as="section" padding="compact" class="flex flex-col gap-2">
      <SectionLabel
        as="h2"
        aside={
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        }
      >
        Review your next npm release
      </SectionLabel>
      <Muted class="text-[13px] m-0">
        {connected ? (
          <>
            Run <InlineCode>{STAGE_COMMAND}</InlineCode> in your package directory, then choose{" "}
            <strong class="font-medium text-ink">Check npm for releases</strong> below to review the
            staged files.
          </>
        ) : (
          <>Connect a read-only npm token to inspect staged releases before they go live.</>
        )}{" "}
        Approve or reject the release separately in npm with 2FA.
      </Muted>
      {connected ? (
        <CopyButton text={STAGE_COMMAND} label="Copy stage command" />
      ) : (
        <LinkButton
          class="self-start"
          size="sm"
          href="/dashboard/settings?tab=integrations#npm-access"
        >
          Connect npm
        </LinkButton>
      )}
    </Card>
  );
}

// First value before any credential: the full authenticated review — the same
// rules, AI review, report, and decision — over a release that is already
// public. Nothing here needs an npm connection or a staged candidate, which is
// the whole point of putting it first. The dashboard keeps the same form once
// onboarding closes, without the docs link the first-run panel needs.
export function PublishedReviewForm({
  npmScope,
  docsLink = true,
}: {
  npmScope: string | null;
  docsLink?: boolean;
}) {
  const location = useLocation();
  // A connected organization's own npm scope is the likeliest prefix of the
  // package it wants to review; without one the placeholder does the teaching.
  const spec = useSignal(npmScope ? `${npmScope}/` : "");
  const review = useModel(PublishedReviewModel);

  const start = async () => {
    const parsed = parsePackageSpec(spec.peek());
    if (!parsed) return;
    const scanId = await review.start("npm", parsed);
    if (scanId) location.route(scanDetailPath(scanId, activeOrganizationId.peek()));
  };

  return (
    <div class="flex flex-col gap-2">
      <form
        class="flex flex-wrap gap-2 items-center"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <Input
          type="text"
          value={spec}
          required
          pattern={String.raw`.*\S.*`}
          placeholder={docsLink ? "package, e.g. react — or react@19.0.0" : "react or react@19.0.0"}
          aria-label="npm package name, optionally with a version"
          autoComplete="off"
          spellcheck={false}
          class={
            docsLink ? "flex-1 min-w-[200px] max-w-[380px]" : "flex-1 min-w-0 md:flex-none md:w-64"
          }
          onInput={(event) => (spec.value = (event.target as HTMLInputElement).value)}
        />
        <Button
          type="submit"
          variant={docsLink ? "primary" : "secondary"}
          size="sm"
          disabled={review.busy}
        >
          <Show when={review.busy} fallback="Review it">
            Starting…
          </Show>
        </Button>
        {docsLink ? (
          <LinkButton variant="ghost" size="sm" href="/docs">
            Read the docs
          </LinkButton>
        ) : null}
      </form>
      <Show when={review.error}>{(message) => <Alert tone="critical">{message}</Alert>}</Show>
    </div>
  );
}

function Step({
  index,
  title,
  done,
  action,
  children,
}: {
  index: number;
  title: string;
  done?: boolean;
  action?: preact.ComponentChildren;
  children: preact.ComponentChildren;
}) {
  return (
    <li class="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
      <span
        aria-hidden
        class={`font-mono text-[11px] font-medium tabular-nums leading-none pt-[3px] ${
          done ? "text-ok-text" : "text-ink-subtle"
        }`}
      >
        {done ? "✓" : String(index).padStart(2, "0")}
      </span>
      <div class="flex flex-col gap-1 min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-[14px] font-medium tracking-[-0.005em] m-0">{title}</h3>
          {done ? <Badge tone="ok">done</Badge> : null}
        </div>
        <p class="m-0 text-[13px] text-ink-muted leading-[1.6]">{children}</p>
        {action ? <div class="mt-1">{action}</div> : null}
      </div>
    </li>
  );
}
