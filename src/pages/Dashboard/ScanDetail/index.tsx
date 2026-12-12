import { StandalonePackageManagement } from "../../../features/package-claims/PackageManagement";
import { useModel } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { normalizeRole, roleCanManageIntegrations } from "../../../../server/lib/auth/roles";
import {
  gettingStartedDone,
  markGettingStartedDone,
  publisherOnboarding,
} from "../../../models/getting-started";
import { ScanOverviewModel } from "../../../models/scan-overview";
import { NextReleasePrompt } from "../GettingStarted";
import { useLocation, useRoute } from "preact-iso";
import { ScanDetailModel, type ScanDetailModelInstance } from "../../../models/scan";
import {
  badgeEcosystem,
  REGISTRY_VERIFIED_SCAN_SOURCES,
  scanDistTag,
  scanPublicPackageName,
} from "../../../../server/lib/public-feed";
import { npmBadgeAuthorityNote } from "../../../lib/badge-markdown";
import { AppHeaderActions } from "../../../features/account/AppHeaderActions";
import { useAuthedDashboardSession } from "../../../features/account/useAuthedDashboardSession";
import { usePinnedOrganization } from "../../../features/account/usePinnedOrganization";
import { buildQueryUrl } from "../../../lib/query-state";
import { pinOrganization } from "../../../models/active-organization";
import { gateReviewIsStale } from "../../../models/github-app";
import { OrganizationModel } from "../../../models/organization";
import { ReviewWorkbench } from "../../../features/review/ReviewWorkbench";
import { RiskSignalsSection } from "../../../features/review/RiskSignalsSection";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { CollapsibleCard } from "../../../components/Card";
import { LoadingState } from "../../../components/Loading";
import { PageShell } from "../../../components/PageShell";
import { LoadingLine } from "../../../components/Typography";
import { VersionPicker } from "../../../components/VersionPicker";
import { DeleteScanDialog } from "./DeleteScanDialog";
import { DecisionDialog } from "./DecisionDialog";
import { DependencyReadinessNotice } from "./DependencyReadinessNotice";
import { GateContextPanel, GateDecisionDialog, GatePackagesPanel } from "./GateDecisionDialog";
import { StageCommandDialogHost } from "./StageCommandDialog";
import { DiffWorkbench } from "./DiffWorkbench";
import { IntentEnvelopeSection } from "./IntentEnvelopeSection";
import { PackagingNotes } from "./PackagingNotes";
import { PostReleaseNotice } from "./PostReleaseNotice";
import { RegistryStatusNotice } from "./RegistryStatusNotice";
import { ReleaseConsistencyNotice } from "./ReleaseConsistencyNotice";
import {
  ReleaseChangesSummary,
  ReleaseVerdictEvidence,
  ReleaseVerdictStrip,
} from "./ReleaseRecommendation";
import { ReleaseTimeline } from "./ReleaseTimeline";
import { PersistedReportSections } from "./ReportSections";
import { ReviewerSummary } from "./ReviewerSummary";
import {
  DecisionControl,
  ScanDetailHeader,
  ScanFailureAlert,
  VersionPickerSkeleton,
} from "./ScanDetailChrome";
import { ShareDialog } from "./ShareDialog";
import {
  focusReportSection,
  useScanDetailView,
  type ScanDetailView,
} from "./hooks/useScanDetailView";

/**
 * The page is split into sections that each read the model signals they
 * render. `ScanReport` holds the risk index (one card per finding, thousands
 * for a large package), so anything that changes at keystroke or round-trip
 * rate — the tree filter, a dialog's save status, the selected file's body —
 * is read by a narrower component or by the dialog itself.
 */
export default function ScanDetailPage() {
  const location = useLocation();
  const route = useRoute();
  const id = route.params.id;
  // A review belongs to one organization, and its address names it: pinning
  // `?org=` makes every request on the page read that organization's review,
  // so a link opened after switching organizations elsewhere still resolves.
  const organizationId = location.query.org || null;
  usePinnedOrganization(organizationId);
  // The router keeps this component mounted from one scan to the next, and the
  // model is built once per mount, so a new id must remount the review rather
  // than reuse a model bound to the previous scan.
  return <ScanDetailView key={id} id={id} organizationId={organizationId} />;
}

