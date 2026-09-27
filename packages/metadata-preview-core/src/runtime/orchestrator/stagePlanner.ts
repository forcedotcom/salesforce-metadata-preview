import { IUIService } from '../../sdk/uiService';
import { PreviewOrgRecord } from '../../sdk/previewStorage';

/**
 * The stage labels surfaced to the host's progress UI (real pipeline strings).
 * No trailing ellipsis — the host composes the progress affordance (e.g. the
 * "(N/M)" count) around the bare label, so the label stays presentation-neutral.
 */
export const STAGE_LABELS = {
  orgCreate: 'Creating a new preview org',
  orgReuse: 'Reusing your existing preview org',
  deploy: 'Deploying metadata to the preview org',
  perms: 'Setting up permissions',
  final: 'Finishing up and logging you in'
} as const;

/** The conditional roles in the dynamic stage plan, in pipeline order. */
type StageRole = 'org' | 'deploy' | 'perms' | 'final';

/** Inputs available the moment the org record is resolved (create vs reuse). */
export interface OrgResolution {
  /** True when an existing warm org is reused; false when a new org is created. */
  isReuse: boolean;
  /**
   * The resolved record on the reuse path (carries the `isDeploymentDone` /
   * `isPermsetAssignmentDone` flags). On the create path the org is brand new,
   * so this is `undefined` and both done-flags are treated as `false`.
   */
  record?: PreviewOrgRecord;
}

/**
 * Computes the dynamic "Stage N of M" plan for a single preview invocation and
 * emits `IUIService.reportStage?.()` as each real stage fires.
 *
 * The plan is conditional: the org stage (create or reuse) and the final
 * "grab URL" stage always run, while deploy and perms run only when the
 * pipeline will actually execute them (a warm, fully-idempotent org reports a
 * smaller total). M ranges 2–4. The plan can only be computed once the org
 * record is resolved, because deploy/perms gating reads the record's
 * done-flags — so `onOrgResolved` both computes M and emits the org stage with
 * the correct total, covering BOTH the create and reuse paths (the anti-hang
 * fix: reuse must not leave the stepper stuck at stage 0).
 *
 * All emission goes through optional chaining on `IUIService.reportStage`, so a
 * host that omits the method is unaffected and the core stays host-agnostic.
 */
export class StagePlanner {
  private readonly ui: IUIService;
  private readonly assignPermsets: boolean;
  /** Per-role assigned `index`/`label`, populated by `onOrgResolved`. */
  private plan?: Map<StageRole, { index: number; label: string }>;
  private total = 0;

  constructor(ui: IUIService, assignPermsets: boolean) {
    this.ui = ui;
    this.assignPermsets = assignPermsets;
  }

  /**
   * Build the ordered stage list from the resolved org record, assign each role
   * its `index`/`total`, and emit the org stage immediately. Idempotent guard:
   * only the first resolution builds the plan (the org step runs once).
   */
  onOrgResolved(resolution: OrgResolution): void {
    if (this.plan) {
      return;
    }

    const deploymentDone = resolution.record?.isDeploymentDone === true;
    const permsDone = resolution.record?.isPermsetAssignmentDone === true;

    const roles: StageRole[] = ['org'];
    if (!deploymentDone) {
      roles.push('deploy');
    }
    if (this.assignPermsets && !permsDone) {
      roles.push('perms');
    }
    roles.push('final');

    this.total = roles.length;
    this.plan = new Map();
    roles.forEach((role, i) => {
      this.plan!.set(role, { index: i + 1, label: this.labelFor(role, resolution.isReuse) });
    });

    this.emit('org');
  }

  /** Emit the deploy stage. No-op if deploy isn't in the plan (already done). */
  reportDeploy(): void {
    this.emit('deploy');
  }

  /** Emit the perms stage. No-op if perms isn't in the plan (skipped/done). */
  reportPerms(): void {
    this.emit('perms');
  }

  /** Emit the final "grab URL" stage. No-op if the plan was never built. */
  reportFinal(): void {
    this.emit('final');
  }

  private labelFor(role: StageRole, isReuse: boolean): string {
    switch (role) {
      case 'org':
        return isReuse ? STAGE_LABELS.orgReuse : STAGE_LABELS.orgCreate;
      case 'deploy':
        return STAGE_LABELS.deploy;
      case 'perms':
        return STAGE_LABELS.perms;
      case 'final':
        return STAGE_LABELS.final;
    }
  }

  private emit(role: StageRole): void {
    const stage = this.plan?.get(role);
    if (!stage) {
      return;
    }
    this.ui.reportStage?.({ index: stage.index, total: this.total, label: stage.label });
  }
}
