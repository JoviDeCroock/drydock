import type { ComponentChildren } from "preact";
import { Show } from "@preact/signals/utils";
import { type ReadonlySignal, useComputed, useModel, useSignal } from "@preact/signals";
import { useEffect, useId, useRef } from "preact/hooks";
import { PackageClaimModel, type PackageClaimManagement } from "../../models/package-claim";
import { packageReleasesPath } from "../../lib/package-releases-path";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Card } from "../../components/Card";
import { Dialog } from "../../components/Dialog";
import { Select } from "../../components/Select";
import { EmptyLine, LoadingLine, SectionLabel } from "../../components/Typography";

type ClaimModel = InstanceType<typeof PackageClaimModel>;
type ChoiceResult = "kept" | "moved" | "released";

/** "personal" or "organization" while the caller's claim is loaded. */
function claimKind(model: ClaimModel) {
  return model.management.value?.claim?.kind ?? null;
}

/**
 * The control that started a choice unmounts once it commits, so the result
 * takes focus; otherwise focus falls back to the document body.
 */
function useFocusOnMount<T extends HTMLElement>(enabled = true) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (enabled) ref.current?.focus();
  }, []);
  return ref;
}

function MovedNotice({ model, packageName }: { model: ClaimModel; packageName: string }) {
  const ref = useFocusOnMount<HTMLDivElement>();
  return (
    <Show when={model.movedTo}>
      {(destination) => (
        <div ref={ref} tabIndex={-1} class="focus-visible:outline-accent">
          <Alert tone="info">
            {destination.name} now manages this package; your existing reviews of it stay private in
            this workspace.{" "}
            <a class="underline" href={packageReleasesPath(packageName, "npm", destination.id)}>
              Manage in {destination.name}
            </a>
          </Alert>
        </div>
      )}
    </Show>
  );
}

function ReleasedNotice({ model, packageName }: { model: ClaimModel; packageName: string }) {
  const ref = useFocusOnMount<HTMLDivElement>();
  const owner = useComputed(() => model.organization.value?.name ?? "This workspace");
  return (
    <div ref={ref} tabIndex={-1} class="focus-visible:outline-accent">
      <Alert tone="info">
        {owner} no longer claims {packageName}, and automatic discovery stops reviewing it here.
        Existing reviews stay. If that was a mistake, review one of its stages here by hand, and an
        owner or admin can keep it.
      </Alert>
    </div>
  );
}

/**
 * "Not ours" (or "Not mine" in a personal workspace): npm can list stages of
 * packages a token was not scoped to, so discovery may have claimed someone
 * else's package. Two steps, since it gives up the claim.
 */
function ReleaseControl({ model, onReleased }: { model: ClaimModel; onReleased: () => void }) {
  const confirming = useSignal(false);
  const panelId = useId();
  const label = useComputed(() => (claimKind(model) === "personal" ? "Not mine" : "Not ours"));
  const consequence = useComputed(() =>
    claimKind(model) === "personal"
      ? "The claim is dropped, automatic discovery stops reviewing this package here, and its watch stops. Existing reviews stay, and no longer stand in its owner's way."
      : "The claim is dropped and automatic discovery stops reviewing this package here. Existing reviews and any watch a member started stay, and the reviews no longer stand in its owner's way.",
  );
  const confirmLabel = useComputed(() =>
    model.busy.value ? "Saving…" : `Confirm: ${label.value.toLowerCase()}`,
  );
  return (
    <>
      <Button
        variant="ghost"
        disabled={model.busy}
        aria-expanded={confirming}
        aria-controls={panelId}
        onClick={() => {
          confirming.value = !confirming.value;
        }}
      >
        {label}
      </Button>
      <div id={panelId} class="basis-full empty:hidden">
        <Show when={confirming}>
          {() => (
            <Alert tone="warn">
              <div class="flex flex-col gap-2">
                <span>{consequence}</span>
                <div class="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={model.busy}
                    onClick={async () => {
                      if (await model.release()) onReleased();
                    }}
                  >
                    {confirmLabel}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      confirming.value = false;
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            </Alert>
          )}
        </Show>
      </div>
    </>
  );
}

/** A provisional claim of a shared organization that only its owners and admins decide. */
function awaitingManager(management: PackageClaimManagement | null): boolean {
  const claim = management?.claim;
  return claim?.kind === "organization" && !claim.managementConfirmed && !claim.canManage;
}