function ScanDetailView({ id, organizationId }: { id: string; organizationId: string | null }) {
  const location = useLocation();
  const model = useModel(() => new ScanDetailModel(id));
  const organizations = useModel(OrganizationModel);
  const sessionChecked = useAuthedDashboardSession({
    onReady: async (_session, isCancelled) => {
      void organizations.load();
      // An address without its organization (the workflow gate's GitHub
      // comment, which has no room for one, an older link, a bookmark) would
      // read whichever organization this browser remembers. Pin the one of the
      // reader's own that holds the review before loading it, and name it in
      // the URL so a copied link keeps working after an organization switch.
      let named = Boolean(organizationId);
      if (!named) {
        const owner = await model.findOrganization();
        if (isCancelled()) return;
        if (owner) {
          pinOrganization(owner);
          location.route(buildQueryUrl({ org: owner }), true);
          named = true;
        }
      }
      // Notification links carry `?via=notification` for the first load only;
      // dropping it keeps a copied or reloaded address from claiming the same.
      const fromNotification = location.query.via === "notification";
      await model.load(fromNotification ? { via: "notification" } : {});
      if (fromNotification && !isCancelled()) location.route(buildQueryUrl({ via: null }), true);
      const scanOrganization = model.detail.peek()?.scan.organizationId;
      // The lookup failed but the remembered organization held the review.
      if (!isCancelled() && !named && scanOrganization) {
        location.route(buildQueryUrl({ org: scanOrganization }), true);
      }
    },
    rememberReturnUrl: false,
  });
  const view = useScanDetailView(model);

  // A review belongs to the organization it was made in, so switching (or
  // creating) an organization here leaves for that organization's reviews
  // rather than re-reading this one under an organization it is not in.
  const headerActions = (
    <AppHeaderActions
      current="reviews"
      organizations={organizations}
      onActivate={(next) => {
        if (next === (organizationId ?? model.detail.peek()?.scan.organizationId)) return;
        if (organizations.activate(next)) location.route("/dashboard");
      }}
      onCreate={async (name) => {
        if (await organizations.create(name)) location.route("/dashboard");
      }}
    />
  );

  if (!sessionChecked.value) {
    return (
      <PageShell headerActions={headerActions}>
        <ScanDetailHeader />
        <LoadingState title="Opening review" detail="confirming session · fetching report" />
      </PageShell>
    );
  }

  return (
    <PageShell class="max-sm:gap-3" headerActions={headerActions}>
      <ScanHeader model={model} view={view} />
      <ScanNotices model={model} view={view} />
      <ScanReport model={model} view={view} />
      <PublishedReviewFollowUp model={model} view={view} organizations={organizations} />
      <ScanDialogs model={model} view={view} />
    </PageShell>
  );
}

type SectionProps = { model: ScanDetailModelInstance; view: ScanDetailView };

// A saved public comparison can be the first signed-in page. Only fetch
// history when this report could lead to a new npm connection.
function PublishedReviewFollowUp({
  model,
  view,
  organizations,
}: SectionProps & { organizations: InstanceType<typeof OrganizationModel> }) {
  const overview = useModel(ScanOverviewModel);
  const detail = model.detail.value;
  const active = organizations.active.value;
  const summary = view.summary.value;
  const done = gettingStartedDone.value;
  const eligible =
    !done &&
    active &&
    !active.npmConnectionConfigured &&
    roleCanManageIntegrations(normalizeRole(active.role)) &&
    detail?.scan.organizationId === active.id &&
    detail.scan.status === "complete" &&
    detail.scan.source === "published" &&
    !detail.postRelease &&
    summary?.stagedPublish?.ecosystem === "npm";
  useEffect(() => {
    if (eligible) void overview.refresh();
  }, [eligible, overview]);
  if (!eligible || publisherOnboarding(overview.overview.value, true, true, done) !== "next")
    return null;
  return <NextReleasePrompt connected={false} onDismiss={markGettingStartedDone} />;
}

function ScanHeader({ model, view }: SectionProps) {
  const detail = model.detail.value;
  // The decision and its button ride the verdict strip on a completed review,
  // opposite the verdict they answer. A failed gate review renders no strip,
  // so there they stay in the header.
  const inStrip = detail?.scan.status === "complete" && view.verdict.value != null;
  return (
    <ScanDetailHeader
      detail={detail}
      decision={
        !inStrip && hasDecisionControl(model, view) ? (
          <VerdictDecision model={model} view={view} />
        ) : null
      }
      onDeleteClick={view.deleteAction.value}
      onShareClick={view.shareAction.value}
      shareSignal={model.share}
      reviewAgain={
        model.canReviewAgain.value
          ? { onClick: view.handleReviewAgain, busy: view.reviewAgainBusy }
          : undefined
      }
    />
  );
}

function ScanNotices({ model, view }: SectionProps) {
  const detail = model.detail.value;
  const error = model.error.value;
  const pollingStalled = model.pollingStalled.value;
  const isWorkflowGate = model.isWorkflowGate.value;
  const gate = model.gate.value;
  return (
    <>
      {error ? <Alert tone="critical">{error}</Alert> : null}
      {pollingStalled ? (
        <Alert tone="warn">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span>Automatic refresh stopped after 10 minutes without the review finishing.</span>
            <Button variant="secondary" size="sm" onClick={() => model.resumePolling()}>
              Resume refresh
            </Button>
          </div>
        </Alert>
      ) : null}
      {isWorkflowGate && detail ? (
        <GateContextPanel
          gate={gate}
          lookupStalled={model.gateLookupStalled.value}
          onRetryLookup={() => model.retryGateLookup()}
          canRetry={
            gate?.status === "pending" &&
            ((view.gateReviewFailed.value && !detail.scan.decision) || gateReviewIsStale(gate))
          }
          retryStatus={model.gateRetryStatus.value}
          retryError={model.gateRetryError.value}
          onRetry={view.handleGateRetry}
        />
      ) : null}
      {isWorkflowGate && detail && gate ? (
        <GatePackagesPanel
          gate={gate}
          currentScanId={detail.scan.id}
          organizationId={detail.scan.organizationId}
        />
      ) : null}
      {detail?.scan.status === "failed" ? (
        <ScanFailureAlert errorJson={detail.scan.errorJson} />
      ) : null}
      {model.reviewAgainError.value ? (
        <Alert tone="critical">{model.reviewAgainError.value}</Alert>
      ) : null}

      {/* Above the verdict on purpose: npm blocking a version, or still
          holding one this organization already approved, outranks anything the
          report has to say about it. Rendered for failed scans too — a review
          that could not read the tarball is exactly when npm's own state is
          the only useful thing on the page. */}
      {detail ? <RegistryStatusNotice scan={detail.scan} /> : null}
      {detail?.postRelease ? (
        <PostReleaseNotice link={detail.postRelease} organizationId={detail.scan.organizationId} />
      ) : null}

      {!detail && !error ? (
        <LoadingState title="Loading saved review" detail="fetching report · normalizing diff" />
      ) : null}
    </>
  );
}