const AWAITING_MANAGER =
  "Automatic discovery reviewed this package here. An owner or admin of this organization has to confirm it manages it before the public badge and automatic monitoring start.";

/** The initial read failed, so there is nothing to choose from; offer a retry. */
function LoadFailure({ model }: { model: ClaimModel }) {
  const message = useComputed(() =>
    !model.loading.value && !model.management.value ? model.error.value : null,
  );
  return (
    <Show when={message}>
      {(error) => (
        <Alert tone="warn">
          <div class="flex flex-wrap items-center gap-3">
            <span>Package management could not be loaded: {error}</span>
            <Button variant="secondary" size="sm" onClick={() => void model.load()}>
              Retry
            </Button>
          </div>
        </Alert>
      )}
    </Show>
  );
}

function ChoiceForm({
  model,
  includeKeep,
  onChanged,
  lead,
}: {
  model: ClaimModel;
  /** A pending claim may stay here; a confirmed one only offers a move. */
  includeKeep: boolean;
  onChanged: (result: ChoiceResult) => void;
  /**
   * What the choice is about, set beside the controls as one row that wraps on
   * a phone. Without it the controls stack under the caller's own heading.
   */
  lead?: ComponentChildren;
}) {
  const destinations = useComputed(() => model.management.value?.destinations ?? []);
  const selection = useComputed(() => {
    const id = model.selectedOrganizationId.value;
    const sourceId = model.organization.value?.id;
    return {
      keep: includeKeep && id === sourceId,
      target: destinations.value.find((org) => org.id === id) ?? null,
    };
  });
  const permanentMove = useComputed(() => selection.value.target?.name ?? null);
  const disabled = useComputed(
    () => model.busy.value || (!selection.value.keep && !selection.value.target),
  );
  const actionLabel = useComputed(() => {
    const busy = model.busy.value;
    const { keep, target } = selection.value;
    const kind = claimKind(model);
    const organizationName = model.organization.value?.name ?? "this organization";
    if (busy) return "Saving…";
    if (keep)
      return kind === "personal" ? "Keep in personal workspace" : `Keep in ${organizationName}`;
    return target ? `Move to ${target.name}` : "Choose an organization";
  });
  const hasDestinations = useComputed(() => destinations.value.length > 0);
  // Beside a page's own content (a review, a release list) the choice is
  // housekeeping: secondary and natural width, never the page's primary
  // action. Stacked, it is what the dialog or the opened move panel is for.
  // Medium either way: the choice can be permanent, so it gets full-size
  // targets rather than the compact row controls.
  const controls = (
    <div class="flex flex-wrap items-center gap-2">
      {/* With no shared organization to move into, keeping is the only choice
          and the button alone says so. */}
      <Show when={hasDestinations}>
        {() => (
          // Select fills its container; a bounded box keeps the button beside it.
          <span class="w-full sm:w-60">
            <Select
              aria-label="Managing organization"
              value={model.selectedOrganizationId}
              disabled={model.busy}
              onChange={(id) => {
                model.selectedOrganizationId.value = id;
              }}
            >
              {includeKeep ? (
                <option value={model.organization.value?.id ?? ""}>
                  Keep in personal workspace
                </option>
              ) : null}
              {destinations.value.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </Select>
          </span>
        )}
      </Show>
      <Button
        variant={lead ? "secondary" : "primary"}
        disabled={disabled}
        onClick={async () => {
          const result = await model.choose();
          if (result) onChanged(result);
        }}
      >
        {actionLabel}
      </Button>
      {includeKeep ? (
        <ReleaseControl model={model} onReleased={() => onChanged("released")} />
      ) : null}
    </div>
  );
  return (
    <div class="flex flex-col gap-3">
      {lead ? (
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 flex-1 basis-[260px] flex-col gap-1">{lead}</div>
          {controls}
        </div>
      ) : (
        controls
      )}
      <Show when={permanentMove}>
        {(name) => (
          <Alert tone="warn">
            Moving is permanent: {name} manages this package’s monitoring and public badge from now
            on, and its badge needs a new review there. Your existing reviews stay private in this
            workspace.
          </Alert>
        )}
      </Show>
    </div>
  );
}

function ChoiceIntro() {
  return (
    <EmptyLine>
      Its monitoring and public badge stay off until you choose; existing reviews and npm
      credentials stay in this workspace.
    </EmptyLine>
  );
}

function PendingCard({
  model,
  onChanged,
}: {
  model: ClaimModel;
  onChanged: (result: ChoiceResult) => void;
}) {
  const personal = useComputed(() => claimKind(model) === "personal");
  const title = useComputed(() =>
    personal.value
      ? "Choose where this package is managed"
      : `Is this package managed by ${model.organization.value?.name ?? "this organization"}?`,
  );
  const intro = useComputed(() =>
    personal.value
      ? "Monitoring and the public badge stay off until you choose."
      : "Automatic discovery reviewed it with this organization’s npm token, and npm can list packages a token was not scoped to. The public badge and automatic monitoring stay off until you choose.",
  );
  return (
    <Card padding="tight">
      <ChoiceForm
        model={model}
        includeKeep
        onChanged={onChanged}
        lead={
          <>
            <p class="m-0 text-[13px] font-medium">{title}</p>
            <EmptyLine>{intro}</EmptyLine>
          </>
        }
      />
    </Card>
  );
}

function ManagedCard({
  model,
  onChanged,
}: {
  model: ClaimModel;
  onChanged: (result: ChoiceResult) => void;
}) {
  const choosing = useSignal(false);
  const panelId = useId();
  // Mounted by a keep in this session: confirm it where the choice was.
  const titleRef = useFocusOnMount<HTMLParagraphElement>(model.kept.peek());
  const movable = useComputed(() => (model.management.value?.destinations.length ?? 0) > 0);
  return (
    <Card class="flex flex-col gap-3">
      <div class="flex flex-wrap justify-between items-center gap-3">
        <p
          ref={titleRef}
          tabIndex={-1}
          class="m-0 text-[13px] font-medium focus-visible:outline-accent"
        >
          Managed in your personal workspace
        </p>
        <Show when={movable}>
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={choosing}
            aria-controls={panelId}
            onClick={() => {
              const destinations = model.management.peek()?.destinations ?? [];
              if (!destinations.some((org) => org.id === model.selectedOrganizationId.peek()))
                model.selectedOrganizationId.value = destinations[0]?.id ?? "";
              choosing.value = !choosing.value;
            }}
          >
            Move to organization
          </Button>
        </Show>
      </div>
      <div id={panelId}>
        <Show when={() => choosing.value && movable.value}>
          {() => <ChoiceForm model={model} includeKeep={false} onChanged={onChanged} />}
        </Show>
      </div>
    </Card>
  );
}

/**
 * The caller's provisional claim on an npm package: Keep, Move (personal
 * workspaces only), or Not ours while it is pending, and the move afterwards
 * when a shared organization can take a personal claim. A confirmed claim with
 * nowhere to move renders nothing, and neither does a package this workspace
 * does not manage.
 */
export function PackageManagement({
  model,
  packageName,
  onChanged,
}: {
  model: ClaimModel;
  packageName: string;
  onChanged: () => void;
}) {
  const view = useComputed<View>(() => {
    const moved = model.movedTo.value;
    const released = model.released.value;
    const pending = model.pending.value;
    const kept = model.kept.value;
    const management = model.management.value;
    if (moved) return "moved";
    if (released) return "released";
    if (pending) return "pending";
    if (awaitingManager(management)) return "awaiting";
    const claim = management?.claim;
    if (claim?.kind !== "personal" || !claim.canManage) return null;
    return management!.destinations.length > 0 || kept ? "managed" : null;
  });
  // A read failure has nothing to choose from; LoadFailure reports it instead.
  const choiceError = useComputed(() => (model.management.value ? model.error.value : null));
  const failed = useComputed(
    () => !model.loading.value && !model.management.value && model.error.value !== null,
  );
  const visible = useComputed(
    () => view.value !== null || failed.value || choiceError.value !== null,
  );
  // A labelled section, so on a review or a release list it reads as the
  // package's housekeeping rather than a stray card under the evidence.
  return (
    <Show when={visible}>
      <section class="flex flex-col gap-3">
        <SectionLabel as="h2">Package management</SectionLabel>
        <ManagementBody model={model} view={view} packageName={packageName} onChanged={onChanged} />
        <Show when={choiceError}>{(error) => <Alert tone="critical">{error}</Alert>}</Show>
      </section>
    </Show>
  );
}

type View = "moved" | "released" | "pending" | "awaiting" | "managed" | null;

function ManagementBody({
  model,
  view,
  packageName,
  onChanged,
}: {
  model: ClaimModel;
  view: ReadonlySignal<View>;
  packageName: string;
  onChanged: () => void;
}) {
  return (
    <>
      <LoadFailure model={model} />
      <Show when={() => view.value === "moved"}>
        {() => <MovedNotice model={model} packageName={packageName} />}
      </Show>
      <Show when={() => view.value === "released"}>
        {() => <ReleasedNotice model={model} packageName={packageName} />}
      </Show>
      <Show when={() => view.value === "awaiting"}>
        <Card padding="tight">
          <EmptyLine>{AWAITING_MANAGER}</EmptyLine>
        </Card>
      </Show>
      <Show when={() => view.value === "pending"}>
        {() => <PendingCard model={model} onChanged={onChanged} />}
      </Show>
      <Show when={() => view.value === "managed"}>
        {() => <ManagedCard model={model} onChanged={onChanged} />}
      </Show>
    </>
  );
}

/** For a page that needs no other view of the claim, such as a scan. */
export function StandalonePackageManagement({
  packageName,
  registryUrl,
  onChanged,
}: {
  packageName: string;
  registryUrl?: string;
  onChanged: () => void;
}) {
  const model = useModel(() => new PackageClaimModel(packageName, registryUrl));
  return <PackageManagement model={model} packageName={packageName} onChanged={onChanged} />;
}

/**
 * Watching a package this workspace holds a provisional claim on needs the
 * choice first. Keeping hands back to the caller to watch it here; moving
 * leaves a link to the organization that now manages it; Not ours says so and
 * leaves the package unwatched.
 */
export function PackageManagementDialog({
  packageName,
  onClose,
  onKept,
  onMoved,
}: {
  packageName: string;
  onClose: () => void;
  onKept: () => void;
  onMoved: () => void;
}) {
  const model = useModel(() => new PackageClaimModel(packageName));
  // Keeping confirms the claim before its follow-up read lands and the caller
  // closes the dialog, so the form (showing "Saving…") stays until then.
  const choosing = useComputed(() => {
    const moved = model.movedTo.value;
    const released = model.released.value;
    const pending = model.pending.value;
    const kept = model.kept.value;
    return !moved && !released && (pending || kept);
  });
  // Only a claim that needed no choice when the dialog opened reads as settled.
  const settled = useComputed(() => {
    const loading = model.loading.value;
    const management = model.management.value;
    const busy = model.busy.value;
    const inChoice = choosing.value;
    const moved = model.movedTo.value;
    const released = model.released.value;
    return (
      !loading &&
      management !== null &&
      !busy &&
      !inChoice &&
      !moved &&
      !released &&
      !awaitingManager(management)
    );
  });
  const awaiting = useComputed(() => {
    const loading = model.loading.value;
    const management = model.management.value;
    return !loading && awaitingManager(management);
  });
  const choiceError = useComputed(() =>
    model.management.value && !model.movedTo.value ? model.error.value : null,
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Choose where this package is managed"
      description={packageName}
    >
      <Show when={() => model.loading.value && !model.management.value}>
        <LoadingLine>Loading organizations</LoadingLine>
      </Show>
      <LoadFailure model={model} />
      <Show when={model.movedTo}>
        {() => <MovedNotice model={model} packageName={packageName} />}
      </Show>
      <Show when={model.released}>
        {() => <ReleasedNotice model={model} packageName={packageName} />}
      </Show>
      <Show when={choosing}>
        {() => (
          <>
            <ChoiceIntro />
            <ChoiceForm
              model={model}
              includeKeep
              onChanged={(result) => {
                if (result === "kept") onKept();
                // A release also stops a paused watch, so the list refreshes as on a move.
                else onMoved();
              }}
            />
          </>
        )}
      </Show>
      <Show when={settled}>
        <EmptyLine>This package no longer needs a management choice.</EmptyLine>
      </Show>
      <Show when={awaiting}>
        <EmptyLine>{AWAITING_MANAGER}</EmptyLine>
      </Show>
      <Show when={choiceError}>{(error) => <Alert tone="critical">{error}</Alert>}</Show>
    </Dialog>
  );
}