function ScanReport({ model, view }: SectionProps) {
  const detail = model.detail.value;
  const verdict = view.verdict.value;
  const summary = view.summary.value;
  const ai = view.ai.value;
  const envelope = view.intentEnvelope.value;
  const indexedFindings = view.indexedFindings.value;
  const diffPaths = new Set(view.diffEntries.value.map((entry) => entry.path));
  const pollingStalled = model.pollingStalled.value;
  if (!detail) return null;

  return (
    <>
      {detail.scan.status === "complete" && verdict ? (
        <>
          {/* Verdict and decision — one strip, then the diff with its
              comparison control. Everything explaining the verdict moves
              below the workbench: a reviewer reads the change first. */}
          <ReleaseVerdictStrip
            verdict={verdict}
            ai={ai}
            onShowVerification={() => focusReportSection("artifact-verification")}
            readiness={<DependencyReadinessNotice model={model} />}
            onInspectFinding={view.inspectFinding}
            canInspectFinding={view.canInspectFinding}
            decision={
              hasDecisionControl(model, view) ? <VerdictDecision model={model} view={view} /> : null
            }
          />
          {view.releaseChecks.value ? (
            <PackagingNotes
              releaseChecks={view.releaseChecks.value}
              diffPaths={diffPaths}
              onInspect={(path) => view.inspectFile(path)}
            />
          ) : null}

          <div class="flex flex-col gap-3">
            {detail.scan.packageName ? <VerdictComparison model={model} view={view} /> : null}
            <CompareStatus model={model} view={view} />

            <ReviewWorkbench
              id="release-workbench"
              entries={view.diffEntries}
              fileFilter={view.fileFilter}
              changedFilesOnly={view.changedFilesOnly}
              selectedPath={model.selectedPath}
              findingCounts={view.findingCounts}
              treeNotice={view.treeNotice}
              onSelect={(path) => {
                view.findingTarget.value = null;
                model.selectPath(path);
              }}
            >
              <ScanDiffPanel model={model} view={view} />
            </ReviewWorkbench>
          </div>

          {/* Open by default: the notes are the evidence behind the verdict. Each
              section below opens with its own labelled rule, so the card header
              drops its rule rather than stacking a second hairline over it. */}
          <CollapsibleCard title="Review notes" defaultOpen rule={false}>
            <div class="px-5 pb-5 pt-4 flex flex-col gap-5">
              <ReleaseVerdictEvidence
                verdict={verdict}
                onSelectFinding={view.inspectFinding}
                canInspectFinding={view.canInspectFinding}
                onInspectFindings={view.inspectFindings}
                consistencyNote={
                  <ReleaseConsistencyNotice
                    value={summary.releaseConsistency}
                    approvedContextCount={detail.riskSummary?.priorApprovedContextFindingCount ?? 0}
                    organizationId={detail.scan.organizationId}
                  />
                }
              />
              <ReleaseChangesSummary
                verdict={verdict}
                onInspectChanges={() => focusReportSection("manifest-changes")}
              />
              <ReviewerSummary
                ai={ai}
                findings={detail.findings}
                onInspectFindings={view.inspectFindings}
              />
              {envelope ? <IntentEnvelopeSection envelope={envelope} /> : null}
            </div>
          </CollapsibleCard>

          {indexedFindings.length ? (
            // Release findings the diff shows are listed in the review notes,
            // so the index counts them and keeps only what the notes do not.
            <RiskSignalsSection
              id="risk-signals"
              findings={view.findingsWithDiffStatus.value}
              diffPaths={diffPaths}
              releaseListedElsewhere
              onSelect={(file) => view.inspectFile(file)}
              changedEmpty={null}
            />
          ) : null}

          <PersistedReportSections
            organizationId={detail.scan.organizationId}
            summary={summary}
            manifestUnreadable={detail.findings.some(
              (finding) => finding.ruleId === MANIFEST_PARSE_FAILED_RULE,
            )}
          />
        </>
      ) : detail.scan.status === "pending" || detail.scan.status === "running" ? (
        // While stalled the pulsing line would falsely promise an
        // auto-refresh; the warn Alert above carries the state instead.
        pollingStalled ? null : (
          <LoadingState
            title={detail.scan.status === "pending" ? "Review queued" : "Reviewing release"}
            detail="auto-refreshes when the report is ready"
          />
        )
      ) : null}

      {/* Below the report on purpose: pipeline latency is supporting context,
          not the verdict. Rendered for every status so a failed or queued
          review still shows how far the release got. */}
      <ReleaseTimeline scan={detail.scan} summary={summary} />

      {/* Last on purpose: where the package is managed is housekeeping about
          the package, not about this release, so it never outranks the
          verdict or the diff. Only a staged review's registry identity
          carries a package claim. */}
      {detail.scan.registryPackageName &&
      (REGISTRY_VERIFIED_SCAN_SOURCES as readonly string[]).includes(detail.scan.source ?? "") ? (
        <StandalonePackageManagement
          key={`${detail.scan.organizationId}:${detail.scan.registryUrl}:${detail.scan.registryPackageName}`}
          packageName={detail.scan.registryPackageName}
          registryUrl={detail.scan.registryUrl ?? undefined}
          onChanged={() => void model.load()}
        />
      ) : null}
    </>
  );
}

// The version picker and decision button, read apart from the report so a
// comparison fetch does not re-render the risk index.
function VerdictComparison({ model, view }: SectionProps) {
  const detail = model.detail.value;
  const versions = view.versions.value;
  if (!detail) return null;
  return versions ? (
    <VersionPicker
      options={versions.versions}
      selected={model.comparisonVersion.value}
      defaultVersion={model.defaultPreviousVersion.value}
      // A scan that recorded no baseline compared against nothing, and that
      // stays its default rather than the endpoint's semver guess.
      noneLabel={model.defaultPreviousVersion.value ? undefined : "no baseline (default)"}
      stagedVersion={versions.stagedVersion}
      onChange={(value) => model.selectVersion(value || null)}
      status={<CompareProgress model={model} view={view} />}
    />
  ) : (
    <VersionPickerSkeleton stagedVersion={detail.scan.stagedVersion ?? null} />
  );
}

// Null rather than an empty element when there is nothing to show: the header
// reserves its actions row for any truthy slot.
function hasDecisionControl(model: ScanDetailModelInstance, view: ScanDetailView): boolean {
  return Boolean(model.detail.value?.scan.decision || view.decideAction.value);
}

function VerdictDecision({ model, view }: SectionProps) {
  const detail = model.detail.value;
  if (!detail) return null;
  return (
    <DecisionControl
      decision={detail.scan.decision}
      decidedAt={detail.scan.decidedAt}
      onDecideClick={view.decideAction.value}
    />
  );
}

// Beside the picker, the one place the comparison's progress is reported: the
// release tree and diff panel only show that they are waiting.
function CompareProgress({ model, view }: SectionProps) {
  const waiting = model.compareLoading.value || view.releaseTree.value.kind === "loading";
  return waiting ? (
    <LoadingLine size="inline">Comparing against {model.comparisonVersion.value}</LoadingLine>
  ) : null;
}

// One treatment for a comparison that failed, whether it is the review's
// baseline or a version the reader picked.
function CompareStatus({ model }: SectionProps) {
  const version = model.comparisonVersion.value;
  const failure = model.compareFailure.value;
  const requestError = model.compareError.value;
  return (
    <>
      {failure ? (
        <Alert tone="warn">
          <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div class="flex min-w-0 flex-col gap-1">
              <span>{version} could not be compared.</span>
              <span class="font-mono text-[12px] text-ink-muted break-words">{failure}</span>
            </div>
            <Button variant="secondary" size="sm" onClick={() => model.retryComparison()}>
              Try again
            </Button>
          </div>
        </Alert>
      ) : null}
      {requestError ? <Alert tone="warn">{requestError}</Alert> : null}
    </>
  );
}

// Selecting a file swaps its body in here and nowhere else.
function ScanDiffPanel({ model, view }: SectionProps) {
  // A finding the baseline file already had is package context. The verdict
  // above may be scoped to the release delta, so the annotation says which.
  const contextIds = new Set(
    view.findingsWithDiffStatus.value
      .filter(
        (item) =>
          !item.releaseDelta && (item.diffStatus === "unchanged" || item.diffStatus === "modified"),
      )
      .map((item) => item.finding.id),
  );
  const findings = view.selectedFindings.value.map((finding) =>
    contextIds.has(finding.id) ? { ...finding, packageContext: true } : finding,
  );
  return (
    <DiffWorkbench
      tree={view.releaseTree.value.kind}
      entry={view.selectedEntry.value}
      stagedMeta={view.stagedFileMeta.value}
      staged={view.stagedFile.value}
      previousMeta={view.previousFileMeta.value}
      previousContent={view.previousFile.value}
      compareReady={Boolean(model.compare.value)}
      compareLoading={model.compareLoading.value}
      compareFailed={Boolean(model.compareFailure.value)}
      selectedVersion={model.comparisonVersion.value}
      stagedVersion={model.detail.value?.scan.stagedVersion ?? null}
      findings={findings}
      findingTarget={
        view.findingTarget.value?.file === model.selectedPath.value
          ? view.findingTarget.value
          : null
      }
    />
  );
}

const MANIFEST_PARSE_FAILED_RULE = "package-json.parse-failed";

// The dialogs read their own open/status/error signals, so mounting them here
// costs this section a subscription to `detail` and nothing more.
function ScanDialogs({ model, view }: SectionProps) {
  const detail = model.detail.value;
  const isWorkflowGate = model.isWorkflowGate.value;
  const gate = model.gate.value;
  const completeAndCurrent =
    detail?.scan.status === "complete" && detail.scan.registryStatusSupersededAt == null;
  const shareEcosystem = detail
    ? badgeEcosystem(detail.scan.source ?? "", detail.scan.summaryJson)
    : null;
  // The name the badge index knows this review by, or null when its manifest
  // disagrees with npm's name — then no snippet is offered.
  const sharePackageName = detail
    ? scanPublicPackageName({
        source: detail.scan.source ?? "",
        packageName: detail.scan.packageName ?? null,
        registryPackageName: detail.scan.registryPackageName ?? null,
        registryUrl: detail.scan.registryUrl ?? null,
      })
    : null;
  return (
    <>
      {detail && completeAndCurrent && !isWorkflowGate ? (
        <DecisionDialog
          open={view.decisionDialogOpen}
          onClose={() => (view.decisionDialogOpen.value = false)}
          decision={detail.scan.decision}
          decisionReason={detail.scan.decisionReason}
          decidedAt={detail.scan.decidedAt}
          status={model.decisionStatus}
          error={model.decisionError}
          npmStagedPackagesUrl={view.npmStagedPackagesUrl}
          scan={detail.scan}
          postRelease={detail.postRelease ?? null}
          verdict={view.verdict}
          onSubmit={view.handleDecisionSubmit}
        />
      ) : null}

      {detail && completeAndCurrent ? (
        <ShareDialog
          open={view.shareDialogOpen}
          onClose={() => (view.shareDialogOpen.value = false)}
          share={model.share}
          status={model.shareStatus}
          error={model.shareError}
          attestationAvailable={model.attestationAvailable}
          badgeEcosystem={shareEcosystem}
          packageName={sharePackageName}
          badgeTag={scanDistTag(detail.scan.summaryJson)}
          badgePublic={Boolean(detail.scan.badgePublic)}
          rejected={detail.scan.decision === "no_publish"}
          npmPackageClaimOwned={detail.scan.npmPackageClaimOwned}
          npmPackageManagementAllowed={detail.scan.npmPackageManagementAllowed}
          npmBadgeNote={npmBadgeAuthorityNote({
            ecosystem: shareEcosystem,
            source: detail.scan.source ?? "",
            packageName: sharePackageName,
            npmPackageClaimOwned: detail.scan.npmPackageClaimOwned,
            npmPackageManagementAllowed: detail.scan.npmPackageManagementAllowed,
            npmPackageManagedElsewhere: detail.scan.npmPackageManagedElsewhere,
          })}
          onEnable={() => void model.enableShare()}
          onRevoke={() => void model.revokeShare()}
          onSetFeedListing={(listed) => void model.setFeedListing(listed)}
        />
      ) : null}

      {detail && isWorkflowGate && gate ? (
        <GateDecisionDialog
          open={view.gateDialogOpen}
          onClose={() => (view.gateDialogOpen.value = false)}
          gate={gate}
          packageName={detail.scan.packageName}
          stagedVersion={detail.scan.stagedVersion}
          verdict={view.verdict}
          status={model.gateDecisionStatus}
          error={model.gateDecisionError}
          requireTwoFactor={view.requireTwoFactor}
          packageDecision={
            detail.scan.decision === "publish" || detail.scan.decision === "no_publish"
              ? detail.scan.decision
              : null
          }
          canApprove={
            Boolean(gate.scanId) &&
            (detail.scan.status === "complete" || detail.scan.status === "failed")
          }
          reviewFailed={detail.scan.status === "failed"}
          onSubmit={view.handleGateDecision}
        />
      ) : null}

      <StageCommandDialogHost />

      {detail?.scan.status === "failed" ? (
        <DeleteScanDialog
          open={view.deleteDialogOpen}
          onClose={() => (view.deleteDialogOpen.value = false)}
          packageName={detail.scan.packageName}
          status={model.deleteStatus}
          error={model.deleteError}
          onConfirm={view.handleDelete}
        />
      ) : null}
    </>
  );
}
