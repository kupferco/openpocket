import { idRef , missingTask } from './taskref.js';
import { checksFor } from './fastmodewire.js';
import type { ChecksMode } from './releases.js';
import { featureFor, featureSettings, retargetTaskPull, approveIntoFeature, goOut as goOutFeature } from './releaseengine.js';
import { releaseOfTask, goingOutReleases, projectsWithQueuedReleases, projectsWithOpenReleases, listReleaseEvents as listFeatureEvents, updateRelease as updateFeature, listReleases, listReleaseTasks, getRelease, getReleaseTask } from './repos/releases.js';
import { releaseLive, startWaitingFeatures, bringInForReady, addFeatureEvent } from './releasefacade.js';
import { batchOutcome, featureRunVerdict, goingOutDecision, releaseLockBlocker, lockReleasedLine, stalledReleasable } from './prodlock.js';
import { featureDeployReported, realDeps as featureDeps } from './releasewire.js';
import { assertSetupMerged } from './setuppr.js';
import { needsOwnDatabase } from './sharedpreview.js';
import { queueSharedMigrate } from './sharedpreviewwire.js';
import { planChecks, checkLabelChange } from './checkplan.js';
import { LIGHT_LABEL, FULL_CHECK_STARTED, modeForFollowUp, mustFullCheckFirst } from './roundmode.js';
import { approveChecksDetail, vercelChecks } from './copilotchecks.js';
import { mergeTrailers } from './repos/approvals.js';
import { MAX_TRANSIENT_RETRIES, retryDelayMs, retryNote, shouldRetryRun, transientReason } from './transient.js';
import { CLAUDE_ACTIONS, assertSubscriptionAllowed, engineFor, registerEngine, type Engine } from './engine.js';
import { detectMedia } from './media.js';
import { parsePreviewPath, parseAgentNote, parseAgentSteps, parseAgentSafe, reviewLink, cacheBust, withPreviewPath } from './deeplink.js';
import { scoreRisk, updateRisk, riskText, clamp, AI_FIX_POINTS } from './risk.js';
import { applyDetected, chooseKind, kindLabel, kindsFromChange, autoDeployBlock, isHeavy, kindAction, type Kind } from './kind.js';
import { predictKind } from './kindpredict.js';
import { GITHUB_PREVIEW_LABEL } from './fastmode.js';
import { guessPreview, labelChange, needsPreview, previewLabelFor, previewSettingText, PREVIEW_ON_LABEL } from './previewrule.js';
import { classifyChange, runsSomewhere, type Classified } from './changetype.js';
import { config } from './config.js';
import { failureFromLog, fullLog, latestMachineRun, machineRunById, openMachineRun, pruneLogs, runLogUrl, type MachineRun } from './machinerun.js';
import { cancelTaskJobs, githubMachine, markWaiting, placeRun, queueJob, recordMachine, retryable, takeLostJobs, triedMachines, hasOpenJob, queuedJobs, moveJob, releaseForStop, latestLostJob, type LostJob } from './machines.js';
import { lostPlan, machineHappened, placeName } from './machinerelease.js';
import { possessive } from './owner.js';
import { pool } from './db.js';
import { cleanAnswer } from './finalanswer.js';
import { sign } from './crypto.js';
import { checkCode, issueCode, type CodeStore } from './codes.js';
import { userEnhancedSecurity } from './notifychannels.js';
import { formatTitle, notify, pushBody, sendCodePush, type Subject } from './notify.js';
import { settleProd } from './sweep.js';
import { CLOSED_UNMERGED_REASON, shouldAutoArchiveClosed, DEPLOY_NOT_STARTED, archiveBlocker, markLiveBlocker, closeBlocker, mergedNotLive, MERGED_NOT_LIVE, noPreview, spoken } from './status.js';
import { cadRules } from './cad.js';
import { screenshotBriefRules, wantsScreenshotRules } from './screenshots.js';
import { routeForReport } from './previewroutewire.js';
import { vercelBypassFor } from './vercelbypass.js';
import { pickVercel, readsVercelPreview, vercelFailureNote, vercelFromComments, vercelFromDeployments } from './vercelpreview.js';
import { changedFileLinks, fallbackLines, firebaseChannelUrl } from './previewlink.js';
import * as github from './github.js';
import { taskReconcile } from './reconcile.js';
import { checksValue, checksChanged, mayReadChecks, STALE_CHECKS_MS, recheckAfterPreview } from './checkstate.js';
import { promote as promoteFlow } from './promote.js';
import { PRODUCTION_BRANCH } from './vercelapi.js';
import { putOnStaging as putOnStagingFlow, resetStagingData as resetStagingDataFlow } from './putonstaging.js';
import { withVercel } from './vercelconnect.js';
import { resetStagingDb, stagingDbPort } from './neonpreviewwire.js';
import { prodSchemaPort } from './prodschemawire.js';
import { vercelDeps } from './vercelwire.js';
import { isDeployable } from './deployable.js';
import { runIsStale, RUN_GRACE_MS, ignoreRunReport, jobIdFromRunUrl } from './runstate.js';
import { START_FAILED, watchDispatch, type PendingDispatch } from './dispatchwatch.js';
import { commentsBrief } from './comments.js';
import { designRules, designFollowUp } from './design.js';
import { listComments, type TaskComment } from './repos/comments.js';
import { autoWait, briefSaysExclusive, mergeDeps, tooManyFiles, type Peer } from './serial.js';
import { cannotSchedule, chainDeps, chainText, scheduledFollowup, isDefaultFollowup, canSkipScheduledRun } from './schedule.js';
import { readyNow, blockMessage, checkDep, depsText, liveWaitIds, normalizeDeps, shouldHaveStarted, waitsOn, wouldCycle, type Criterion, type Dep } from './deps.js';
import { announce, quietAutoRound, settleOutcome } from './activity.js';
import { cannotGoLiveWith, checkGoesLive, goesLiveDroppedNote, goesLiveLine } from './goeslive.js';
import { missingFromLive, missingNote } from './livecheck.js';
import { type AfterCriterion, afterVerb, afterWord, bouncedNote, cannotSendAfter, sendAfterLine, sendBouncedNote, type SendAfter, checkAll, cannotDeployAfter, criterionOf, splitAfter, deployAfterLine, heavyDeployBlockers, idsText, type DeployAfter } from './deployafter.js';
import { REAPPROVE_NOTE } from './prodwatch.js';
import { detectPipeline, forgetPipeline } from './pipeline.js';
import { ensureWorkflow, WORKFLOW_FILE } from './onboard.js';
import { getProject, listProjects, updateProject, type Project } from './repos/projects.js';
import { needsRecheck } from './recheck.js';
import { lastEventAt } from './repos/events.js';
import { judgeStuck, nextStep, bugLine, type Catch, type Phase, type StuckRecord } from './stuck.js';
import { logCatch } from './repos/stuck.js';
import { getSettings } from './repos/settings.js';
import { sessionPayload } from './featuresessionwire.js';
import { sizePlan, sizingFrom, offerText } from './sizing.js';
import { bigBrief } from './bigbrief.js';
import { afterBigRun, applyRunAnswer, failedStepNote, initialProgress, nextStep as nextBigStep, parseProgress, withProgress } from './bigrun.js';
import { computerPrBody, computerPrompt, hasPushedWork, stepSummaries, switchReplacedDeps } from './computertask.js';
import { addEffort, estimateEffort, levelOf, measureRun } from './effort.js';
import { chooseCoder, costOf, isCoder, OLD_WORKFLOW_NO_GROK, type CoderChoice } from './coder.js';
import { defaultSettings } from './settings.js';
import { detachClosedTask } from './boardcleanup.js';
import { judgeRun } from './stuckrun.js';
import { projectRunLimits, runCaps, loopWarning } from './runlimits.js';
import { checkTitle, renamedLine } from './rename.js';
import { autopilotCounts, autopilotRunsToday, recentRunDurations, addRound, listRounds, recordConflict, aiConflictCount, settleConflict, finishDeploy, finishRound, latestWorkOrigin, latestFiles, noteLatestWork, finalAnswers, recordCoder, recordRoundModel, recordTestCost } from './repos/rounds.js';
import { chooseRunModel, runModelId, type RunModel } from './models.js';
import { featureModel } from './featureruns.js';
import { aiSyncNote, trimHunks, conflictWithNote } from './conflicts.js';
import { addRequest, dropQueued, markNotStarted, markRan, markStarting, refreshDescription, removeRequest, saveBrief } from './repos/requests.js';
import { markApproved, openWait, openWaits, recordWait, resolveWaits, type SchemaWait } from './repos/waits.js';
import { autoDeployVerdict } from './autodeploy.js';
import { checkMove, FAILURE_STEP_LABEL } from './lifecycle.js';
import type { TransitionWhy } from './transitions.js';
import { autopilotDecide, mayGoLive, AUTOPILOT_EVENT, type AutoAction, type EngineTask } from './autopilotengine.js';
import { resumeVerdict, isConflictSkip, retryPlan, conflictPlan, AUTO_RETRY_BRIEF, MAX_AUTO_RETRIES, type ResumeDeploy } from './resume.js';
import { makeFailure, failureResolved, failureBrief, failureLine, knownCause, parseCause, type Failure } from './failure.js';
import { keyError, tailLog, taskDetailsFull } from './details.js';
import { DONE_BRIEF, RERUN_BRIEF, stuckAfterDone, buildManual, buildAgentManual, detectMissingSecrets, parseAgentManual, ownerCommands, parseMarker, type ManualReport } from './manual.js';
import { diagnosisRules, diagnosisHeader, diagnosisFolderFor, parseFindings, diagnosisBrief, fixTaskBrief, type Findings, type SuggestedFix } from './diagnosis.js';
import { planAnswersDue, planAnswersMessage } from './planbatch.js';
import { spawnDeps, spawnTitle, applyAnswer, briefWithAnswers, parseQuestions, parseSuggestedTasks, planProgress, planningRules, planHeader, type PlanQuestion, type SuggestedTask, type TaskType } from './plan.js';
import { taskHref, mergedIntoDefault, mergedIntoOtherBranch, wronglyMergedIntoFeature } from './taskrules.js';
import { refreshOverlapNote } from './filetrackwire.js';
import { startVerdict } from './conflictenginewire.js';
import { trackedFiles } from './repos/taskfiles.js';
import { notReportedText } from './conflictengine.js';
import { redact } from './redact.js';
import { mergeSubject, prefixTitle } from './tasktitle.js';
import { taskRunName } from './runnames.js';
import { mergeCloseBlocker, openQuestions } from './mergeclose.js';
import { diffTrain } from './prodinvariant.js';
import { batchHandler, batchJobKey, boardTask, enqueueTick, finishDeploy as finishTrainDeploy, leaveTrain, LIVE_MEMBER, type Batch, type CheckRead, type Member, type TrainEvent } from './prodtrain.js';
import { pgTrainRepo } from './repos/prodtrain.js';
import { pgJobStore, pendingJobKeys, registerHandler } from './jobstore.js';
import { randomUUID } from 'node:crypto';
import { claimAlert, forgetMoneyAlerts, recordUsage, setMonthlyLimit } from './repos/usage.js';
import { enforceProdDeploy, enforceStart, recordStarted } from './userlimitsdb.js';
import { assertRunsAllowed, monthKey, RunsPausedError, usageState, type UsageState } from './usagepause.js';
import { actionsAlerts, moneyAlerts, parseLimit } from './usagelimits.js';
import { runIdFromUrl, type UsageEntry } from './usage.js';
import { planBulk, bulkKey, skippedLines, type BulkCandidate } from './bulkdeploy.js';
import { migrationLines, orderBatch, processBatch, tasksCoveredBy, waitForRunToAppear, type BatchTask } from './batch.js';
import { runStage, markLiveGuard } from './stagerun.js';
import { inFlightStage, overran, STAGE_DEADLINE_KEY } from './durations.js';
import { typicalFor, logMissed } from './contractwire.js';
import { NO_RUN_GRACE_MS, laterRunsToCheck, latestStart, pickRun, pointlessPrRuns, sameSha, stageOfRun, stageWithoutRun, type ProdState } from './proddeploy.js';
import { describePlan, sayPlan } from './schema-words.js';
import {
  appendToPlan,
  awaitingTasks, awaitingPushTasks,
  goesLiveTasks,
  branchTaken,
  claimAwaiting,
  claimDeployAfter,
  claimSendAfter,
  claimScheduled,
  claimBacklog,
  claimParked,
  editBacklog,
  createTask,
  findTaskByBranch,
  findTaskByDeploySha,
  getTask,
  listTasks,
  listStaleChecks,
  queueFollowup,
  setArchive,
  takeFollowups,
  tasksAwaitingProd,
  tasksQueuedForProd,
  updateTask,
  setTaskTitle,
  type Followup,
  type Task,
  type TaskState,
  claimPlanSpawn,
  dueTransientRetries,
} from './repos/tasks.js';

const repoOf = (p: Project): github.Repo => ({ owner: p.repoOwner, name: p.repoName });

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'change'
  );
}

async function freeBranch(project: Project, title: string): Promise<string> {
  const base = `feat/${slugify(title)}`;
  for (let n = 1; n < 50; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (!(await branchTaken(project.id, candidate)) && !(await github.branchExists(repoOf(project), candidate))) {
      return candidate;
    }
  }
  throw new Error('Could not find a free branch name');
}

/**
 * OP #696: where a task's pull request goes: its feature's branch (made now if it is missing), never `main`. Planning and diagnosis
 * tasks live in a feature too, but their documents keep merging through their own path into the default branch for now.
 * Falls back to the default branch only when the feature branch cannot be made; `refresh` points the PR at it once that works.
 */
export async function taskPrBase(project: Project, task: Task): Promise<string> {
  const r = await releaseOfTask(task.id).catch(() => null);
  if (!r) return project.defaultBranch;
  try {
    await github.ensureBranch(repoOf(project), r.branch, r.targetBranch ?? project.defaultBranch);
    return r.branch;
  } catch (err) {
    console.error(`feature branch ${r.branch} could not be made; the PR targets ${project.defaultBranch} for now`, (err as Error).message);
    return project.defaultBranch;
  }
}

// What the coding run gets. The repo's CLAUDE.md carries the house rules.
export function brief(task: Task, project: Project, comments: TaskComment[] = []): string {
  const base = task.baseBranch ? [`Base: ${task.baseBranch} (${task.sketchId ? 'the kept sketch drafts this task makes real' : task.baseBranch.startsWith('release/') ? "the task's feature branch; you start from the feature's latest work, and your pull request goes back into it" : "another task's work this one builds on"}; you start from it, not from ${project.defaultBranch})`] : [];
  return [`OpenPocket-Task: ${task.id}`, `Project: ${project.name}`, `Branch: ${task.branch}`, ...base, ``, `# ${task.title}`, ``, task.plan, ...(task.kind === 'design' ? [designRules()] : []), ...(task.taskType === 'planning' ? [planningRules(task.planPath ?? '', planHeader(task, taskHref(task), new Date().toISOString().slice(0, 10)))] : []), ...(task.taskType === 'diagnosis' ? [diagnosisRules(diagnosisFolderFor(task.id, task.branch), diagnosisHeader(task, taskHref(task), new Date().toISOString().slice(0, 10)))] : []), ...(project.previewKind === 'cad' && task.taskType === 'change' ? [cadRules()] : []), ...(wantsScreenshotRules(project, task.taskType) ? [``, screenshotBriefRules()] : []), ...(comments.length && task.kind !== 'design' ? [``, commentsBrief(comments)] : [])].join(
    '\n',
  );
}

// Starts or continues a task's coding session through its engine (engine.ts). The dispatch is remembered until
// GitHub shows the run it made (see watchDispatch). Nothing is "ran" before that.
async function dispatchRun(project: Project, task: Task, text: string, requestIds: number[] = [], op: 'start' | 'continue' = 'continue'): Promise<void> {
  await engineFor(task, project)[op](project, task, { text, requestIds });
}

// The `claude_actions` engine: today's flow, unchanged. A workflow in the app's repo runs Claude on the task's
// branch, reports its steps through hooks, and a follow-up is another run of it on the same branch.
// Which coding agent does this round (coder.ts): the task's choice, else the project's rule. Written on the round at once,
// so History and the card say "Grok" or "Claude" while it runs; the run's report corrects it when Grok fell back.
export async function pickCoder(project: Project, task: Task, op: 'start' | 'continue'): Promise<CoderChoice> {
  const s = (await getSettings(project.id).catch(() => null)) ?? defaultSettings();
  const score = task.effortEstimate ?? estimateEffort({ title: task.title, brief: task.plan }).score;
  return chooseCoder({
    override: task.coder, grokDefault: s.coder_grok_default === true, smallToGrok: s.coder_small_to_grok !== false, grokReady: !!config.xaiApiKey,
    op, taskType: task.taskType === 'planning' ? 'planning' : 'change', kind: task.kind ?? null, bigTask: !!task.bigSteps?.length, effort: levelOf(score), grokModel: config.grokModel,
  });
}

async function dispatchClaudeActions(project: Project, task: Task, text: string, requestIds: number[], op: 'start' | 'continue' = 'continue', exclude: number[] = [], onGithub = false): Promise<void> {
  const coder = await pickCoder(project, task, op);
  await recordCoder(task.id, { coder: coder.coder, model: coder.model || null, note: coder.fallback ?? '' });
  if (coder.fallback && (task.coder === 'grok')) await updateTask(task.id, { lastNote: coder.fallback });
  // Which model (models.ts, OP #536): the machine's choice if it has one, else the project's; Sonnet unless Opus was picked.
  const settings = (await getSettings(project.id)) ?? defaultSettings();
  // OP #672: a feature's agent (Claude Sonnet or Opus) decides the model of every task in it, before the machine's and the project's choice.
  const inFeature = await releaseOfTask(task.id).catch(() => null);
  const featurePick = inFeature ? featureModel(inFeature.runsAgent) : null;
  const modelFor = (machine: { model?: RunModel | null } | null | undefined): RunModel => featurePick ?? chooseRunModel({ machine: machine?.model ?? null, projectOpus: settings.run_on_opus === true });
  let model = modelFor(null);
  let checks: ChecksMode = 'full';
  // Where does this run go (machines.ts, placement.ts)? A local machine takes it as a leased job; GitHub is today's dispatch.
  if (!config.isPreview) {
    // OP #771: "Run it on GitHub instead" skips the list for this one run; the project's and the feature's setting stay.
    const gh = onGithub ? await githubMachine(project.id) : null;
    if (onGithub && !gh) throw new Error('GitHub is not available as a machine for this project.');
    const placed = gh ? ({ kind: 'machine', machine: gh } as const) : await placeRun(project.id, task.id, exclude);
    if (placed.kind === 'none') throw new Error(placed.reason);
    if (placed.kind !== 'wait' || placed.machine) model = modelFor(placed.machine);
    // OP #557: fast mode. The machine's session runs the cheap checks, or none, between rounds (never for database/workflow tasks).
    checks = (await checksFor(task).catch(() => null))?.mode ?? 'full';
    await recordRoundModel(task.id, coder.coder === 'grok' ? coder.model : runModelId(model));
    // A machine's runs ignore the Actions budget; on a subscription they ignore the money limit too (usagelimits.ts).
    if ((placed.kind === 'wait' || placed.kind === 'machine') && placed.machine && placed.machine.kind === 'local_agent') await assertRunsAllowed(placed.machine.authMode === 'api_key' ? 'local_api_key' : 'local_subscription');
    if (placed.kind === 'wait' && placed.machine) {
      // Queued on that machine; the sweep (checkMachines) moves it on once the wake wait is over.
      await markWaiting(task.id);
      const jobId = await queueJob(placed.machine.id, task.id, op, { ...localPayload(project, task, text, requestIds, model, checks), ...coderPayload(coder), ...(await sessionPayload(task, placed.machine.id, settings, project.defaultBranch)) });
      await updateTask(task.id, { waitReason: placed.reason, runUrl: runLogUrl(task.id, jobId) });
      return;
    }
    if (placed.kind === 'machine' && placed.machine.kind === 'local_agent') {
      const jobId = await queueJob(placed.machine.id, task.id, op, { ...localPayload(project, task, text, requestIds, model, checks), ...coderPayload(coder), ...(await sessionPayload(task, placed.machine.id, settings, project.defaultBranch)) });
      await recordMachine(task.id, placed.machine.id, placed.machine.name);
      // The run link is the machine's live log from the start (OP #528); the task turns "working" when the machine takes it.
      await updateTask(task.id, { waitReason: null, runUrl: runLogUrl(task.id, jobId), lastNote: `Waiting for ${placed.machine.name} to pick it up` });
      return;
    }
    if (placed.kind === 'machine') await recordMachine(task.id, placed.machine.id, placed.machine.name);
  }
  // The subscription token drives runs only where ALLOW_SUBSCRIPTION_TOKEN permits it.
  assertSubscriptionAllowed();
  // A usage limit holds every new coding run, with its reason shown on the task (holdForLimit).
  if (!config.isPreview) await assertRunsAllowed();
  // An app that still has only the pre-rename workflow is left as it is (dispatch falls back to it).
  const current = !!(await github.getFile(repoOf(project), `.github/workflows/${WORKFLOW_FILE}`, project.defaultBranch).catch(() => null));
  if (current) {
    const { dropped } = await ensureWorkflow(repoOf(project), project.defaultBranch, project.extraSecrets);
    if (dropped.length) await updateProject(project.id, { workflowDropped: [...new Set([...project.workflowDropped, ...dropped])] }).catch(() => null);
  }
  // A pre-rename workflow file has no Grok step: Claude does the round, and the task says so.
  const grokRound = coder.coder === 'grok' && current;
  if (coder.coder === 'grok' && !current) {
    await recordCoder(task.id, { coder: 'claude', model: null, note: OLD_WORKFLOW_NO_GROK });
    await updateTask(task.id, { lastNote: OLD_WORKFLOW_NO_GROK });
  }
  const inputs: Record<string, string> = {
    task_id: String(task.id),
    // The run's name on the Actions page (runnames.ts): kind, human ref, title. The workflow's run-name is this input as it is.
    title: taskRunName(task.ref || idRef(task.id), task.title.slice(0, 100), { followUp: op === 'continue' }),
    branch: task.branch,
    brief: text,
    web_tools: project.webSearch ? 'true' : 'false',
    // Sonnet unless the project or the GitHub machine picked Opus (OP #536). The current workflow was just rewritten by
    // ensureWorkflow, so it takes the input; a pre-rename workflow file would refuse an unknown input, so it gets none.
    // A Grok round (coder.ts, OP #535) sends the Grok model in the same input (GitHub allows 10 inputs): the workflow's
    // opencode step runs it, and Claude Code (on Sonnet) takes over in the same run when Grok cannot.
    ...(current ? { model: grokRound ? coder.model : runModelId(model) } : {}),
    // An after_ready task builds on its blocker's branch instead of main.
    ...(task.baseBranch ? { base: task.baseBranch } : {}),
    // A big task: one fresh session per feature inside this run (the workflow's feature slots), capped in minutes.
    ...(task.bigSteps?.length ? { big_steps: String(task.bigSteps.length), big_max_minutes: String(Number(settings.big_max_minutes)) } : {}),
  };
  // The repo needs the xAI key as a secret; an app onboarded before Grok existed gets it here, once per Grok round.
  if (grokRound) await github.setSecret(repoOf(project), 'XAI_API_KEY', config.xaiApiKey).catch((err) => console.error('XAI_API_KEY secret not written', (err as Error).message));
  await trackedDispatch(task.id, repoOf(project), { kind: 'run', workflow: WORKFLOW_FILE, ref: project.defaultBranch, inputs, requestIds });
}

const claudeActions: Engine = {
  name: CLAUDE_ACTIONS,
  start: (project, task, s) => dispatchClaudeActions(project, task, s.text, s.requestIds ?? [], 'start'),
  continue: (project, task, s) => dispatchClaudeActions(project, task, s.text, s.requestIds ?? [], 'continue'),
  async stop(project, task) {
    // A run on one of the owner's machines is stopped through its next heartbeat. One the machine no longer runs
    // (it restarted, left it out of its heartbeat or went quiet) or that it never took is over now (OP #532).
    const local = await releaseForStop(task.id);
    if (local.running && (await cancelTaskJobs(task.id))) return { outcome: 'stopped' };
    if (local.lost.length) return { outcome: 'stopped', ended: `${machineHappened(local.lost[0]!.machineName, local.lost[0]!.why)}, so the stop is done at once` };
    if (local.cancelledQueued) return { outcome: 'stopped', ended: 'It had not started on the machine yet' };
    const run = await github.findRun(repoOf(project), WORKFLOW_FILE, task.id);
    if (!run) return { outcome: 'no_session' };
    if (run.status === 'completed' || !(await github.cancelRun(repoOf(project), run.id))) return { outcome: 'finished', run };
    return { outcome: 'stopped' };
  },
  async status(project, task) {
    // A run on a local machine has no GitHub run; its lease (checkMachines) is the net.
    if (await hasOpenJob(task.id)) return { active: true, url: null, conclusion: null };
    const run = await github.findRun(repoOf(project), WORKFLOW_FILE, task.id);
    return run ? { active: run.status !== 'completed', url: run.url, conclusion: run.conclusion } : null;
  },
  async linkPr(project, task) {
    const pr = await github.findTaskPull(repoOf(project), task.branch, task.prNumber);
    return pr ? { number: pr.number, url: pr.url } : null;
  },
};
registerEngine(claudeActions);

async function trackedDispatch(taskId: number, repo: github.Repo, d: Pick<PendingDispatch, 'kind' | 'workflow' | 'ref' | 'inputs' | 'requestIds' | 'env'>): Promise<void> {
  // Saved first, so a refresh that runs meanwhile cannot mistake the previous run for this one.
  await updateTask(taskId, { pendingDispatch: { ...d, at: new Date().toISOString(), attempts: 0 } });
  try {
    await github.dispatch(repo, d.workflow, d.ref, d.inputs);
  } catch (err) {
    await updateTask(taskId, { pendingDispatch: null });
    throw err;
  }
}

// Looks at the task's untied dispatch: links the new run, retries once, or
// reports that it didn't start (task to Needs action, owner told).
export async function checkDispatch(task: Task, project: Project): Promise<void> {
  const p = task.pendingDispatch;
  if (!p || config.isPreview) return;
  const repo = repoOf(project);
  await watchDispatch(p, {
    find: (x) => (x.kind === 'run' ? github.findRun(repo, x.workflow, task.id, x.at) : github.findRunSince(repo, x.workflow, x.ref, x.at)),
    redispatch: (x) => github.dispatch(repo, x.workflow, x.ref, x.inputs),
    save: (x) => updateTask(task.id, { pendingDispatch: x }),
    linked: async (x, run) => {
      await markRan(x.requestIds, run.url);
      if (x.kind === 'run') await updateTask(task.id, { runUrl: run.url });
      await refreshDescription(task.id);
    },
    failed: (x, why, runUrl) => dispatchFailed(task, project, x, why, runUrl),
  });
}

// The run (or deploy) never started. Never left looking like it ran.
async function dispatchFailed(task: Task, project: Project, p: PendingDispatch, why: string, runUrl?: string): Promise<void> {
  const link = runUrl ?? task.runUrl ?? undefined;
  const reason = why.slice(0, 300);
  const queued = p.kind === 'run' ? await takeFollowups(task.id) : [];
  await markNotStarted([...p.requestIds, ...queued.flatMap((f) => (f.rid ? [f.rid] : []))], reason);
  const who = { projectId: project.id, taskId: task.id };
  if (p.kind === 'run') {
    await recordFailure(task, { step: 'Starting the run', error: reason, runUrl: link ?? '', kind: 'run', conclusion: why === START_FAILED ? 'startup_failure' : null });
    await updateTask(task.id, { state: 'failed', runActive: false, lastNote: `${reason}${link ? `: ${link}` : ''}` });
    await finishRound(task.id, { outcome: 'failed', detail: reason.slice(0, 160), runUrl: link ?? null });
    await announce({ ...who, kind: 'failed', status: 'Needs action', title: `${project.name}: ${task.title}`, summary: 'The coding run did not start, so nothing changed.', action: 'Send the follow-up again.', body: `${reason}. The run did not start, so nothing was changed. Send the follow-up again or re-run it.`, link }, true);
    return;
  }
  await recordFailure(task, { step: 'Starting the deploy', error: reason, runUrl: link ?? '', kind: 'deploy', conclusion: why === START_FAILED ? 'startup_failure' : null });
  if (p.env === 'prod' && task.state === 'merged') await setProdState({ ...task, failure: (await getTask(task.id))?.failure ?? task.failure }, project, 'failed', link ?? null);
  else {
    await updateTask(task.id, { lastNote: `The ${p.env === 'prod' ? 'production' : 'staging'} deploy did not start: ${reason}` });
    await announce({ ...who, kind: 'failed', status: 'Deploy failed', title: `${project.name}: the ${p.env ?? ''} deploy of ${task.title} did not start`, summary: p.env ? `The ${p.env} deploy did not start.` : 'The deploy did not start.', action: 'Re-run it from GitHub.', body: `${reason}. Re-run it from GitHub.`, link }, true);
  }
}

// Checks the dependencies a new or edited task asks for: real tasks (any project), no loop,
// at most one branch to build on.
async function validateDeps(project: Project, taskId: number | null, deps: Dep[]): Promise<void> {
  const loaded = new Map<number, Task>();
  for (const d of deps) {
    const t = await getTask(d.taskId);
    if (!t) throw new Error(`${missingTask(d.taskId)} It cannot be waited for.`);
    if (t.projectId !== project.id) d.project = t.projectName;
    else delete d.project;
    if (taskId !== null && d.taskId === taskId) throw new Error('A task cannot wait for itself.');
    loaded.set(d.taskId, t);
  }
  if (deps.filter((d) => d.criterion === 'after_ready').length > 1) {
    throw new Error('Only one dependency can be after_ready, because the task builds on that one branch. Make the others after_live.');
  }
  if (taskId !== null) {
    const all = new Map((await listTasks({ limit: 5000 })).map((t) => [t.id, t.dependsOn.map((x) => x.taskId)]));
    if (wouldCycle(taskId, deps, (id) => all.get(id) ?? [])) throw new Error('That would make the tasks wait on each other in a loop.');
  }
}

// Sends the coding run off for a task that is ready to go.
async function launch(project: Project, task: Task): Promise<Task> {
  try {
    await updateTask(task.id, { runActive: true });
    await dispatchRun(project, task, brief(task, project, await listComments(task.id).catch(() => [])), [], 'start');
    await updateTask(task.id, { lastNote: 'Workflow started' });
    await announce({ projectId: project.id, taskId: task.id, kind: 'started', title: `${project.name}: ${task.title} started`, body: 'The coding run was started.' });
  } catch (err) {
    if (err instanceof RunsPausedError) return holdForLimit(project, task, err);
    // Copilot's plan ran out: Paused with the plain sentence, never retried silently.
    if (err instanceof Error && err.name === 'CopilotError' && (err as { code?: string }).code === 'quota') {
      await updateTask(task.id, { state: 'stopped', runActive: false, lastNote: err.message });
      await finishRound(task.id, { outcome: 'stopped', detail: err.message });
      await announce({ projectId: project.id, taskId: task.id, kind: 'waiting', status: 'Paused: Copilot plan used up', title: `${project.name}: ${task.title}`, summary: err.message, action: 'Upgrade the plan or add a Claude API key.', body: err.message }, true);
      return (await getTask(task.id))!;
    }
    await updateTask(task.id, { state: 'failed', runActive: false, lastNote: (err as Error).message });
    await finishRound(task.id, { outcome: 'failed', detail: (err as Error).message.slice(0, 160) });
    throw err;
  }
  return (await getTask(task.id))!;
}

// A limit holds a run that was about to start. The task shows as Paused with the reason, never as working
// or failed, and starts by itself when the limit is raised or no longer reached (resumeHeldRuns).
async function holdForLimit(project: Project, task: Task, err: RunsPausedError): Promise<Task> {
  const { text, hint } = err.pause;
  await updateTask(task.id, { state: 'stopped', runActive: false, usagePause: text, lastNote: `${text}. ${hint}` });
  await finishRound(task.id, { outcome: 'stopped', detail: text });
  await announce({ projectId: project.id, taskId: task.id, kind: 'waiting', status: text, title: `${project.name}: ${task.title}`, summary: `${text}. This task has not started.`, action: 'Raise the limit to resume it.', body: `${text}. ${hint}` }, true);
  return (await getTask(task.id))!;
}

// Starts the tasks a limit was holding, once nothing holds new runs any more. Returns how many.
export async function resumeHeldRuns(): Promise<number> {
  if (config.isPreview) return 0;
  let n = 0;
  for (const t of (await listTasks({ activeOnly: true, limit: 200 })).filter((x) => x.usagePause && x.state === 'stopped' && !x.runActive)) {
    try {
      await updateTask(t.id, { usagePause: null });
      await continueTask(t.id, 'The usage pause is over. Carry on with the task as described above.', [], 'auto');
      n++;
    } catch (err) {
      console.error(`resume of held task ${t.id} failed`, err);
    }
  }
  return n;
}

// Sweep: sends each usage warning once (80% and 100% of the money limit; 50, 80, 95 and 100% of the Actions
// budget, and a projected run-out), and resumes held tasks when the pause is gone (month turned over, limit
// or budget raised).
export async function checkUsageLimits(now: Date = new Date()): Promise<number> {
  if (config.isPreview) return 0;
  const st = await usageState(now);
  const alerts = [...moneyAlerts(st.money, monthKey(now)), ...(st.actions ? actionsAlerts(st.actions, st.actions.cycle) : [])];
  for (const a of alerts) {
    if (await claimAlert(a.key)) await notify(formatTitle({ project: 'OpenPocket' }, a.status), pushBody(a.summary, a.action), config.publicUrl || undefined);
  }
  return st.pause ? 0 : resumeHeldRuns();
}

// One tap on the banner: raise the monthly limit, and resume what it was holding when that clears the pause.
export async function raiseMonthlyLimit(value: unknown, now: Date = new Date()): Promise<{ state: UsageState; resumed: number }> {
  const usd = parseLimit(value);
  if (usd == null) throw new Error('Give the new monthly limit as a dollar amount above zero.');
  await setMonthlyLimit(usd);
  await forgetMoneyAlerts(monthKey(now));
  const state = await usageState(now, true);
  return { state, resumed: state.pause ? 0 : await resumeHeldRuns() };
}

export async function startTask(project: Project, title: string, planIn: string, depends: { task_id: number; criterion?: Criterion }[] = [], backlog = false, taskType: TaskType = 'change', kindIn?: Kind, from?: { baseBranch: string; sketchId: string; detail: string }, big?: { n: number; title: string }[], featureId?: number | null, symptom?: { symptom?: string | null; since?: string | null }): Promise<Task> {
  // `type: planning` is an alias for `kind: planning` for one release; planning and diagnosis are exclusive.
  const kind: Kind | null = kindIn ?? (taskType === 'planning' ? 'planning' : taskType === 'diagnosis' ? 'diagnosis' : null);
  if (kindIn === 'planning') taskType = 'planning';
  else if (kindIn === 'diagnosis') taskType = 'diagnosis';
  else if (kindIn && taskType !== 'change') throw new Error(`type ${taskType} and kind ${kindIn} do not go together. Use one of them.`);
  // A diagnosis starts with what the owner saw and since when (plan #510); the brief is the text the session reads.
  const plan = taskType === 'diagnosis' ? diagnosisBrief(planIn, symptom?.symptom, symptom?.since) : planIn;
  if (!project.enabled) throw new Error(`${project.name} is switched off in OpenPocket.`);
  if (!backlog) await assertSetupMerged(project);
  const deps = normalizeDeps(depends, await sameFeatureIds(null, featureId, depends.map((d) => d.task_id)));
  await validateDeps(project, null, deps);
  await enforceStart(project.userId, plan, backlog);
  const branch = await freeBranch(project, title);
  const task = await createTask(project.id, title, plan, branch, deps, backlog, taskType, kind);
  // OP #696: every task lives in a feature: the one it was made for, else one named after it. The branch is made now and the
  // task's work starts from the feature head unless a sketch or an after_ready blocker already says where it starts.
  try {
    const feature = await featureFor(task.id, featureId, project.userId, await featureDeps());
    if (taskType === 'change' && !from && !deps.some((d) => d.criterion === 'after_ready') && await github.headSha(repoOf(project), feature.branch).catch(() => null)) await updateTask(task.id, { baseBranch: feature.branch });
  } catch (err) {
    if (featureId) throw err;
    console.error('feature for the new task failed', err);
  }
  if (!backlog) await recordStarted(project.userId);
  await saveBrief(task.id, plan);
  if (big?.length) await updateTask(task.id, { bigSteps: big });
  // Made from kept sketches: builds on the drafts branch, and the History start round says so.
  if (from) await updateTask(task.id, { baseBranch: from.baseBranch, sketchId: from.sketchId });
  await setPredictedKind(task.id, plan, taskType);
  if (backlog) {
    await updateTask(task.id, { lastNote: 'In the backlog, not started' });
    return (await getTask(task.id))!;
  }
  await addRound({ taskId: task.id, kind: 'start', brief: plan, ...(from ? { detail: from.detail } : {}) });
  await linkFailedDeploys(project, task.id, plan, deps);
  const wait = await applyOneAtATime(project, task.id, deps);
  if (wait.notice) await updateTask(task.id, { lastNote: wait.notice });
  if (wait.deps.length) {
    await updateTask(task.id, { state: 'awaiting', lastNote: wait.reason ?? `Awaiting ${depsText(wait.deps)}` });
    // Maybe everything it waits for is already there.
    await checkAwaitingTask(task.id);
    return Object.assign((await getTask(task.id))!, { waitNotice: wait.notice });
  }
  return Object.assign(await launch(project, (await getTask(task.id))!), { waitNotice: wait.notice });
}

// A fixing task is recognised by naming the failed task (in the brief or as a dependency): the failed
// task then goes live with it. Only merged tasks of the same project whose prod deploy failed are linked.
async function linkFailedDeploys(project: Project, fixId: number, brief: string, deps: Dep[]): Promise<void> {
  const named = new Set<number>([...[...brief.matchAll(/#(\d+)\b/g)].map((m) => Number(m[1])), ...deps.map((d) => d.taskId)]);
  for (const id of named) {
    if (id === fixId) continue;
    const t = await getTask(id);
    if (!t || t.projectId !== project.id || t.goesLiveWith || cannotGoLiveWith(t, { id: fixId, projectId: project.id }, fixId)) continue;
    await goesLiveWith(id, fixId).catch((err) => console.error(`link of #${id} to #${fixId} failed`, err));
  }
}

// The one-at-a-time rules (serial.ts): flags a big rename/move as exclusive from the brief, and adds the
// automatic dependencies. Returns the owner's own dependencies plus the added ones, and stores the reason.
async function applyOneAtATime(project: Project, taskId: number, own: Dep[]): Promise<{ deps: Dep[]; reason: string | null; notice: string | null }> {
  const task = (await getTask(taskId))!;
  // A computer task has no files until its PR exists: the 40+ files rule applies after that (refresh), never to its prompt.
  const exclusive = task.exclusive || (!task.exclusiveOff && !task.isComputer && task.taskType !== 'planning' && briefSaysExclusive(task.plan));
  const peers = peersOf(await listTasks({ projectId: project.id, limit: 500 }));
  const auto = autoWait({ id: taskId, kind: task.kind, kindAlso: task.kindAlso, exclusive }, peers);
  // OP #756: the conflict engine holds a task while an earlier task of its feature is active on the same file.
  let fileHold: Dep[] = [];
  let fileReason: string | null = null;
  let fileNotice: string | null = null;
  if (!auto.deps.length) {
    const ready = new Set(peers.filter((p) => p.ready).map((p) => p.id));
    const v = await startVerdict(task, ready).catch((err) => { console.warn('conflict engine failed', err); return null; });
    if (v?.verdict.kind === 'hold') {
      fileHold = v.verdict.until.map((id) => ({ taskId: id, criterion: 'after_merged' as const, auto: true, hold: 'files' as const }));
      fileReason = v.verdict.reason;
    } else if (v) fileNotice = notReportedText(v.verdict);
  }
  const deps = mergeDeps(mergeDeps(own, auto.deps), fileHold);
  const reason = auto.deps.length ? auto.reason : fileReason;
  await updateTask(taskId, { exclusive, dependsOn: deps, waitReason: reason });
  return { deps, reason, notice: auto.notice ?? fileNotice };
}

// An Awaiting task is "ready" (about to start) when every dependency it has is Live.
const peersOf = (tasks: Task[]): Peer[] => {
  const live = new Set(tasks.filter((t) => t.state === 'merged' && t.prodState === 'live').map((t) => t.id));
  const merged = new Set(tasks.filter((t) => t.state === 'merged').map((t) => t.id));
  return tasks.map((t) => ({
    id: t.id, state: t.state, prodState: t.prodState, kind: t.kind, kindAlso: t.kindAlso, exclusive: t.exclusive, taskType: t.taskType,
    archived: t.archiveOverride === 'archived',
    ready: t.state === 'awaiting' && !t.deployAfter && !t.sendAfter && t.dependsOn.every((d) => live.has(d.taskId) || ((d.criterion === 'after_merged' || d.criterion === 'after_in_feature') && merged.has(d.taskId))),
  }));
};

// Owner's one-tap override: run this task in parallel after all, or flag it exclusive again.
export async function setTaskExclusive(taskId: number, exclusive: boolean): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  await updateTask(taskId, { exclusive, exclusiveOff: !exclusive });
  if (exclusive) return `${idRef(taskId)} now runs alone: tasks started from now on wait until it is Live.`;
  // Nothing has to wait for it any more, and it does not have to wait for the others.
  const mine = task.dependsOn.filter((d) => !d.auto);
  if (task.state === 'awaiting' && mine.length !== task.dependsOn.length) {
    await updateTask(taskId, { dependsOn: mine, waitReason: null });
    if (!mine.length) await startAwaitingNow(taskId);
  }
  for (const t of await awaitingTasks()) {
    if (t.projectId !== task.projectId || !t.dependsOn.some((d) => d.auto && d.taskId === taskId)) continue;
    const rest = t.dependsOn.filter((d) => !(d.auto && d.taskId === taskId));
    await updateTask(t.id, { dependsOn: rest, waitReason: rest.some((d) => d.auto) ? t.waitReason : null });
    if (rest.length) await checkAwaitingTask(t.id);
    else await startAwaitingNow(t.id);
  }
  return `${idRef(taskId)} no longer runs alone. Other tasks can run alongside it.`;
}

// Predicts the kind from the brief (small model call, falls back to review, never throws).
// A kind the owner chose or the diff detected is left alone: a chosen kind is never lowered automatically.
async function setPredictedKind(taskId: number, brief: string, taskType: TaskType): Promise<void> {
  try {
    const cur = await getTask(taskId);
    if (!cur || (cur.kind && cur.kindSource !== 'predicted')) return;
    const k = taskType === 'planning' ? { kind: 'planning' as const, source: 'predicted' as const, also: [] } : await predictKind(brief);
    await updateTask(taskId, { kind: k.kind, kindSource: k.source, kindAlso: k.also });
  } catch (err) {
    console.warn('could not store the predicted kind', err);
  }
}

// A title from the first line of the brief, when none is given.
export function deriveTitle(plan: string): string {
  const line = plan.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? 'New task';
  const words = line.split(/\s+/).slice(0, 8).join(' ');
  return words.length > 70 ? words.slice(0, 69) + '…' : words;
}

// Starts a backlog task: now, or as Awaiting when it has dependencies.
export async function startBacklogTask(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'backlog') throw new Error(`${idRef(taskId)} isn't in the backlog.`);
  const project = (await getProject(task.projectId))!;
  if (!project.enabled) throw new Error(`${project.name} is switched off in OpenPocket.`);
  // Parked by hand: it already has work, so it goes back to where it was; no new coding run.
  if (task.backlogPrevState) {
    const prev = await claimParked(taskId);
    if (!prev) throw new Error(`${idRef(taskId)} was brought back meanwhile.`);
    await updateTask(taskId, { lastNote: 'Brought back from the backlog' });
    await addRound({ taskId, kind: 'backlog', brief: 'Brought back from the backlog', outcome: 'done', detail: `Back to ${prev}` });
    await refresh(taskId).catch(() => undefined);
    return `Brought ${idRef(taskId)} "${task.title}" back from the backlog. It is where it was, nothing was started.`;
  }
  await validateDeps(project, taskId, task.dependsOn);
  await enforceStart(project.userId, task.plan, false);
  if (!(await claimBacklog(task.id, task.dependsOn.length ? 'awaiting' : 'queued'))) throw new Error(`${idRef(taskId)} already started.`);
  await recordStarted(project.userId);
  await addRound({ taskId, kind: 'start', brief: task.plan });
  const wait = await applyOneAtATime(project, taskId, task.dependsOn.filter((d) => !d.auto));
  if (wait.deps.length) {
    await updateTask(task.id, { state: 'awaiting', lastNote: wait.reason ?? `Awaiting ${depsText(wait.deps)}` });
    const r = await checkAwaitingTask(taskId);
    return r === 'started' ? `Started ${idRef(taskId)} "${task.title}": what it waited for was already met.` : `${idRef(taskId)} "${task.title}" is Awaiting ${depsText(wait.deps)} and starts by itself.`;
  }
  await launch(project, (await getTask(taskId))!);
  return `Started ${idRef(taskId)} "${task.title}" on ${project.name}.`;
}

// Edits a backlog task: brief, title, project and what it will wait for.
export async function editBacklogTask(taskId: number, e: { plan?: string; title?: string; projectId?: number; depends?: { task_id: number; criterion?: Criterion }[]; kind?: Kind | null }): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'backlog') throw new Error(`${idRef(taskId)} isn't in the backlog, so it can't be edited here.`);
  if (task.backlogPrevState) throw new Error(`${idRef(taskId)} was parked with its work. Bring it back to change it.`);
  const project = (await getProject(e.projectId ?? task.projectId))!;
  if (!project) throw new Error('No such project.');
  const plan = e.plan?.trim() || task.plan;
  const title = e.title?.trim() || task.title;
  const deps = e.depends ? normalizeDeps(e.depends, await sameFeatureIds(taskId, null, e.depends.map((d) => d.task_id))) : task.dependsOn;
  await validateDeps(project, taskId, deps);
  let branch = task.branch;
  if (project.id !== task.projectId || title !== task.title) branch = await freeBranch(project, title);
  if (!(await editBacklog(taskId, { projectId: project.id, title, plan, branch, deps }))) throw new Error(`${idRef(taskId)} was started meanwhile.`);
  await saveBrief(taskId, plan);
  if (e.kind && task.taskType !== 'planning') await updateTask(taskId, { kind: e.kind, kindSource: 'chosen', kindAlso: [] });
  else if (plan !== task.plan) await setPredictedKind(taskId, plan, task.taskType);
  return `Updated backlog task ${idRef(taskId)} "${title}" on ${project.name}.`;
}

// OP #801: blockers that sit in the same feature as the waiting task (or feature `featureId`) default to "merged into the feature".
async function sameFeatureIds(waiterId: number | null, featureId: number | null | undefined, ids: number[]): Promise<Set<number>> {
  const mine = featureId ?? (waiterId ? (await releaseOfTask(waiterId).catch(() => null))?.id : null);
  if (!mine) return new Set();
  const same = await Promise.all(ids.map(async (id) => ((await releaseOfTask(id).catch(() => null))?.id === mine ? id : null)));
  return new Set(same.filter((x): x is number => x !== null));
}

// Is the blocker's pull request merged into its feature's branch (In feature)? It then counts as ready and merged, never live (deps.ts).
async function inFeatureNow(taskId: number): Promise<boolean> {
  return (await getReleaseTask(taskId).catch(() => null))?.state === 'in_feature';
}

// What the blockers of an awaiting task say: start, keep waiting, or stop and ask.
async function checkAwaitingTask(taskId: number): Promise<'started' | 'waiting' | 'blocked' | 'gone'> {
  const task = await getTask(taskId);
  if (!task || task.state !== 'awaiting') return 'gone';
  const project = (await getProject(task.projectId))!;
  if (task.deployAfter) return checkDeployAfter(task, project);
  if (task.sendAfter) return checkSendAfter(task, project);
  await dropEndedFileHolds(task);
  if (!task.dependsOn.length) return (await releaseAwaiting(task, project, null)) ? 'started' : 'gone';
  const results = await Promise.all(
    task.dependsOn.map(async (d) => {
      const b = await getTask(d.taskId);
      const inFeature = b ? await inFeatureNow(b.id) : false;
      const r = checkDep(d, b && { id: b.id, state: b.state, prodState: b.prodState, statusKey: b.status.key, archiveOverride: b.archiveOverride, fixing: b.runActive || b.followups.length > 0, inFeature });
      return { d, b, r, inFeature };
    }),
  );
  const blocked = results.flatMap((x) => (x.r.kind === 'blocked' ? [x.r.why] : []));
  if (blocked.length) {
    const msg = blockMessage(blocked);
    if (task.depBlock !== msg) {
      await updateTask(task.id, { depBlock: msg, lastNote: msg });
      await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Needs attention', title: `${project.name}: ${task.title}`, summary: 'The task could not start.', action: 'Open it in OpenPocket to see why.', body: msg }, true);
    }
    return 'blocked';
  }
  if (results.some((x) => x.r.kind === 'waiting')) {
    // The Awaiting line names each task by its ref and says where it is now; a change reaches the board through the task push.
    const inFeatureIds = new Set(results.filter((x) => x.inFeature).map((x) => x.d.taskId));
    const shown = task.dependsOn.map((d) => ({ ...d, now: inFeatureIds.has(d.taskId) ? 'In feature' : results.find((x) => x.d.taskId === d.taskId)?.b?.status.label ?? d.now }));
    if (shown.some((d, i) => d.now !== task.dependsOn[i]!.now)) await updateTask(task.id, { dependsOn: shown, ...(task.depBlock ? {} : { lastNote: `Awaiting ${depsText(shown)}` }) });
    if (task.depBlock) await updateTask(task.id, { depBlock: null, lastNote: `Awaiting ${depsText(task.dependsOn)}` });
    return 'waiting';
  }
  // Across repos "ready" only means the preview is ready: there is no branch to build on.
  const ready = results.find((x) => x.d.criterion === 'after_ready' && !(x.b!.state === 'merged') && x.b!.projectId === task.projectId);
  return (await releaseAwaiting(task, project, ready?.b?.branch ?? null)) ? 'started' : 'gone';
}

// OP #756: a hold by the conflict engine is not a dependency the owner has to fix. When the task it waits for is closed, failed,
// paused, archived or gone, the hold simply ends (the other dependencies stay). Mutates `task.dependsOn` for the caller.
async function dropEndedFileHolds(task: Task): Promise<void> {
  const holds = task.dependsOn.filter((d) => d.hold === 'files');
  if (!holds.length) return;
  const gone = new Set<number>();
  for (const d of holds) {
    const b = await getTask(d.taskId);
    if (!b || ['closed', 'failed', 'no_changes', 'stopped'].includes(b.state) || b.archiveOverride === 'archived') gone.add(d.taskId);
  }
  if (!gone.size) return;
  task.dependsOn = task.dependsOn.filter((d) => !(d.hold === 'files' && gone.has(d.taskId)));
  await updateTask(task.id, { dependsOn: task.dependsOn, waitReason: task.dependsOn.some((d) => d.hold === 'files') ? task.waitReason : null });
}

async function releaseAwaiting(task: Task, project: Project, base: string | null): Promise<boolean> {
  if (task.schedulePrevState) return releaseScheduled(task, project);
  if (!(await claimAwaiting(task.id, base))) return false;
  await updateTask(task.id, { waitReason: null });
  const fresh = (await getTask(task.id))!;
  try {
    await launch(project, fresh);
  } catch (err) {
    console.error(`starting awaiting task ${task.id} failed`, err);
  }
  return true;
}

// True only when GitHub confirms the task branch contains the default branch head; any doubt is false (run it).
async function branchContainsDefault(project: Project, branch: string): Promise<boolean> {
  const repo = repoOf(project);
  const [main, head] = await Promise.all([github.headSha(repo, project.defaultBranch), github.headSha(repo, branch)]);
  return !!main && !!head && (await github.isAncestor(repo, main, head));
}

// A scheduled task whose dependencies are met: back to its own stage, then one follow-up on its branch.
// claimScheduled is a single statement, so however many checks see it ready the follow-up goes out once.
async function releaseScheduled(task: Task, project: Project): Promise<boolean> {
  const claimed = await claimScheduled(task.id);
  if (!claimed) return false;
  const fresh = (await getTask(task.id))!;
  // A task parked for a blocking owner step ("bring back after #n") returns straight to Do it, no follow-up.
  if (fresh.manual && !fresh.manual.standalone) {
    await updateTask(task.id, { lastNote: `Back on your list: ${fresh.manual.reason}` });
    return true;
  }
  // R2: already up to date with the default branch and the instruction is the default merge: nothing to run.
  if (isDefaultFollowup(claimed.instruction) && fresh.branch && fresh.prNumber) {
    const upToDate = await branchContainsDefault(project, fresh.branch).catch(() => false);
    if (canSkipScheduledRun(claimed.instruction, upToDate)) {
      await updateTask(task.id, { lastNote: `Already up to date with ${project.defaultBranch}` });
      await addRound({ taskId: task.id, kind: 'followup', brief: scheduledFollowup(claimed.instruction), outcome: 'done', detail: `Already up to date with ${project.defaultBranch}. No run was started.` });
      return true;
    }
  }
  const text = scheduledFollowup(claimed.instruction);
  try {
    await runFollowups(fresh, project, [{ text, mode: 'after', at: new Date().toISOString(), origin: 'auto' }]);
  } catch (err) {
    console.error(`scheduled follow-up of task ${task.id} failed`, err);
  }
  return true;
}

// Schedule an existing task that isn't running to wait on other tasks of its project. It moves to Awaiting and,
// when they are met, gets a follow-up (the default merges main and fixes conflicts, or `instruction`).
export async function scheduleTask(taskId: number, depends: { task_id: number; criterion?: Criterion }[], instruction?: string | null): Promise<string> {
  const { task, project } = await loadTask(taskId);
  const why = cannotSchedule({ id: task.id, state: task.state, runActive: task.runActive, followups: task.followups.length });
  if (why) throw new Error(why);
  const deps = normalizeDeps(depends, await sameFeatureIds(taskId, null, depends.map((d) => d.task_id)));
  if (!deps.length) throw new Error(`Say which tasks ${idRef(taskId)} should run after.`);
  await validateDeps(project, taskId, deps);
  await updateTask(task.id, {
    state: 'awaiting', schedulePrevState: task.state, scheduleInstruction: instruction?.trim() || null,
    dependsOn: deps, depBlock: null, waitReason: null, lastNote: `Runs ${chainText(deps)}`,
  });
  const r = await checkAwaitingTask(taskId);
  if (r === 'started') return `Scheduled ${idRef(taskId)}, and what it waits for was already met, so its follow-up started.`;
  if (r === 'blocked') return `${idRef(taskId)} runs ${chainText(deps)}, but ${(await getTask(taskId))!.depBlock}`;
  return `${idRef(taskId)} now runs ${chainText(deps)} and fixes itself then.`;
}

// Takes a scheduled task out of Awaiting, back to the stage it was in. Nothing runs.
export async function unscheduleTask(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'awaiting' || !task.schedulePrevState) throw new Error(`${idRef(taskId)} isn't scheduled after other tasks.`);
  const claimed = await claimScheduled(taskId);
  if (!claimed) throw new Error(`${idRef(taskId)} was released meanwhile.`);
  await updateTask(taskId, { lastNote: 'Schedule removed' });
  return `Removed the schedule from ${idRef(taskId)}. It is back where it was.`;
}

// "Chain in this order": each task waits for the one before it, the first for nothing.
// Validated for all of them before anything changes.
export async function chainTasks(ids: number[], instruction?: string | null, criterion: Criterion = 'after_live'): Promise<string> {
  const chain = chainDeps(ids, criterion);
  if (chain.length < 2) throw new Error('Pick at least two tasks to chain.');
  const loaded = await Promise.all(chain.map((c) => getTask(c.taskId)));
  loaded.forEach((t, i) => {
    if (!t) throw new Error(missingTask(chain[i]!.taskId));
    const why = cannotSchedule({ id: t.id, state: t.state, runActive: t.runActive, followups: t.followups.length });
    // The first one is not waiting on anything: it only has to be a task that can take the follow-up first.
    if (why && i > 0) throw new Error(why);
  });
  // From the last to the second, so no task is ever waiting on one that is not yet scheduled.
  for (const c of [...chain].reverse()) if (c.deps.length) await scheduleTask(c.taskId, c.deps.map((d) => ({ task_id: d.taskId, criterion: d.criterion })), instruction);
  return `Chained ${chain.map((c) => `${idRef(c.taskId)}`).join(' → ')}: each runs after the one before is live.`;
}

// THE reaction to a task becoming Live (event `task.live`, handler in eventhandlers.ts). Looks at every Awaiting
// task that waits on it (dependency, deploy after, send after) and lets checkAwaitingTask decide: it starts only when
// all of that task's waits are met, and every start is a single-statement claim, so running this twice does nothing twice.
export async function releaseDependentsOf(liveId: number): Promise<number> {
  let released = 0;
  for (const t of await awaitingTasks()) {
    if (t.archiveOverride === 'archived' || !waitsOn(t, liveId)) continue;
    const r = await checkAwaitingTask(t.id).catch((err) => { console.error(`release of task ${t.id} after #${liveId} went live failed`, err); return 'gone' as const; });
    if (r === 'started') released++;
  }
  return released;
}

// Tells the intake a task is Live. Called from every place that sets Live. A failure must not undo the Live state:
// the sweep's check below is the net.
async function announceLive(project: Project, taskId: number): Promise<void> {
  try {
    const { record } = await import('./eventwire.js');
    await record({ type: 'task.live', source: 'openpocket', at: new Date().toISOString(), repo: repoOf(project), taskId });
  } catch (err) {
    console.error(`task.live event for #${taskId} failed`, err);
  }
}

// Sweep net: an Awaiting task whose "live" waits are all Live is a bug (the event should have released it). Release it and say so.
export async function releaseMissedDependents(): Promise<number> {
  let caught = 0;
  const awaiting = (await awaitingTasks()).filter((t) => t.archiveOverride !== 'archived');
  const cache = new Map<number, Task | null>();
  const get = async (id: number) => { if (!cache.has(id)) cache.set(id, await getTask(id)); return cache.get(id)!; };
  for (const t of awaiting) {
    const ids = liveWaitIds(t);
    await Promise.all(ids.map(get));
    if (!shouldHaveStarted(t, (id) => cache.get(id))) continue;
    const r = await checkAwaitingTask(t.id).catch((err) => { console.error(`missed-release check of task ${t.id} failed`, err); return 'gone' as const; });
    if (r === 'started') {
      caught++;
      console.error(`BUG: task #${t.id} was still Awaiting although ${idsText(ids)} ${ids.length === 1 ? 'is' : 'are'} Live; the sweep released it (the task.live event did not)`);
    }
  }
  return caught;
}

// The sweep calls this: starts what is ready, flags what can never be.
export async function checkAwaiting(): Promise<void> {
  for (const t of await awaitingTasks()) {
    if (t.archiveOverride === 'archived') continue;
    await checkAwaitingTask(t.id).catch((err) => console.error(`dependency check of task ${t.id} failed`, err));
  }
  await checkAwaitingPush().catch((err) => console.error('computer push check failed', err));
  for (const t of await goesLiveTasks()) {
    await checkGoesLiveTask(t.id).catch((err) => console.error(`goes-live check of task ${t.id} failed`, err));
  }
}

// A merged task with a failed prod deploy that waits for its fixing task: Live when the fix is Live,
// back to Needs action (link dropped) when the fix can no longer get there.
export async function checkGoesLiveTask(taskId: number): Promise<'live' | 'waiting' | 'dropped' | 'gone'> {
  const task = await getTask(taskId);
  if (!task || !task.goesLiveWith || task.state !== 'merged') return 'gone';
  const project = (await getProject(task.projectId))!;
  const fixId = task.goesLiveWith;
  const fix = await getTask(fixId);
  const r = checkGoesLive(fixId, fix && { id: fixId, state: fix.state, prodState: fix.prodState, archived: fix.archiveOverride === 'archived', fixing: fix.runActive || fix.followups.length > 0 });
  if (r.kind === 'waiting') return 'waiting';
  if (r.kind === 'live') {
    await updateTask(task.id, { goesLiveWith: null, manual: null, failure: null });
    await setProdState({ ...task, manual: null, goesLiveWith: null }, project, 'live', fix?.prodRunUrl ?? task.prodRunUrl, { reset: true });
    await updateTask(task.id, { lastNote: `Live with ${idRef(fixId)}` });
    await addRound({ taskId: task.id, kind: 'prod', brief: `Live with ${idRef(fixId)}: the fix is live in production`, outcome: 'deployed' });
    return 'live';
  }
  const note = goesLiveDroppedNote(r.why);
  await updateTask(task.id, { goesLiveWith: null, lastNote: note });
  await addRound({ taskId: task.id, kind: 'prod', brief: `Waited for the fix ${idRef(fixId)}`, outcome: 'failed', detail: note });
  await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Deploy failed', title: `${project.name}: ${task.title} is not live`, summary: `It was waiting for the fix ${idRef(fixId)}, but ${r.why}.`, action: 'Open it to see the failed deploy.', body: note, link: task.prodRunUrl ?? task.prUrl }, true);
  return 'dropped';
}

// Links a merged task with a failed prod deploy to the task that fixes it, or removes the link (no fixId).
export async function goesLiveWith(taskId: number, fixId?: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (!fixId) {
    if (!task.goesLiveWith) return `${idRef(taskId)} isn't waiting for a fix.`;
    await updateTask(taskId, { goesLiveWith: null, lastNote: `No longer goes live with ${idRef(task.goesLiveWith)}` });
    return `${idRef(taskId)} no longer waits for ${idRef(task.goesLiveWith)}; it is back with the failed deploy.`;
  }
  const fix = await getTask(fixId);
  const why = cannotGoLiveWith(task, fix, fixId);
  if (why) throw new Error(why);
  await updateTask(taskId, { goesLiveWith: fixId, lastNote: goesLiveLine(fixId) });
  await addRound({ taskId, kind: 'prod', brief: `${goesLiveLine(fixId)}: its production deploy failed and ${idRef(fixId)} fixes it`, outcome: 'running' });
  await checkGoesLiveTask(taskId);
  return `${idRef(taskId)} now waits in Awaiting as "${goesLiveLine(fixId)}". It becomes Live by itself when ${idRef(fixId)} is live, and comes back to Needs action if that fails.`;
}

// Start an awaiting task now, whatever it waits for. Builds on main.
export async function startAwaitingNow(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'awaiting') throw new Error(`${idRef(taskId)} isn't awaiting anything.`);
  if (task.deployAfter) throw new Error(`${idRef(taskId)} is waiting to deploy after ${idsText(task.deployAfter.ids)}. Cancel that to decide again.`);
  if (task.sendAfter) throw new Error(`${idRef(taskId)} has a follow-up waiting for ${idsText(task.sendAfter.ids)}. Cancel that to decide again.`);
  const project = (await getProject(task.projectId))!;
  if (!project.enabled) throw new Error(`${project.name} is switched off in OpenPocket.`);
  const was = depsText(task.dependsOn);
  if (task.schedulePrevState) {
    if (!(await releaseScheduled(task, project))) throw new Error(`${idRef(taskId)} already started.`);
    return `Sent ${idRef(taskId)} "${task.title}" its follow-up now, without waiting for ${was}.`;
  }
  await updateTask(task.id, { dependsOn: [], lastNote: `Started without waiting for ${was}` });
  if (!(await releaseAwaiting(task, project, null))) throw new Error(`${idRef(taskId)} already started.`);
  return `Started ${idRef(taskId)} "${task.title}" now, without waiting for ${was}.`;
}

// Change or remove what an awaiting task waits for. An empty list starts it.
export async function setTaskDependencies(taskId: number, depends: { task_id: number; criterion?: Criterion }[]): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'awaiting') throw new Error(`${idRef(taskId)} isn't awaiting anything, so there is nothing to change.`);
  if (task.deployAfter) throw new Error(`${idRef(taskId)} is waiting to deploy after ${idsText(task.deployAfter.ids)}. Cancel that to decide again.`);
  if (task.sendAfter) throw new Error(`${idRef(taskId)} has a follow-up waiting for ${idsText(task.sendAfter.ids)}. Cancel that to decide again.`);
  const project = (await getProject(task.projectId))!;
  const deps = normalizeDeps(depends, await sameFeatureIds(taskId, null, depends.map((d) => d.task_id)));
  if (!deps.length) return task.schedulePrevState ? unscheduleTask(taskId) : startAwaitingNow(taskId);
  await validateDeps(project, taskId, deps);
  await updateTask(task.id, { dependsOn: deps, depBlock: null, lastNote: `Awaiting ${depsText(deps)}` });
  const r = await checkAwaitingTask(taskId);
  if (r === 'started') return `Now waiting for ${depsText(deps)}, which is already met, so ${idRef(taskId)} started.`;
  if (r === 'blocked') return `${idRef(taskId)} now waits for ${depsText(deps)}, but ${(await getTask(taskId))!.depBlock}`;
  return `${idRef(taskId)} now waits for ${depsText(deps)}.`;
}

const bullets = (items: Followup[]) => items.map((f, i) => `${i + 1}. ${f.text}`).join('\n\n');

// The brief for a round after the first. Several queued messages are combined
// in the order they were sent; steering ones are marked, since the run they
// interrupted left work in progress on the branch.
export function followUpBrief(task: Task, project: Project, items: Followup[], fresh: boolean, comments: TaskComment[] = []): string {
  const steered = items.some((f) => f.mode === 'now');
  const instructions =
    items.length === 1
      ? items[0]!.text
      : `Do these in order. Later ones win if they conflict.\n\n${bullets(items)}`;
  const note = steered
    ? `The previous run was stopped partway to change direction. Whatever it committed is on this branch: ` +
      `read git log and git diff to see how far it got, keep what still fits, and follow the new direction.\n\n`
    : '';
  if (task.kind === 'design' && !fresh) {
    return [`OpenPocket-Task: ${task.id}`, `Project: ${project.name}`, `Branch: ${task.branch}`, ``, designFollowUp(task.title, `${note}${instructions}`), ...(failureBrief(task.failure) ? [``, failureBrief(task.failure).trimEnd()] : [])].join('\n');
  }
  return [
    `OpenPocket-Task: ${task.id}`,
    `Project: ${project.name}`,
    `Branch: ${task.branch}`,
    ``,
    fresh ? `# ${task.title}` : `# Follow-up on: ${task.title}`,
    ``,
    fresh
      ? task.plan
      : `## ${steered ? 'New direction' : 'New instructions'}\n\n${note}${instructions}\n\n## The original brief, for context\n\n${task.plan}`,
    ...(fresh ? [``, `## Also`, ``, instructions] : []),
    ...(task.taskType === 'diagnosis' ? [diagnosisRules(diagnosisFolderFor(task.id, task.branch))] : []),
    ...(project.previewKind === 'cad' && task.taskType === 'change' ? [``, cadRules()] : []),
    ...(wantsScreenshotRules(project, task.taskType) ? [``, screenshotBriefRules()] : []),
    ...(failureBrief(task.failure) ? [``, failureBrief(task.failure).trimEnd()] : []),
    ...(comments.length && task.kind !== 'design' ? [``, commentsBrief(comments)] : []),
  ].join('\n');
}

// Starts the next run on the task's branch with these instructions.
async function runFollowups(task: Task, project: Project, items: Followup[]): Promise<void> {
  // A run that pushed nothing left no branch to continue: start it over.
  const fresh = !(await github.branchExists(repoOf(project), task.branch));
  const text = followUpBrief(task, project, items, fresh, await listComments(task.id).catch(() => []));
  for (const f of items) await appendToPlan(task.id, f.text);
  const kind = items.some((f) => f.mode === 'now') ? 'steer' : 'followup';
  // A run is automatic only when every follow-up in it is: one the owner asked for makes it theirs.
  const origin = items.every((f) => f.origin === 'auto') ? 'auto' : 'owner';
  await updateTask(task.id, {
    state: 'queued',
    runActive: true,
    lastNote: items.length > 1 ? `Started ${items.length} queued follow-ups` : 'Follow-up started',
  });
  await addRound({
    taskId: task.id,
    kind,
    origin,
    brief: items.length === 1 ? items[0]!.text : bullets(items),
  });
  // Every follow-up has a history row before the dispatch, so a failure can be shown on it.
  for (const f of items) if (!f.rid) f.rid = (await addRequest(task.id, f.mode === 'now' ? 'steer' : 'followup', f.text, 'queued')) ?? undefined;
  const ids = items.flatMap((f) => (f.rid ? [f.rid] : []));
  // OP #479: a follow-up on an open PR is an in-between round. The label goes on before the push so the
  // pipeline sees it. Best effort: no label means the full check and preview, never a skipped one.
  const mode = modeForFollowUp(task);
  let marked = false;
  if (mode === 'in_between' && task.prNumber && !config.isPreview) marked = await github.addPullLabel(repoOf(project), task.prNumber, LIGHT_LABEL).catch(() => false);
  await updateTask(task.id, { roundMode: marked ? 'in_between' : 'final' });
  try {
    await dispatchRun(project, task, text, ids);
    // Dispatched, not yet running: "ran" is set only when its own run shows up (checkDispatch).
    await markStarting(ids);
    await announce({ projectId: project.id, taskId: task.id, kind: 'followup', title: `${project.name}: ${task.title} follow-up sent`, body: items.map((f) => f.text).join('\n\n') });
  } catch (err) {
    if (err instanceof RunsPausedError) {
      await markNotStarted(ids, err.pause.text);
      await holdForLimit(project, task, err);
      return;
    }
    const why = `Couldn't start the run: ${(err as Error).message}`;
    await markNotStarted(ids, why);
    await updateTask(task.id, { state: 'failed', runActive: false, lastNote: why });
    await finishRound(task.id, { outcome: 'failed', detail: why.slice(0, 160) });
    await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Needs action', title: `${project.name}: ${task.title}`, summary: 'Your follow-up did not start.', action: 'Send it again.', body: `${why}. Your follow-up was not started.`, link: task.prUrl }, true);
    throw err;
  }
}

// OP #702: change the title of a task. Only the title: the ref, branch and PR stay; one History row says what it was.
export async function renameTask(taskId: number, raw: unknown): Promise<string> {
  const checked = checkTitle(raw);
  if (!checked.ok) throw new Error(checked.error);
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.title === checked.title) return `${task.ref} is already called "${task.title}".`;
  await setTaskTitle(task.id, checked.title);
  await addRound({ taskId: task.id, kind: 'kind', brief: renamedLine(task.title, checked.title), outcome: 'done' });
  return `Renamed ${task.ref} to "${checked.title}". The branch and pull request keep their names.`;
}

async function loadTask(taskId: number): Promise<{ task: Task; project: Project }> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  const project = (await getProject(task.projectId))!;
  if (!project.enabled) throw new Error(`${project.name} is switched off in OpenPocket.`);
  if (task.state === 'merged') throw new Error('That task is already merged. Start a new one instead.');
  return { task, project };
}

// Queues a follow-up behind the active run and records it as queued. False
// (nothing recorded) when no run is active; the caller dispatches directly
// and runFollowups records it as ran.
async function queueRequest(taskId: number, f: Followup): Promise<boolean> {
  const rid = await addRequest(taskId, f.mode === 'now' ? 'steer' : 'followup', f.text, 'queued');
  if (rid) f.rid = rid;
  if (await queueFollowup(taskId, f)) return true;
  if (rid) await removeRequest(rid);
  delete f.rid;
  return false;
}

export type ContinueResult = { task: Task; queued: boolean; /** OP #719: from round 3 on, a plain warning that offers "Find out what failed" first. */ warning?: string };

// The round this follow-up will be: one per start, follow-up and steer already recorded, plus this one.
async function loopGuard(task: Task, project: Project, origin: 'owner' | 'auto'): Promise<string | null> {
  const rounds = await listRounds({ taskId: task.id, limit: 500 }).catch(() => []);
  const round = rounds.filter((r) => r.kind === 'start' || r.kind === 'followup' || r.kind === 'steer').length + 1;
  const text = loopWarning(round, !!task.failure?.repeat);
  if (!text) return null;
  await updateTask(task.id, { lastNote: text });
  if (round === 3 && origin === 'owner') await announce({ projectId: project.id, taskId: task.id, kind: 'waiting', status: 'Round 3', title: `${project.name}: ${task.title}`, summary: text, action: 'Tap Find out what failed before sending it back again.', body: text }, true).catch(() => null);
  return text;
}

// Another round on the same branch and pull request, like a second prompt
// in the same VS Code session. While a run is going, the instructions wait
// their turn and start by themselves when it finishes.
export async function continueTask(taskId: number, instructions: string, after: number[] = [], origin: 'owner' | 'auto' = 'owner', criterion: AfterCriterion = 'after_live'): Promise<ContinueResult> {
  const { task, project } = await loadTask(taskId);
  notAwaiting(task);
  const waitFor = [...new Set(after)].sort((a, b) => a - b);
  if (waitFor.length) {
    const why = cannotSendAfter({ id: task.id, state: task.state, runActive: task.runActive }, waitFor) ?? (await validateAfter(project, task, waitFor, 'send', criterion));
    if (why) throw new Error(why);
    await queueSendAfter(project, task, instructions, waitFor, criterion);
    return { task: (await getTask(task.id))!, queued: true };
  }
  // Continuing a task that was archived because its PR was closed brings it back to the board.
  if (task.archiveOverride === 'archived' && task.archiveReason === CLOSED_UNMERGED_REASON) await setArchive(task.id, 'active');
  if (origin === 'owner') instructions += await bigContinueNote(task);
  const warning = await loopGuard(task, project, origin);
  const follow: Followup = { text: instructions, mode: 'after', at: new Date().toISOString(), origin };
  // A flag left over from a run that already ended must not queue this behind nothing.
  if (task.runActive && (await reconcileRun(task.id))) {
    const left = (await getTask(task.id))!;
    // The older queue may have started a run: this one waits for it, in order.
    if (left.runActive && (await queueRequest(task.id, follow))) return { task: (await getTask(task.id))!, queued: true, ...(warning ? { warning } : {}) };
    await runFollowups(left, project, [follow]);
    return { task: (await getTask(task.id))!, queued: false, ...(warning ? { warning } : {}) };
  }
  if (task.runActive && (await queueRequest(task.id, follow))) {
    return { task: (await getTask(task.id))!, queued: true, ...(warning ? { warning } : {}) };
  }
  await runFollowups(task, project, [follow]);
  return { task: (await getTask(task.id))!, queued: false, ...(warning ? { warning } : {}) };
}

// An awaiting task has no branch or run yet, so there is nothing to follow up on, stop or steer.
function notAwaiting(task: Task): void {
  if (task.state === 'backlog') throw new Error(`${task.ref} is in the backlog and hasn't started. Start it, edit it or close it.`);
  if (task.state === 'awaiting' && task.sendAfter) throw new Error(`${task.ref} has a follow-up waiting for ${idsText(task.sendAfter.ids)}. Cancel that first, or wait for it.`);
  if (task.state === 'awaiting' && task.deployAfter) throw new Error(`${task.ref} is waiting to deploy after ${idsText(task.deployAfter.ids)}. Cancel that first.`);
  if (task.state === 'awaiting' && task.schedulePrevState) throw new Error(`${task.ref} is scheduled to run ${chainText(task.dependsOn)}. Remove the schedule or run it now first.`);
  if (task.state === 'awaiting') throw new Error(`${task.ref} hasn't started yet: it waits for ${depsText(task.dependsOn)}. Start it now, change what it waits for, or close it.`);
}

const runIdle = (run: github.Run | null) => !run || run.status === 'completed';

export type StopResult = { task: Task; dropped: number };

// Cancels the running workflow. Its last steps still run, so commits made so
// far are pushed to the branch and reported back; the task ends up "stopped".
export async function stopTask(taskId: number): Promise<StopResult> {
  const { task, project } = await loadTask(taskId);
  notAwaiting(task);
  if (task.state === 'stopped' && task.runActive) {
    // OP #532: a machine that no longer runs the job never confirms the stop; then it is done now and what was queued starts.
    if (await finishOrphanedStop(task.id)) return { task: (await getTask(task.id))!, dropped: 0 };
    throw new Error('That task is already stopping.');
  }
  if (!task.runActive) {
    throw new Error(
      task.state === 'stopped'
        ? 'That task is already paused. Send a follow-up to pick it up again.'
        : "Nothing is running on that task, so there's nothing to stop.",
    );
  }
  const stopped = await engineFor(task, project).stop(project, task);
  if (stopped.outcome === 'no_session') throw new Error("The run hasn't appeared on GitHub yet. Try again in a few seconds.");
  if (stopped.outcome === 'finished') {
    // Finished on its own: clear the stale flag and let the queue go.
    const cleared = await reconcileRun(task.id, stopped.run as github.Run);
    const left = (await getTask(task.id))!;
    throw new Error(
      cleared
        ? left.runActive
          ? 'The run had already finished, so there was nothing to stop. The task was stuck; the queued follow-up has now started.'
          : 'The run had already finished, so there was nothing to stop. The task is clear now.'
        : left.followups.length
          ? 'The run has just finished on its own, so there was nothing to stop. Its queued follow-ups start within a minute.'
          : 'The run has just finished on its own, so there was nothing to stop.',
    );
  }
  const dropped = (await takeFollowups(task.id)).length;
  await dropQueued(task.id);
  const ended = stopped.outcome === 'stopped' ? stopped.ended : undefined;
  await updateTask(task.id, {
    state: 'stopped',
    lastNote: `Paused by you.${ended ? ` ${ended}.` : ''} Work so far is kept on the branch.`,
    // Nothing is left to finish up: Paused, not "Paused (finishing up)".
    ...(ended ? { runActive: false } : {}),
  });
  if (ended) await finishRound(task.id, { outcome: 'stopped', detail: ended });
  await addRound({ taskId: task.id, kind: 'stop', brief: 'Paused by you', outcome: 'stopped', detail: ended ? `${ended}. Work so far is kept on the branch` : 'Work so far is kept on the branch' });
  return { task: (await getTask(task.id))!, dropped };
}

const warnedLong = new Set<number>(); // run ids already warned about (one notice per run)

// Sweep: stops a coding run that reports no steps for too long, or runs past the hard cap, and says why.
// The task becomes Paused with an automatic stop round, so autopilot (or the owner) can look at what
// happened and resume or send it back. Queued follow-ups are kept and start after the run's report.
export async function stopStuckRuns(): Promise<number[]> {
  if (config.isPreview) return [];
  const stopped: number[] = [];
  const tasks = (await listTasks({ activeOnly: true, limit: 200 })).filter((t) => t.runActive && t.state !== 'stopped');
  if (!tasks.length) return stopped;
  for (const task of tasks) {
    try {
      const project = await getProject(task.projectId);
      if (!project) continue;
      const run = await github.findRun(repoOf(project), WORKFLOW_FILE, task.id, task.pendingDispatch?.at);
      if (!run || run.status !== 'in_progress') continue;
      const startedAt = new Date(run.startedAt);
      const last = await lastEventAt(task.id, startedAt);
      // OP #719: warn, stop and quiet limits are the project's settings (defaults 15, 30 and 10 minutes).
      const limits = projectRunLimits((await getSettings(project.id)) ?? defaultSettings(), task);
      const v = judgeRun({ startedAt: startedAt.getTime(), lastActivityAt: last?.getTime() ?? null, now: Date.now() }, limits);
      if (v.action === 'warn') {
        if (warnedLong.has(run.id)) continue;
        warnedLong.add(run.id);
        await announce({ projectId: project.id, taskId: task.id, kind: 'waiting', status: 'Long run', title: `${project.name}: ${task.title}`, summary: `The agent has been running for ${v.minutes} minutes.`, action: 'It pauses by itself at the project limit; you can then continue it.', body: `The run has been going for ${v.minutes} minutes.`, link: run.url }, true);
        continue;
      }
      if (v.action !== 'stop') continue;
      if (!(await github.cancelRun(repoOf(project), run.id))) continue;
      await updateTask(task.id, { state: 'stopped', lastNote: `${v.text}. Work so far is kept on the branch.` });
      await addRound({ taskId: task.id, kind: 'stop', origin: 'auto', brief: v.text, outcome: 'stopped', detail: 'Work so far is kept on the branch', runUrl: run.url });
      await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: v.text.replace(/^Stopped: /, 'Stopped, '), title: `${project.name}: ${task.title}`, summary: `${v.text}.`, action: 'Look at what it did, then continue or send it back.', body: `${v.text}. Work so far is kept on the branch.`, link: run.url }, true);
      stopped.push(task.id);
    } catch (err) {
      console.error(`stuck-run check of task ${task.id} failed`, err);
    }
  }
  return stopped;
}

export type SteerResult = { task: Task; restarting: boolean };

// Steering restarts rather than injects: the coding action can't be messaged
// mid-run, so the run is cancelled (its commits are pushed) and the next one
// starts straight away on the same branch with the new direction on top of
// the original brief and what's already committed.
export async function steerTask(taskId: number, direction: string): Promise<SteerResult> {
  const { task, project } = await loadTask(taskId);
  notAwaiting(task);
  if (task.state === 'stopped' && task.runActive) {
    throw new Error("That task is being stopped. Use continue_task and it will start once it has stopped.");
  }
  if (!task.runActive) {
    throw new Error("Nothing is running on that task to steer. Use continue_task to send it more instructions.");
  }
  const run = await github.findRun(repoOf(project), WORKFLOW_FILE, task.id);
  // No run to interrupt yet: it will pick the direction up as the next round.
  const interrupt = !runIdle(run);
  const item: Followup = { text: direction, mode: interrupt ? 'now' : 'after', at: new Date().toISOString() };
  if (!(await queueRequest(task.id, item))) {
    await runFollowups(task, project, [item]);
    return { task: (await getTask(task.id))!, restarting: true };
  }
  if (!interrupt || !(await github.cancelRun(repoOf(project), run!.id))) {
    return { task: (await getTask(task.id))!, restarting: false };
  }
  await updateTask(task.id, { lastNote: 'Changing direction: restarting with your new instructions' });
  return { task: (await getTask(task.id))!, restarting: true };
}

// Compares the stored "run active" flag with GitHub. A run that has finished
// (whatever its outcome) or never appeared, whose report didn't arrive, is
// cleared here and the queue starts. True when it changed anything.
export async function reconcileRun(taskId: number, known?: github.Run | null): Promise<boolean> {
  if (config.isPreview) return false;
  const task = await getTask(taskId);
  if (!task || !task.runActive) return false;
  const project = (await getProject(task.projectId))!;
  // A run queued on or running on one of the owner's machines has no GitHub run: its lease (checkMachines) is the net.
  if (await hasOpenJob(task.id)) return false;
  // OP #646: a dispatch just made and not yet tied to its run is a run in the making, whatever an older finished run says.
  if (task.pendingDispatch && Date.now() - new Date(task.pendingDispatch.at).getTime() < RUN_GRACE_MS) return false;
  const run = known !== undefined ? known : await github.findRun(repoOf(project), WORKFLOW_FILE, task.id, task.pendingDispatch?.at);
  if (!runIsStale(task, run)) return false;
  await updateTask(task.id, { runActive: false, ...(run ? { runUrl: run.url } : {}) });
  const conclusion = run?.conclusion ?? 'unknown';
  if (conclusion === 'startup_failure') {
    // GitHub never started it (nothing was dispatched through the watcher, e.g. an older run).
    await recordFailure(task, { step: 'Starting the run', error: START_FAILED, runUrl: run?.url ?? '', kind: 'run', conclusion });
    await updateTask(task.id, { state: 'failed', lastNote: `${START_FAILED}${run ? `: ${run.url}` : ''}` });
    await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Needs action', title: `${project.name}: ${task.title}`, summary: 'The coding run did not start, so nothing changed.', action: 'Start it again.', body: `${START_FAILED}. Nothing was changed.`, link: run?.url }, true);
  }
  await finishRound(task.id, {
    outcome: conclusion === 'cancelled' ? 'stopped' : conclusion === 'success' ? 'done' : 'failed',
    detail: `The run ended (${conclusion}) and its report never arrived`,
    runUrl: run?.url ?? null,
  });
  await startQueued(task.id);
  return true;
}

// After a run's report: whatever was queued while it ran starts now.
async function startQueued(taskId: number): Promise<void> {
  const items = await takeFollowups(taskId);
  if (items.length === 0) return;
  const task = (await getTask(taskId))!;
  const project = (await getProject(task.projectId))!;
  try {
    await runFollowups(task, project, items);
  } catch (err) {
    // The text is already in the plan, so a later continue_task still sees it.
    const why = `Couldn't start the queued follow-up: ${(err as Error).message}`;
    await updateTask(taskId, { lastNote: why });
    await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Send back to fix', title: `${project.name}: ${task.title}`, summary: 'The change cannot be merged as it is.', action: 'Send it back to fix.', body: why, link: task.prUrl }, true);
  }
}

export interface Status {
  task: Task;
  summary: string;
  commits: number;
  checks: github.ChecksSummary | null;
}

function minutesSince(iso: string): number {
  return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Reads GitHub, moves the task forward, and says where it is in a sentence
// that reads well out loud.
// Reads the failed job's log from GitHub once per failing run and keeps its
// step, key error and category on the task; clears them once things are green.
// The PR's file paths for a conflict event; empty when unknown.
async function prFilePaths(repo: { owner: string; name: string }, prNumber: number | null): Promise<string[]> {
  if (!prNumber) return [];
  return ((await github.pullFiles(repo, prNumber).catch(() => null)) ?? []).map((f) => f.path);
}

async function noteFailure(task: Task, project: Project, conflicts: boolean): Promise<void> {
  const kind: Failure['kind'] | null = task.previewDeploy === 'failed' ? 'preview' : task.checks === 'failed' ? 'checks' : null;
  if (conflicts && !kind) {
    if (task.failure?.kind !== 'conflict') {
      const files = await prFilePaths({ owner: project.repoOwner, name: project.repoName }, task.prNumber);
      await recordConflict(task.id, files, 'open');
      const others = (await listTasks({ projectId: project.id, limit: 60 })).filter((o) => o.id !== task.id && ['merged', 'on_staging', 'pr_open', 'preview_ready', 'working', 'queued', 'prod_queued'].includes(o.state));
      const theirs = await trackedFiles(others.map((o) => o.id));
      await updateTask(task.id, { conflictWith: conflictWithNote(files, others.map((o) => ({ id: o.id, files: theirs.get(o.id) ?? [], state: o.state }))) });
    }
    if (task.failure?.kind !== 'conflict') await recordFailure(task, { step: 'Merge with main', error: 'Merge conflicts with main', kind: 'conflict', conflicts: true, runUrl: task.prUrl ?? '' });
    return;
  }
  if (!kind) {
    // A new run is going: when it fails, read its log again.
    if (task.failure && !task.failure.stale && (task.previewDeploy === 'running' || task.checks === 'running')) await updateTask(task.id, { failure: { ...task.failure, stale: true } });
    if (failureResolved(task)) {
      await updateTask(task.id, { failure: null, conflictWith: null });
      // A conflict a coding session was asked to fix is gone: it was resolved by AI.
      if (task.failure?.kind === 'conflict' && !conflicts) await settleConflict(task.id, 'ai');
    }
    return;
  }
  if (task.failure?.kind === kind && !task.failure.stale) return; // this failing run is already read
  const d = await taskDetailsFull({ owner: project.repoOwner, name: project.repoName }, task).catch(() => null);
  const f = d?.failed;
  await recordFailure(task, {
    step: f?.step ?? (kind === 'preview' ? 'Preview deploy' : 'Checks'),
    error: f?.error || (kind === 'checks' ? task.checksDetail ?? '' : ''),
    runUrl: f?.runUrl ?? task.prUrl ?? '', kind, cancelled: f?.cancelled, commands: f?.commands, conclusion: f?.conclusion, seconds: f?.seconds,
  });
}

// "No preview yet: why. Next: what to do." plus the fallback links.
function noPreviewSummary(task: Task, project: Project, files: { path: string }[]): string {
  const n = noPreview(project.previewKind);
  if (project.previewKind === 'cad') return `No preview yet: ${n.reason}. Next: ${n.next}.`;
  const links = changedFileLinks(repoOf(project), task.branch, files);
  return `No preview yet: ${n.reason}. Next: ${n.next}. ${fallbackLines(task.prUrl, links)}`.trim();
}

// The one thing that must never go stale: what GitHub says about the checks on the PR's head commit.
// Read on its own (no conflicts, files, previews), so a failure elsewhere in refresh, or a slow sweep,
// cannot leave "Checks running" up after the run has failed. Works from GitHub's runs for the head sha,
// so it does not depend on the project's workflow reporting anything.
export async function reconcileChecks(taskId: number): Promise<'failed' | 'running' | 'passed' | 'none' | 'skipped'> {
  let task = await getTask(taskId);
  if (!task || config.isPreview || !task.prNumber) return 'skipped';
  // A "run in progress" flag whose run has ended (its report never came) must not keep the checks from being read.
  if (task.runActive && (await reconcileRun(task.id))) task = await getTask(taskId);
  if (!task || !mayReadChecks(task)) return 'skipped';
  const project = await getProject(task.projectId);
  if (!project) return 'skipped';
  const repo = repoOf(project);
  // By branch, then by the stored PR number: the same lookup the rest of the task uses.
  const pr = await github.findTaskPull(repo, task.branch, task.prNumber);
  if (!pr) return 'skipped';
  // OP #804: one pure rule (reconcile.ts) says what GitHub's pull request, checks and mergeable flag mean for the stored row.
  const open = pr.state === 'open';
  const ci = open ? await github.readChecks(repo, pr.headSha) : null; // null: GitHub did not answer, the stored value stands
  const conflictsRead = open ? await github.hasConflicts(repo, pr.number).catch(() => null) : null;
  const derived = taskReconcile(
    { state: task.state, checks: task.checks, checksDetail: task.checksDetail, conflicts: task.conflicts },
    { pr: { state: pr.state, merged: pr.merged }, checks: !open ? 'unread' : ci ? (checksValue(ci) ?? 'none') : 'unread', checksDetail: ci?.failed.join(', ') || null, conflicts: conflictsRead },
  );
  if (derived.stageChanged) { await refresh(task.id); return 'skipped'; } // merged or closed on GitHub: the full refresh moves the stage
  if (!ci) return 'skipped';
  const checks = derived.checks;
  const next = { checks, detail: derived.checksDetail, deploy: ci.deploy ?? null };
  if (checksChanged(task, next) || derived.conflicts !== task.conflicts) {
    await updateTask(task.id, { checks, checksDetail: next.detail, previewDeploy: next.deploy, conflicts: derived.conflicts });
    console.log(`task ${task.id}: checks ${task.checks ?? 'none'} -> ${checks ?? 'none'}, conflicts ${task.conflicts} -> ${derived.conflicts} (read from GitHub for ${pr.headSha.slice(0, 7)})`);
  }
  const now = (await getTask(task.id))!;
  await noteFailure(now, project, now.conflicts);
  return checks ?? 'none';
}

// Safety net for "Checks running": every task that has said so for a few minutes is read from GitHub again, on its own,
// whatever else its row says (a stale run flag, an odd stage) and whether or not the sweep would list it. One that cannot
// be read directly gets the full refresh instead; one that throws never holds up the others. Returns how many were corrected.
export async function reconcileStaleChecks(): Promise<number> {
  if (config.isPreview) return 0;
  let fixed = 0;
  for (const id of await listStaleChecks(STALE_CHECKS_MS)) {
    try {
      const direct = await reconcileChecks(id);
      // Gated (a run flag that will not clear, an odd stage): the full refresh recomputes the checks itself.
      const settled = direct !== 'skipped' ? direct !== 'running' : (await refresh(id), (await getTask(id))?.checks !== 'running');
      if (settled) fixed++;
    } catch (err) { console.error(`checks reconcile of task ${id} failed`, err); }
  }
  return fixed;
}

export async function refresh(taskId: number): Promise<Status> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  const project = (await getProject(task.projectId))!;
  const repo = repoOf(project);

  // A preview's tasks are fake: there is no GitHub to read, so the seeded state stands.
  if (config.isPreview) return { task, summary: spoken(task.status), commits: 0, checks: null };

  // Stale-status guard: a task that says "Checks running" is checked against GitHub first, on its own.
  if (task.checks === 'running') await reconcileChecks(task.id).catch((err) => console.error(`checks reconcile of task ${task.id} failed`, err));

  // Parked on other tasks: no branch or pull request yet to read.
  if (task.state === 'backlog') return { task, summary: spoken(task.status), commits: 0, checks: null };
  if (task.state === 'awaiting') {
    await checkAwaitingTask(task.id);
    const now = (await getTask(task.id))!;
    return { task: now, summary: spoken(now.status), commits: 0, checks: null };
  }

  // OP #696: an open task PR that targets anything but its feature branch is pointed at it, once and quietly.
  if (task.state === 'pr_open' && task.prNumber) {
    const rel = await releaseOfTask(task.id).catch(() => null);
    if (rel && rel.state === 'open') await retargetTaskPull(task, rel, await featureDeps()).catch((err) => console.error(`retarget of task ${task.id} failed`, (err as Error).message));
  }

  // An owner action recorded before commands were kept: read them from the failed log, once.
  if (task.manual && !task.manual.commands.length && !task.manual.cmdTried) {
    const d = await taskDetailsFull({ owner: project.repoOwner, name: project.repoName }, task).catch(() => null);
    const found = (d?.failed?.commands ?? []).map(redact);
    task.manual = { ...task.manual, commands: found, cmdTried: true };
    await updateTask(task.id, { manual: task.manual });
  }

  // A dispatch not yet tied to a run: link it, retry it once, or report that it never started.
  if (task.pendingDispatch) {
    await checkDispatch(task, project);
    const after = (await getTask(taskId))!;
    if (after.pendingDispatch?.at !== task.pendingDispatch.at || !after.pendingDispatch !== !task.pendingDispatch) return refresh(taskId);
  }

  // The stored "run active" flag must agree with GitHub, whatever the stage.
  if (task.runActive && (await reconcileRun(task.id))) return refresh(taskId);

  // OP #646: an open machine job IS a run. A write that left the flag off (or the stage on pr_open) must not hide it.
  if (!task.runActive && RUN_STAGES.includes(task.state) && (await repairMachineRun(task.id))) return refresh(taskId);

  // Merged is not live: read the production deploy of the merge commit.
  if (task.state === 'merged' && task.prodState !== 'live') {
    if (await detectPipeline(repoOf(project), project.defaultBranch)) await reconcileProd(task, project);
    else await setProdState(task, project, 'live', null, { quiet: true, reset: true });
  }

  if (task.state === 'failed' || task.state === 'no_changes') {
    if (task.state === 'failed' && !task.failure && task.lastNote) await recordFailure(task, { step: 'Coding run', error: task.lastNote.split('\n')[0], runUrl: task.runUrl ?? '', kind: 'run' });
    return { task, summary: `${spoken(task.status)} ${task.lastNote ?? ''}`.trim(), commits: 0, checks: null };
  }

  // A run on one of the owner's machines stands for the GitHub run: queued until the machine takes it, then working (OP #528).
  const onMachine = task.runActive || task.state === 'queued' || task.state === 'working' ? await openMachineRun(task.id).catch(() => null) : null;
  // GitHub errors are not "no pull request": the stored state stands and the status says so.
  let githubUnread = false;
  const [run, progress, pr] = await Promise.all([
    onMachine ? machineAsRun(onMachine) : task.runActive || task.state === 'queued' || task.state === 'working' ? github.findRun(repo, WORKFLOW_FILE, task.id, task.pendingDispatch?.at) : null,
    github.branchProgress(repo, project.defaultBranch, task.branch),
    github.findTaskPull(repo, task.branch, task.prNumber).catch((e) => {
      console.warn(`refresh ${task.id}: could not read the pull request: ${(e as Error).message}`);
      githubUnread = true;
      return null;
    }),
  ]);
  if (githubUnread) return { task, summary: 'Could not read GitHub just now.', commits: 0, checks: null };
  const ciFirst = pr && pr.state === 'open' ? await github.readChecks(repo, pr.headSha) : null;
  const conflictsRead = pr && pr.state === 'open' ? await github.hasConflicts(repo, pr.number) : false;
  // A read GitHub failed to answer keeps the stored value, so a status never flicks on a hiccup.
  let conflicts = conflictsRead ?? task.conflicts;
  let ci = ciFirst;
  const checksUnread = !!pr && pr.state === 'open' && ciFirst === null;
  // Conflicts with main are first tried the automatic way: merge main into the
  // branch. Only a merge GitHub can't do is shown as a conflict to send back.
  // OP #718 (Q11): main is merged into a branch only to resolve a real conflict, never because the branch is merely behind.
  if (conflicts && pr && !(run && run.status !== 'completed') && !['queued', 'working'].includes(task.state)) {
    const wasConflict = conflicts;
    const headBefore = pr.headSha;
    const up = await syncWithMain(project, task);
    if (up === 'conflict') conflicts = true;
    if (up === 'updated') {
      conflicts = false;
      await followApproval(task, headBefore);
      if (wasConflict) await recordConflict(task.id, await prFilePaths(repo, pr.number), 'mechanical');
      const head = await github.headSha(repo, task.branch);
      ci = head ? await github.readChecks(repo, head) : null;
      await updateTask(task.id, { failure: null, ...(ci ? {} : { checks: 'running' as const, checksDetail: null }) });
    }
  }

  let prFiles: { path: string }[] = [];
  let prFilesKnown = false;
  let prChecks: 'passed' | 'running' | 'failed' | null = null;
  let state: TaskState = task.state;
  // A batch's merge is not Live: only a successful prod deploy of the batch's commit makes it so.
  // Live means merged into the default branch. A PR merged into a feature's release branch leaves the task where it was: In feature (OP #730).
  if (pr && mergedIntoOtherBranch(pr, project.defaultBranch)) { /* the feature carries it; the state is not touched */ }
  else if (pr && mergedIntoDefault(pr, project.defaultBranch)) state = 'merged';
  else if (pr?.state === 'closed') state = 'closed';
  else if (state === 'stopped') {
    // Stays stopped until a follow-up starts it again (a stopped run whose
    // report never arrived was already cleared by reconcileRun above).
  } else if (run && run.status !== 'completed') state = run.status === 'in_progress' ? 'working' : 'queued';
  else if (pr && !['preview_ready', 'on_staging', 'prod_queued', 'prod_skipped'].includes(state)) state = 'pr_open';

  // The run ended but its report never arrived (OpenPocket was down, say).
  if (run?.status === 'completed' && (state === 'queued' || state === 'working')) {
    if (pr && pr.state === 'open') state = 'pr_open';
    else {
      state = 'failed';
      await updateTask(task.id, { lastNote: `The coding run ended (${run.conclusion}) without opening a pull request.` });
    }
  }

  const nowMerged = state === 'merged' && task.state !== 'merged';
  if (nowMerged) forgetPipeline(`${repoOf(project).owner}/${repoOf(project).name}`);
  const noPipeline = nowMerged && !(await detectPipeline(repoOf(project), project.defaultBranch));
  if (state !== task.state || (run && run.url !== task.runUrl) || (pr && pr.number !== task.prNumber)) {
    await updateTask(task.id, {
      state,
      // Merged outside OpenPocket's tools: it still has to deploy before it is live.
      ...(state === 'merged' && task.state !== 'merged' && noPipeline ? { prodState: 'live' as const, prodStateAt: new Date(), lastNote: 'Added to main. This project has nothing to put live, so that is the end.' } : {}),
      ...(state === 'merged' && task.state !== 'merged' && !noPipeline ? { prodState: 'deploying' as const, ...(pr?.mergeSha ? { deploySha: pr.mergeSha } : {}) } : {}),
      ...(run ? { runUrl: run.url } : {}),
      ...(pr ? { prNumber: pr.number, prUrl: pr.url } : {}),
    });
    // Merged with no pipeline is Live at once, and that is not through setProdState.
    if (nowMerged && noPipeline) await announceLive(project, task.id);
  }

  // What the plain-language status is built from.
  if (pr && pr.state === 'open') {
    // A Copilot PR has no Actions runs: the Vercel build (typecheck, tests, build as its build command) is the check.
    const vc = !checksUnread && task.engine === 'copilot' && !ci?.total ? await copilotChecks(repo, pr, project, task.prUrl) : null;
    const checks = vc ? vc.checks : checksUnread ? (task.checks as typeof prChecks) : (ci ? checksValue(ci) : null);
    prChecks = checks;
    const detail = vc ? vc.detail : checksUnread ? task.checksDetail : ci?.failed.join(', ') || null;
    const previewDeploy = checksUnread ? task.previewDeploy : ci?.deploy ?? null;
    // Decided from the PR's files; kept as it was if GitHub can't say.
    const fetchedFiles = await github.pullFiles(repo, pr.number);
    const change = fetchedFiles ? await decideChange(repo, project, fetchedFiles.map((f) => f.path), !!task.previewUrl) : null;
    const codeChanged = fetchedFiles ? (change ? runsSomewhere(change.type) : false) : task.codeChanged;
    const kindNow = task.kind;
    // OP #534: the guess from the files and kind, then the owner's switch on the task.
    const guessNow = fetchedFiles ? guessPreview({ files: fetchedFiles.map((f) => f.path), kind: kindNow, taskType: task.taskType, chosenKind: task.kindSource === 'chosen' }) : task.previewGuess;
    const needsPreviewNow = fetchedFiles || task.previewChoice !== null ? needsPreview({ files: fetchedFiles ? fetchedFiles.map((f) => f.path) : null, kind: kindNow, taskType: task.taskType, chosenKind: task.kindSource === 'chosen', choice: task.previewChoice }) ?? (fetchedFiles ? null : task.needsPreview) : task.needsPreview;
    if (guessNow !== task.previewGuess || (pr.headSha && pr.headSha !== task.headSha)) await updateTask(task.id, { previewGuessed: guessNow, ...(pr.headSha ? { headSha: pr.headSha } : {}) });
    await syncPreviewLabel({ ...task, needsPreview: needsPreviewNow }, project, pr.number);
    if (fetchedFiles) await syncChecksLabel(task, project, pr.number, fetchedFiles);
    const changeType = change ? change.type : fetchedFiles ? null : task.changeType;
    const changeAlso = change ? change.also : fetchedFiles ? [] : task.changeAlso;
    if (
      changeType !== task.changeType || changeAlso.join() !== task.changeAlso.join() ||
      checks !== task.checks || detail !== task.checksDetail || conflicts !== task.conflicts ||
      previewDeploy !== task.previewDeploy || codeChanged !== task.codeChanged || needsPreviewNow !== task.needsPreview
    ) {
      await updateTask(task.id, { checks, checksDetail: detail, conflicts, previewDeploy, codeChanged, needsPreview: needsPreviewNow, changeType, changeAlso });
    }
    if (change) await applyKindFromDiff(task, kindsFromChange(change), fetchedFiles!.map((f) => f.path));
    if (fetchedFiles && tooManyFiles(fetchedFiles.length) && !task.exclusive && !task.exclusiveOff && task.taskType !== 'planning') {
      await updateTask(task.id, { exclusive: true });
      console.log(`task ${task.id} changes ${fetchedFiles.length} files, flagged exclusive`);
    }
    // Planning tasks: how many open questions the plan has, and how many are answered.
    if (task.taskType === 'planning') await readPlanProgress(task, project, fetchedFiles?.map((f) => f.path) ?? []);
    if (task.taskType === 'diagnosis') await readDiagnosisProgress(task, project);
    // Where the review link opens: the changed file on the branch, at the changed lines.
    const review = fetchedFiles ? reviewLink(repo, task.branch, fetchedFiles) : null;
    if (review && review !== task.reviewUrl) await updateTask(task.id, { reviewUrl: review });
    // 3D models and PNG renders, for the viewer.
    if (fetchedFiles) {
      const media = detectMedia(fetchedFiles);
      const has = media.models.length + media.images.length > 0;
      if (JSON.stringify([...media.models, '|', ...media.images]) !== JSON.stringify([...task.models.map((m) => m.path), '|', ...task.images.map((m) => m.path)])) await updateTask(task.id, { media: has ? media : null });
    }
    const files = fetchedFiles;
    await noteLatestWork(task.id, { checks, files });
    // Warning only: other open tasks on the project that touch the same files. The lists are the files each session
    // declared and edited (task_files), else the PR's files; so it shows while both are still running.
    await refreshOverlapNote({ ...task, state }, files ? files.map((f) => f.path) : null);
    // Firebase Hosting: the deploy action comments the channel URL on the pull request.
    if ((project.previewKind === 'firebase' || project.previewKind === 'cad') && !task.previewUrl && !run) {
      const url = firebaseChannelUrl(await github.pullComments(repo, pr.number).catch(() => []));
      if (url) {
        await previewReady({ ...task, state }, url);
        return refresh(taskId);
      }
    }
    // Vercel: its bot comments the preview URL and GitHub gets a "Preview" deployment, once per commit.
    if (!run && pr.headSha && task.vercelSha !== pr.headSha && readsVercelPreview(project.previewKind) && !['merged', 'closed'].includes(state)) {
      const v = pickVercel(vercelFromDeployments(await github.deploymentsForSha(repo, pr.headSha).catch(() => [])), vercelFromComments(await github.pullComments(repo, pr.number).catch(() => [])));
      if (v?.state === 'ready' && v.url) {
        await updateTask(task.id, { vercelSha: pr.headSha });
        await previewReady({ ...task, state, previewUrl: task.previewUrl ? 'seen' : undefined } as typeof task, v.url, pr.headSha);
        return refresh(taskId);
      }
      if (v?.state === 'failed') {
        await updateTask(task.id, { vercelSha: pr.headSha, lastNote: vercelFailureNote(v) });
        await announce({ projectId: task.projectId, taskId: task.id, kind: 'update', status: 'Preview failed', title: `${task.projectName}: ${task.title} preview failed`, summary: 'The Vercel build failed.', action: 'Open the Vercel link, or send it back to fix.', body: vercelFailureNote(v), link: v.inspectUrl ?? task.prUrl ?? undefined }, true);
      }
    }
    prFiles = files ?? [];
    prFilesKnown = !!files;
  }

  await noteFailure((await getTask(task.id))!, project, conflicts);

  // A deploy that was confirmed and held back by a conflict goes ahead once the fix is in.
  if (pr?.state === 'open' && ['pr_open', 'preview_ready'].includes(state)) {
    const cur = (await getTask(task.id))!;
    if (cur.resumeDeploy && (await resumeHeldDeploy({ ...cur, conflicts }, project, { checks: prChecks, files: prFilesKnown ? prFiles.map((f) => f.path) : null, prNumber: pr.number }))) return refresh(taskId);
  }

  // Auto-deploy: a finished task with passing checks goes to prod by itself, when the project allows it.
  if (project.autoDeploy && pr?.state === 'open' && ['pr_open', 'preview_ready'].includes(state)) {
    const cur = (await getTask(task.id))!;
    if (await autoDeployTask({ ...cur, conflicts, checks: prChecks }, project, pr.number)) return refresh(taskId);
  }

  let fresh = (await getTask(task.id))!;
  // A staging report must not leave "Live on staging" on a task whose production deploy is the truth.
  if (staleStagingNote(fresh)) {
    await updateTask(fresh.id, { lastNote: PROD_NOTE.live(null) });
    fresh = (await getTask(task.id))!;
  }
  let summary: string;
  switch (state) {
    case 'queued':
      summary = run ? `Waiting for a GitHub runner to pick it up.` : `Starting up.`;
      break;
    case 'working':
      summary = `Claude has been working for ${minutesSince(run?.startedAt ?? task.createdAt)} minutes.`;
      break;
    case 'pr_open': {
      const c = ci
        ? ci.failed.length
          ? ` Checks failing: ${ci.failed.join(', ')}.`
          : ci.pending.length
            ? ` Checks running.`
            : ci.total
              ? ` All checks passed.`
              : ''
        : '';
      summary = `Pull request #${pr?.number ?? task.prNumber} is open with ${plural(progress.aheadBy, 'commit')}.${c}${
        fresh.status.key === 'nopreview' ? ` ${noPreviewSummary(fresh, project, prFiles)}` : ''
      }`;
      break;
    }
    case 'preview_ready':
      summary = fresh.previewUrl ? `Ready to review: ${fresh.previewUrl}` : noPreviewSummary(fresh, project, prFiles);
      break;
    case 'stopped':
      summary = `Paused${fresh.runActive ? ' (finishing up)' : ''}.${
        progress.aheadBy ? ` ${plural(progress.aheadBy, 'commit')} kept on ${task.branch}.` : ''
      } Send a follow-up to carry on.${pr?.state === 'open' ? ` Pull request #${pr.number} is open.` : ''}`;
      break;
    case 'on_staging':
      summary = `On staging for testers.${project.stagingUrl ? ` ${project.stagingUrl}` : ''} Approve it when it's good, and it goes live.`;
      break;
    case 'prod_queued':
      summary = 'Queued to go live, waiting for its batch to start.';
      break;
    case 'merged':
      summary =
        fresh.prodState === 'live'
          ? `Deployed to production. Staging is being updated to match.`
          : fresh.prodState === 'approval'
            ? `Approved. Going live is waiting for your approval in GitHub: ${fresh.prodRunUrl ?? 'open the run'}`
            : fresh.prodState === 'failed'
              ? `Approved, but going live failed${fresh.failure?.kind === 'deploy' ? `: ${failureLine(fresh.failure)}` : ''}${fresh.prodRunUrl ? ` ${fresh.prodRunUrl}` : ''}. It is not live.`
              : `Approved. It is going live; not live yet.`;
      break;
    case 'closed':
      summary = `The pull request was closed without merging.`;
      break;
    default:
      summary = fresh.lastNote ?? state;
  }

  if (fresh.followups.length) {
    summary += ` ${plural(fresh.followups.length, 'follow-up')} queued, starting when this run finishes.`;
  }
  if (state === 'pr_open' || state === 'preview_ready') {
    if (fresh.conflicts) summary += ' It has merge conflicts with the main branch.';
  }
  summary = `${spoken(fresh.status)} ${summary}`;
  if (state === 'merged' || state === 'on_staging') {
    const wait = await openWait(project.id, state === 'on_staging' ? 'staging' : 'prod');
    if (wait) summary = waitingSentence(project, wait);
    else if (fresh.lastNote && /^Live|failed/i.test(fresh.lastNote)) summary = fresh.lastNote;
  }

  await settleNotice(fresh, project);
  // OP #746: it just became Ready: whatever waits for "ready" starts now, not at the next sweep.
  if (readyNow(task.status.key, fresh.status.key)) await releaseDependentsOf(fresh.id).catch((err) => console.error(`release after #${fresh.id} became ready failed`, err));
  return { task: fresh, summary, commits: progress.aheadBy, checks: ci };
}

// The one push after an owner's follow-up: when the task reaches Ready for you, or Needs action if checks fail.
// Still checking or deploying: nothing yet. Gone from review (merged, closed, paused): the wait is dropped.
async function settleNotice(task: Task, project: { id: number; name: string }): Promise<void> {
  if (!task.settlePush || task.runActive) return;
  const out = settleOutcome(task.status.key);
  if (!out) {
    if (['merged', 'closed', 'stopped', 'failed', 'no_changes'].includes(task.state)) await updateTask(task.id, { settlePush: false });
    return;
  }
  // Claimed first, so two refreshes at once send one push.
  await updateTask(task.id, { settlePush: false });
  const link = task.previewUrl ?? task.reviewUrl ?? task.prUrl ?? undefined;
  if (out === 'ready') {
    await announce({ projectId: project.id, taskId: task.id, kind: 'update', status: 'Ready for you', title: `${project.name}: ${task.title}: ready for you`, summary: 'Your follow-up is in and the checks passed.', action: task.previewUrl ? 'Check the preview, then deploy.' : 'Review the changes, then deploy.', body: 'The follow-up is done and the checks passed.', link, needs: ['ready', 'plan'] }, true);
  } else {
    await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Needs action', title: `${project.name}: ${task.title}`, summary: 'The follow-up is in, but it needs you.', action: task.status.next ? `${task.status.next[0]!.toUpperCase()}${task.status.next.slice(1)}.` : 'Open the task.', body: task.status.reason ?? task.status.label, link: task.prUrl ?? undefined, needs: ['fixing', 'diagnose', 'redeploy', 'manual', 'blocked'] }, true);
  }
}

export interface RunReport {
  outcome: string;
  pushed: boolean;
  // Git's error when the push failed. The work never reached GitHub.
  pushError: string;
  runUrl: string;
  summary: string;
  finalAnswer?: string;
  testSeconds?: number;
  testsSelected?: number;
  testsTotal?: number;
  syncStatus?: string;
  syncNote?: string;
  syncRisky?: boolean;
  syncFiles?: string[];
  aiResolved?: boolean;
  aiHunks?: string;
  aiTokens?: number;
  aiRound?: number;
  usage?: UsageEntry[];
  // Who really did the round (OP #535): claude or grok, the model, and why Claude took over when Grok was asked for.
  coder?: string;
  coderModel?: string;
  coderFallback?: string;
}

// The workflow's last step. OpenPocket opens the PR with its own token so CI and
// the preview deploy trigger on it.
// The sync with main at the end of the run: a script fix is a measured conflict; a conflict it
// could not fix stays open for the existing send-back path, and the owner hears of it only when
// risky files (schema, auth, secrets, deploy config) are involved.
async function recordSync(task: Task, report: RunReport): Promise<void> {
  const files = report.syncFiles ?? [];
  if (report.syncStatus === 'resolved' && report.aiResolved) {
    // Q8: code the owner approved for prod changed, so the approval no longer counts.
    await recordConflict(task.id, files, 'ai', { hunks: trimHunks(report.aiHunks ?? ''), tokens: report.aiTokens ?? 0, round: report.aiRound ?? 1 });
    // An AI fix adds risk points: over the project's limit, the task becomes Review and approve instead of going through.
    if (task.riskScore !== null) await updateTask(task.id, { riskScore: clamp(task.riskScore + AI_FIX_POINTS), riskReasons: [...task.riskReasons, `an AI fix (+${AI_FIX_POINTS.toFixed(2)})`] });
    if (task.resumeDeploy) {
      await updateTask(task.id, { resumeDeploy: null });
      const project = await getProject(task.projectId);
      if (project) await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Needs you: AI changed approved code', title: `${project.name}: ${task.title}`, summary: 'The AI resolved a conflict with main in code you had approved, so the approval no longer counts.', action: 'Look at the resolution, then approve it again.', body: `Resolved by AI in ${files.join(', ') || 'the merge'}. Your earlier approval was cleared.` }, true);
    }
  } else if (report.syncStatus === 'resolved') await recordConflict(task.id, files, 'mechanical');
  else if (report.syncStatus === 'failed') {
    await recordConflict(task.id, files, report.aiResolved ? 'dani' : 'open');
    // An approved deploy waiting on this fix cannot resume: the owner has to resolve it, and is told why.
    if ((report.syncRisky || report.aiResolved) && task.resumeDeploy) await updateTask(task.id, { resumeDeploy: null, lastNote: report.syncRisky ? 'Needs you: the conflict is in a file that is never merged automatically (schema, auth, secrets or deploy config). Resolve it by hand, then approve it again.' : 'Needs you: the AI could not resolve the conflict. Resolve it by hand, then approve it again.' });
    if (report.syncRisky || report.aiResolved) {
      const project = await getProject(task.projectId);
      if (project) await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Needs action', title: `${project.name}: ${task.title}`, summary: report.aiResolved ? 'The AI could not resolve a conflict with main.' : 'Merging main hit a conflict in a risky file.', action: 'Open the task and fix the conflict by hand.', body: `${report.syncNote ?? ''} ${report.aiResolved ? '' : 'These files are never merged by script.'}`.trim() }, true);
    }
  }
}

// The session listed steps only the owner can do (`OpenPocket-Manual:` / `OpenPocket-Secret:`): the task
// goes to "Do it" until the owner taps Done. A later run that doesn't list them clears it.
async function declareAgentManual(task: Task, report: RunReport): Promise<void> {
  if (report.outcome !== 'success') return;
  const project = await getProject(task.projectId);
  if (!project) return;
  const found = parseAgentManual(report.finalAnswer);
  // No "later" steps: a step merging does not need is not asked for (the brief says so); every step listed blocks until done.
  if (!found) {
    if (task.manual?.env === 'agent') await updateTask(task.id, { manual: null });
    return;
  }
  const manual = buildAgentManual({ reason: redact(found.reason), steps: found.steps.map(redact), secrets: found.secrets, repo: `${project.repoOwner}/${project.repoName}`, runUrl: report.runUrl });
  await updateTask(task.id, { manual, lastNote: `Needs a step on the computer: ${manual.reason}` });
  await announceManual(project, { ...task, manual }, manual.reason);
}

async function announceManual(project: Project, task: Task, reason: string): Promise<void> {
  await announce({ projectId: project.id, taskId: task.id, kind: 'manual', status: 'Do it', title: `${project.name}: ${task.title} needs a step on the computer`, summary: 'A step is left that only you can do.', action: 'Open the task for the steps, then tap Done.', body: `${reason} The steps are on the task page.` }, true);
}

// Existing open tasks: a final answer that declares manual steps, or a preview that never came because a
// secret is missing, shows under "Do it" too. Runs on start; safe to repeat.
export async function backfillAgentManual(): Promise<number> {
  let n = 0;
  for (const t of await listTasks()) {
    if (t.manual || !['pr_open', 'preview_ready', 'no_changes'].includes(t.state)) continue;
    const answers = (await finalAnswers(t.id)).map((a) => a.finalAnswer ?? '');
    const last = answers.at(-1) ?? '';
    const found = parseAgentManual(last);
    const secrets = found?.secrets.length ? found.secrets : detectMissingSecrets(last);
    if (!found && !secrets.length) continue;
    const project = await getProject(t.projectId);
    if (!project) continue;
    const manual = buildAgentManual({ reason: found?.reason, steps: found?.steps, secrets, repo: `${project.repoOwner}/${project.repoName}`, runUrl: t.runUrl ?? '' });
    await updateTask(t.id, { manual });
    n++;
  }
  return n;
}

// A failed run whose own words say the API was overloaded (or similar): no failure yet, a retry is scheduled.
async function holdForTransientRetry(task: Task, report: RunReport): Promise<boolean> {
  const used = task.transientRetries ?? 0;
  if (!shouldRetryRun({ outcome: report.outcome, pushed: !!report.pushed, pushError: report.pushError, text: [report.finalAnswer, report.summary] }, used)) return false;
  const attempt = used + 1;
  const delay = retryDelayMs(attempt);
  if (delay == null) return false;
  const reason = transientReason(report.finalAnswer, report.summary);
  const note = retryNote(reason, attempt, delay);
  await finishRound(task.id, { outcome: 'failed', detail: `${reason} (temporary), retry ${attempt} of ${MAX_TRANSIENT_RETRIES} scheduled`, summary: report.summary, finalAnswer: cleanAnswer(report.finalAnswer), runUrl: report.runUrl });
  await updateTask(task.id, { runUrl: report.runUrl, runActive: false, lastNote: note, transientRetries: attempt, transientRetryAt: new Date(Date.now() + delay), state: task.prNumber ? 'pr_open' : 'failed' });
  console.log(`task ${task.id}: ${reason}, retry ${attempt} in ${Math.round(delay / 1000)}s`);
  return true;
}

// Sweep step: sends the retries that are due, on the same branch. One that cannot start becomes a normal failure.
export async function retryTransientRuns(): Promise<number> {
  if (config.isPreview) return 0;
  let n = 0;
  for (const { id } of await dueTransientRetries()) {
    const task = await getTask(id);
    if (!task) continue;
    await updateTask(id, { transientRetryAt: null });
    if (!['failed', 'pr_open', 'preview_ready'].includes(task.state) || task.runActive) continue;
    try {
      await continueTask(id, 'The previous run stopped on a temporary API error ("overloaded" or similar) before it finished. Carry on with the task as it was briefed, from where the branch is now.', [], 'auto');
      n++;
    } catch (err) {
      await updateTask(id, { state: task.prNumber ? task.state : 'failed', lastNote: `Retry after a temporary API error did not start: ${(err as Error).message}` });
    }
  }
  return n;
}

export async function runFinished(task: Task, report: RunReport): Promise<void> {
  // Idempotent per run (OP #646): a late or repeated report never clears a newer run.
  const jobId = jobIdFromRunUrl(report.runUrl);
  const [openJob, reportedJob] = await Promise.all([
    openMachineRun(task.id).catch(() => null),
    jobId === null ? null : machineRunById(task.id, jobId).catch(() => null),
  ]);
  const skip = ignoreRunReport(report.runUrl, openJob, reportedJob);
  if (skip) { console.log(`task ${task.id}: run report ignored (${skip})`); return; }
  // A temporary API error ("529 Overloaded") is retried a couple of times, with a wait, before the task counts as failed.
  if (await holdForTransientRetry(task, report)) return;
  // "Find out what failed" (#527): an investigate-only run reports a cause, never work to review.
  if (task.failure?.investigating) return investigationFinished(task, report);
  if (report.outcome === 'success' && (task.transientRetries || task.transientRetryAt)) await updateTask(task.id, { transientRetries: 0, transientRetryAt: null });
  const previewPath = parsePreviewPath(report.finalAnswer);
  const agentNote = parseAgentNote(report.finalAnswer);
  // A new run is a new build: links change so no browser shows the old one. The note belongs to the latest run.
  await updateTask(task.id, { runUrl: report.runUrl, runActive: false, linkRev: Date.now().toString(36), agentNote, agentSteps: parseAgentSteps(report.finalAnswer), agentSafe: parseAgentSafe(report.finalAnswer), syncNote: report.syncNote?.trim() ? aiSyncNote(report.syncStatus ?? '', report.syncFiles ?? [], report.syncNote.trim()) : null, ...(previewPath ? { previewPath } : {}) });
  const cancelled = report.outcome === 'cancelled';
  await recordSync(task, report);
  await declareAgentManual(task, report);
  await noteCoder(task, report);
  if (report.testSeconds !== undefined || report.testsSelected !== undefined || report.testsTotal !== undefined) await recordTestCost(task.id, { seconds: report.testSeconds, selected: report.testsSelected, total: report.testsTotal });
  // Recorded before the round is finished so it lands on the round that just ran.
  if (report.usage?.length) await recordUsage({ taskId: task.id, projectId: task.projectId, runId: runIdFromUrl(report.runUrl), entries: withCoderCost(report) });
  await finishRound(task.id, {
    outcome: report.pushError || (!cancelled && report.outcome !== 'success') ? 'failed' : cancelled ? 'stopped' : 'done',
    detail: report.pushError ? 'The push failed' : cancelled ? 'Paused before it finished' : report.outcome !== 'success' ? 'The coding run failed' : null,
    summary: report.summary,
    finalAnswer: cleanAnswer(report.finalAnswer),
    runUrl: report.runUrl,
  });
  await applyReport(task, report);
  await recordActualEffort(task.id, report).catch((err) => console.error(`effort of task ${task.id} not recorded`, err));
  if (task.bigSteps?.length) await handleBigRun(task.id, report).catch((err) => console.error(`big run of task ${task.id} not handled`, err));
  await startQueued(task.id);
}

// The round's agent as the run reports it (OP #535). A Grok round that fell back to Claude says so on the round and the task.
async function noteCoder(task: Task, report: RunReport): Promise<void> {
  if (!isCoder(report.coder)) return;
  const fallback = report.coderFallback?.trim() ? `Grok did not finish (${report.coderFallback.trim().slice(0, 200)}), so Claude did this round.` : '';
  await recordCoder(task.id, { coder: report.coder, model: report.coderModel || (report.usage ?? []).find((u) => u.kind === 'session')?.model || null, ...(fallback ? { note: fallback } : {}) });
  if (fallback) await updateTask(task.id, { lastNote: fallback });
}

// Each usage entry names its agent; a Grok entry without a reported cost gets one from the published price.
export function withCoderCost(report: Pick<RunReport, 'usage' | 'coder' | 'coderFallback'>): UsageEntry[] {
  const runCoder = isCoder(report.coder) ? report.coder : 'claude';
  return (report.usage ?? []).map((u) => {
    const coder = u.coder ?? (u.kind === 'attempt' ? 'grok' : u.kind === 'resolve' ? 'claude' : runCoder);
    const costUsd = u.costUsd ?? (coder === 'grok' ? costOf(u.model, u) : null);
    return { ...u, coder, costUsd };
  });
}

// Effort actually spent (#446): the PR's files and lines, the session's run time and tokens, added up over the task's rounds.
// Same formula as the estimate's level (effort.ts actualEffort); never fails the run.
async function recordActualEffort(taskId: number, report: RunReport): Promise<void> {
  const task = await getTask(taskId);
  if (!task) return;
  const project = await getProject(task.projectId);
  const files = project && task.prNumber ? await github.pullFiles(repoOf(project), task.prNumber).catch(() => null) : null;
  const sum = (f: 'inputTokens' | 'outputTokens' | 'cacheWriteTokens' | 'durationMs') => (report.usage ?? []).reduce((n, u) => n + (u[f] ?? 0), 0);
  const now = measureRun({
    files: files?.length ?? null, lines: files ? files.reduce((n, f) => n + f.add + f.del, 0) : null,
    minutes: sum('durationMs') / 60000, tokens: sum('inputTokens') + sum('outputTokens') + sum('cacheWriteTokens'),
  });
  if (!now) return;
  // Files and lines are the PR's, as of now (not per round); minutes and tokens add up over the rounds.
  const prev = task.effortActual;
  const total = addEffort(prev ? { files: now.files, lines: now.lines, minutes: prev.minutes, tokens: prev.tokens } : null, now);
  await updateTask(taskId, { effortActual: total });
}

// A big task's run ended (#446, bigrun.ts): fold the step lines into the progress block of the PR note, then continue by itself, send a
// failing step back (twice), or ask the owner naming the step.
async function handleBigRun(taskId: number, report: RunReport): Promise<void> {
  const task = await getTask(taskId);
  if (!task?.bigSteps?.length || !task.prNumber || report.outcome === 'cancelled') return;
  const project = (await getProject(task.projectId))!;
  const repo = repoOf(project);
  const body = (await github.getPullBody(repo, task.prNumber)) ?? '';
  const prev = parseProgress(body) ?? initialProgress(task.bigSteps);
  const { progress, failedStep, failedWhy } = applyRunAnswer(prev, report.finalAnswer);
  await github.setPullBody(repo, task.prNumber, withProgress(body, progress)).catch(() => false);
  const stoppedBy = failedStep !== null ? 'failed' : /OpenPocket-Handover/.test(report.finalAnswer ?? '') ? 'handover' : 'cap';
  const used = task.bigSendbacks ?? {};
  const next = afterBigRun(progress, { failedStep, failedWhy, stoppedBy }, (n) => used[String(n)] ?? 0, 2);
  const done = progress.steps.filter((s) => s.status === 'done').length;
  if (next.kind === 'finished') {
    await updateTask(taskId, { lastNote: `All ${progress.total} steps are done` });
    return;
  }
  const title = (n: number) => progress.steps.find((s) => s.n === n)?.title ?? '';
  if (next.kind === 'needs_owner') {
    // Nothing to do automatically: Needs action naming the step; Continue starts again from that step.
    await updateTask(taskId, { state: 'failed', lastNote: failedStepNote(next.step, title(next.step), next.why) });
    await announce({ projectId: project.id, taskId, kind: 'failed', status: 'Send back to fix', title: `${project.name}: ${task.title}`, summary: `Step ${next.step} could not pass its checks.`, action: 'Open it, then continue from that step.', body: failedStepNote(next.step, title(next.step), next.why), link: task.prUrl }, true);
    return;
  }
  if (next.kind === 'send_back') await updateTask(taskId, { bigSendbacks: { ...used, [String(next.step)]: next.attempt } });
  const text = next.kind === 'send_back'
    ? `Step ${next.step} (${title(next.step)}) failed: ${failedWhy ?? 'its checks did not pass'}. Fix it, then carry on with the next steps. Progress is in the pull request description (${done} of ${progress.total} steps done).`
    : `Carry on with the big task from step ${next.fromStep} (${title(next.fromStep)}). ${done} of ${progress.total} steps are done; progress is in the pull request description.`;
  await continueTask(taskId, text, [], 'auto');
}

// The text an owner's Continue on a big task gets in front: where the runner restarts (the failing step, else the next one).
export async function bigContinueNote(task: Task): Promise<string> {
  if (!task.bigSteps?.length || !task.prNumber) return '';
  const project = await getProject(task.projectId);
  if (!project) return '';
  const p = parseProgress(await github.getPullBody(repoOf(project), task.prNumber).catch(() => null)) ?? initialProgress(task.bigSteps);
  const n = p.steps.find((s) => s.status === 'failed')?.n ?? nextBigStep(p);
  return n === null ? '' : `\n\nThis is a big task: start again from step ${n} (${p.steps.find((s) => s.n === n)?.title ?? ''}); ${p.steps.filter((s) => s.status === 'done').length} of ${p.total} steps are done (progress is in the pull request description).`;
}

async function applyReport(task: Task, report: RunReport): Promise<void> {
  const project = (await getProject(task.projectId))!;
  // Cancelled by stop_task, steer_task or from GitHub's own button.
  const interrupted = report.outcome === 'cancelled';
  const pushFailed = report.pushError
    ? `The push failed, so this run's commits never reached GitHub. Git said:\n\n${report.pushError}`
    : '';

  const final = cleanAnswer(report.finalAnswer);
  // Read before anything adds a round: who asked for this run decides whether its end is worth a push.
  const origin = await latestWorkOrigin(task.id);
  // A follow-up on an open pull request: report it there, don't open another.
  const open = task.prNumber ? await github.findPull(repoOf(project), task.branch) : null;
  if (open && open.state === 'open') {
    // No new commit but the last checks were red: nothing would run CI again, so do it here.
    const rechecked = needsRecheck({ pushed: !!report.pushed, outcome: report.outcome, interrupted: !!interrupted, pushFailed: !!pushFailed, checks: task.checks })
      ? await rerunChecks(project, task.id, task.branch, open)
      : null;
    const note = pushFailed
      ? pushFailed
      : interrupted
      ? report.pushed
        ? 'The run was stopped. The commits made so far were pushed.'
        : 'The run was stopped before changing anything.'
      : report.pushed
      ? report.summary || 'Pushed more changes.'
      : report.outcome === 'success'
        ? (final
          ? `The follow-up finished without changing anything. Its answer:\n\n${final}`
          : 'The follow-up finished without changing anything.') + (rechecked ? `\n\n${rechecked}` : '')
        : 'The follow-up run failed.';
    await github.commentOnPull(repoOf(project), open.number, `**OpenPocket follow-up**\n\n${note}\n\nRun: ${report.runUrl}`);
    await updateTask(task.id, {
      state: interrupted ? 'stopped' : 'pr_open',
      lastNote: interrupted || pushFailed ? note : report.pushed ? 'Follow-up pushed' : note.slice(0, 1500),
      notifiedAt: new Date(),
      // New commits: the old check results no longer apply.
      ...(report.pushed || rechecked ? { checks: 'running', checksDetail: null, conflicts: false } : {}),
    });
    if (interrupted && !pushFailed) return;
    // With previews, the preview hook sends the ping once it has redeployed.
    if (!report.pushed || !project.hasPreview) {
      const what = pushFailed ? 'failed to push' : report.pushed ? 'updated' : 'unchanged';
      // An automatic round (conflict send-back, scheduled release) is silent unless it ends in Needs action.
      const failed = !!pushFailed || (report.outcome !== 'success' && !report.pushed);
      // New commits are announced once, when the task settles (Ready for you, or Needs action if checks fail), not now.
      const push = report.pushed && !pushFailed ? false : !quietAutoRound(origin, { failed });
      if (report.pushed && !pushFailed && origin === 'owner') await updateTask(task.id, { settlePush: true });
      await announce({ projectId: project.id, taskId: task.id, kind: pushFailed ? 'failed' : 'update', status: `Follow-up ${what}`, title: `${project.name}: ${task.title} ${what}`, summary: pushFailed ? 'The follow-up could not be saved.' : report.pushed ? 'The follow-up changes are in.' : 'The follow-up finished without changing anything.', action: pushFailed ? 'Send it back to fix.' : report.pushed ? 'Check the changes.' : 'Open the task to read the answer.', body: note.slice(0, 1500), link: open.url }, push);
    } else {
      if (origin === 'owner') await updateTask(task.id, { settlePush: true });
      await announce({ projectId: project.id, taskId: task.id, kind: 'update', title: `${project.name}: ${task.title} updated`, body: note, link: open.url });
    }
    return;
  }

  await updateTask(task.id, { summary: report.summary || undefined });

  if (pushFailed) {
    await updateTask(task.id, { state: 'failed', lastNote: pushFailed, notifiedAt: new Date() });
    await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Send back to fix', title: `${project.name}: ${task.title} failed to push`, summary: 'The work was done but could not be saved to GitHub.', action: 'Send it back to fix.', body: pushFailed, link: report.runUrl }, true);
    return;
  }

  if (!report.pushed && interrupted) {
    await updateTask(task.id, { state: 'stopped', lastNote: 'Paused before anything was changed.' });
    return;
  }

  if (!report.pushed) {
    const why = report.outcome === 'success' ? 'Claude finished without changing anything. Nothing to push.' : 'The coding run failed.';
    const detail = report.summary ? `\n\n${report.summary}` : final && report.outcome === 'success' ? `\n\n${final.slice(0, 1500)}` : '';
    // A follow-up that changed nothing after a failure: if the same failure comes back, sending it back again won't help.
    if (report.outcome === 'success' && task.failure) await updateTask(task.id, { failure: { ...task.failure, noChange: true } });
    await updateTask(task.id, {
      state: report.outcome === 'success' ? 'no_changes' : 'failed',
      lastNote: why + detail,
      notifiedAt: new Date(),
    });
    await announce({ projectId: project.id, taskId: task.id, kind: report.outcome === 'success' ? 'update' : 'failed', status: report.outcome === 'success' ? 'No changes' : 'Send back to fix', title: `${project.name}: ${task.title}`, summary: report.outcome === 'success' ? 'The session finished without changing anything.' : 'The coding run failed.', action: report.outcome === 'success' ? 'Open the task to read why.' : 'Send it back to fix.', body: why + detail, link: report.runUrl }, true);
    return;
  }

  const body = [
    report.summary || '_No description was written._',
    '',
    report.outcome === 'success'
      ? ''
      : interrupted
        ? '> ⏹ The run was stopped before it finished, so this is partial work.'
        : '> ⚠️ The coding run did not finish cleanly. Check the run log before merging.',
    '',
    `Run: ${report.runUrl}`,
    '',
    `OpenPocket-Task: ${task.id}`,
  ]
    .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
    .join('\n');

  const pr = await github.createPull(repoOf(project), task.branch, await taskPrBase(project, task), task.title, body, task.id);
  await updateTask(task.id, {
    state: interrupted ? 'stopped' : 'pr_open',
    prNumber: pr.number,
    prUrl: pr.url,
    lastNote: interrupted ? 'Paused. Pull request opened with the work so far.' : 'Pull request opened',
    checks: 'running',
    checksDetail: null,
    conflicts: false,
  });
  if (interrupted) return;

  // Without a preview workflow, this is the moment to tell the owner.
  const opened = { projectId: project.id, taskId: task.id, kind: 'pr' as const, link: pr.url };
  if (!project.hasPreview) {
    // No preview host: never say "ready", there is no link to check the work yet.
    await updateTask(task.id, { notifiedAt: new Date() });
    await announce({ ...opened, status: 'Ready for you', title: `${project.name}: ${task.title}: ready for you`, summary: 'The change is ready; there is nothing to run.', action: kindAction(task.kind === 'database' ? 'database' : task.kind === 'workflow' ? 'workflow' : 'review', 'Review the changes, then merge.'), body: `Nothing to deploy to a server. Read the changes, then deploy: ${pr.url}/files`, link: `${pr.url}/files` }, true);
  } else {
    await announce({ ...opened, title: `${project.name}: ${task.title}: pull request opened`, body: `Pull request #${pr.number} is open; the preview is being built.` });
  }
}

// Re-runs the PR's failed checks (or pushes an empty "Re-run CI" commit when GitHub
// won't re-run them). Returns a sentence for the PR comment, null if nothing could be done.
export async function rerunChecks(project: Project, taskId: number, branch: string, pr: { number: number; headSha: string }): Promise<string | null> {
  const repo = repoOf(project);
  try {
    const ids = (await github.failedRuns(repo, pr.headSha)) ?? [];
    let reran = 0;
    for (const id of ids) if (await github.rerunRun(repo, id)) reran++;
    let how: string | null = reran && reran === ids.length ? 'Re-ran the failed checks' : null;
    if (!how) {
      const sha = await github.pushEmptyCommit(repo, branch, `${prefixTitle(taskId, 'Re-run CI')}`);
      how = sha ? 'Pushed an empty "Re-run CI" commit' : null;
    }
    if (!how) return null;
    await addRound({ taskId, kind: 'followup', brief: 'Checks re-run after a follow-up with no new commit', detail: how });
    return `${how} so the checks run again. The status follows the new result.`;
  } catch (e) {
    console.warn(`Could not re-run checks for task ${taskId}: ${(e as Error).message}`);
    return null;
  }
}

// Classifies a PR's files (database > app > pipeline > repo-only). Workflows are
// read only when the files look like notes, to see if a deploy watches them.
async function decideChange(repo: github.Repo, project: Project, files: string[], hasPreview: boolean): Promise<Classified | null> {
  const base = { files, hasPreview, appPaths: project.appPaths, workflowPaths: [] as string[] };
  const first = classifyChange(base);
  if (!first || first.type !== 'repo') return first;
  try {
    base.workflowPaths = await github.workflowPathFilters(repo, project.defaultBranch);
  } catch {
    // Unreadable workflows: stay with the answer so far.
  }
  return classifyChange(base);
}

// Shared by both deploys: the task must have an open PR with green checks.
// `pendingOk`: a prod approval may be given while checks run, when the project's train waits for them (smart wait).
const smartWaits = (p: Project): boolean => p.trainMaxWaitSeconds > 0;

// The owner marks the task ready, approves, asks for a full check or deploys: the round becomes final.
// Removing the label makes the pipeline run the full tests (OP #534: only what the light round left out, and
// no second preview of the same commit). Returns the refusal text
// while the last round was in-between (that run has no full check), null when the head is fully checked.
async function ensureFullCheck(task: Task, project: Project): Promise<string | null> {
  const repo = repoOf(project);
  const labels = task.prNumber ? await github.pullLabels(repo, task.prNumber).catch(() => null) : null;
  if (!mustFullCheckFirst(task.roundMode, labels)) return null;
  if (config.isPreview) return null;
  if (task.prNumber && !(await github.removePullLabel(repo, task.prNumber, LIGHT_LABEL).catch(() => false))) {
    return "The last round only ran the lighter checks and I couldn't start the full check. Try again in a minute.";
  }
  await updateTask(task.id, { roundMode: 'final', lastNote: 'Full check started (final round)' });
  return FULL_CHECK_STARTED;
}

// "Run the full check now", on demand, without deploying anything.
export async function requestFullCheck(taskId: number): Promise<string> {
  const { task, project } = await loadTask(taskId);
  if (!task.prNumber || task.state === 'closed' || task.state === 'merged') return 'There is no open pull request to check.';
  if (task.runActive) return 'Claude is still working on it. The full check runs when you ask again after the run.';
  const started = await ensureFullCheck(task, project);
  return started ? 'The full tests are running now. I will tell you when they are done.' : 'The latest changes already had the full check.';
}

// OP #579: an approval given while the full tests were not run yet (last round in-between) must not bounce back to
// Needs action. The full check is started and the approval waits on the train (smart wait) for it. Gives the new run
// a few seconds to show up so the train never reads the old, light run as "passed".
async function waitForFullCheckToShow(project: Project, task: Task): Promise<void> {
  if (!task.prNumber) return;
  const repo = repoOf(project);
  for (let i = 0; i < 5; i++) {
    const pr = await github.findTaskPull(repo, task.branch, task.prNumber).catch(() => null);
    const c = pr ? await github.checks(repo, pr.headSha).catch(() => null) : null;
    if (c?.pending.length) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

async function readyToDeploy(taskId: number, force: boolean, pendingOk = false): Promise<{ status: Status; project: Project; fullCheckStarted?: boolean } | string> {
  const status = await refresh(taskId);
  const { task } = status;
  const project = (await getProject(task.projectId))!;
  if (task.state === 'merged') return 'That one is already in production.';
  if (task.runActive || task.state === 'queued' || task.state === 'working') return 'Claude is still working on it. Wait for the run to finish.';
  if (!task.prNumber || task.state === 'closed') return 'There is no open pull request for this task yet.';
  // OP #479: nothing reaches merge, staging or prod on in-between checks, not even when forced.
  const fullFirst = await ensureFullCheck(task, project);
  let fullCheckStarted = false;
  if (fullFirst) {
    // Only the "started" answer waits; a failure to start still refuses, and so does a project without smart wait.
    if (!(pendingOk && smartWaits(project) && fullFirst === FULL_CHECK_STARTED)) return fullFirst;
    fullCheckStarted = true;
    await waitForFullCheckToShow(project, task);
  }
  const current = fullCheckStarted ? await refresh(taskId) : status;
  if (!force && current.checks && (current.checks.failed.length || (current.checks.pending.length && !(pendingOk && smartWaits(project))))) {
    return current.checks.failed.length
      ? `Not deploying: checks are failing (${current.checks.failed.join(', ')}).`
      : `Not deploying yet: checks are still running.`;
  }
  return { status: current, project, fullCheckStarted };
}

// Experimental work: merge the task's branch into staging, for testers. The
// pull request to main stays open, so the same work can be promoted later
// without bringing anything else from staging along.
// Prefixes the titles of a project's open pull requests with their OpenPocket task
// number, once. Safe to repeat: titles that already have it are left alone.
export async function backfillPullTitles(project: Project): Promise<number> {
  const repo = repoOf(project);
  let changed = 0;
  for (const t of await listTasks({ projectId: project.id, limit: 500 })) {
    if (!t.prNumber || ['merged', 'closed'].includes(t.state)) continue;
    const pr = await github.getPullTitle(repo, t.prNumber);
    if (!pr?.open) continue;
    const next = prefixTitle(t.id, pr.title);
    if (next !== pr.title && (await github.setPullTitle(repo, t.prNumber, next))) changed++;
  }
  return changed;
}

// Brings a task's branch up to date with the default branch through GitHub.
// 'conflict' means it can't be merged cleanly; 'error' that GitHub refused.
async function copilotChecks(repo: github.Repo, pr: { number: number; headSha: string; url: string }, project: Project, prUrl: string | null) {
  const v = pickVercel(vercelFromDeployments(await github.deploymentsForSha(repo, pr.headSha).catch(() => [])), vercelFromComments(await github.pullComments(repo, pr.number).catch(() => [])));
  const fromVercel = vercelChecks(v);
  if (fromVercel) return fromVercel;
  // Nothing from Vercel yet: with the Actions tests switched on, the workflows wait for the tap.
  return project.copilotActionsChecks ? { checks: 'running' as const, detail: approveChecksDetail(prUrl ?? pr.url) } : null;
}

export async function syncWithMain(project: Project, task: Task): Promise<'updated' | 'current' | 'conflict' | 'error'> {
  // An engine with its own way to update the branch (Copilot: the update-branch API) uses it.
  const sync = engineFor(task, project).syncBranch;
  if (sync) return sync.call(engineFor(task, project), project, task);
  // OP #718 (Q11): main is pulled into a branch only to resolve a real conflict. Behind main without a conflict is left alone:
  // a merge-main commit would only start another run. Only features merge into main.
  if (task.prNumber && (await github.hasConflicts(repoOf(project), task.prNumber)) === false) return 'current';
  const r = await github.mergeBranch(repoOf(project), task.branch, project.defaultBranch, `OpenPocket #${task.id}: merge ${project.defaultBranch} into ${task.branch}`);
  if (r.result === 'merged') return 'updated';
  if (r.result === 'nothing') return 'current';
  return r.result === 'conflict' ? 'conflict' : 'error';
}

/** Whenever OpenPocket updates a task's branch from main, the new head has no result yet: the row must not keep the old one. */
export async function recordBranchUpdated(taskId: number, headBefore?: string | null): Promise<void> {
  await updateTask(taskId, { checks: 'running', checksDetail: null, conflicts: false });
  const t = await getTask(taskId);
  if (t) await followApproval(t, headBefore);
}

/** OP #647: an approved or queued task is never brought up to date from main just because main moved; only a conflict does that. */
export const approvedForProd = (t: Pick<Task, 'state' | 'prodApprovedSha'>): boolean => t.state === 'prod_queued' || !!t.prodApprovedSha;

/**
 * OpenPocket itself merged main into the branch: the owner's approval still covers the owner's code, so it follows the new head
 * (task and train member) and the owner is not asked again. Only when the approval was for the head the merge started from
 * (when that is known): a commit by someone else still sends it back.
 */
export async function followApproval(task: Pick<Task, 'id' | 'branch' | 'projectId' | 'prodApprovedSha'>, headBefore?: string | null): Promise<boolean> {
  if (!task.prodApprovedSha || config.isPreview) return false;
  if (headBefore && headBefore !== task.prodApprovedSha) return false;
  const project = await getProject(task.projectId);
  const head = project ? await github.headSha(repoOf(project), task.branch).catch(() => null) : null;
  if (!head || head === task.prodApprovedSha) return false;
  await updateTask(task.id, { prodApprovedSha: head });
  const member = (await trainRepo.liveMembers()).find((m) => m.taskId === task.id);
  if (member) await trainRepo.setMember(member.batchId, task.id, { approvedSha: head });
  return true;
}

/** A webhook for a new sha can arrive before GitHub lists its run; then one more read after a short wait. */
export const CHECKS_RETRY_MS = 20_000;
/** The preview callback comes 1-5 s before its own run ends; read the checks again after this. */
export const PREVIEW_RECHECK_MS = 20_000;
export function retryChecksIfNoRun(taskId: number, sha: string, delayMs = CHECKS_RETRY_MS): void {
  if (config.isPreview) return;
  void (async () => {
    const t = await getTask(taskId);
    const project = t ? await getProject(t.projectId) : null;
    if (!t || !project) return;
    const ci = await github.readChecks(repoOf(project), sha);
    if (ci && ci.total) return; // the run is listed: refresh already saw it
    setTimeout(() => { refresh(taskId).catch((err) => console.error(`delayed checks read of task ${taskId} failed`, err)); }, delayMs).unref?.();
  })().catch(() => undefined);
}

/**
 * OP #696 (Q10): a task goes out with one tap ("Approve and go live") only when its feature holds nothing else and the project has no
 * staging or QA step; then the task approves into its feature and the feature goes out, two engine steps in order. Any other feature
 * goes out as a whole.
 */
async function goesAlone(r: Awaited<ReturnType<typeof releaseOfTask>>, taskId: number): Promise<boolean> {
  if (!r || r.state !== 'open') return false;
  const members = await listReleaseTasks(r.id);
  if (members.length !== 1 || members[0]!.taskId !== taskId) return false;
  const fs = await featureSettings(r.projectId);
  return !fs.useStaging && !fs.requireQa;
}

/** A task in a feature that holds other tasks (or has staging or QA) does not go out alone: the feature does. */
async function assertNotInFeature(taskId: number): Promise<void> {
  const r = await releaseOfTask(taskId);
  if (r && r.state !== 'live' && r.state !== 'closed' && !(await goesAlone(r, taskId))) throw new Error(`This task is in feature #${r.number} (${r.title}). Prod now happens through the feature, so send the feature on with move_feature (Next on the feature screen). The task only merges into it.`);
}

export async function deployToStaging(taskId: number, force = false): Promise<string> {
  await assertNotInFeature(taskId);
  const ready = await readyToDeploy(taskId, force);
  if (typeof ready === 'string') return ready;
  const { status, project } = ready;
  const { task } = status;
  const repo = repoOf(project);
  await github.ensureBranch(repo, 'staging', project.defaultBranch);
  // Update the branch from main first; a conflict is only reported when that can't be merged cleanly.
  const up = await syncWithMain(project, task);
  if (up === 'conflict') {
    const files = ((await github.pullFiles(repo, task.prNumber!).catch(() => null)) ?? []).map((f) => f.path);
    await recordConflict(task.id, files, 'open');
    await updateTask(task.id, { conflicts: true, resumeDeploy: { env: 'staging', force, files, at: new Date().toISOString() } });
    return `Not sent to staging: the branch has merge conflicts with ${project.defaultBranch} that couldn't be merged automatically. Send it back to fix; once the conflict is fixed and checks pass it goes to staging by itself.`;
  }
  if (up === 'updated') {
    await recordBranchUpdated(task.id);
    // Checks run again on the updated branch; staging waits for them.
    const head = await github.headSha(repo, task.branch);
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const c = head ? await github.checks(repo, head) : { failed: [], pending: [] as string[] };
      if (c.failed.length && !force) return `Updated the branch from ${project.defaultBranch}, but checks fail now (${c.failed.join(', ')}). Not sent to staging.`;
      if (!c.pending.length || force) break;
      if (Date.now() >= deadline) return `Updated the branch from ${project.defaultBranch}; checks are still running, so it was not sent to staging yet. Try again shortly.`;
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
  const merge = await github.mergeBranch(repo, 'staging', task.branch, `${prefixTitle(task.id, task.title)} (to staging)`);
  if (merge.result === 'conflict') {
    return `It clashes with something already on staging, so I didn't merge it. That needs sorting out by hand.`;
  }
  if (merge.result === 'error') return `GitHub refused the merge: ${merge.message}`;
  await updateTask(task.id, { state: 'on_staging', lastNote: 'Added to staging', ...(merge.sha ? { deploySha: merge.sha } : {}) });
  await addRound({ taskId: task.id, kind: 'staging', brief: 'Deploy to staging', outcome: 'deployed' });
  await announce({ projectId: project.id, taskId: task.id, kind: 'staging', title: `${project.name}: ${task.title} sent to staging`, body: 'Added to staging; it is there in a few minutes.', link: project.stagingUrl });
  return `${merge.result === 'nothing' ? 'It was already on staging.' : 'Sent to staging; it deploys in a few minutes.'}${
    project.stagingUrl ? ` ${project.stagingUrl}` : ''
  }`;
}

// "Put it on staging" for apps on Vercel (OP T30): merge the PR into main, wait for the staging deployment
// to be READY, report the stable link. Apps without a Vercel link keep the older deployToStaging.
async function vercelLink(projectId: number): Promise<{ id: string; conn: number; teamId?: string; subdomain: string | null } | null> {
  const { rows } = await pool.query<{ vercel_project_id: string | null; vercel_connection_id: string | null; vercel_team_id: string | null; staging_subdomain: string | null }>(
    'SELECT vercel_project_id, vercel_connection_id, vercel_team_id, staging_subdomain FROM projects WHERE id = $1', [projectId]);
  const r = rows[0];
  if (!r?.vercel_project_id || !r.vercel_connection_id) return null;
  return { id: r.vercel_project_id, conn: Number(r.vercel_connection_id), teamId: r.vercel_team_id ?? undefined, subdomain: r.staging_subdomain };
}

export async function putOnStaging(taskId: number, approvedHash?: string, force = false): Promise<string> {
  await assertNotInFeature(taskId);
  const ready = await readyToDeploy(taskId, force);
  if (typeof ready === 'string') return ready;
  const { task } = ready.status;
  const project = ready.project;
  const link = await vercelLink(project.id);
  if (!link?.subdomain) return deployToStaging(taskId, force); // not on Vercel: the staging-branch flow as before
  const repo = repoOf(project);
  const pr = await github.findTaskPull(repo, task.branch, task.prNumber);
  if (!pr) return 'There is no open pull request for this task yet.';
  const stagingUrl = `https://${link.subdomain}`;
  // The database port exists only for a project with a Neon staging branch and Atlas set up (the feature check).
  const db = await stagingDbPort(project.id, task.branch).catch(() => undefined);
  const r = await putOnStagingFlow({
    merge: async () => {
      const m = await github.mergePull(repo, task.prNumber!, mergeSubject([task.id], task.title, task.prNumber!), await mergeTrailers(task.id, 'staging'));
      return { ok: m.ok, sha: m.sha, conflict: m.conflict, message: m.message };
    },
    deployment: async (sha) => withVercel(vercelDeps, task.userId, link.conn, link.teamId, (api) => api.deploymentForSha(link.id, sha)),
    db,
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    now: () => Date.now(),
  }, { stagingUrl, approvedHash });
  if (r.kind === 'on_staging') {
    await updateTask(task.id, { state: 'on_staging', lastNote: 'On staging', deploySha: r.sha });
    await addRound({ taskId: task.id, kind: 'staging', brief: 'Put on staging', outcome: 'deployed' });
    await announce({ projectId: project.id, taskId: task.id, kind: 'staging', title: `${project.name}: ${task.title} is on staging`, summary: 'It is on staging.', action: 'Try it there, then approve it to go live.', body: r.note, link: stagingUrl });
  } else if (r.kind === 'timeout' || (r.kind === 'failed' && r.sha)) {
    await updateTask(task.id, { lastNote: r.note, ...(r.sha ? { deploySha: r.sha } : {}) });
  }
  return r.note;
}

// Promote to production for apps on Vercel (OP T31): fast-forward `production` to the commit proven on staging.
async function promoteVercel(task: Task, project: Project, link: NonNullable<Awaited<ReturnType<typeof vercelLink>>>, code: string | undefined, force: boolean, via: 'mcp' | 'web'): Promise<string> {
  await enforceProdDeploy(project.userId);
  if (!task.deploySha) return 'I do not know which commit is on staging for this task, so nothing was promoted. Put it on staging again.';
  const repo = repoOf(project);
  const sha = task.deploySha;
  const staged = await withVercel(vercelDeps, task.userId, link.conn, link.teamId, (api) => api.deploymentForSha(link.id, sha)).catch(() => undefined);
  // T32: a Neon database makes any schema change wait for its own approval. A failure to read it stops the promote.
  let schema;
  try { schema = await prodSchemaPort(project, sha); } catch { return 'I could not read the production database plan, so nothing was promoted. Try again in a minute.'; }
  const c = await github.readChecks(repo, sha).catch(() => null);
  const checks = !c ? 'none' : c.failed.length ? 'failed' : c.pending.length ? 'running' : 'passed';
  const r = await promoteFlow({
    schema,
    productionSha: () => github.headSha(repo, PRODUCTION_BRANCH),
    isAncestor: (a, h) => github.isAncestor(repo, a, h),
    fastForward: (s) => github.fastForwardBranch(repo, PRODUCTION_BRANCH, s),
    deployment: (s) => withVercel(vercelDeps, task.userId, link.conn, link.teamId, (api) => api.deploymentForSha(link.id, s)),
    confirm: async (key, given) => {
      const a = await confirmAction(project, key, given, {
        subject: { project: project.name, taskId: task.id, ref: task.ref, taskTitle: task.title },
        body: `Approve promoting to production${force ? ' (forced)' : ''}`,
      }, 'promote to production', 'nothing was promoted.', undefined, via);
      return a.ok ? { ok: true } : a.ask ? { ok: false, ask: true, line: a.line } : { ok: false, ask: false, message: a.message };
    },
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    now: () => Date.now(),
  }, { projectId: project.id, taskId: task.id, userId: task.userId ?? null, sha, testedOnStaging: staged?.state === 'READY', checks, stagingUrl: link.subdomain ? `https://${link.subdomain}` : null, code, force });
  if (r.kind === 'schema') {
    await updateTask(task.id, { lastNote: 'Waiting for the production database change to be approved' });
    await announce({ projectId: project.id, taskId: task.id, kind: 'waiting', title: `${project.name}: ${task.title} has a database change`, summary: 'A database change needs your approval before it goes live.', action: 'Approve the database change, then promote again.', body: r.note }, true);
  }
  if (r.kind === 'live' || r.kind === 'already_live') {
    await updateTask(task.id, { state: 'merged', deploySha: sha });
    await addRound({ taskId: task.id, kind: 'prod', brief: 'Promoted to production', outcome: 'deployed' });
    await setProdState({ ...task, state: 'merged' }, project, 'live', null, { reset: true });
  } else if (r.kind === 'failed' || r.kind === 'timeout') {
    await updateTask(task.id, { lastNote: r.note });
  }
  return r.note;
}

export async function resetStaging(project: { id: number }, requested: boolean): Promise<string> {
  if (!requested) return (await resetStagingDataFlow({ db: undefined }, { requested })).note;
  const r = await resetStagingDb(project.id, requested); // null: no Neon link, the feature check
  return r ? r.note : (await resetStagingDataFlow({ db: undefined }, { requested })).note;
}

// Confirmation codes are made in codes.ts and go only to the owner's phone through
// ntfy. They are never returned, logged or stored in task history.
export const codeSent = (): string => `A code has been sent to ${possessive(config.ownerName)} phone via ntfy; ask them to read it out.`;

export interface CodeAsk {
  subject: Subject; // project, task number and title: the start of the notification title
  body: string;
  link?: string;
}

// Checks the code for `key`. Returns null when it is right (and spent), else
// the sentence to answer with. Without a (right) code it sends a fresh one,
// or refuses if it can't be sent or too many wrong tries were made.
export async function confirmWithPhone(key: string, given: string | undefined, what: CodeAsk, nothingDone: string, store?: CodeStore): Promise<string | null> {
  if (given) {
    const r = await checkCode(key, given, store);
    if (r === 'ok') return null;
    if (r === 'locked') return `Too many wrong codes, so ${nothingDone} The code is cancelled; try again in a few minutes.`;
    const why = r === 'wrong' ? "The code you gave didn't match" : 'That code has expired or was already used';
    if (r === 'wrong') return `${why}, so ${nothingDone} Ask ${config.ownerName} to read the code from their phone again.`;
    // expired / none: fall through and send a fresh one
    const sent = await sendNewCode(key, what, store);
    return `${why}, so ${nothingDone} ${sent}`;
  }
  return sendNewCode(key, what, store);
}

async function sendNewCode(key: string, what: CodeAsk, store?: CodeStore): Promise<string> {
  const owner = config.mode === 'multi' && what.subject.taskId ? (await getTask(what.subject.taskId).catch(() => null))?.userId : undefined;
  const issued = await issueCode(
    key,
    async (code) => void (await sendCodePush(formatTitle(what.subject, `Code: ${code}`), `${what.body}\n\nIt works once and expires in 5 minutes.`, what.link, owner, code)),
    store,
  );
  if (issued.ok) return codeSent();
  if (issued.reason === 'locked') return 'Too many wrong codes for this. Nothing was sent; try again in a few minutes.';
  return `I couldn't send the code to ${possessive(config.ownerName)} phone (ntfy failed), so nothing was done. Check the ntfy settings and try again.`;
}

// Enhanced security is on when the project has it or the user does (OP T33, multi mode).
async function enhancedOn(project: Project): Promise<boolean> {
  return project.enhancedSecurity || (await userEnhancedSecurity(project.userId).catch(() => false));
}

// Enhanced security OFF: the code is in the reply and the assistant reads it
// out. A code bound to the key and the hour, this hour's or the last one's.
function spokenCode(key: string, hoursAgo = 0): string {
  const hour = Math.floor(Date.now() / 3_600_000) - hoursAgo;
  const n = parseInt(sign(`${key}:${hour}`).replace(/[^0-9a-f]/gi, '').slice(0, 8) || '0', 16);
  return String(n % 10000).padStart(4, '0');
}
const spell = (code: string) => code.split('').join(' ');

export type Confirm = { ok: true } | { ok: false; ask: false; message: string } | { ok: false; ask: true; line: string };

// One entry for both modes. `line` is what the reply says about the code:
// either "sent to the phone" (ON, no digits) or the words to say (OFF).
export async function confirmAction(project: Project, key: string, given: string | undefined, what: CodeAsk, say: string, nothingDone: string, store?: CodeStore, via: 'mcp' | 'web' = 'mcp'): Promise<Confirm> {
  // The web button is the owner's own tap in the logged-in app (the browser asks first): no code, in either mode.
  if (via === 'web') return { ok: true };
  if (await enhancedOn(project)) {
    const asked = await confirmWithPhone(key, given, what, nothingDone, store);
    if (asked === null) return { ok: true };
    if (asked !== codeSent()) return { ok: false, ask: false, message: asked };
    return { ok: false, ask: true, line: `${codeSent()} Only call again with the code once they say it themselves.` };
  }
  const g = (given ?? '').replace(/\D/g, '');
  if (g !== '' && (g === spokenCode(key) || g === spokenCode(key, 1))) return { ok: true };
  return {
    ok: false,
    ask: true,
    line: `If you're sure, say "${say}, code ${spell(spokenCode(key))}".${given ? ` (The code you gave didn't match, so ${nothingDone})` : ''}`,
  };
}

// ---- Direct deploy, train off (OP #648, directdeploy.ts) ------------------------------------------------------------

// The project's switch. Off by default for every project; on keeps the old shared train.
const trainOn = async (project: Project): Promise<boolean> => ((await getSettings(project.id).catch(() => null)) ?? defaultSettings()).train_enabled === true;
const isHeavyTask = (t: Pick<Task, 'kind' | 'kindAlso'>): boolean => !!t.kind && isHeavy({ kind: t.kind, kindAlso: t.kindAlso });

// A task alone in its feature (nothing else in it, no staging or QA) goes out through the feature engine's going-out step, not the train.
async function goLiveWithFeature(project: Project, task: Task, releaseId: number): Promise<void> {
  const actor = { userId: project.userId, member: { userId: project.userId, agent: false, role: 'owner' as const, riskLimit: null, kinds: null, legs: null, canOverride: true } };
  const deps = await featureDeps();
  const a = await approveIntoFeature(task.id, actor, deps);
  if (!a.ok) throw new Error(a.reason);
  const g = await goOutFeature(releaseId, actor, deps);
  if (!g.ok) throw new Error(g.reason);
  const rel = await getRelease(releaseId);
  await updateTask(task.id, g.queued
    ? { lastNote: 'Approved. It goes out as soon as the deploy in progress is live.' }
    : { state: 'merged', prodQueuedAt: null, prodState: 'deploying', prodRunUrl: null, prodStateAt: null, ...(rel?.deploySha ? { deploySha: rel.deploySha, prodMergeSha: rel.mergeSha ?? rel.deploySha } : {}), lastNote: 'Added to main; it goes live once the deploy finishes' });
  await addRound({ taskId: task.id, kind: 'prod', brief: 'Go live', outcome: 'deployed', detail: 'Went out with its feature.' });
}

// Joins the project's prod batch (the confirmation was already given). With the train off it is a batch of one, in turn.
async function enqueueProd(project: Project, task: Task, prNumber: number, force: boolean, note = 'Queued to go live', keep: ResumeDeploy | null = null, checksPending = false, why: TransitionWhy = {}) {
  const direct = !(await trainOn(project));
  if (direct) {
    // Every task is in a feature: it goes out through the feature engine. Nothing of ours holds it back or stops another deploy;
    // GitHub queues the production deploys of the project (OP #669).
    const rel = (await releaseOfTask(task.id)) ?? (await featureFor(task.id, null, project.userId, await featureDeps()).catch(() => null));
    if (rel && await goesAlone(rel, task.id)) {
      await goLiveWithFeature(project, task, rel.id);
      return { items: [{ taskId: task.id, title: task.title, prNumber, force, requestedAt: Date.now() }], closesAt: null };
    }
  }
  const approvedSha = await github.headSha(repoOf(project), task.branch).catch(() => null);
  // The train is a database row: any instance can run its departure.
  const r = await boardTask(trainRepo, { projectId: project.id, taskId: task.id, prNumber, force, approvedSha, checksPending: checksPending && smartWaits(project), now: Date.now(), windowMs: direct ? 0 : Math.max(0, project.prodWindowSeconds) * 1000, maxWaitMs: project.trainMaxWaitSeconds * 1000 });
  const batchId = r.ok ? r.batchId : (await trainRepo.liveMembers()).find((m) => m.taskId === task.id)?.batchId;
  if (batchId === undefined) throw new Error(r.ok ? 'no train' : r.reason);
  const batch = await trainRepo.getBatch(batchId);
  await enqueueTick(pgJobStore, batchId, batch?.windowClosesAt ?? Date.now());
  const view = await trainView(batchId);
  await updateTask(task.id, { state: 'prod_queued', prodQueuedAt: new Date(), prodApprovedSha: approvedSha, prodForce: force, autoQueued: false, resumeDeploy: keep, lastNote: checksPending && smartWaits(project) ? `${WAITING_NOTE(project)}` : note }, why);
  // Others in the batch now have one more mate, and a later window end.
  for (const m of view.items) if (m.taskId !== task.id) await updateTask(m.taskId, { lastNote: 'Queued to go live' });
  return view;
}

const WAITING_NOTE = (p: Project): string => `Approved for prod. Waiting for the checks, up to ${Math.round(p.trainMaxWaitSeconds / 60)} min; it goes with the train when they pass.`;

export interface QueuedTask { taskId: number; title: string; prNumber: number; force: boolean; requestedAt: number }

// The live members of a train as the queue view the callers read.
async function trainView(batchId: number): Promise<{ items: QueuedTask[]; closesAt: number | null }> {
  const batch = await trainRepo.getBatch(batchId);
  const items: QueuedTask[] = [];
  for (const m of (await trainRepo.members(batchId)).filter((x) => LIVE_MEMBER.includes(x.state))) {
    items.push({ taskId: m.taskId, title: (await getTask(m.taskId))?.title ?? `${idRef(m.taskId)}`, prNumber: m.prNumber, force: m.force, requestedAt: m.requestedAt });
  }
  return { items, closesAt: batch?.status === 'open' ? batch.windowClosesAt : null };
}

// True when the task sits in a batch that will run (it has a live member row).
async function queuedHealthy(_project: Project, task: Task): Promise<boolean> {
  return (await trainRepo.liveMembers()).some((m) => m.taskId === task.id);
}

// Starts a batch for a task marked queued that is in none.
async function requeueProd(project: Project, task: Task): Promise<void> {
  const r = await boardTask(trainRepo, { projectId: project.id, taskId: task.id, prNumber: task.prNumber!, force: task.prodForce, approvedSha: task.prodApprovedSha, checksPending: false, now: Date.now(), windowMs: Math.max(0, project.prodWindowSeconds) * 1000 });
  if (r.ok) await enqueueTick(pgJobStore, r.batchId, r.windowClosesAt);
}

// A deploy the owner approved was left out for a conflict or an out-of-date branch. Sends the task back to
// update from main by itself (at most MAX_AUTO_RETRIES times); the fix then goes through resumeHeldDeploy,
// which deploys only if checks pass and nothing but the conflict was touched. Past the limit the owner is told why.
async function autoRetryConflict(task: Task, project: Project, held: ResumeDeploy, reason: string): Promise<void> {
  const plan = conflictPlan(held, held.conflictFiles);
  if (plan.action === 'needs_you') {
    const why = `${reason}; ${plan.why}`;
    await updateTask(task.id, { state: 'prod_skipped', prodQueuedAt: null, prodForce: false, resumeDeploy: null, lastNote: `Needs you: ${why}. Open the pull request to resolve it, then approve it again.` });
    await settleConflict(task.id, 'dani');
    await addRound({ taskId: task.id, kind: 'prod', brief: 'Go live (auto-retried after conflict)', outcome: 'failed', detail: `Did not go ahead automatically: ${why}.` });
    await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Needs you: conflict not fixed', title: `${project.name}: ${task.title} needs you`, summary: `It did not go live: ${why}.`, action: 'Resolve the conflict, then approve it again.', body: `${why}. Resolve the conflict, then approve it again.`, link: task.prUrl }, true);
    return;
  }
  const next: ResumeDeploy = { ...held, retries: plan.attempt, at: new Date().toISOString() };
  try {
    await updateTask(task.id, { state: 'prod_skipped', prodQueuedAt: null, prodForce: false, resumeDeploy: next, lastNote: `Left out of the prod batch: ${reason}. Sent back to update from main by itself (attempt ${plan.attempt} of ${MAX_AUTO_RETRIES}); it deploys again if checks pass` });
    await addRound({ taskId: task.id, kind: 'prod', brief: `Go live (auto-retried after conflict, attempt ${plan.attempt} of ${MAX_AUTO_RETRIES})`, outcome: 'running', detail: `${reason}. Sent back to update from main and resolve the conflict.` });
    await continueTask(task.id, AUTO_RETRY_BRIEF, [], 'auto');
  } catch (err) {
    await autoRetryConflict(task, project, { ...held, retries: MAX_AUTO_RETRIES }, `couldn't send it back automatically (${(err as Error).message})`);
  }
}

// THE "prepare to merge" rule for a conflict, shared by every path that leads to a merge (direct deploy, prod batch,
// "deploy after", train). Records the conflict, keeps the owner's approval as a resume and sends the task back to
// update from main (mechanical, then AI resolver, in the workflow). Needs action only through autoRetryConflict's plan.
async function sendBackForConflict(task: Task, project: Project, opts: { force: boolean; reason: string; files?: string[]; comment?: boolean }): Promise<void> {
  const repo = repoOf(project);
  const files = opts.files ?? ((await github.pullFiles(repo, task.prNumber!).catch(() => null)) ?? []).map((f) => f.path);
  await recordConflict(task.id, files, 'open');
  const held: ResumeDeploy = { env: 'prod', force: opts.force, files, at: new Date().toISOString(), retries: task.resumeDeploy?.retries ?? 0 };
  if (opts.comment !== false) await github.commentOnPull(repo, task.prNumber!, `OpenPocket left this out of the prod batch: ${opts.reason}. It is being sent back to update from main by itself.`).catch(() => undefined);
  await autoRetryConflict(task, project, held, opts.reason);
}

// The held-back deploy of a task whose conflict was fixed: goes ahead on the
// earlier approval when the fix only resolved the merge and checks pass,
// otherwise the owner is asked again. Called from refresh with what it just read.
async function resumeHeldDeploy(task: Task, project: Project, now: { checks: 'passed' | 'running' | 'failed' | null; files: string[] | null; prNumber: number }): Promise<boolean> {
  const r = task.resumeDeploy;
  if (!r) return false;
  const v = resumeVerdict(r, { runActive: task.runActive, conflicts: task.conflicts, checks: now.checks, files: now.files });
  if (v.action === 'wait') {
    // The automatic send-back finished but GitHub still sees a conflict: try again, or give up after the limit.
    if (r.env === 'prod' && !task.runActive && task.conflicts && Date.now() - Date.parse(r.at) > 60_000) await autoRetryConflict(task, project, r, 'the branch still has merge conflicts after the send-back');
    return false;
  }
  const where = r.env === 'prod' ? 'prod' : 'staging';
  if (v.action === 'ask') {
    await updateTask(task.id, { resumeDeploy: null, lastNote: `Not deploying to ${where} again by itself: ${v.why}. Say "deploy to ${where}" when you are happy.` });
    await addRound({ taskId: task.id, kind: r.env, brief: `Deploy to ${where}`, outcome: 'failed', detail: `Did not go ahead automatically${r.retries ? ` after ${r.retries} automatic ${r.retries === 1 ? 'retry' : 'retries'} for a conflict` : ''}: ${v.why}. It needs a new approval.` });
    await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: `Not deploying to ${where} by itself`, title: `${project.name}: ${task.title} not deployed to ${where}`, summary: `It was not deployed to ${where} by itself: ${v.why}.`, action: `Say "deploy to ${where}" when you are happy.`, body: `${v.why}. Say "deploy to ${where}" when you are happy.`, link: task.prUrl }, true);
    return false;
  }
  const detail = `Went ahead automatically on your earlier approval: ${v.why}.`;
  if (r.env === 'prod') {
    await enqueueProd(project, task, now.prNumber, r.force, 'Queued to go live again on your earlier approval', r.retries ? r : null);
    await addRound({ taskId: task.id, kind: 'prod', brief: 'Go live (automatic, earlier approval)', outcome: 'running', detail });
    await announce({ projectId: project.id, taskId: task.id, kind: 'live', status: 'Back in the prod batch', title: `${project.name}: ${task.title} back in the prod batch`, summary: 'The task is back in the prod batch.', action: 'Nothing to do.', body: `${detail} Nothing to do.`, link: task.prUrl }, false);
    return true;
  }
  await updateTask(task.id, { resumeDeploy: null });
  const say = await deployToStaging(task.id, r.force);
  await addRound({ taskId: task.id, kind: 'staging', brief: 'Deploy to staging (automatic, earlier approval)', outcome: 'running', detail: `${detail} ${say}` });
  return true;
}

// Tasks that got in after automatic conflict retries: their history says so and the owner hears how it ended.
async function finishAutoRetries(tasks: Task[], project: Project, next: 'live' | 'failed', runUrl: string): Promise<void> {
  for (const t of tasks) {
    const n = t.resumeDeploy?.retries ?? 0;
    if (!n) continue;
    await updateTask(t.id, { resumeDeploy: null });
    const times = `${n} automatic ${n === 1 ? 'retry' : 'retries'}`;
    await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live (auto-retried after conflict)', outcome: next === 'live' ? 'deployed' : 'failed', detail: next === 'live' ? `Live after ${times} to resolve a conflict, on your earlier approval.` : `Going live failed after ${times} to resolve a conflict.` });
    if (next === 'live') await announce({ projectId: project.id, taskId: t.id, kind: 'live', status: 'Live after an automatic retry', title: `${project.name}: ${t.title} is live`, summary: `It is live. It was sent back after a conflict and deployed by itself on your earlier approval (${times}).`, action: 'Nothing to do.', body: `Live in production after ${times} to resolve a conflict.`, link: runUrl, quietByDefault: true }, true);
  }
}

// Auto-deploy when checks pass: queues the task for prod with no review and no code.
// A database change still stops for its approval later, in the app's own pipeline.
export async function autoDeployTask(task: Task, project: Project, prNumber: number): Promise<boolean> {
  const v = autoDeployVerdict({ ...task, autoDeploy: project.autoDeploy, autopilotOn: project.autopilot.enabled, resumeDeploy: !!task.resumeDeploy, schemaWait: !!task.schemaWait, manual: !!task.manual });
  if (!v.go) return false;
  await enqueueProd(project, task, prNumber, false, 'Auto-deployed: checks passed');
  await updateTask(task.id, { autoQueued: true });
  const detail = 'Auto-deployed: the run succeeded and all checks passed, so it was merged and sent to prod without a review.';
  await addRound({ taskId: task.id, kind: 'prod', brief: 'Auto-deployed', outcome: 'running', detail });
  await announce({
    projectId: project.id, taskId: task.id, kind: 'live', status: 'Auto-deployed',
    title: `${project.name}: ${task.title} auto-deployed`,
    summary: `"${task.title}" was auto-deployed to prod because its checks passed.`,
    action: 'Nothing to do. Switch auto-deploy off in Projects once you have real users.',
    body: `${detail} It goes live once the deploy finishes.`, link: task.prUrl,
  }, false);
  return true;
}

// ---- Deploy after (deployafter.ts) ----
// An approved prod deploy that waits in Awaiting until the picked tasks are Live. The approval was given up
// front (code or the board's confirm). The sweep (checkAwaiting) and every refresh call checkDeployAfter.

// Puts the deploy back where it was and tells the owner why it did not go. Needs action, with the reason.
async function bounceDeployAfter(task: Task, project: Project, why: string): Promise<'blocked' | 'gone'> {
  const claimed = await claimDeployAfter(task.id);
  if (!claimed) return 'gone';
  const note = bouncedNote(why);
  await updateTask(task.id, { lastNote: note });
  await addRound({ taskId: task.id, kind: 'prod', brief: `Go live after ${idsText(claimed.ids)}`, outcome: 'failed', detail: note });
  await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Deploy did not go', title: `${project.name}: ${task.title} was not deployed`, summary: `It was waiting to deploy after ${idsText(claimed.ids)}, but ${why}.`, action: 'Look at it, then approve it again.', body: note, link: task.prUrl }, true);
  return 'blocked';
}

async function checkDeployAfter(task: Task, project: Project): Promise<'started' | 'waiting' | 'blocked' | 'gone'> {
  const da = task.deployAfter!;
  const views = await Promise.all(da.ids.map(async (id) => {
    const b = await getTask(id);
    return b && { id, state: b.state, prodState: b.prodState, archived: b.archiveOverride === 'archived', fixing: b.runActive || b.followups.length > 0, inFeature: await inFeatureNow(id) };
  }));
  const r = checkAll(da.ids, views, da.criterion, da.mergedIds);
  if (r.kind === 'waiting') return 'waiting';
  if (r.kind === 'blocked') return bounceDeployAfter(task, project, r.why);
  // Everything it waited for is Live. Check again before going: open PR, same code, checks, up to date with main.
  const repo = repoOf(project);
  const wait = async (note: string, patch: Partial<DeployAfter> = {}): Promise<'waiting'> => {
    await updateTask(task.id, { lastNote: note, ...(Object.keys(patch).length ? { deployAfter: { ...da, ...patch } } : {}) });
    return 'waiting';
  };
  let pr: github.PullRequest | null;
  try {
    pr = await github.findTaskPull(repo, task.branch, task.prNumber);
  } catch {
    return wait(`${idsText(da.ids)} is ${afterWord(da.criterion)}. Could not read GitHub just now, trying again in a minute.`);
  }
  if (!pr || pr.state !== 'open') return bounceDeployAfter(task, project, 'its pull request is no longer open');
  if (da.headSha && pr.headSha !== da.headSha) return bounceDeployAfter(task, project, 'the branch changed after you approved the deploy');
  const ci = await github.readChecks(repo, pr.headSha);
  if (!ci) return wait(`${idsText(da.ids)} is ${afterWord(da.criterion)}. Could not read the checks just now, trying again in a minute.`);
  if (!da.force && ci.failed.length) return bounceDeployAfter(task, project, `checks are failing (${ci.failed.join(', ')})`);
  if (!da.force && ci.pending.length) return wait(`${idsText(da.ids)} is ${afterWord(da.criterion)}. Waiting for the checks to finish before it deploys.`);
  const up = await syncWithMain(project, task);
  if (up === 'conflict') {
    // Same rule as the direct deploy and the batch: sent back by itself, approval kept.
    const claimed = await claimDeployAfter(task.id);
    if (!claimed) return 'gone';
    await addRound({ taskId: task.id, kind: 'prod', brief: `Go live after ${idsText(claimed.ids)}`, outcome: 'running', detail: `${idsText(claimed.ids)} is ${afterWord(claimed.criterion)}, but the branch now conflicts with ${project.defaultBranch}.` });
    await sendBackForConflict((await getTask(task.id))!, project, { force: claimed.force, reason: `Has merge conflicts with ${project.defaultBranch}` });
    return 'blocked';
  }
  if (up === 'error') return wait(`${idsText(da.ids)} is ${afterWord(da.criterion)}. Could not update the branch from ${project.defaultBranch} just now, trying again in a minute.`);
  if (up === 'updated') {
    await recordBranchUpdated(task.id);
    return wait(`${idsText(da.ids)} is ${afterWord(da.criterion)}. Updated the branch from ${project.defaultBranch}; it deploys when the checks pass again.`, { headSha: await github.headSha(repo, task.branch) });
  }
  const claimed = await claimDeployAfter(task.id);
  if (!claimed) return 'gone';
  const fresh = (await getTask(task.id))!;
  const note = `Queued to go live: ${idsText(claimed.ids)} ${claimed.ids.length === 1 ? 'is' : 'are'} ${afterWord(claimed.criterion)}, checks pass and the branch is up to date`;
  await enqueueProd(project, fresh, pr.number, claimed.force, note);
  await addRound({ taskId: task.id, kind: 'prod', brief: `Go live after ${idsText(claimed.ids)}`, outcome: 'running', detail: `${note}. Went ahead on your earlier approval.` });
  await announce({ projectId: project.id, taskId: task.id, kind: 'live', status: 'Going live', title: `${project.name}: ${task.title} is going live`, summary: `${idsText(claimed.ids)} ${afterVerb(claimed.criterion)}, so it is now going live on your earlier approval.`, action: 'Nothing to do.', body: `${note}. Nothing to do.`, link: task.prUrl }, false);
  return 'started';
}

// Parks an approved deploy in Awaiting. If everything it waits for is already Live it goes at once.
async function queueDeployAfter(project: Project, task: Task, pr: github.PullRequest, force: boolean, ids: number[], auto: boolean, criterion: AfterCriterion = 'after_live', mergedIds: number[] = []): Promise<void> {
  const mixed = mergedIds.length > 0 && mergedIds.length < ids.length;
  const da: DeployAfter = { ids, criterion: mixed ? 'after_live' : mergedIds.length ? 'after_merged' : criterion, ...(mixed ? { mergedIds } : {}), force, prevState: task.state, at: new Date().toISOString(), headSha: pr.headSha, auto };
  await updateTask(task.id, { state: 'awaiting', deployAfter: da, depBlock: null, waitReason: null, resumeDeploy: null, lastNote: `${deployAfterLine(ids, da.criterion, mergedIds)}${auto ? ' (database and workflow deploys go one at a time)' : ''}` });
  await addRound({ taskId: task.id, kind: 'prod', brief: `Go live after ${idsText(ids)}`, outcome: 'running', detail: `Approved up front. ${auto ? 'Database and workflow deploys go one at a time, so it' : 'It'} deploys by itself when ${idsText(ids)} ${ids.length === 1 ? 'is' : 'are'} ${afterWord(criterion)}, after checking the checks and that the branch is up to date.` });
  await checkAwaitingTask(task.id);
}

// The owner changes their mind: the deploy is not queued, nothing is merged, the task is Ready again.
export async function cancelDeployAfter(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'awaiting' || !task.deployAfter) throw new Error(`${idRef(taskId)} isn't waiting to deploy after other tasks.`);
  const claimed = await claimDeployAfter(taskId);
  if (!claimed) throw new Error(`${idRef(taskId)} went ahead meanwhile.`);
  await updateTask(taskId, { lastNote: `Go live after ${idsText(claimed.ids)} cancelled` });
  await addRound({ taskId, kind: 'prod', brief: `Go live after ${idsText(claimed.ids)}`, outcome: 'stopped', detail: 'You cancelled it. Nothing went live.' });
  return `Cancelled: ${idRef(taskId)} will not deploy after ${idsText(claimed.ids)}. It is back where it was, and nothing was deployed.`;
}

// Checks the picked tasks for a "deploy after": any project, not itself, not a loop.
async function validateAfter(project: Project, task: Task, ids: number[], what: 'deploy' | 'send' = 'deploy', criterion: AfterCriterion = 'after_live', mergedIds: number[] = []): Promise<string | null> {
  const all = await listTasks({ limit: 5000 });
  const byId = new Map(all.map((t) => [t.id, t]));
  for (const id of ids) {
    const b = byId.get(id);
    if (!b) return missingTask(id);
    const r = checkDep({ taskId: id, criterion: criterionOf(id, criterion, mergedIds) }, { id, state: b.state, prodState: b.prodState, statusKey: b.status.key, archiveOverride: b.archiveOverride, fixing: b.runActive || b.followups.length > 0 });
    if (r.kind === 'blocked') return `It can't ${what === 'send' ? 'wait for' : 'deploy after'} ${idRef(id)}: ${r.why}.`;
  }
  const deps = new Map(all.map((t) => [t.id, [...t.dependsOn.map((x) => x.taskId), ...(t.deployAfter?.ids ?? []), ...(t.sendAfter?.ids ?? [])]]));
  if (wouldCycle(task.id, ids.map((taskId) => ({ taskId, criterion: 'after_live' as const })), (id) => deps.get(id) ?? [])) return 'That would make the tasks wait on each other in a loop.';
  return null;
}

// ---- Send back after ----
// A follow-up stored on the task, waiting in Awaiting until the listed tasks are Live. Same sweep as Deploy after.
async function bounceSendAfter(task: Task, project: Project, why: string): Promise<'blocked' | 'gone'> {
  const claimed = await claimSendAfter(task.id);
  if (!claimed) return 'gone';
  const note = sendBouncedNote(why);
  await updateTask(task.id, { lastNote: note });
  await addRound({ taskId: task.id, kind: 'followup', brief: claimed.text, outcome: 'failed', detail: note });
  await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Follow-up not sent', title: `${project.name}: ${task.title} follow-up not sent`, summary: `Its follow-up was waiting for ${idsText(claimed.ids)}, but ${why}.`, action: 'Look at it, then send the follow-up again.', body: note, link: task.prUrl }, true);
  return 'blocked';
}

async function checkSendAfter(task: Task, project: Project): Promise<'started' | 'waiting' | 'blocked' | 'gone'> {
  const sa = task.sendAfter!;
  const views = await Promise.all(sa.ids.map(async (id) => {
    const b = await getTask(id);
    return b && { id, state: b.state, prodState: b.prodState, archived: b.archiveOverride === 'archived', fixing: b.runActive || b.followups.length > 0, inFeature: await inFeatureNow(id) };
  }));
  const r = checkAll(sa.ids, views, sa.criterion);
  if (r.kind === 'waiting') return 'waiting';
  if (r.kind === 'blocked') return bounceSendAfter(task, project, r.why);
  const claimed = await claimSendAfter(task.id);
  if (!claimed) return 'gone';
  const fresh = (await getTask(task.id))!;
  try {
    await runFollowups(fresh, project, [{ text: claimed.text, mode: 'after', at: new Date().toISOString() }]);
  } catch {
    // runFollowups already marked the task failed and told the owner.
    return 'blocked';
  }
  return 'started';
}

async function queueSendAfter(project: Project, task: Task, text: string, ids: number[], criterion: AfterCriterion = 'after_live'): Promise<void> {
  const sa: SendAfter = { ids, criterion, text, prevState: task.state, at: new Date().toISOString() };
  await updateTask(task.id, { state: 'awaiting', sendAfter: sa, depBlock: null, waitReason: null, lastNote: sendAfterLine(ids, criterion) });
  await checkAwaitingTask(task.id);
}

export async function cancelSendAfter(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'awaiting' || !task.sendAfter) throw new Error(`${idRef(taskId)} has no follow-up waiting for other tasks.`);
  const claimed = await claimSendAfter(taskId);
  if (!claimed) throw new Error(`${idRef(taskId)} went ahead meanwhile.`);
  await updateTask(taskId, { lastNote: `Follow-up waiting for ${idsText(claimed.ids)} cancelled` });
  await addRound({ taskId, kind: 'followup', brief: claimed.text, outcome: 'stopped', detail: 'You cancelled it. Nothing was sent.' });
  return `Cancelled: the follow-up of ${idRef(taskId)} will not be sent after ${idsText(claimed.ids)}. It is back where it was.`;
}

// Waiting tasks of a project, for "database and workflow deploys go one at a time".
async function heavyBlockers(project: Project, task: Task): Promise<number[]> {
  const all = await listTasks({ projectId: project.id, limit: 500 });
  return heavyDeployBlockers(
    { id: task.id, kind: task.kind, kindAlso: task.kindAlso },
    all.map((t) => ({ id: t.id, state: t.state, prodState: t.prodState, kind: t.kind, kindAlso: t.kindAlso, archived: t.archiveOverride === 'archived' })),
    await trainDeployingIds(project.id),
  );
}

// Durable projects: the tasks the train rows say are in a deploy: live members of a batch that has not left, and
// the merged members of the batch in flight (until it is done, failed or cancelled; a stalled one keeps the lock).
async function trainDeployingIds(projectId: number): Promise<Set<number>> {
  const ids = new Set<number>();
  for (const b of (await trainRepo.nonFinal()).filter((x) => x.projectId === projectId)) {
    for (const m of await trainRepo.members(b.id)) {
      if (LIVE_MEMBER.includes(m.state) || (m.state === 'merged' && b.status !== 'open')) ids.add(m.taskId);
    }
  }
  return ids;
}

// Production. The first call (MCP) only says what would ship and gives a code;
// nothing is queued until the code is said back. The web button is its own
// confirmation (`via: 'web'`). A confirmed request joins the project's batch
// (see prodqueue.ts): after a short window the batch's PRs are merged one by
// one and prod deploys once for the final commit.
export async function deployToProd(taskId: number, code?: string, force = false, via: 'mcp' | 'web' = 'mcp', after: number[] = [], criterion: AfterCriterion = 'after_live', afterMerged: number[] = []): Promise<string> {
  await assertNotInFeature(taskId);
  const { ids: waitFor, merged: mergedIds } = splitAfter(after, afterMerged, criterion);
  const allMerged = waitFor.length > 0 && mergedIds.length === waitFor.length;
  const someMerged = mergedIds.length > 0;
  const liveOnly = waitFor.filter((i) => !mergedIds.includes(i));
  // Plain words for what it waits for: "#1 live and #2 merged" when mixed, else one word for all.
  const waitPhrase = (ids: number[]): string => (someMerged && !allMerged ? `${idsText(liveOnly)} live and ${idsText(mergedIds)} merged` : `${idsText(ids)} ${ids.length === 1 ? 'is' : 'are'} ${someMerged ? 'merged' : 'live'}`);
  const owner = await getTask(taskId);
  const ownerProject = owner ? await getProject(owner.projectId) : null;
  if (owner && ownerProject && owner.state === 'on_staging' && !waitFor.length) {
    const link = await vercelLink(ownerProject.id);
    if (link) return promoteVercel(owner, ownerProject, link, code, force, via);
  }
  if (owner && ownerProject && !(owner.state === 'prod_queued' || owner.state === 'merged')) await enforceProdDeploy(ownerProject.userId);
  if (waitFor.length) {
    const t0 = await getTask(taskId);
    if (t0?.state === 'awaiting' && t0.deployAfter) return `"${t0.title}" is already set to deploy after ${idsText(t0.deployAfter.ids)}. Cancel that first to change it.`;
  }
  const ready = await readyToDeploy(taskId, force, true);
  if (typeof ready === 'string') return ready;
  const { status, project } = ready;
  const { task } = status;
  const checksPending = !force && (!!status.checks?.pending.length || !!ready.fullCheckStarted) && smartWaits(project);
  if (waitFor.length) {
    const why = cannotDeployAfter({ id: task.id, state: task.state, runActive: task.runActive, prNumber: task.prNumber }, waitFor) ?? (await validateAfter(project, task, waitFor, 'deploy', criterion, mergedIds));
    if (why) return `Not queued: ${why}`;
  }
  if (task.state === 'prod_queued' && task.prNumber && !(await queuedHealthy(project, task))) {
    // Marked queued but in no batch that will run: start one instead of saying it is already queued.
    await requeueProd(project, task);
    await updateTask(task.id, { prodQueuedAt: new Date(), lastNote: 'Queued to go live again: its batch had not started, so a new one was started' });
    return `"${task.title}" was marked queued for prod but its batch never started. I started a new batch for it now; production deploys in about ${project.prodWindowSeconds} seconds.`;
  }
  if (task.state === 'prod_queued') return `"${task.title}" is already queued for prod${task.prodQueue ? ` with ${plural(task.prodQueue.mates.length, 'task')} in the batch` : ''}.`;
  let pr: github.PullRequest | null;
  try {
    pr = await github.findTaskPull(repoOf(project), task.branch, task.prNumber);
  } catch (err) {
    return `Not deployed: I couldn't read the pull request from GitHub (${(err as Error).message}). Nothing was changed; try again in a minute.`;
  }
  if (!pr || pr.state !== 'open') return `There is no open pull request for this task${task.prNumber ? ` (#${task.prNumber} is ${pr?.merged ? 'merged' : pr ? 'closed' : 'not found on ' + task.branch})` : ''}.`;
  const key = `prod:${project.id}:${task.id}:${pr.headSha}${waitFor.length ? `:after:${someMerged ? `merged:${mergedIds.join('-')}:` : ''}${waitFor.join(',')}` : ''}`;
  // Only say it waits for approval when GitHub's production environment really has a reviewer.
  const approval = project.prodApproval === 'github_approval' ? await github.productionNeedsApproval(repoOf(project)).catch(() => null) : false;
  const asked = await confirmAction(
    project,
    key,
    code,
    {
      subject: { project: project.name, taskId: task.id, ref: task.ref, taskTitle: task.title },
      body: `Approve a prod deploy${force ? ' (forced)' : ''}${task.prUrl ? `\n${task.prUrl}` : ''}`,
      link: task.prUrl ?? undefined,
    },
    'deploy to prod',
    'nothing was deployed.',
    undefined,
    via,
  );
  if (!asked.ok) {
    if (!asked.ask) return asked.message;
    const checks = status.checks?.total ? (force ? ' Checks are not all green, and you asked to go anyway.' : checksPending ? ` Checks are still running; the deploy waits for them, up to ${Math.round(project.trainMaxWaitSeconds / 60)} minutes, and only goes if they pass.` : ' All checks passed.') : '';
    return [
      `This goes to prod: "${task.title}" on ${project.name}${waitFor.length ? `, but only after ${someMerged && !allMerged ? `${idsText(liveOnly)} ${liveOnly.length === 1 ? 'is' : 'are'} live in production and ${idsText(mergedIds)} ${mergedIds.length === 1 ? 'is' : 'are'} merged into ${project.defaultBranch}` : `${idsText(waitFor)} ${waitFor.length === 1 ? 'is' : 'are'} ${someMerged ? `merged into ${project.defaultBranch}` : 'live in production'}`}` : ''}. Have you checked it on the preview and is everything fine?`,
      waitFor.length ? 'Once you approve, it waits in Awaiting and deploys by itself, after checking again that the checks pass and the branch is up to date; you can cancel it until then.' : '',
      `${plural(status.commits, 'commit')} from pull request #${task.prNumber}.${checks}`,
      task.previewUrl ? `Preview: ${task.previewUrl}` : `There is no preview for it, so you could not have looked at one: ${noPreview(project.previewKind).reason}.${project.previewKind === 'cad' ? '' : ` Pull request: ${task.prUrl ?? 'none'}.`}`,
      task.state === 'on_staging' ? 'It has been on staging.' : '',
      approval === true ? 'After the code, the deploy still waits for your approval in GitHub.' : '',
      asked.line,
    ]
      .filter(Boolean)
      .join(' ');
  }
  // Database and workflow deploys go one at a time: instead of refusing, queue it right after the one in progress.
  const heavy = await heavyBlockers(project, task);
  const hold = [...new Set([...waitFor, ...heavy])].sort((a, b) => a - b);
  if (hold.length) {
    await queueDeployAfter(project, task, pr, force, hold, !waitFor.length && heavy.length > 0, 'after_live', mergedIds);
    const now = (await getTask(task.id))!;
    if (now.state !== 'awaiting') return `Queued to go live: "${task.title}" on ${project.name}. ${waitFor.length && someMerged ? `${waitPhrase(hold)} already` : `${idsText(hold)} ${hold.length === 1 ? 'was' : 'were'} already live`}, so it went into the prod batch now.`;
    return `Queued to deploy after ${waitFor.length ? waitPhrase(hold) : `${idsText(hold)} ${hold.length === 1 ? 'is' : 'are'} live`}: "${task.title}" on ${project.name}.` +
      (heavy.length && !waitFor.length ? ' Database and workflow deploys go one at a time, so it waits for the one in progress.' : '') +
      ` Your approval is kept. When that is so it checks again that the checks pass and the branch is up to date, then deploys by itself. It waits in Awaiting, and you can cancel it there.`;
  }
  const train = await trainOn(project);
  const view = await enqueueProd(project, task, pr.number, force, 'Queued to go live', null, checksPending);
  const others = view.items.length - 1;
  const secs = Math.max(0, Math.ceil(((view.closesAt ?? Date.now()) - Date.now()) / 1000));
  const wait = checksPending ? ` Checks are still running: the train waits for them, up to ${Math.round(project.trainMaxWaitSeconds / 60)} minutes. If they pass it goes; if they fail it is left out and you are told; if they are still running then it stays approved for the next train.` : '';
  const gate = approval === true ? ' The deploy then waits once for your approval in the GitHub app (environment production); nothing is live until you approve it.' : '';
  return (
    `Queued to go live: "${task.title}" on ${project.name}.` +
    (others > 0 ? ` It is batched with ${plural(others, 'other task')}.` : '') +
    (train ? ` Production deploys once, about ${secs} seconds from now, for everything queued by then.${wait}${gate}` : ` It goes to prod by itself, now.${checksPending ? ' Its checks are still running; it goes when they pass.' : ''}${gate}`) +
    ` I'll tell you when it's live, or if it stops for a database change.`
  );
}

// The web button: the same as deployToProd, but a deploy that did not start is an error, never a
// message that looks like success. The owner is told on the card (the task's note), in History and by
// notification. Kind never blocks a single, explicit deploy; only auto-deploy and bulk are limited by it.
export async function deployToProdWeb(taskId: number, waitFor: number[] = [], criterion: AfterCriterion = 'after_live'): Promise<string> {
  await assertNotInFeature(taskId);
  const text = await deployToProd(taskId, undefined, false, 'web', waitFor, criterion);
  const after = await getTask(taskId);
  if (after && ['prod_queued', 'merged'].includes(after.state)) return text;
  if (after?.state === 'awaiting' && after.deployAfter) return text;
  const project = after ? await getProject(after.projectId) : null;
  if (after && project && after.state !== 'merged') {
    await updateTask(taskId, { lastNote: `${DEPLOY_NOT_STARTED} ${text}` }).catch(() => undefined);
    await addRound({ taskId, kind: 'prod', brief: 'Go live', outcome: 'failed', detail: text }).catch(() => undefined);
    await announce({ projectId: project.id, taskId, kind: 'failed', status: 'Going live did not start', title: `${project.name}: ${after.title} did not go live`, summary: 'Going live did not start.', action: 'Read the reason on the task, then try again.', body: text, link: after.prUrl }, true).catch(() => undefined);
  }
  throw new Error(text);
}

// Several tasks to prod with ONE confirmation. Same rules as deployToProd: the MCP path asks for one
// code bound to the whole selection (sent to the phone only with enhanced security on), the web button is
// the owner's own tap. Tasks that can't go (failing or running checks, no open PR, still working) are
// left out and named with the reason; the rest join the project's prod batch and are merged one by one.
// Structured result of a bulk action, filled in for the web notice; the text answer is unchanged.
export interface BulkOutcome { ids: number[]; skipped: { id: number; reason: string }[]; seconds?: number }

export async function deployManyToProd(taskIds: number[], code?: string, force = false, via: 'mcp' | 'web' = 'mcp', out?: BulkOutcome): Promise<string> {
  const ids = [...new Set(taskIds)];
  if (!ids.length) return 'No tasks were chosen.';
  const cands: BulkCandidate[] = [];
  const pulls = new Map<number, number>();
  let project: Project | null = null;
  for (const id of ids) {
    const found = await getTask(id);
    if (!found) return `${missingTask(id)} Nothing went live.`;
    const p = (await getProject(found.projectId))!;
    if (project && p.id !== project.id) return 'Those tasks belong to different projects. Bulk deploy takes one project at a time; nothing was deployed.';
    project = p;
    const status = await refresh(id);
    const { task } = status;
    const pr = task.prNumber && !['merged', 'closed'].includes(task.state) ? await github.findPull(repoOf(p), task.branch) : null;
    if (pr) pulls.set(id, pr.number);
    cands.push({ id, title: task.title, projectId: p.id, state: task.state, runActive: task.runActive, prNumber: task.prNumber, prOpen: pr?.state === 'open', headSha: pr?.headSha ?? null, checksFailed: status.checks?.failed ?? [], checksPending: status.checks?.pending ?? [], kind: task.kind, kindAlso: task.kindAlso });
  }
  const plan = planBulk(cands, force);
  if (out) out.skipped = plan.skipped.map((x) => ({ id: x.id, reason: x.reason }));
  const left = plan.skipped.length ? ` Left out: ${skippedLines(plan.skipped)}.` : '';
  if (!plan.eligible.length) return `Nothing can be deployed from that selection.${left}`;
  const proj = project!;
  const list = plan.eligible.map((c) => `${idRef(c.id)} ${c.title}`).join('; ');
  const asked = await confirmAction(
    proj,
    bulkKey(proj.id, plan.eligible),
    code,
    { subject: { project: proj.name, taskId: plan.eligible[0]!.id, taskTitle: `${plural(plan.eligible.length, 'task')} to prod` }, body: `Approve a prod deploy of ${plural(plan.eligible.length, 'task')}${force ? ' (forced)' : ''}: ${list}` },
    `deploy these ${plan.eligible.length} to prod`,
    'nothing was deployed.',
    undefined,
    via,
  );
  if (!asked.ok) {
    if (!asked.ask) return asked.message;
    return [`This sends ${plural(plan.eligible.length, 'task')} to prod on ${proj.name}, merged one by one: ${list}.${left}`, 'Have you checked them on their previews and is everything fine?', asked.line].join(' ');
  }
  const approval = proj.prodApproval === 'github_approval' ? await github.productionNeedsApproval(repoOf(proj)).catch(() => null) : false;
  for (const c of plan.eligible) {
    const task = (await getTask(c.id))!;
    await enqueueProd(proj, task, pulls.get(c.id)!, force, 'Queued to go live (bulk)');
  }
  if (out) { out.ids = plan.eligible.map((c) => c.id); out.seconds = Math.max(0, proj.prodWindowSeconds); }
  const secs = Math.max(0, proj.prodWindowSeconds);
  return (
    `Queued ${plural(plan.eligible.length, 'task')} for prod on ${proj.name}: ${list}.${left}` +
    ` They are merged one by one and production deploys once, about ${secs} seconds from now.` +
    (approval === true ? ' The deploy then waits once for your approval in the GitHub app.' : '') +
    ` I'll tell you when it's live.`
  );
}

// "Send back to update" for several tasks: each branch is updated from main and conflicts resolved.
export async function sendBackManyToUpdate(taskIds: number[], out?: BulkOutcome): Promise<string> {
  const done: number[] = [];
  const skipped: string[] = [];
  for (const id of [...new Set(taskIds)]) {
    try {
      await continueTask(id, UPDATE_FROM_MAIN_BRIEF);
      done.push(id);
    } catch (err) {
      skipped.push(`${idRef(id)}: ${(err as Error).message}`);
    }
  }
  if (out) { out.ids = done; out.skipped = skipped.map((x) => ({ id: Number(/^#(\d+)/.exec(x)?.[1]), reason: x.replace(/^#\d+: /, '') })); }
  return `${done.length ? `Sent ${plural(done.length, 'task')} back to update from the default branch: ${listIds(done)}.` : 'Nothing was sent back.'}${skipped.length ? ` Skipped: ${skipped.join('; ')}.` : ''}`;
}

export async function archiveMany(taskIds: number[], reason?: string | null, out?: BulkOutcome): Promise<string> {
  const done: number[] = [];
  const skipped: string[] = [];
  for (const id of [...new Set(taskIds)]) {
    try {
      await archiveTask(id, reason);
      done.push(id);
    } catch (err) {
      skipped.push(`${idRef(id)}: ${(err as Error).message}`);
    }
  }
  if (out) { out.ids = done; out.skipped = skipped.map((x) => ({ id: Number(/^#(\d+)/.exec(x)?.[1]), reason: x.replace(/^#\d+: /, '') })); }
  return `${done.length ? `Archived ${plural(done.length, 'task')}: ${listIds(done)}.` : 'Nothing was archived.'}${skipped.length ? ` Skipped: ${skipped.join('; ')}.` : ''}`;
}

// Takes a task out of its batch while the window is still open.
export async function removeFromProdBatch(taskId: number): Promise<string> {
  const { task, project } = await loadTask(taskId);
  if (task.state !== 'prod_queued') return 'That task is not queued for prod.';
  const batchId = (await trainRepo.liveMembers()).find((m) => m.taskId === task.id)?.batchId;
  if (batchId === undefined || !(await leaveTrain(trainRepo, task.id, Date.now()))) return 'Too late: its batch has already started, so it will deploy with the others.';
  const mates = (await trainView(batchId)).items;
  await updateTask(task.id, { state: task.previewUrl ? 'preview_ready' : 'pr_open', prodQueuedAt: null, prodForce: false, autoQueued: false, lastNote: 'Removed from the prod batch before it started' });
  for (const m of mates) await updateTask(m.taskId, { lastNote: 'Queued to go live' });
  return `Removed "${task.title}" from the prod batch. Nothing was merged.`;
}

const UPDATE_FROM_MAIN_BRIEF = 'Update this branch from the default branch and resolve any merge conflicts. Change nothing else.';
const listIds = (ids: number[]) => ids.map((i) => `${idRef(i)}`).join(', ');

// The three things processBatch needs for one or more tasks: update from main, wait for checks, merge.
function batchProcessDeps(project: Project, repo: github.Repo, branchOf: Map<number, string>, mergedIds: number[]): Parameters<typeof processBatch>[1] {
  return {
    updateBranch: async (t) => {
      const pr = await github.findTaskPull(repo, branchOf.get(t.id)!, t.prNumber);
      if (!pr || pr.state !== 'open') return { result: 'error', message: 'the pull request is not open any more' };
      const before = pr.headSha;
      // OP #718 (Q11): only a real conflict pulls main into the branch.
      if ((await github.hasConflicts(repo, pr.number)) === false) return { result: 'current' };
      const r = await github.mergeBranch(repo, branchOf.get(t.id)!, project.defaultBranch, `OpenPocket #${t.id}: merge ${project.defaultBranch} into ${branchOf.get(t.id)}`);
      if (r.result === 'conflict') return { result: 'conflict' };
      if (r.result === 'error') return { result: 'error', message: r.message };
      if (r.result === 'merged') await recordBranchUpdated(t.id, before);
      return { result: r.result === 'merged' ? 'updated' : 'current' };
    },
    checks: async (t, afterUpdate) => {
      const head = await github.headSha(repo, branchOf.get(t.id)!);
      if (!head) return { ok: false, reason: 'the branch is gone' };
      // Running checks are waited for (the train's cap, 15 minutes after our own update), never failed: at the
      // cap the task stays queued and rides the next train. Only failing checks leave it out.
      const startedAt = Date.now();
      const deadline = Date.now() + (afterUpdate ? 15 * 60_000 : Math.max(0, project.trainMaxWaitSeconds) * 1000);
      for (;;) {
        const c = await github.checks(repo, head);
        // The board shows what the train sees, not the result of the commit before the update.
        await updateTask(t.id, { checks: c.failed.length ? 'failed' : c.pending.length ? 'running' : 'passed', checksDetail: c.failed.join(', ') || null }).catch(() => undefined);
        if (c.failed.length && !t.force) return { ok: false, reason: c.failed.join(', ') };
        // After our own update the new head's run may not be listed yet: wait for it instead of merging past it.
        if (!c.failed.length && !t.force && waitForRunToAppear(afterUpdate, c.total, Date.now() - startedAt)) { await new Promise((r) => setTimeout(r, 10_000)); continue; }
        if (!c.pending.length || t.force) {
          const now = await github.headSha(repo, branchOf.get(t.id)!);
          return now && now !== head ? { ok: false, kind: 'changed', reason: 'a new commit was pushed while it waited for checks, so your approval no longer applies' } : { ok: true };
        }
        if (Date.now() >= deadline) return { ok: false, kind: 'pending', reason: `checks are still running (${c.pending.join(', ')})` };
        await new Promise((r) => setTimeout(r, 15_000));
      }
    },
    // The subject names every task merged so far in this batch, so the last
    // merge (the one that deploys) shows the whole batch in its run name.
    merge: async (t) => {
      const r = await github.mergePull(repo, t.prNumber, mergeSubject([...mergedIds, t.id], t.title, t.prNumber), await mergeTrailers(t.id, 'prod'));
      if (r.ok) mergedIds.push(t.id);
      return r;
    },
  };
}

// A task the batch could not merge: back to the owner (or, after a conflict, back to a session) with the reason.
async function handleProdSkip(project: Project, repo: github.Repo, t: Task, force: boolean, reason: string): Promise<void> {
  const projectId = project.id;
  // A conflict held it back after the owner confirmed: the shared rule sends it back and keeps the approval.
  if (isConflictSkip(reason)) {
    await sendBackForConflict(t, project, { force, reason });
    return;
  }
  await updateTask(t.id, { state: 'prod_skipped', prodQueuedAt: null, prodForce: false, resumeDeploy: null, lastNote: `Left out of the prod batch: ${reason}` });
  await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live', outcome: 'failed', detail: reason });
  await github.commentOnPull(repo, t.prNumber!, `OpenPocket left this out of the prod batch: ${reason}. Send it back to fix, then deploy again.`).catch(() => undefined);
  await announce({ projectId, taskId: t.id, kind: 'failed', status: 'Left out of the prod deploy', title: `${project.name}: ${t.title} left out of the prod deploy`, summary: 'It was left out of the prod deploy.', action: 'Send it back to fix.', body: `${reason}. Send it back to fix.`, link: t.prUrl }, true);
}

// True when merging this task starts no production deploy: planning tasks always, otherwise a PR whose files
// are notes that no deploy workflow's `paths:` filter watches (decideChange says "repo"). Unreadable: assume it deploys.
export async function mergeNeedsNoDeploy(repo: github.Repo, project: Project, task: Pick<Task, 'taskType' | 'prNumber' | 'previewUrl'>): Promise<boolean> {
  if (task.taskType === 'planning' || task.taskType === 'diagnosis') return true;
  if (!task.prNumber) return false;
  try {
    const files = (await github.pullFiles(repo, task.prNumber))?.map((f) => f.path);
    if (!files?.length) return false;
    return (await decideChange(repo, project, files, !!task.previewUrl))?.type === 'repo';
  } catch {
    return false;
  }
}

// The merged tasks of a batch: live now when nothing deploys, else "Going live" until the app's deploy reports.
async function afterBatchMerged(project: Project, repo: github.Repo, loaded: Task[], mergedIn: { task: BatchTask; sha: string | undefined }[]): Promise<{ awaitDeploy: boolean }> {
  const projectId = project.id;
  const result = { merged: mergedIn };
  if (!result.merged.length) return { awaitDeploy: false };

  const ids = result.merged.map((m) => m.task.id);
  // No pipeline: the merge is the whole deploy. Live now, nothing to wait for.
  forgetPipeline(`${repo.owner}/${repo.name}`);
  if (!(await detectPipeline(repo, project.defaultBranch))) {
    for (const m of result.merged) {
      const t = loaded.find((x) => x.id === m.task.id)!;
      await updateTask(t.id, { state: 'merged', prodQueuedAt: null, prodRunUrl: null, ...(m.sha ? { prodMergeSha: m.sha } : {}) });
      await setProdState({ ...t, state: 'merged', prodState: null }, project, 'live', null, { reset: true, quiet: true });
      await updateTask(t.id, { lastNote: 'Added to main. This project has nothing to put live, so that is the end.' });
      await github.deleteBranch(repo, t.branch).catch(() => undefined);
      await addRound({ taskId: t.id, kind: 'prod', brief: 'Went live (nothing to deploy)', outcome: 'deployed', detail: ids.length > 1 ? `Batch with ${listIds(ids.filter((i) => i !== t.id))}` : undefined });
      await announce({ projectId, taskId: t.id, kind: 'live', status: 'Done', title: `${project.name}: ${t.title} is done`, body: 'Added to main. This project has nothing to put live, so that is all.', link: t.prUrl ?? undefined, quietByDefault: true }, true);
    }
    return { awaitDeploy: false };
  }
  // A plan is a markdown file: merging is the whole deploy and no prod run will ever report it. Live now.
  const plans: typeof result.merged = [];
  for (const m of result.merged) {
    const lt = loaded.find((x) => x.id === m.task.id)!;
    // Only a plan is Live at once. Notes that look like they deploy nothing wait for the run (or its absence): reconcileProd.
    if (lt.taskType === 'planning' || lt.taskType === 'diagnosis') plans.push(m);
  }
  for (const m of plans) {
    const t = loaded.find((x) => x.id === m.task.id)!;
    await updateTask(t.id, { state: 'merged', prodQueuedAt: null, prodRunUrl: null, codeChanged: false, ...(m.sha ? { prodMergeSha: m.sha } : {}) });
    await setProdState({ ...t, state: 'merged', prodState: null }, project, 'live', null, { reset: true, quiet: true, keepQueue: result.merged.length > plans.length });
    await updateTask(t.id, { lastNote: t.taskType === 'planning' ? `The plan is on ${project.defaultBranch}${t.planPath ? ` at ${t.planPath}` : ''}. Nothing to put live.` : 'Nothing to put live (docs/plan only). Added to main.' });
    await github.deleteBranch(repo, t.branch).catch(() => undefined);
    await addRound({ taskId: t.id, kind: 'prod', brief: 'Merge plan to main', outcome: 'deployed', detail: ids.length > 1 ? `Batch with ${listIds(ids.filter((i) => i !== t.id))}` : undefined });
    await announce({ projectId, taskId: t.id, kind: 'live', status: 'Plan added', title: `${project.name}: ${t.title} is done`, summary: 'The plan is on main.', action: 'Nothing to do.', body: `The plan is on ${project.defaultBranch}${t.planPath ? ` at ${t.planPath}` : ''}. Nothing to put live.`, link: t.prUrl ?? undefined, quietByDefault: true }, true);
  }
  const deploying = result.merged.filter((m) => !plans.includes(m));
  if (!deploying.length) return { awaitDeploy: false };
  const final = (await github.headSha(repo, project.defaultBranch)) ?? deploying.at(-1)!.sha ?? '';
  for (const m of deploying) {
    const t = loaded.find((x) => x.id === m.task.id)!;
    await updateTask(t.id, {
      state: 'merged', prodQueuedAt: null, prodState: 'deploying', prodRunUrl: null, prodStateAt: null,
      lastNote: `Added to main; it goes live once for the batch ${listIds(ids)}`,
      ...(m.sha ? { prodMergeSha: m.sha } : {}), ...(final ? { deploySha: final } : {}),
    });
    await github.deleteBranch(repo, t.branch).catch(() => undefined);
    await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live', outcome: 'deployed', detail: ids.length > 1 ? `Batch with ${listIds(ids.filter((i) => i !== t.id))}` : undefined });
  }
  // Only the last merge's push should deploy: stop the pushes it superseded.
  await cancelSuperseded(repo, project.defaultBranch, final).catch((err) => console.error('cancelSuperseded failed', err));
  // The merge-time push can start a pull-request preview run for the merged branch: it builds for nothing.
  for (const m of deploying) {
    const t = loaded.find((x) => x.id === m.task.id)!;
    const stale = pointlessPrRuns(await github.unfinishedRuns(repo, t.branch).catch(() => []));
    for (const r of stale) await github.cancelRun(repo, r.id).catch(() => false);
  }
  return { awaitDeploy: true };
}

async function cancelSuperseded(repo: github.Repo, branch: string, final: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const runs = await github.unfinishedPushRuns(repo, 'deploy.yml', branch);
    for (const r of runs) if (r.sha !== final) await github.cancelRun(repo, r.id);
    if (attempt === 0) await new Promise((r) => setTimeout(r, 5_000)); // late-registered runs
  }
}

// This process's id: the lease on a train row says which instance is working on it.
const INSTANCE_ID = randomUUID().slice(0, 8);
const trainRepo = pgTrainRepo();

// Old `prod.timer` jobs (from before the train was durable) are drained here, for one release: the timer's only
// purpose was to make a project's batch leave, so it just wakes the project's open train. Never a lost timer: the
// handler always acts, on any instance. Remove with the legacy names (plan step D2).
registerHandler('prod.timer', async () => {
  for (const b of await trainRepo.nonFinal()) if (b.status === 'open') await enqueueTick(pgJobStore, b.id, Date.now());
});

// ---- the durable train (plan #368 part 4) -------------------------------------------------------------------
// Every project runs its prod trains from prod_batches rows. The `prod.batch` job calls tickBatch,
// which any instance can do; a lease says which one does. Nothing here lives in process memory.

const checkRead = async (m: Member): Promise<CheckRead> => {
  const t = await getTask(m.taskId);
  const project = t && (await getProject(t.projectId));
  if (!t || !project) return { state: 'closed', sha: null };
  const pr = await github.findTaskPull(repoOf(project), t.branch, m.prNumber);
  if (!pr || (pr.state === 'closed' && !pr.merged)) return { state: 'closed', sha: pr?.headSha ?? null };
  const c = await github.checks(repoOf(project), pr.headSha);
  if (c.failed.length && !m.force) return { state: 'fail', sha: pr.headSha, reason: c.failed.join(', ') };
  if (c.pending.length && !m.force) return { state: 'pending', sha: pr.headSha };
  return { state: 'pass', sha: pr.headSha };
};

// Merges one member: update from main, check, merge. A conflict or failing checks leave it out (the owner is told)
// and the train carries on. A PR that is already merged counts as merged, which makes a crash between the merge and
// the row update safe.
async function durableMerge(m: Member, batch: Batch): Promise<{ ok: true; sha: string | null } | { ok: false; reason: string; defer?: boolean }> {
  const project = await getProject(batch.projectId);
  const t = await getTask(m.taskId);
  if (!project || !t) return { ok: false, reason: 'the task is gone' };
  const repo = repoOf(project);
  const pr = await github.findTaskPull(repo, t.branch, m.prNumber);
  if (pr?.merged) return { ok: true, sha: pr.mergeSha };
  if (t.state !== 'prod_queued') return { ok: false, reason: 'it is no longer queued for prod' };
  if (t.autoQueued && autoDeployBlock(t)) { await cancelAutoDeploy(t, project); return { ok: false, reason: 'auto-deploy no longer applies' }; }
  if (m.approvedSha && pr && pr.headSha !== m.approvedSha) {
    await reapproveProd(t, project);
    return { ok: false, reason: 'a new commit was pushed after you approved' };
  }
  const mergedIds = (await trainRepo.members(batch.id)).filter((x) => x.state === 'merged').map((x) => x.taskId);
  const task: BatchTask = { id: t.id, title: t.title, prNumber: m.prNumber, force: m.force };
  const res = await heartbeat(batch.id, () => processBatch([task], batchProcessDeps(project, repo, new Map([[t.id, t.branch]]), mergedIds)));
  const wait = res.deferred[0];
  if (wait) return { ok: false, reason: wait.reason, defer: true };
  const skip = res.skipped[0];
  if (skip?.kind === 'changed') {
    await reapproveProd(t, project);
    return { ok: false, reason: skip.reason };
  }
  if (skip) {
    await handleProdSkip(project, repo, t, m.force, skip.reason);
    return { ok: false, reason: skip.reason };
  }
  return { ok: true, sha: res.merged[0]?.sha ?? null };
}

// A merge can wait for checks for minutes: keep the lease while it does.
async function heartbeat<T>(batchId: number, f: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => void trainRepo.extendLease(batchId, INSTANCE_ID, Date.now(), 60_000).catch(() => undefined), 20_000);
  try { return await f(); } finally { clearInterval(timer); }
}

// Merge the one that overlaps most with the others first (orderBatch), as the in-memory batch did.
async function durableOrder(members: Member[]): Promise<Member[]> {
  if (members.length < 2) return members;
  const t0 = await getTask(members[0]!.taskId);
  const project = t0 && (await getProject(t0.projectId));
  if (!project) return members;
  const files = new Map<number, string[]>();
  for (const m of members) files.set(m.taskId, ((await github.pullFiles(repoOf(project), m.prNumber).catch(() => null)) ?? []).map((f) => f.path));
  const ordered = orderBatch(members.map((m) => ({ ...m, id: m.taskId })), files);
  return ordered.map(({ id: _id, ...m }) => m as Member);
}

async function onTrainEvents(batch: Batch, events: TrainEvent[]): Promise<void> {
  const project = await getProject(batch.projectId);
  if (!project) return;
  for (const e of events) {
    if (e.type === 'left') {
      const t = await getTask(e.taskId);
      if (t?.state === 'prod_queued') {
        await updateTask(t.id, { state: t.previewUrl ? 'preview_ready' : 'pr_open', prodQueuedAt: null, prodForce: false, autoQueued: false, lastNote: `Left out of the prod train: ${e.reason}` });
        await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live', outcome: 'failed', detail: e.reason });
        await announce({ projectId: project.id, taskId: t.id, kind: 'failed', status: 'Left out of the prod deploy', title: `${project.name}: ${t.title} left out of the prod deploy`, summary: 'It was left out of the prod deploy.', action: 'Open it and deploy again.', body: `${e.reason}.`, link: t.prUrl }, true);
      }
    } else if (e.type === 'waiting_lock') {
      // One quiet line per task, replacing "goes live in 0 s": says what it waits for and that Release is there.
      const note = `${e.reason}. If it is stuck, use Release the prod lock in Going live.`;
      for (const id of e.taskIds) {
        const t = await getTask(id);
        if (t?.state === 'prod_queued' && t.lastNote !== note) await updateTask(t.id, { lastNote: note });
      }
    } else if (e.type === 'held') {
      // One quiet line when the train starts waiting, not one per look.
      const t = await getTask(e.taskId);
      const note = `Waiting for ${idRef(e.taskId)}'s checks, up to ${Math.round(project.trainMaxWaitSeconds / 60)} min`;
      if (t?.state === 'prod_queued' && t.lastNote !== note) {
        await updateTask(t.id, { lastNote: note });
        await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live', outcome: 'running', detail: `The prod train is waiting for this task's checks, up to ${Math.round(project.trainMaxWaitSeconds / 60)} minutes.` });
        await announce({ projectId: project.id, taskId: t.id, kind: 'info', status: 'Prod train waiting for checks', title: `${project.name}: ${t.title}: waiting for checks`, summary: 'The prod train is waiting for this task\'s checks.', action: 'Nothing to do; it goes if they pass.', body: `${note}.`, link: t.prUrl }, false);
      }
    } else if (e.type === 'carried') {
      // Checks still running at the cap: stays approved, rides the next train (made on demand), no new tap.
      const t = await getTask(e.taskId);
      if (t?.state === 'prod_queued') {
        const note = 'Checks did not finish in time. It stays approved and goes on the next train when they pass.';
        await updateTask(t.id, { lastNote: note });
        await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live', outcome: 'running', detail: note });
        await announce({ projectId: project.id, taskId: t.id, kind: 'info', status: 'Missed the prod train', title: `${project.name}: ${t.title}: missed the prod train`, summary: 'Its checks were still running when the train left.', action: 'Nothing to do; it goes on the next train if they pass.', body: note, link: t.prUrl }, false);
      }
      await enqueueTick(pgJobStore, e.batchId, Date.now() + 15_000);
    } else if (e.type === 'blocked') {
      const note = 'Waiting for an earlier deploy to finish. If it does not start soon, use Release the prod lock at the top of Going live.';
      for (const id of e.taskIds) {
        const t = await getTask(id);
        if (t?.state === 'prod_queued') await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live', outcome: 'running', detail: note });
      }
      await announce({ projectId: project.id, kind: 'waiting', status: 'Prod deploy is waiting', title: `${project.name}: the prod deploy is waiting for an earlier deploy`, summary: 'An earlier deploy has not finished, so this one has not started.', action: 'Check the run, or release the prod lock if nothing is running.', body: note }, true);
    } else if (e.type === 'stalled') {
      await announce({ projectId: project.id, kind: 'failed', status: 'Prod deploy not reported', title: `${project.name}: the prod deploy did not report`, summary: e.reason + '.', action: 'Check the deploy run, then re-run it or mark the tasks live.', body: `${e.reason}. The project's prod lock stays until the deploy is re-run or the tasks are marked live.` }, true);
    }
  }
  if (!events.some((e) => e.type === 'merged')) return;
  // The batch's merged tasks that are not yet marked: all of them, so a crash earlier in the batch is covered too.
  const repo = repoOf(project);
  const members = (await trainRepo.members(batch.id)).filter((m) => m.state === 'merged');
  const loaded = (await Promise.all(members.map((m) => getTask(m.taskId)))).filter((t): t is Task => !!t && t.state === 'prod_queued');
  const mergedOrder = events.filter((e): e is Extract<TrainEvent, { type: 'merged' }> => e.type === 'merged').map((e) => e.taskId);
  if (loaded.length) {
    const ids = members.map((m) => m.taskId);
    await announce(
      {
        projectId: project.id, taskId: ids.length === 1 ? ids[0] : undefined, kind: 'live', status: ids.length === 1 ? 'Going live' : `Going live: ${ids.length} tasks (${listIds(ids)})`,
        title: `${project.name}: ${plural(ids.length, 'task')} going live (${listIds(ids)})`,
        summary: `${plural(ids.length, 'task')} going live.`, action: 'Approve it in GitHub if asked.',
        body: `Going live in ${project.name}: ${loaded.map((t) => `${t.ref} ${t.title}`).join('; ')}.${mergedOrder.length > 1 ? ` Order, to avoid conflicts: ${listIds(mergedOrder)}.` : ''}`,
      },
      false,
    );
    await afterBatchMerged(project, repo, loaded, loaded.map((t) => ({ task: { id: t.id, title: t.title, prNumber: t.prNumber!, force: false }, sha: members.find((m) => m.taskId === t.id)?.mergeSha ?? undefined })));
  }
  // Nothing left that waits for a deploy report (no pipeline, or only plans): the batch is done now.
  const after = await Promise.all(members.map((m) => getTask(m.taskId)));
  if (!after.some((t) => t && t.state === 'merged' && t.prodState !== 'live' && t.prodState !== 'failed')) await finishTrainDeploy(trainRepo, batch.id, 'live', Date.now(), 'Nothing to deploy');
}

// The train does not leave while the app's prod workflow is queued, running or waiting for approval on the default
// branch (a hand merge, say): GitHub's concurrency group would queue it behind that run and the lock would not know.
async function durableProdRunBusy(b: Batch): Promise<boolean> {
  const project = await getProject(b.projectId);
  if (!project || process.env.OPENPOCKET_ENV === 'preview') return false;
  try { return (await github.unfinishedPushRuns(repoOf(project), 'deploy.yml', project.defaultBranch)).length > 0; }
  catch { return false; }
}

registerHandler('prod.batch', batchHandler(trainRepo, { now: () => Date.now(), checks: checkRead, merge: durableMerge, order: durableOrder, prodRunBusy: durableProdRunBusy, onEvents: onTrainEvents, deployDeadlineMs: async (b) => ((await getProject(b.projectId))?.trainDeployDeadlineSeconds ?? 1200) * 1000 }, INSTANCE_ID));

// The project's prod deploy reported its end: the batch that carried the task is done (or failed), the lock is
// free and the next open batch is looked at straight away.
async function durableDeployFinished(project: Project, taskId: number, next: 'live' | 'failed'): Promise<void> {
  const batches = await trainRepo.nonFinal();
  for (const b of batches.filter((x) => x.projectId === project.id && (x.status === 'deploying' || x.status === 'stalled'))) {
    if (!(await trainRepo.members(b.id)).some((m) => m.taskId === taskId && m.state === 'merged')) continue;
    await finishTrainDeploy(trainRepo, b.id, next, Date.now(), next === 'failed' ? 'The prod deploy failed' : undefined);
  }
  await wakeOpenBatch(project.id);
}

async function wakeOpenBatch(projectId: number): Promise<void> {
  const waiting = (await trainRepo.nonFinal()).find((x) => x.projectId === projectId && x.status === 'open');
  if (waiting) await enqueueTick(pgJobStore, waiting.id, Date.now());
}

// Every unfinished batch has a pending job. A lost or failed job is made again (same key, so
// never a second copy). Not a second copy of the transition: it only enqueues the same tick.
export async function ensureTrainJobs(): Promise<number> {
  const pending = await pendingJobKeys('prod.batch');
  let made = 0;
  for (const b of await trainRepo.nonFinal()) {
    if (b.status === 'stalled' || pending.has(batchJobKey(b.id))) continue;
    await enqueueTick(pgJobStore, b.id, Date.now());
    made++;
  }
  return made;
}


const RERUN_NOTE = 'The production deploy failed. Its failed jobs were re-run once';

// OP #647: the prod lock is released from what GitHub says, not only from a report. A deploying or stalled batch whose
// tasks have a verdict (read from the declared run by reconcileProd) is finished; a going-out feature whose run for the
// merge commit has ended is released as Live (or back to Building when the run failed). Runs every sweep.
export async function healProdLocks(): Promise<number> {
  if (config.isPreview) return 0;
  let healed = 0;
  for (const b of await trainRepo.nonFinal()) {
    if (b.status !== 'deploying' && b.status !== 'stalled') continue;
    try {
      const project = await getProject(b.projectId);
      if (!project) continue;
      const load = async () => (await Promise.all((await trainRepo.members(b.id)).filter((m) => m.state === 'merged').map((m) => getTask(m.taskId)))).filter((t): t is Task => !!t);
      for (const t of await load()) {
        if (t.state === 'merged' && t.prodState !== 'live' && t.prodState !== 'failed') await reconcileProd(t, project).catch((err) => console.error(`prod lock: reading the run of task ${t.id} failed`, err));
      }
      let outcome = batchOutcome(await load());
      let note = outcome === 'failed' ? 'The prod deploy failed' : undefined;
      // OP #659: the declared run for the batch's deploy commit is the verdict too, whatever the tasks say (one already
      // Live by another route, or never matched to the run). A finished green run frees the lock; the tasks follow.
      if (!outcome && b.deploySha) {
        const runs = await github.prodRuns(repoOf(project), project.defaultBranch, b.deploySha, project.contract?.prodWorkflow ?? undefined);
        const v = featureRunVerdict(pickRun(runs, b.deploySha, new Set(), null, true));
        if (v === 'live') { outcome = 'live'; note = 'The production run for the deploy commit finished green'; }
        else if (v === 'failed') { outcome = 'failed'; note = 'The prod deploy failed'; }
      }
      // A stalled batch with no production run active on GitHub is released after a grace period (see stalledReleasable).
      if (!outcome && b.status === 'stalled') {
        const ms = (project.trainDeployDeadlineSeconds ?? 1200) * 1000;
        const active = (await github.unfinishedPushRuns(repoOf(project), project.contract?.prodWorkflow ?? 'deploy.yml', project.defaultBranch)).length;
        if (stalledReleasable({ mergedAt: b.mergedAt, deadlineMs: ms, now: Date.now(), activeRuns: active })) {
          outcome = 'failed';
          note = 'No deploy report and no production run active on GitHub; the lock was released by itself. Its tasks are not confirmed live.';
        }
      }
      if (outcome && await finishTrainDeploy(trainRepo, b.id, outcome, Date.now(), note)) {
        healed++;
        await wakeOpenBatch(b.projectId);
      }
    } catch (err) { console.error(`prod lock: batch ${b.id} could not be checked`, err); }
  }
  for (const r of await goingOutReleases()) {
    try {
      const project = await getProject(r.projectId);
      if (!project) continue;
      const repo = repoOf(project);
      const wf = project.contract?.prodWorkflow ?? undefined;
      let run: Awaited<ReturnType<typeof pickRun>> = null;
      let later: { status: string; conclusion: string | null; failedJob?: string } | null = null;
      if (r.deploySha) {
        const runs = await github.prodRuns(repo, project.defaultBranch, r.deploySha, wf);
        run = pickRun(runs, r.deploySha, new Set(), null, true);
        // A run cancelled by a newer push (or no run of its own) is followed to the newest later run that contains the commit.
        if (!run || (run.status === 'completed' && run.conclusion === 'cancelled')) {
          const after = runs.filter((x) => x.headSha !== r.deploySha && (!run || Date.parse(latestStart(x)) >= Date.parse(latestStart(run))))
            .sort((a, b) => Date.parse(latestStart(b)) - Date.parse(latestStart(a)));
          for (const x of after.slice(0, 5)) {
            if (await github.contains(repo, r.deploySha, x.headSha).catch(() => false)) { later = { status: x.status, conclusion: x.conclusion, failedJob: x.failedJob }; break; }
          }
        }
      }
      const active = (await github.unfinishedPushRuns(repo, wf ?? 'deploy.yml', project.defaultBranch)).length;
      const commitRuns = !run && !later && r.deploySha ? (await github.runsForSha(repo, r.deploySha).catch(() => null))?.length ?? null : null;
      const d = goingOutDecision({ deploySha: r.deploySha, goingOutAt: r.goingOutAt ? Date.parse(r.goingOutAt) : null, now: Date.now(), run: run ? { status: run.status, conclusion: run.conclusion, failedJob: run.failedJob } : null, later, activeRuns: active, commitRuns });
      if (d.action === 'wait') {
        // OP #669: say what the feature waits for (GitHub approval, a deploy before it, running) from the run, like a task.
        const ps = !run ? (active > 0 ? 'queued' : 'deploying') : run.status === 'waiting' ? 'approval' : run.status === 'queued' ? 'queued' : 'deploying';
        if (r.prodState !== ps) await updateFeature(r.id, { prodState: ps });
      } else if (d.action === 'live') { await releaseLive(r.id); healed++; }
      else if (d.action === 'nothing') {
        await addFeatureEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: d.note });
        await releaseLive(r.id); healed++;
      }
      else if (d.action === 'failed' && run && run.conclusion === 'failure' && !(await listFeatureEvents(r.id)).some((e) => e.body?.startsWith(RERUN_NOTE))) {
        // OP #669: a failed deploy gets one automatic re-run of its failed jobs (hiccups); the feature stays out and the sweep reads the new attempt.
        if (await github.rerunFailedJobs(repo, run.id).catch(() => false)) {
          await addFeatureEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: `${RERUN_NOTE} (${run.url}). If it fails again the feature is sent back to Building.` });
        } else {
          await updateFeature(r.id, { state: 'open', prodState: 'failed', goingOutAt: null });
          await addFeatureEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: `${d.note} (${run.url}) The prod lock was released. Look at the run, then send the feature on again.` });
          healed++;
        }
      } else if (d.action === 'failed') {
        await updateFeature(r.id, { state: 'open', prodState: 'failed', goingOutAt: null });
        await addFeatureEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: `${d.note}${run?.url ? ` (${run.url})` : ''} The prod lock was released. Look at the run, then send the feature on again.` });
        await startWaitingFeatures(r.projectId);
        healed++;
      } else if (d.action === 'release') {
        await updateFeature(r.id, { state: 'open', goingOutAt: null, ...(r.deploySha ? {} : { prodState: null }) });
        await addFeatureEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: d.note });
        await startWaitingFeatures(r.projectId);
        healed++;
      }
    } catch (err) { console.error(`prod lock: feature ${r.id} could not be checked`, err); }
  }
  // OP #669: features that asked to go out and are waiting (checks, an earlier feature) are sent on by the sweep too.
  for (const projectId of await projectsWithQueuedReleases()) {
    try { if ((await startWaitingFeatures(projectId)).length) healed++; } catch (err) { console.error(`prod lock: queue of project ${projectId} could not start`, err); }
  }
  // OP #757: a feature that is ready to go out gets main brought in early when main changed files it also changes.
  for (const projectId of await projectsWithOpenReleases()) {
    try { if ((await bringInForReady(projectId)).length) healed++; } catch (err) { console.error(`bring in main: project ${projectId} could not be checked`, err); }
  }
  return healed;
}

async function actorLabel(userId: number | null): Promise<string> {
  if (userId === null) return 'Someone';
  const { rows } = await pool.query('SELECT name, login FROM users WHERE id = $1', [userId]);
  return (rows[0]?.name as string | undefined) || (rows[0]?.login as string | undefined) || `User ${userId}`;
}

// "Release the prod lock": for whoever can approve on the project (the caller checks the role). Reads GitHub first and
// refuses while a production run is active, so a tap can never start a second deploy. History says who tapped it.
export async function releaseProdLock(projectId: number, userId: number | null): Promise<string> {
  const project = await getProject(projectId);
  if (!project) throw new Error(`There's no project with id ${projectId}.`);
  await healProdLocks();
  const batches = (await trainRepo.nonFinal()).filter((b) => b.projectId === projectId && (b.status === 'deploying' || b.status === 'stalled'));
  let active = 0;
  if (!config.isPreview) {
    active = (await github.unfinishedPushRuns(repoOf(project), project.contract?.prodWorkflow ?? 'deploy.yml', project.defaultBranch)).length;
  }
  const blocker = releaseLockBlocker({ held: batches.length > 0, activeRuns: active });
  if (blocker) return blocker;
  const who = await actorLabel(userId);
  const line = lockReleasedLine(who);
  const freed: string[] = [];
  for (const b of batches) {
    const merged = (await trainRepo.members(b.id)).filter((m) => m.state === 'merged');
    if (await finishTrainDeploy(trainRepo, b.id, 'failed', Date.now(), `Released by ${who}`)) {
      for (const m of merged) await addRound({ taskId: m.taskId, kind: 'prod', brief: line, outcome: 'done' });
      freed.push(`the batch with ${merged.map((m) => `${idRef(m.taskId)}`).join(', ') || 'no tasks'}`);
    }
  }
  await wakeOpenBatch(projectId);
  return `Released the prod lock (${freed.join(' and ')}). ${line}`;
}

// New commits since the owner approved: it leaves the queue and needs approving again.
async function reapproveProd(t: Task, project: Project): Promise<void> {
  await updateTask(t.id, { state: t.previewUrl ? 'preview_ready' : 'pr_open', prodQueuedAt: null, prodApprovedSha: null, prodForce: false, autoQueued: false, resumeDeploy: null, lastNote: REAPPROVE_NOTE });
  await addRound({ taskId: t.id, kind: 'prod', brief: 'Go live', outcome: 'failed', detail: REAPPROVE_NOTE });
  await announce({ projectId: project.id, taskId: t.id, kind: 'failed', status: 'Approve the deploy again', title: `${project.name}: ${t.title} needs approving again`, summary: 'There are new commits since you approved the deploy, so it was not deployed.', action: 'Check the preview, then approve it again.', body: REAPPROVE_NOTE, link: t.prUrl }, true);
}

// Durable train: a queued task must be on a live member row. New commits since the approval send it back.
async function repairDurableTask(t: Task, project: Project): Promise<boolean> {
  if (!t.prNumber) {
    await updateTask(t.id, { state: 'pr_open', prodQueuedAt: null, prodForce: false, autoQueued: false, lastNote: 'Back to Ready: it was queued for prod but had no pull request to merge. Deploy again.' });
    return true;
  }
  const headNow = await github.headSha(repoOf(project), t.branch).catch(() => null);
  const onTrain = (await trainRepo.liveMembers()).find((m) => m.taskId === t.id);
  if (t.prodApprovedSha && headNow && headNow !== t.prodApprovedSha) {
    if (onTrain) await leaveTrain(trainRepo, t.id, Date.now());
    await reapproveProd(t, project);
    return true;
  }
  if (onTrain) return false;
  await requeueProd(project, t);
  await updateTask(t.id, { prodQueuedAt: new Date(), lastNote: 'Queued to go live again: it was on no train, so a new one was started' });
  return true;
}

// The invariant (plan #368): every prod_queued task has exactly one live member row, and every live row belongs to a
// prod_queued task. Logs every difference; the stuck net's quiet retry repairs the missing rows.
export async function checkProdInvariant(): Promise<number> {
  const queued = await tasksQueuedForProd();
  const rows = await trainRepo.liveMembers();
  const diffs = diffTrain({ queuedTasks: queued.map((t) => ({ id: t.id, projectId: t.projectId })), rows: rows.map((r) => ({ taskId: r.taskId, batchId: r.batchId })) });
  for (const d of diffs) console.warn(`prod train invariant: ${d}`);
  return diffs.length;
}

// OP #660: Close on a finished plan or diagnosis: merge its pull request (a document only, nothing deploys)
// and mark the task done right here, not through a webhook. Open plan questions need `confirmOpen`.
async function mergeAndClose(task: Task, project: Project, pr: { number: number }, confirmOpen: boolean): Promise<string> {
  const repo = repoOf(project);
  const open = task.taskType === 'planning' ? openQuestions(task) : 0;
  // OP #714: into the task's feature branch with a merge commit, never into the default branch. The document reaches main with the feature.
  const rel = (await releaseOfTask(task.id)) ?? (await featureFor(task.id, null, project.userId, await featureDeps()));
  const actor = { userId: project.userId, member: { userId: project.userId, agent: false, role: 'owner' as const, riskLimit: null, kinds: null, legs: null, canOverride: true } };
  const a = await approveIntoFeature(task.id, actor, await featureDeps(), undefined);
  if (!a.ok) throw new Error(a.reason);
  const featureLabel = `feature #${rel.number}`;
  await takeFollowups(task.id);
  await dropQueued(task.id);
  await updateTask(task.id, { state: 'merged', prodQueuedAt: null, prodRunUrl: null, codeChanged: false, ...(a.sha ? { prodMergeSha: a.sha } : {}) });
  await setProdState({ ...task, state: 'merged', prodState: null }, project, 'live', null, { reset: true, quiet: true });
  const what = task.taskType === 'planning' ? 'plan' : 'findings';
  await updateTask(task.id, { lastNote: `The ${what} ${task.taskType === 'planning' ? 'is' : 'are'} merged into ${featureLabel} (${rel.branch})${task.planPath ? ` at ${task.planPath}` : ''}. It reaches ${project.defaultBranch} when the feature does. Nothing to put live.${open ? ` Merged with ${open} open question${open === 1 ? '' : 's'}: the assumed defaults stand.` : ''}` });
  await github.deleteBranch(repo, task.branch).catch(() => undefined);
  await addRound({ taskId: task.id, kind: 'prod', brief: `Merge ${what} into ${featureLabel} and close`, outcome: 'deployed', detail: open ? `Merged with ${open} open question${open === 1 ? '' : 's'} (confirmed)` : undefined });
  await announce({ projectId: project.id, taskId: task.id, kind: 'live', status: task.taskType === 'planning' ? 'Plan added' : 'Findings added', title: `${project.name}: ${task.title} is done`, summary: `The ${what} is in ${featureLabel}.`, action: 'Nothing to do.', body: `The ${what} is on ${rel.branch}. Nothing to put live.`, link: task.prUrl ?? undefined, quietByDefault: true }, true);
  return `Merged pull request #${pr.number} into ${featureLabel} (${rel.branch}) and marked "${task.title}" done.${open ? ` ${open} open question${open === 1 ? ' was' : 's were'} left to their assumed defaults.` : ''} Nothing reached ${project.defaultBranch}; it does when the feature merges.`;
}

// Closes the task's pull request WITHOUT merging, whatever it contains, except a finished plan or diagnosis:
// its pull request only adds a document, so Close merges it and marks the task done (OP #660).
// A running session is stopped first. The branch is kept, so the PR can be
// reopened. Closing the PR is what makes the app's pipeline delete the
// task's preview. Never merges or deploys.
export async function closeTask(taskId: number, confirmOpen = false): Promise<string> {
  const { task, project } = await loadTask(taskId);
  const repo = repoOf(project);
  const pr = await github.findPull(repo, task.branch);
  if ((task.taskType === 'planning' || task.taskType === 'diagnosis') && pr && !['backlog', 'awaiting'].includes(task.state)) {
    // Only a finished one merges; running, failed checks or no open PR keep the plain close.
    const merge = mergeCloseBlocker(task, pr, confirmOpen);
    if (merge === null && pr.state === 'open') return mergeAndClose(task, project, pr, confirmOpen);
    if (merge?.startsWith('needs_confirm:')) throw new Error(merge);
  }
  const blocked = closeBlocker(task, pr);
  if (blocked) throw new Error(blocked);
  let stopped = false;
  if (task.runActive) {
    const run = await github.findRun(repo, WORKFLOW_FILE, task.id);
    if (run && run.status !== 'completed') stopped = await github.cancelRun(repo, run.id);
  }
  await takeFollowups(task.id);
  await dropQueued(task.id);
  if (pr && pr.state === 'open') {
    if (!(await github.closePull(repo, pr.number))) throw new Error("GitHub wouldn't close the pull request.");
    await github.commentOnPull(repo, pr.number, 'Closed from OpenPocket without merging. The branch is kept, so this can be reopened.').catch(() => undefined);
  }
  if (task.state === 'backlog' && task.backlogPrevState) throw new Error(`${task.ref} is parked in the backlog with its work. Bring it back first, or archive it.`);
  if (task.state === 'backlog') {
    await updateTask(task.id, { state: 'closed', lastNote: 'Removed from the backlog, never started' });
    await detachClosedTask(task.id);
    await addRound({ taskId: task.id, kind: 'close', brief: 'Removed from the backlog without starting', outcome: 'stopped' });
    return `Removed "${task.title}" from the backlog. Nothing was run or deployed.`;
  }
  if (task.state === 'awaiting' && !task.schedulePrevState) {
    await updateTask(task.id, { state: 'closed', lastNote: 'Closed while awaiting, never started', depBlock: null });
    await detachClosedTask(task.id);
    await addRound({ taskId: task.id, kind: 'close', brief: 'Closed without starting', outcome: 'stopped', detail: `Was waiting for ${depsText(task.dependsOn)}` });
    return `Closed "${task.title}" without starting it. Nothing was run or deployed.`;
  }
  await updateTask(task.id, { state: 'closed', lastNote: 'Pull request closed without merging; branch kept', runActive: false, schedulePrevState: null, scheduleInstruction: null });
  await detachClosedTask(task.id);
  await addRound({ taskId: task.id, kind: 'close', brief: 'Closed without merging', outcome: 'stopped', detail: `Branch ${task.branch} kept` });
  return (
    `Closed "${task.title}"${pr ? ` (pull request #${pr.number})` : ''} without merging` +
    `${stopped ? ', after stopping the running session' : ''}. Nothing was deployed and the branch ${task.branch} is kept.` +
    `${pr ? ' Its preview is removed.' : ''}`
  );
}

// Closed tasks are a known state, not "needs action". A closed PR that GitHub says was merged is
// merged (and goes through the deploy check); one closed without merging is archived, recoverable.
// Runs once at start (cleans up existing tasks) and on every sweep.
export async function archiveClosedTasks(): Promise<number[]> {
  const out: number[] = [];
  const all = await listTasks({ limit: 5000 });
  for (const t of all) {
    if (!shouldAutoArchiveClosed(t)) continue;
    try {
      const project = await getProject(t.projectId);
      const pr = project && t.prNumber ? await github.findPull(repoOf(project), t.branch) : null;
      if (pr && project && mergedIntoOtherBranch(pr, project.defaultBranch)) continue; // merged into its feature: not a closed task
      if (pr?.merged) {
        await updateTask(t.id, { state: 'merged' });
        await refresh(t.id);
        out.push(t.id);
        continue;
      }
      if (pr && pr.state === 'open') continue; // reopened: refresh will pick it up
      await setArchive(t.id, 'archived', CLOSED_UNMERGED_REASON);
      await addRound({ taskId: t.id, kind: 'archive', brief: `Closed automatically: ${CLOSED_UNMERGED_REASON}`, outcome: 'done', detail: `Reason: ${CLOSED_UNMERGED_REASON}` });
      out.push(t.id);
    } catch (err) {
      console.error(`auto-archive of closed task ${t.id} failed`, err);
    }
  }
  return out;
}

export async function archiveTask(taskId: number, reason?: string | null): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error('Not found');
  const blocked = archiveBlocker(task);
  if (blocked) throw new Error(blocked);
  const warn = mergedNotLive(task);
  const why = reason?.trim().slice(0, 500) || null;
  await setArchive(taskId, 'archived', why);
  await detachClosedTask(taskId);
  const details = [
    why && `Reason: ${why}`,
    warn && `Archived while merged but not live in production yet (${task.prodState ?? 'deploying'})`,
  ].filter(Boolean).join('\n');
  await addRound({
    taskId, kind: 'archive', brief: 'Archived by you', outcome: 'done',
    ...(details ? { detail: details } : {}),
  });
  return warn
    ? `Archived ${idRef(taskId)}${why ? ` (${why})` : ''}. Careful: ${MERGED_NOT_LIVE.replace(' Archive anyway?', '')} It keeps its stage and is marked Live in the archive when the deploy lands; unarchive_task brings it back.`
    : `Archived ${idRef(taskId)}${why ? ` (${why})` : ''}.`;
}

export async function unarchiveTask(taskId: number): Promise<string> {
  if (!(await getTask(taskId))) throw new Error('Not found');
  await setArchive(taskId, 'active');
  await addRound({ taskId, kind: 'unarchive', brief: 'Unarchived by you', outcome: 'done' });
  return `${idRef(taskId)} is back in Active.`;
}

// OP #534: the PR carries the task's preview setting as one label, so the pipeline builds a preview only for
// preview tasks (and always for them). Set only when it changes; best effort, no label = the pipeline's file rule.
async function syncPreviewLabel(task: Task, project: Project, prNumber: number): Promise<void> {
  const ch = labelChange(task.previewLabel, previewLabelFor(task.needsPreview));
  if (!ch || config.isPreview) return;
  const repo = repoOf(project);
  const added = ch.add ? await github.addPullLabel(repo, prNumber, ch.add).catch(() => false) : true;
  if (ch.remove) await github.removePullLabel(repo, prNumber, ch.remove).catch(() => false);
  if (added) await updateTask(task.id, { previewLabel: ch.add });
}

// OP #723: the PR carries how much the pipeline checks, decided by size (checkplan.ts). Best effort; no label = the pipeline's own rules (full).
async function syncChecksLabel(task: Task, project: Project, prNumber: number, files: { path: string; add: number; del: number }[]): Promise<void> {
  if (config.isPreview) return;
  const s = (await getSettings(project.id).catch(() => null)) ?? defaultSettings();
  const plan = planChecks({ files, kind: task.kind, also: task.changeAlso, maxFiles: Number(s.checks_small_files), maxLines: Number(s.checks_small_lines), enabled: s.checks_by_size === true });
  const repo = repoOf(project);
  const have = await github.pullLabels(repo, prNumber).catch(() => null);
  if (!have) return;
  const ch = checkLabelChange(have, plan.level);
  if (!ch) return;
  if (ch.add) await github.addPullLabel(repo, prNumber, ch.add).catch(() => false);
  for (const l of ch.remove) await github.removePullLabel(repo, prNumber, l).catch(() => false);
}

// The owner's one-tap preview switch on the task (web, MCP `set_task_preview`). `choice` null goes back to the guess.
// Turning it on for a PR asks the pipeline for a preview of the head (the label event); off stops building one.
export async function setPreviewChoice(taskId: number, choice: boolean | null): Promise<string> {
  const { task, project } = await loadTask(taskId);
  if (task.taskType === 'planning' && choice) return 'A planning task has no preview: the plan document is what you review.';
  const needs = needsPreview({ files: null, kind: task.kind, taskType: task.taskType, chosenKind: task.kindSource === 'chosen', choice }) ?? task.previewGuess ?? task.needsPreview;
  await updateTask(task.id, { previewChoice: choice, needsPreview: needs });
  const text = previewSettingText(choice, task.previewGuess);
  await addRound({ taskId: task.id, kind: 'kind', brief: `${text}.`, outcome: 'done' });
  if (task.prNumber && !['merged', 'closed'].includes(task.state)) await syncPreviewLabel({ ...task, needsPreview: needs }, project, task.prNumber);
  const what = needs === true ? (task.prNumber ? 'The preview of the latest commit is being built.' : 'Every round that changes code gets a fresh preview.') : needs === false ? 'No preview is built for it; it is ready once the checks pass.' : 'It follows the guess once the files are known.';
  return `${task.ref} ${text}. ${what}`;
}

export async function previewReady(task: Task, urlIn: string, sha?: string | null): Promise<void> {
  let url = urlIn;
  const project = (await getProject(task.projectId))!;
  // OP #534: which commit this preview shows. The report's sha, else the PR's head now (the newest push cancels older previews).
  const builtFrom = sha ?? (task.branch && !config.isPreview ? await github.headSha(repoOf(project), task.branch).catch(() => null) : null) ?? task.headSha;
  if (!project.hasPreview) await updateProject(project.id, { hasPreview: true });
  const first = !task.previewUrl;
  // A new version of an existing preview is announced once, when the task settles in Ready for you (see settleNotice).
  const quiet = !first;
  // Nothing to look at in the preview (docs, repo or workflow changes only): say review, not preview.
  const review = task.codeChanged === false || task.changeType === 'repo' || task.changeType === 'pipeline';
  // OP #800: a new build gets a new cache-bust; the same build reported again (a toggle, a route rewrite) keeps its rev (linkRev is left alone).
  const newBuild = !builtFrom || task.previewSha !== builtFrom;
  const rev = Date.now().toString(36);
  // OP #799: the report fills the version's route target; the task's link is the fixed address (the same through a toggle). Without the preview domain, or for an address of no known provider, the reported link stays.
  const reported = url;
  url = (await routeForReport(task, reported, { vercelBypass: vercelBypassFor })) ?? reported;
  await updateTask(task.id, { state: task.state === 'stopped' ? undefined : 'preview_ready', previewUrl: url, ...(newBuild ? { linkRev: rev } : {}), lastNote: 'Preview deployed', notifiedAt: new Date(), ...(builtFrom ? { previewSha: builtFrom } : {}) });
  await noteLatestWork(task.id, { previewUrl: url });
  // The preview is up: read the checks again now, so the stage never stays on Checking after the work is done.
  // Always, not only when the in-memory copy says running: it can be stale. The callback is sent while its own run is
  // still in progress, so this read can still say running; then one more read after the run has had time to end.
  const read = await reconcileChecks(task.id).catch((err) => { console.error(`checks reconcile of task ${task.id} failed`, err); return 'skipped' as const; });
  if (recheckAfterPreview(read)) {
    setTimeout(() => { refresh(task.id).catch((err) => console.error(`delayed checks read of task ${task.id} failed`, err)); }, PREVIEW_RECHECK_MS).unref?.();
  }
  await announce(
    {
      projectId: task.projectId,
      taskId: task.id,
      kind: first ? 'preview' : 'update',
      status: review ? 'Ready to review' : first ? 'Preview ready' : 'Preview updated',
      title: first ? `${task.projectName}: ${task.title} is ready` : `${task.projectName}: ${task.title} updated`,
      summary: review ? 'It is ready to review. There is nothing to preview.' : first ? 'The preview is ready.' : 'The preview has a new version.', action: task.kind && isHeavy({ kind: task.kind, kindAlso: [] }) ? kindAction(task.kind, '') : review ? 'Review the pull request, then deploy.' : first ? 'Check the preview, then deploy.' : 'Check it again, then deploy.',
      body: review ? 'The pull request is ready to review.' : first ? 'The preview is deployed and ready to review.' : 'A new version of the preview is deployed.',
      link: review ? task.reviewUrl ?? task.prUrl ?? url : cacheBust(withPreviewPath(url, task.previewPath ?? null), rev) ?? url,
    },
    !quiet,
  );
}


// The PR was merged (the train, the web button or by hand on GitHub) and GitHub said so: the card is
// Deploying from this moment, with the merge commit as the sha its deploy is judged by. Idempotent.
// Live comes from the deploy report or reconcileProd for that sha (or a descendant), or at once when
// the project has no pipeline.
export async function markMergedByEvent(taskId: number, prNumber: number, mergeSha: string | null, mergedAt?: string | null): Promise<void> {
  const task = await getTask(taskId);
  if (!task || task.state === 'merged' || task.state === 'closed') return;
  const project = (await getProject(task.projectId))!;
  const repo = repoOf(project);
  forgetPipeline(`${repo.owner}/${repo.name}`);
  const noPipeline = !(await detectPipeline(repo, project.defaultBranch));
  const noDeploy = !noPipeline && await mergeNeedsNoDeploy(repo, project, { ...task, prNumber });
  await updateTask(task.id, {
    state: 'merged',
    prNumber,
    prodQueuedAt: null,
    ...(mergeSha ? { deploySha: mergeSha, prodMergeSha: mergeSha } : {}),
    prodState: noPipeline || noDeploy ? 'live' : 'deploying',
    // The merge time, not the handling time, and never moved once stamped (the train may have written it).
    prodStateAt: task.prodStateAt ? new Date(task.prodStateAt) : (mergedAt && !Number.isNaN(Date.parse(mergedAt)) ? new Date(mergedAt) : new Date()),
    ...(noDeploy ? { codeChanged: false } : {}),
    lastNote: noPipeline ? 'Added to main. This project has nothing to put live, so that is the end.' : noDeploy ? 'Nothing to put live (docs/plan only). Added to main.' : PROD_NOTE.deploying(null),
  });
}

// --- Merged is not live ------------------------------------------------------

export const staleStagingNote = (t: Pick<Task, 'state' | 'prodState' | 'lastNote'>): boolean =>
  t.state === 'merged' && t.prodState === 'live' && /^(Live on staging|The staging deploy)/.test(t.lastNote ?? '');

const PROD_NOTE: Record<ProdState, (url: string | null) => string> = {
  deploying: () => 'Merged; production is deploying, not live yet',
  checking: () => 'Merged; the production run is still in its tests, not deploying yet',
  approval: () => 'Waiting for GitHub approval of the production deploy',
  schema: () => 'Waiting for a database change on production',
  failed: (u) => (u ? `The production deploy failed: ${u}` : 'No production deploy run was found for the merge commit on GitHub, so it is not confirmed live. Check the repo\'s Actions tab, or Mark as live if it is.'),
  live: () => 'Live on production',
};

// The one place a merged task's production stage changes, from the app's
// webhook or from reading GitHub's runs: whichever comes first announces it,
// the other finds nothing to change.
export async function setProdState(task: Task, project: Project, next: ProdState, runUrl: string | null, opts: { reset?: boolean; quiet?: boolean; keepQueue?: boolean } = {}): Promise<void> {
  const url = runUrl ?? task.prodRunUrl;
  if (task.prodState === next && !opts.reset) {
    if (runUrl && runUrl !== task.prodRunUrl) await updateTask(task.id, { prodRunUrl: runUrl });
    // The verdict always releases the lock, also when the task was already marked (a missed release is how a batch wedged).
    if ((next === 'live' || next === 'failed') && !opts.keepQueue) await durableDeployFinished(project, task.id, next);
    return;
  }
  await updateTask(task.id, {
    prodState: next,
    prodRunUrl: url,
    lastNote: PROD_NOTE[next](url),
    ...(opts.reset ? { prodStateAt: new Date() } : {}),
  });
  // The project's next batch may go once this deploy has a verdict.
  if ((next === 'live' || next === 'failed') && !opts.keepQueue) {
    await durableDeployFinished(project, task.id, next);
  }
  if (next === 'live') await announceLive(project, task.id);
  // OP #552: a database task is on main now, so main's schema goes onto the shared preview data (a no-op without one).
  if (next === 'live' && needsOwnDatabase({ kind: task.kind, changeType: task.changeType })) void queueSharedMigrate(project.id).catch((err: Error) => console.error('preview data migrate', err.message));
  if (opts.quiet) return;
  const who = { projectId: project.id, taskId: task.id };
  if (next === 'approval') {
    await announce({ ...who, kind: 'waiting', status: 'Needs approving in GitHub', title: `${project.name}: ${task.title} needs approving in GitHub`, summary: 'The production deploy is waiting for your approval.', action: 'Approve it in GitHub.', body: 'The production deploy is waiting for approval in GitHub (environment production). Nothing is live until you approve it.', link: url }, true);
  } else if (next === 'live') {
    await announce({ ...who, kind: 'live', status: 'Live in production', title: `${project.name}: ${task.title} is live`, summary: 'It is live in production.', action: 'Nothing to do.', body: 'It is deployed to production.', link: url, pushClass: 'live' }, true);
  } else if (next === 'failed' && !task.manual) {
    await announce({ ...who, kind: 'failed', status: 'Deploy failed', title: `${project.name}: the production deploy of ${task.title} failed`, summary: 'The production deploy failed, so it is not live.', action: task.failure?.rerun ? 'Re-run the failed jobs.' : 'Open the run to see why.', body: task.failure?.reason ? `${task.failure.reason}. It is not live.${task.failure.rerun ? '' : ' The run log has the detail.'}` : 'The pipeline stopped, so it is not live. The run log says why.', link: url }, true);
  }
}

// The fallback to the webhook: GitHub's real run state for the merge commit.
// Stages never go stale if a report was missed, and "Waiting for approval",
// which no webhook can report (the job has not started), is found here.
const settleLast = new Map<number, number>();
// Lists call this first: merged-not-live and queued-for-prod tasks are read from GitHub like task_status
// does, so the board never shows Deploying for something that is already live. True = re-list.
export const settleProdTasks = (tasks: Task[]): Promise<boolean> => settleProd(tasks, refresh, settleLast);

// The background sweep does what `GET /tasks` used to do inline (OP #731): clear run flags GitHub contradicts and read
// merged-not-live tasks from GitHub, so reading the board never waits on GitHub. Returns how many tasks it looked at.
export async function settleProdSweep(): Promise<number> {
  if (config.isPreview) return 0;
  const tasks = await listTasks({ activeOnly: true, limit: 500 });
  for (const t of tasks.filter((x) => x.runActive)) await reconcileRun(t.id).catch(() => false);
  await settleProdTasks(tasks);
  return tasks.length;
}

// Returns a short reason when no run was matched (stored in the event log, shown by task_status); nothing when it settled.
export async function reconcileProd(task: Task, project: Project): Promise<string | void> {
  // The owner has a step to do (tapping Done starts it again by itself). Only a successful run, such
  // as a re-run of the failed jobs in GitHub, overrides that.
  const repo = repoOf(project);
  let sha = task.deploySha;
  if (!sha) {
    sha = (await github.findPull(repo, task.branch).catch(() => null))?.mergeSha ?? null;
    if (!sha) return 'no merge sha known';
    await updateTask(task.id, { deploySha: sha });
  }
  const runs = await github.prodRuns(repo, project.defaultBranch, sha, project.contract?.prodWorkflow ?? undefined);
  // Re-runs from the branch carry the merge commit if their commit contains it.
  const descends = new Set<number>();
  // Later push runs of main count too when they succeeded: the code went live through them
  // although this task's own deploy failed.
  // Never stopped by a failure or a database wait: the task's own run counts whatever its start time.
  const untouched = !task.prodState || task.prodState === 'deploying' || task.prodState === 'checking';
  const others = laterRunsToCheck(runs, sha, untouched, Date.parse(task.prodStateAt ?? task.updatedAt));
  for (const r of others.slice(0, 5)) {
    if (await github.contains(repo, sha, r.headSha).catch(() => false)) descends.add(r.id);
  }
  const run = pickRun(runs, sha, descends, task.prodStateAt, untouched);
  const wait = await openWait(project.id, 'prod');
  const schemaWaiting = !!wait && !wait.approvedAt && (sameSha(wait.sha, sha) || descends.size > 0 || (!!run && sameSha(run.headSha, wait.sha)));
  if (task.manual) {
    if (!run || stageOfRun(run, schemaWaiting) !== 'live') return run ? 'run not finished green' : 'no run for sha';
    await updateTask(task.id, { manual: null, failure: null });
    return setProdState({ ...task, manual: null }, project, 'live', run.url);
  }
  if (run) {
    let next = stageOfRun(run, schemaWaiting);
    // OP #612: while the run is still in its check job (tests) the task is Checking; Going live starts with the deploy job.
    if (next === 'deploying') {
      const jobs = await github.runJobs(repo, run.id).catch(() => null);
      if (jobs && runStage(jobs.jobs, project.contract?.prodJob ?? null) === 'checking') next = 'checking';
    }
    // A re-run that went through leaves nothing to explain.
    if (next === 'live' && task.failure) await updateTask(task.id, { failure: null });
    // A re-run of the failed deploy (from GitHub or here) is running again: the old failure no longer applies,
    // so a second failure is read afresh.
    if ((next === 'deploying' || next === 'checking' || next === 'approval') && task.prodState === 'failed') {
      await updateTask(task.id, { failure: null });
      task = { ...task, failure: null };
    }
    // Say why: read the failed run's log once per run.
    if (next === 'failed' && task.failure?.runUrl !== run.url) {
      const d = await taskDetailsFull({ owner: project.repoOwner, name: project.repoName }, task, { runId: run.id }).catch(() => null);
      const f = d?.failed;
      const fresh = await recordFailure(task, {
        step: f?.step ?? 'production deploy', error: f?.error ?? '', runUrl: run.url, kind: 'deploy',
        cancelled: f?.cancelled ?? run.conclusion === 'cancelled', conclusion: f?.conclusion ?? run.conclusion, seconds: f?.seconds, commands: f?.commands,
      });
      task = { ...task, failure: fresh };
    }
    return setProdState(task, project, next, run.url);
  }
  if (task.prodState === 'schema' && schemaWaiting) return 'database change wait open';
  const next = stageWithoutRun({ codeChanged: task.codeChanged, planning: task.taskType === 'planning', mergedAgeMs: Date.now() - Date.parse(task.prodStateAt ?? task.updatedAt) });
  // Without a run yet, only the quiet "deploying" is a claim; a verdict needs the grace to pass.
  if (next === 'deploying' && task.prodState && task.prodState !== 'deploying' && task.prodState !== 'checking') return 'no run for sha';
  if (next) await setProdState(task, project, next, null);
  const floored = runs.some((r) => sameSha(r.headSha, sha));
  return floored ? 'run excluded by start-time floor' : `no run for sha (${runs.length} runs read)`;
}

// --- Deploys reported by the app's pipeline ---------------------------------

const envName = (env: string) => (env === 'prod' ? 'production' : env);

function waitingSentence(project: Project, wait: SchemaWait): string {
  const { destructive } = describePlan(wait.plan);
  return (
    `${project.name} ${envName(wait.env)} is waiting for a database change, so nothing has been deployed there. ` +
    `It ${sayPlan(wait.plan)}.` +
    (destructive.length ? ' Some of that loses data.' : '') +
    (wait.approvedAt ? ' You approved it; the deploy is running again.' : ` Say "approve the database change" to go ahead.`)
  );
}

export interface DeployReport {
  env: string;
  sha: string;
  outcome: 'deployed' | 'waiting_schema' | 'failed' | 'needs_manual';
  // The branch, for reports about a preview (no staging/prod task to find by sha).
  branch?: string;
  plan: string;
  planHash: string;
  runUrl: string;
  manual?: ManualReport;
  log?: string;
}

// Tasks a prod report covers: the batch deployed for exactly that commit, or
// one whose merge it contains. Falls back to the single task with that sha
// (staging, and prod deploys from before batching).
async function coveredBy(project: Project, env: string, sha: string): Promise<Task[]> {
  if (env === 'prod') {
    const waiting = await tasksAwaitingProd(project.id);
    const hit = await tasksCoveredBy(waiting, sha, (merge, head) => github.isAncestor(repoOf(project), merge, head));
    if (hit.length) return hit;
  }
  const one = await findTaskByDeploySha(project.id, sha);
  return one ? [one] : [];
}

// Lines "#14 Title: db/migrations/003.sql" for the tasks in a batch that change the database.
async function batchMigrations(project: Project, tasks: Task[]): Promise<string[]> {
  const withFiles = await Promise.all(
    tasks.map(async (t) => ({
      id: t.id, title: t.title,
      files: t.prNumber ? ((await github.pullFiles(repoOf(project), t.prNumber).catch(() => null)) ?? []).map((f) => f.path) : [],
    })),
  );
  return migrationLines(withFiles);
}

// Remembers why a task failed. An owner-action failure also becomes a manual
// step, so the task shows "Do it" with a prompt to paste.
export async function recordFailure(
  task: Task,
  i: { step?: string; error?: string; runUrl?: string; kind: Failure['kind']; hasManual?: boolean; conflicts?: boolean; cancelled?: boolean; commands?: string[]; conclusion?: string | null; seconds?: number | null },
): Promise<Failure> {
  const f = makeFailure(i, task.failure);
  if (JSON.stringify(f) === JSON.stringify(task.failure)) return f;
  await updateTask(task.id, { failure: f });
  if (f.category === 'owner' && !task.manual && f.runUrl) {
    const reason = `${f.step ? `'${f.step}' failed: ` : ''}${f.error || 'it needs someone with owner access.'}`.slice(0, 500);
    await updateTask(task.id, { manual: buildManual({ reason, commands: (i.commands ?? []).map(redact) }, { env: 'staging', runUrl: f.runUrl, log: f.error }) });
  }
  return f;
}

const log0 = (r: DeployReport) => redact(r.log ?? '');
// The key error line of a deploy log (error lines are marked like task_details does).
const logError = (log: string): string => keyError(tailLog(log, 40).errors);

// After a successful prod deploy: every task marked Live must be in the deployed commit.
async function flagMissingFromLive(project: Project, sha: string, runUrl: string | null): Promise<void> {
  try {
    const all = await listTasks({ projectId: project.id, limit: 500 });
    const live = all.filter((t) => t.prodState === 'live' && t.prodMergeSha);
    const ids = await missingFromLive(sha, live, (a, h) => github.isAncestor(repoOf(project), a, h));
    if (!ids.length) return;
    const note = missingNote(ids);
    for (const id of ids) await updateTask(id, { lastNote: note });
    await announce({ projectId: project.id, kind: 'failed', status: 'Live commit incomplete', title: `${project.name}: live commit is missing ${ids.map((i) => `${idRef(i)}`).join(', ')}`, summary: note, action: 'Run the production deploy again.', body: note, link: runUrl ?? undefined }, true);
  } catch { /* a check of the check never breaks the report */ }
}

export async function deployReported(project: Project, r: DeployReport): Promise<void> {
  if (r.env !== 'prod' && r.env !== 'staging') {
    // A preview deploy needing the owner: its report names the branch.
    if (r.outcome !== 'needs_manual' && r.outcome !== 'failed') return;
    const t = r.branch ? await findTaskByBranch(project.repoOwner, project.repoName, r.branch) : null;
    if (!t) return;
    const log = redact(r.log ?? '');
    const missing = detectMissingSecrets(log);
    const found = r.manual ?? parseMarker(log) ?? (r.outcome === 'needs_manual' ? {} : null);
    if (!found && missing.length) {
      const manual = buildAgentManual({ secrets: missing, repo: `${project.repoOwner}/${project.repoName}`, log, runUrl: r.runUrl });
      await updateTask(t.id, { manual, failure: makeFailure({ step: 'Preview deploy', error: manual.reason, runUrl: r.runUrl, kind: 'preview', hasManual: true }, t.failure), lastNote: `The preview deploy needs a step on the computer: ${manual.reason}` });
      await announceManual(project, { ...t, manual }, manual.reason);
      return;
    }
    if (!found) {
      // A plain failure report from the app's workflow: what GitHub says about the head commit is the truth, read now, before the reply.
      // The report comes from inside the failing job, so the sweep reads it again once the run has ended (nothing runs after the response).
      await reconcileChecks(t.id).catch(() => undefined);
      return;
    }
    const manual = buildManual({ ...found, reason: redact(found.reason ?? ''), action: redact(found.action ?? ''), commands: (found.commands?.length ? found.commands : ownerCommands(log)).map(redact), prerequisites: (found.prerequisites ?? []).map(redact), verify: redact(found.verify ?? '') }, { env: 'staging', runUrl: r.runUrl, log });
    await updateTask(t.id, { manual, failure: makeFailure({ step: 'Preview deploy', error: manual.reason, runUrl: r.runUrl, kind: 'preview', hasManual: true }, t.failure), lastNote: `The preview deploy needs a fix on the computer: ${manual.reason}` });
    await announce({ projectId: project.id, taskId: t.id, kind: 'manual', status: 'Do it', title: `${project.name}: ${t.title} needs a fix on the computer`, summary: 'The deploy needs a step only you can do.', action: 'Open the task for the steps.', body: `${manual.reason} The Claude Code prompt is on the task page.`, link: r.runUrl }, true);
    return;
  }
  if (r.outcome === 'needs_manual') r = { ...r, outcome: 'failed' };
  await featureDeployReported(project, r).catch((err) => console.error('feature deploy report failed', err)); // plan #554: a feature's merge goes live as one
  const tasks = await coveredBy(project, r.env, r.sha);
  const task = tasks[0] ?? null;
  const batch = tasks.length > 1;
  const where = envName(r.env);
  const names = tasks.map((t) => `${t.ref}`).join(', ');
  const who = (t: Task | null) => (batch ? `${tasks.length} tasks (${names})` : t ? t.title : '');
  // The plain reason from the failed log, for the notification and the task note.
  const failedWhy = makeFailure({ step: `${where} deploy`, error: logError(log0(r)), runUrl: r.runUrl, kind: 'deploy' }, null);
  const why = (_t: Task | null) => (failedWhy.reason ?? (failedWhy.error ? `Failed at '${failedWhy.step}': ${failedWhy.error}` : `The ${where} deploy failed, the run log has the detail`)).replace(/([^.])$/, '$1.');

  // A push the batch superseded was cancelled: its report says nothing about the batch.
  if (r.env === 'prod' && !tasks.length && r.outcome === 'failed') {
    const waiting = await tasksAwaitingProd(project.id);
    if (waiting.some((t) => t.prodMergeSha === r.sha)) return;
  }

  if (r.outcome === 'waiting_schema') {
    const wait = await recordWait({ projectId: project.id, env: r.env, sha: r.sha, plan: r.plan, planHash: r.planHash, runUrl: r.runUrl });
    const migrations = batch ? await batchMigrations(project, tasks).catch(() => []) : [];
    const say = waitingSentence(project, wait) + (migrations.length ? ` One approval covers the whole batch. Database changes by task: ${migrations.join('; ')}.` : '');
    for (const t of tasks) {
      if (r.env === 'prod') await setProdState(t, project, 'schema', r.runUrl, { quiet: true });
      else await updateTask(t.id, { lastNote: `Waiting for a database change on ${where}` });
    }
    await announce({ projectId: project.id, taskId: batch ? undefined : task?.id, kind: 'waiting', status: 'Database change waiting', title: `${project.name}: ${where} is waiting for a database change`, summary: 'A database change is waiting for your approval.', action: 'Approve it if it looks right.', body: say, link: r.runUrl }, true);
    return;
  }

  await resolveWaits(project.id, r.env);
  // Needs the owner by hand: not a failure to send back to the coding session.
  const log = redact(r.log ?? '');
  const found = r.outcome === 'failed' ? (r.manual ?? parseMarker(log)) : null;
  const report: ManualReport | null = found && {
    reason: redact(found.reason ?? ''), action: redact(found.action ?? ''), verify: redact(found.verify ?? ''),
    commands: (found.commands?.length ? found.commands : ownerCommands(log)).map(redact),
    prerequisites: (found.prerequisites ?? []).map(redact),
  };
  if (task && report) {
    const manual = buildManual(report, { env: r.env as 'staging' | 'prod', runUrl: r.runUrl, log });
    for (const t of tasks) {
      await finishDeploy(t.id, r.env as 'staging' | 'prod', false, r.runUrl, manual.reason);
      if (r.env === 'prod') await setProdState(t, project, 'failed', r.runUrl, { quiet: true });
      await updateTask(t.id, { manual, failure: makeFailure({ step: `${where} deploy`, error: manual.reason, runUrl: r.runUrl, kind: 'deploy', hasManual: true }, t.failure), lastNote: `The ${where} deploy needs a fix on the computer: ${manual.reason}` });
    }
    await announce({ projectId: project.id, taskId: batch ? undefined : task.id, kind: 'manual', status: 'Do it', title: `${project.name}: ${who(task)} needs a fix on the computer`, summary: 'The deploy needs a step only you can do.', action: 'Open the task for the steps.', body: `${manual.reason} The Claude Code prompt is on the task page.`, link: r.runUrl }, true);
    return;
  }
  for (const t of tasks) {
    if (r.outcome === 'deployed' && (t.manual || t.failure)) await updateTask(t.id, { manual: null, failure: null });
    else if (r.outcome === 'failed') await recordFailure(t, { step: `${where} deploy`, error: logError(log), runUrl: r.runUrl, kind: 'deploy' });
    await finishDeploy(t.id, r.env as 'staging' | 'prod', r.outcome === 'deployed', r.runUrl);
  }
  if (r.env === 'prod' && tasks.length) {
    // Production: Live only on a successful deploy of a commit containing the merge. One announcement for a batch.
    const next = r.outcome === 'deployed' ? 'live' : 'failed';
    const fresh = tasks.some((t) => t.prodState !== next);
    for (const t of tasks) await setProdState(t, project, next, r.runUrl, { quiet: true });
    if (fresh) await finishAutoRetries(tasks, project, next, r.runUrl);
    if (fresh) {
      if (next === 'live') {
        await announce({ projectId: project.id, taskId: batch ? undefined : task?.id, kind: 'live', status: batch ? `Live in production: ${names}` : 'Live in production', title: `${project.name}: ${who(task)} is live`, summary: batch ? `${names} are live in production.` : 'It is live in production.', action: 'Nothing to do.', body: batch ? `The batch is deployed to production: ${tasks.map((t) => `${t.ref} ${t.title}`).join('; ')}.` : 'It is deployed to production.', link: r.runUrl, pushClass: 'live' }, true);
        await flagMissingFromLive(project, r.sha, r.runUrl);
      } else {
        for (const t of tasks) {
          if (batch && t.prNumber) await github.commentOnPull(repoOf(project), t.prNumber, `The production deploy failed. It was a batch of ${plural(tasks.length, 'task')}: ${tasks.map((x) => `#${x.id} ${x.title}`).join('; ')}. ${r.runUrl}`).catch(() => undefined);
        }
        await announce({ projectId: project.id, taskId: batch ? undefined : task?.id, kind: 'failed', status: 'Deploy failed', title: `${project.name}: the production deploy${batch ? ` of ${names}` : ''} failed`, summary: `The production deploy failed: ${why(task)}`, action: 'Open the run for the detail.', body: `${why(task)}${batch ? ` The batch is ${names}.` : ''} It is not live.`, link: r.runUrl }, true);
      }
    }
    return;
  }
  // Merged tasks are described by their production stage; a staging report is not their news.
  const stagingNews = tasks.filter((t) => t.state !== 'merged' && t.state !== 'prod_queued');
  if (r.outcome === 'deployed') {
    for (const t of stagingNews) await updateTask(t.id, { lastNote: `Live on ${where}` });
    await announce({ projectId: project.id, taskId: task?.id, kind: 'staging', title: `${project.name}: ${task ? `${task.title} is` : 'staging is'} live on ${where}`, body: `Deployed to ${where}.`, link: r.runUrl });
    return;
  }
  for (const t of stagingNews) await updateTask(t.id, { lastNote: `The ${where} deploy failed${batch ? ` (batch ${names})` : ''}: ${failedWhy.reason ?? (failedWhy.error || 'see the run log')}: ${r.runUrl}` });
  await announce({ projectId: project.id, taskId: batch ? undefined : task?.id, kind: 'failed', status: 'Deploy failed', title: `${project.name}: the ${where} deploy failed`, summary: `The ${where} deploy failed: ${why(task)}`, action: 'Open the run for the detail.', body: `${why(task)}${batch ? ` The batch is ${names}.` : ''}`, link: r.runUrl }, true);
}

// A preview deploy that was cancelled with nothing newer to replace it: run
// the same workflow run again. No coding session starts.
export async function rerunPreview(taskId: number): Promise<string> { return (await rebuildPreview(taskId)).message; }

// The one way a preview is rebuilt, by hand or by autopilot (OP #728). `done` is false when nothing was started, so a caller never
// records "re-ran the preview" for a no-op. Cancelled and FAILED deploys are re-run (before, a failed one was "not cancelled, nothing
// to re-run" and stayed failed for ever); a missing or older-commit preview gets the label again so the pipeline builds the head.
export async function rebuildPreview(taskId: number): Promise<{ done: boolean; message: string }> {
  const { task, project } = await loadTask(taskId);
  const repo = repoOf(project);
  const pr = await github.findPull(repo, task.branch);
  if (!pr || pr.state !== 'open') return { done: false, message: 'That task has no open pull request, so there is no preview to re-run.' };
  const ci = await github.checks(repo, pr.headSha);
  const badRun = ci.deploy === 'cancelled' ? ci.cancelledRunId : ci.deploy === 'failed' ? ci.failedRunId : null;
  if (badRun) {
    if (!(await github.rerunRun(repo, badRun))) throw new Error("GitHub wouldn't re-run the deploy");
    await updateTask(task.id, { previewDeploy: 'running', lastNote: `Preview deploy re-run after it ${ci.deploy === 'failed' ? 'failed' : 'was cancelled'}` });
    return { done: true, message: 'The preview deploy is running again. I will tell you when the preview is ready.' };
  }
  // OP #534: a preview task whose preview is from an older commit (or missing): put the op-preview label on again.
  // The pipeline then builds the preview of the head, reusing the checks that already passed on it.
  if (task.needsPreview !== false && ci.deploy !== 'running' && (task.previewSha !== pr.headSha || !task.previewUrl) && !config.isPreview) {
    await github.removePullLabel(repo, pr.number, PREVIEW_ON_LABEL).catch(() => false);
    if (!(await github.addPullLabel(repo, pr.number, PREVIEW_ON_LABEL).catch(() => false))) throw new Error("GitHub wouldn't label the pull request");
    await updateTask(task.id, { previewLabel: PREVIEW_ON_LABEL, lastNote: 'Preview of the latest commit requested' });
    return { done: true, message: 'The preview of the latest commit is being built. I will tell you when it is ready.' };
  }
  return { done: false, message: ci.deploy === 'running' ? 'The preview is already being built.' : 'The preview is up to date, so there is nothing to re-run.' };
}

// OP #596: the person chose "Build the preview on GitHub instead" after a version failed to start on the machine. The label overrides
// OPENPOCKET_PREVIEW_HOST for this task only, and the label event asks the pipeline for the preview of the head.
export async function requestGithubPreview(taskId: number): Promise<string> {
  const { task, project } = await loadTask(taskId);
  if (config.isPreview) return 'The preview is not built here: this is a test copy of OpenPocket.';
  const repo = repoOf(project);
  const pr = await github.findPull(repo, task.branch);
  if (!pr || pr.state !== 'open') return 'That task has no open pull request yet, so GitHub has nothing to build. Your choice is kept.';
  await github.removePullLabel(repo, pr.number, GITHUB_PREVIEW_LABEL).catch(() => false);
  if (!(await github.addPullLabel(repo, pr.number, GITHUB_PREVIEW_LABEL).catch(() => false))) throw new Error("GitHub wouldn't label the pull request");
  // The pipeline starts a build on the op-preview label event only, so that label goes on again after the override label.
  if (task.needsPreview !== false) {
    await github.removePullLabel(repo, pr.number, PREVIEW_ON_LABEL).catch(() => false);
    if (!(await github.addPullLabel(repo, pr.number, PREVIEW_ON_LABEL).catch(() => false))) throw new Error("GitHub wouldn't label the pull request");
    await updateTask(task.id, { previewLabel: PREVIEW_ON_LABEL });
  }
  return 'The preview is being built on GitHub. I will tell you when it is ready.';
}

// OP #763: the owner moved the preview back to the machine. The override label comes off; the pipeline reads that label event as
// "delete this preview's cloud service and database" (the `preview-cleanup` job), and builds nothing while a machine serves the project.
export async function dropGithubPreview(taskId: number): Promise<string> {
  const { task, project } = await loadTask(taskId);
  if (config.isPreview) return 'The preview is not built here: this is a test copy of OpenPocket.';
  const pr = await github.findPull(repoOf(project), task.branch);
  if (pr && pr.state === 'open') await github.removePullLabel(repoOf(project), pr.number, GITHUB_PREVIEW_LABEL).catch(() => false);
  return 'The cloud preview is being deleted. The preview is on the machine again.';
}

// Re-runs the failed production deploy of a merged task (the failed jobs, or the whole run when it
// never started). Same run, new attempt; the sweep then shows Deploying and Live or failed again.
export async function rerunProdDeploy(task: Task): Promise<string> {
  if (task.state !== 'merged' || task.prodState !== 'failed') return task.state === 'merged' ? 'The production deploy has not failed, so there is nothing to re-run.' : 'That task is not merged.';
  const project = (await getProject(task.projectId))!;
  if (!project.enabled) throw new Error(`${project.name} is switched off in OpenPocket.`);
  if (task.manual) return 'That deploy needs a step on the computer first. Do it, then tap Done.';
  const repo = repoOf(project);
  const sha = task.deploySha ?? (await github.findPull(repo, task.branch).catch(() => null))?.mergeSha ?? null;
  if (!sha) return "I can't tell which deploy that was, so open the run in GitHub and re-run it there.";
  const runs = await github.prodRuns(repo, project.defaultBranch, sha, project.contract?.prodWorkflow ?? undefined);
  const run = pickRun(runs, sha, new Set(runs.filter((r) => r.event === 'workflow_dispatch').map((r) => r.id)), task.prodStateAt);
  const target = run ?? runs.filter((r) => sameSha(r.headSha, sha)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  if (!target) return 'There is no deploy run for that merge to re-run.';
  if (target.status !== 'completed') return `The deploy is already running: ${target.url}. The task updates when it finishes.`;
  if (target.conclusion === 'success') return 'The latest deploy run passed, so there is nothing to re-run. The task updates on the next refresh.';
  const whole = target.conclusion === 'cancelled' && (await github.runNeverStarted(repo, target.id));
  const ok = whole ? await github.rerunRun(repo, target.id) : await github.rerunFailedJobs(repo, target.id);
  if (!ok) throw new Error("GitHub wouldn't re-run it");
  await updateTask(task.id, { failure: null, prodState: 'deploying', prodRunUrl: target.url, lastNote: 'Production deploy re-run' });
  await addRound({ taskId: task.id, kind: 'prod', brief: 'Production deploy re-run on request', detail: target.url, outcome: 'running' });
  return `Re-running the production deploy: ${target.url}. It is not live yet; the task updates when it finishes.`;
}

// "Find out what failed" (rules in lifecycle.ts `failureSteps`): re-read the run and logs (refresh skips a run it has
// already read). When the log names the cause it is said in plain words and Send back to fix is offered. When it does
// not, an investigate-only agent run starts (startInvestigation); its end (investigationFinished) stores the cause and
// marks the failure `diagnosed`, so the owner is offered Send back to fix, never asked to find out again.
export async function findOutWhatFailed(taskId: number): Promise<{ text: string; investigating: boolean }> {
  // A run on one of the owner's machines has no GitHub log: its own run log is read instead (OP #528).
  const onMachine = await diagnoseMachineRun(taskId).catch((err) => { console.error(`machine log of task ${taskId} not read`, err); return false; });
  await refresh(taskId);
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  const project = (await getProject(task.projectId))!;
  let readError: string | null = null;
  const prev = task.failure;
  const needsRead = !prev || !knownCause(prev) || prev.stale;
  const kind: Failure['kind'] = prev?.kind
    ?? (task.state === 'merged' && task.prodState === 'failed' ? 'deploy' : task.checks === 'failed' ? 'checks' : task.previewDeploy === 'failed' ? 'preview' : task.state === 'failed' ? 'run' : 'checks');
  if (needsRead && !onMachine && !config.isPreview && !task.runUrl?.includes('/run-log?')) {
    const runId = Number(/\/actions\/runs\/(\d+)/.exec((kind === 'deploy' ? prev?.runUrl || task.prodRunUrl : prev?.runUrl) ?? '')?.[1]) || undefined;
    try {
      const d = await taskDetailsFull({ owner: project.repoOwner, name: project.repoName }, task, runId ? { runId } : {});
      const f = d.failed;
      if (f) {
        await recordFailure(task, {
          step: f.step, error: f.error || prev?.error || '', runUrl: f.runUrl, kind,
          cancelled: f.cancelled, commands: f.commands, conclusion: f.conclusion, seconds: f.seconds,
        });
      } else if (!prev) readError = 'GitHub has no failed run for this task to read';
    } catch (err) {
      readError = (err as Error).message || 'GitHub did not answer';
      console.error(`find out what failed, task ${taskId}`, err);
    }
  }
  const now = (await getTask(taskId))!;
  if (!now.failure) {
    // Nothing recorded and nothing to read: record what is known so the owner can still send it back.
    const step = { deploy: 'Deploy to production', checks: 'Checks', preview: 'Preview deploy', run: 'Coding run', conflict: 'Merge with main' }[kind];
    await recordFailure(now, { step, error: now.checksDetail ?? now.lastNote?.split('\n')[0] ?? '', runUrl: now.runUrl ?? now.prUrl ?? '', kind });
  }
  const after = (await getTask(taskId))!;
  const st = after.status;
  const f = after.failure;
  const cause = knownCause(f);
  const lead = readError ? `I couldn't read the run (${readError.replace(/\.$/, '')}). ` : '';
  // #527 follow-up, rule 3: the log names no cause, so an agent reads the run and says what broke. It changes no code;
  // when it ends (runFinished) the cause is stored and the main button becomes Send back to fix. This goes by the cause,
  // not by the step the status now offers: a run cut off with no log (a machine that restarted) can read as "temporary"
  // and offer Re-run checks, which for a coding run does nothing; the owner asked to find out, so an agent finds out.
  if (f && (st.steps?.[0] === 'find_out' || (!cause && !f.diagnosed && f.category !== 'owner'))) {
    await startInvestigation(after, project);
    return { text: `${lead}An agent is reading the failed run now and will say what broke; it changes no code. Then you can send it back to fix.`, investigating: true };
  }
  if (f && !f.diagnosed) await updateTask(taskId, { failure: { ...f, diagnosed: true } });
  const later = (await getTask(taskId))!.status;
  const offered = (later.steps ?? []).map((x) => FAILURE_STEP_LABEL[x]).join(' / ');
  const said = (cause ?? (f ? failureLine(f) : later.reason ?? 'The logs did not say why.')).replace(/([^.!?…])$/, '$1.');
  return { text: `${lead}${said} ${offered ? `Next: ${offered}.` : `Next: ${later.next}.`}`.trim(), investigating: false };
}

// The brief of an investigate-only run: read the failed run, name what failed, change nothing.
// A run on one of the owner's machines has no GitHub log: `machineLog` is the tail of its stored run log (#528), or ''
// when the run was cut off before it logged anything.
export function investigationBrief(task: Task, project: Project, f: Failure, machineLog?: string): string {
  const runId = /\/actions\/runs\/(\d+)/.exec(f.runUrl)?.[1];
  const onMachine = machineLog !== undefined;
  return [
    `OpenPocket-Task: ${task.id}`,
    `Project: ${project.name}`,
    `Branch: ${task.branch}`,
    ``,
    `# Find out what failed: ${task.title}`,
    ``,
    `Investigate only. Do not change, fix, commit or push anything, and do not edit the pull request. The owner decides afterwards whether to send it back to fix.`,
    ``,
    `The last run failed${f.step ? ` at '${f.step}'` : ''}.${f.error ? ` The log's key line was: ${f.error}` : ''}${f.runUrl ? `\nRun: ${f.runUrl}` : ''}`,
    ``,
    `Find WHAT failed, not where it stopped: the failing test and its assertion, the error message, or the compile error.` +
      (runId ? ` Read the failed log with \`gh run view ${runId} --repo ${project.repoOwner}/${project.repoName} --log-failed\`, then the code and tests on this branch if needed.`
        : onMachine && machineLog ? ' The run was on one of the owner\'s machines; the end of its run log is below. Then read the code and tests on this branch if needed.'
        : onMachine ? ' The run was on one of the owner\'s machines and was cut off before it logged anything (the machine may have restarted). Run the checks on this branch to see whether they pass, and say so plainly if the code is fine and the run was only cut off.'
        : ' Read the code and tests on this branch and run the checks to see it fail.'),
    `The step name alone ("Tests failed at 'Coding run'") is not a cause.`,
    ...(onMachine && machineLog ? [``, `## End of the run log`, ``, '```', machineLog, '```'] : []),
    ``,
    `End your final answer with exactly one line: \`OpenPocket-Cause: <one plain sentence naming what failed and why>\`, for example "OpenPocket-Cause: The test 'saves a draft' expected 2 rows but got 0, because the save button is disabled".`,
    ``,
    `## The task's brief, for context`,
    ``,
    task.plan,
  ].join('\n');
}

// Starts the investigate-only run. The failure remembers the state to return to; the task shows "Agent is investigating…".
async function startInvestigation(task: Task, project: Project): Promise<void> {
  const f = task.failure!;
  if (task.runActive) throw new Error('A run is already going on this task; wait for it to finish.');
  await updateTask(task.id, { failure: { ...f, investigating: { from: task.state, at: new Date().toISOString() } }, runActive: true, lastNote: 'Agent is investigating…' });
  // A preview has no runs: it only shows the investigating state.
  if (config.isPreview) return;
  await updateTask(task.id, { state: 'queued' });
  await addRound({ taskId: task.id, kind: 'followup', origin: 'owner', brief: 'Find out what failed: an investigate-only run that reads the failed run and changes no code' });
  // A machine run's own log (#528); read before the new run, which gets a job of its own.
  const machine = /\/actions\/runs\//.test(f.runUrl) ? null : await latestMachineRun(task.id).catch(() => null);
  const machineLog = machine ? tailLog(await fullLog(machine.jobId).catch(() => ''), 200, 20_000).text : undefined;
  try {
    await dispatchRun(project, task, investigationBrief(task, project, f, machineLog));
  } catch (err) {
    await updateTask(task.id, { state: task.state, runActive: false, failure: { ...f, investigating: null }, lastNote: task.lastNote ?? undefined });
    await finishRound(task.id, { outcome: 'failed', detail: `Couldn't start the investigation: ${(err as Error).message}`.slice(0, 160) });
    if (err instanceof RunsPausedError) throw new Error(err.pause.text);
    throw new Error(`Couldn't start the investigation: ${(err as Error).message}`);
  }
}

// The investigate-only run ended: the cause it names goes on the failure, the task returns to where it was, and the
// main button is Send back to fix. Nothing it did is merged or reviewed; it was told to change nothing.
async function investigationFinished(task: Task, report: RunReport): Promise<void> {
  const f = task.failure!;
  const final = cleanAnswer(report.finalAnswer);
  const cause = parseCause(report.finalAnswer) ?? (report.outcome === 'success' && final ? final.split(/(?<=[.!?])\s/)[0]!.slice(0, 240) : null);
  const back = f.investigating?.from && !['queued', 'working'].includes(f.investigating.from) ? f.investigating.from : 'failed';
  await updateTask(task.id, {
    state: back as Task['state'], runActive: false, runUrl: f.runUrl || task.runUrl || undefined,
    failure: { ...f, investigating: null, diagnosed: true, ...(cause ? { cause } : {}) },
    lastNote: cause ? `What failed: ${cause}` : 'The investigation did not find the cause',
  });
  await finishRound(task.id, {
    outcome: report.outcome === 'success' ? 'done' : 'failed',
    detail: cause ? `What failed: ${cause}`.slice(0, 160) : 'The investigation did not find the cause',
    summary: cause ?? report.summary, finalAnswer: final, runUrl: report.runUrl,
  });
  const project = (await getProject(task.projectId))!;
  if (task.prNumber && cause) {
    await github.commentOnPull(repoOf(project), task.prNumber, `**OpenPocket: what failed**\n\n${cause}\n\nThe agent only read the run; nothing was changed. Investigation run: ${report.runUrl}`).catch(() => null);
  }
  await announce({
    projectId: project.id, taskId: task.id, kind: 'update', status: cause ? 'Cause found' : 'Cause not found',
    title: `${project.name}: ${task.title}`, summary: cause ?? 'The agent read the run but could not say what failed.',
    action: 'Send it back to fix.', body: cause ?? 'The agent read the run but could not say what failed.', link: task.prUrl ?? report.runUrl,
  }, true);
  await startQueued(task.id);
}

// Re-runs the failed (or cancelled) checks of the task's PR commit. No coding session,
// no code change, no code needed: the same commit is checked again.
export async function rerunFailedChecks(taskId: number, origin: 'owner' | 'auto' = 'owner'): Promise<string> {
  const merged = await getTask(taskId);
  if (merged?.state === 'merged') return rerunProdDeploy(merged);
  const { task, project } = await loadTask(taskId);
  const repo = repoOf(project);
  const pr = await github.findPull(repo, task.branch);
  if (!pr || pr.state !== 'open') return 'That task has no open pull request, so there are no checks to re-run.';
  const runs = await github.runsForSha(repo, pr.headSha);
  if (!runs) throw new Error("GitHub didn't answer when listing the runs");
  const plan = github.planRerun(runs);
  if (plan.action === 'refuse') {
    if (plan.reason === 'running') return `The checks are still running (${plan.run!.name}), so there is nothing to re-run yet. The task updates when they finish.`;
    if (plan.reason === 'passing') return 'The latest checks passed, so there is nothing to re-run.';
    return 'There are no checks for this commit yet, so there is nothing to re-run.';
  }
  const { run } = plan;
  const whole = run.conclusion === 'cancelled' && (await github.runNeverStarted(repo, run.id));
  const ok = whole ? await github.rerunRun(repo, run.id) : await github.rerunFailedJobs(repo, run.id);
  if (!ok) throw new Error("GitHub wouldn't re-run it");
  await updateTask(task.id, { checks: 'running', checksDetail: null, failure: null, lastNote: `Re-ran ${whole ? 'the cancelled' : 'the failed jobs of the'} ${run.name} run` });
  await addRound({ taskId: task.id, kind: 'followup', origin, brief: origin === 'auto' ? 'Checks re-run (automatic)' : 'Checks re-run on request', detail: `Re-ran ${whole ? 'the whole run' : 'the failed jobs'} of ${run.name}: ${run.url}` });
  return `Re-ran ${whole ? 'the cancelled' : 'the failed jobs of the'} ${run.name} run: ${run.url}. The task will update when the checks finish.`;
}

// the owner did the step by hand: back to normal stages, and the deploy that
// stopped runs again (the same workflow, on main or staging).
// For a deploy that was confirmed live by hand (the project's pipeline never reported it).
// Only OpenPocket's own record changes: no merge, deploy or run, so it deliberately
// skips loadTask, which refuses merged tasks.
export async function markLive(taskId: number, override = false): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  const blocker = markLiveBlocker(task);
  if (blocker) return blocker;
  const project = (await getProject(task.projectId))!;
  // OP #612: never while any run on the merge commit is active; a deploy that is truly stuck has its own confirmed override.
  const sha = task.deploySha ?? task.prodMergeSha;
  if (sha && !config.isPreview) {
    const active = await github.activeRunsOnSha(repoOf(project), sha).catch(() => []);
    const guard = markLiveGuard(active.length, override);
    if (guard) return guard;
  }
  await updateTask(task.id, { manual: null, failure: null });
  await setProdState({ ...task, manual: null }, project, 'live', task.prodRunUrl, { quiet: true, reset: true });
  const at = new Date().toISOString();
  await updateTask(task.id, { lastNote: `Marked live by hand at ${at}` });
  await addRound({ taskId: task.id, kind: 'prod', brief: `Marked live by hand at ${at}: the production deploy was confirmed outside OpenPocket`, outcome: 'deployed' });
  return `Marked ${task.ref} as live.`;
}

// OP #612: the stop control of a merged task whose production run is still going: cancels the active runs on its merge commit.
// What GitHub then reports (cancelled) is shown as a failed deploy with Retry deploy; nothing is merged or reverted.
export async function stopDeploy(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (task.state !== 'merged' || task.prodState === 'live') return 'Only a task that is going live has a deploy to stop.';
  const project = (await getProject(task.projectId))!;
  const sha = task.deploySha ?? task.prodMergeSha;
  if (!sha) return "I can't tell which run that is, so open the Actions tab of the repo and cancel it there.";
  const active = await github.activeRunsOnSha(repoOf(project), sha);
  if (!active.length) return 'No run is active on the merge commit, so there is nothing to stop.';
  let n = 0;
  for (const r of active) if (await github.cancelRun(repoOf(project), r.id).catch(() => false)) n++;
  await addRound({ taskId: task.id, kind: 'prod', brief: `Stopped ${n} active run${n === 1 ? '' : 's'} on the merge commit`, outcome: 'stopped' });
  await refresh(task.id).catch(() => undefined);
  return `Asked GitHub to cancel ${n} run${n === 1 ? '' : 's'}. The task shows the result in a moment; Retry deploy runs it again.`;
}

// Re-runs what failed on the missing secret: the newest failed or cancelled run of the PR's commit.
// Never throws: Done has already cleared the stage, and if the same thing fails again the next
// refresh puts the task back in "Do it".
async function rerunAfterManual(task: Task, project: Project): Promise<string> {
  try {
    const repo = repoOf(project);
    const pr = task.branch ? await github.findPull(repo, task.branch) : null;
    if (!pr || pr.state !== 'open') return 'There is no open pull request to re-run.';
    const runs = await github.runsForSha(repo, pr.headSha);
    if (!runs) return "GitHub didn't answer, so nothing was re-run; use re-run checks.";
    const plan = github.planRerun(runs);
    if (plan.action === 'refuse') return plan.reason === 'running' ? 'The checks are already running.' : 'The latest checks passed, nothing to re-run.';
    const run = plan.run!;
    const whole = run.conclusion === 'cancelled' && (await github.runNeverStarted(repo, run.id));
    const ok = whole ? await github.rerunRun(repo, run.id) : await github.rerunFailedJobs(repo, run.id);
    if (!ok) return "GitHub wouldn't re-run it; use re-run checks.";
    await updateTask(task.id, { checks: 'running', checksDetail: null, lastNote: `Manual step done; re-ran the ${run.name} run` });
    await addRound({ taskId: task.id, kind: 'followup', brief: `${RERUN_BRIEF}: ${run.name}`, detail: run.url, outcome: 'running' });
    return `Re-ran the ${run.name} run so it picks up the change: ${run.url}.`;
  } catch (err) {
    return `Couldn't re-run it (${(err as Error).message}); use re-run checks.`;
  }
}

// On start and in the sweep: tasks stuck in "Do it" after the owner already tapped Done.
// R-C, the net under the events (stuck.ts): every sweep, a task that stayed in a machine-owned stage 20 minutes past its deadline
// is a BUG (an event never came). It is logged naming the event, retried quietly once (safe actions only), and if the next
// sweep still finds it, shown to the owner as Needs action "Stuck: ..." with one button and a push.
async function stuckInput(t: Task): Promise<Parameters<typeof judgeStuck>[0]> {
  const phase: Phase = t.runActive ? null : t.checks === 'running' ? 'checks' : t.previewDeploy === 'running' ? 'preview' : t.conflicts ? 'conflict' : null;
  const last = t.runActive ? await lastEventAt(t.id, new Date(t.updatedAt)).catch(() => null) : null;
  return {
    id: t.id, state: t.state, since: new Date(t.updatedAt).getTime(), now: Date.now(), phase, runActive: t.runActive,
    lastProgressAt: last?.getTime() ?? null, dispatchPending: !!t.pendingDispatch, durableTrain: true,
    prodState: t.prodState, watched: t.archiveOverride !== 'archived',
  };
}

async function doSafeRetry(t: Task, c: Catch): Promise<void> {
  if (c.retry === 'restart_batch') {
    await ensureTrainJobs();
    // The old per-state watchdog, now the net's quiet retry: put a queued task that is on no train back on one.
    const project = await getProject(t.projectId);
    if (project && t.state === 'prod_queued') await repairDurableTask(t, project);
  }
  await refresh(t.id); // re-reads GitHub: checks, preview, merge, deploy runs; also picks up a dispatched run
}

// A working run that went quiet is only stuck when GitHub says the run is not alive.
async function runIsAlive(t: Task): Promise<boolean> {
  const project = await getProject(t.projectId);
  if (!project) return true;
  if (await hasOpenJob(t.id)) return true;
  const run = await github.findRun(repoOf(project), WORKFLOW_FILE, t.id, t.pendingDispatch?.at).catch(() => null);
  return !run || run.status === 'in_progress' || run.status === 'queued';
}

// OP #612: learned stage durations. A task in an in-flight stage that has run longer than about twice its project's typical time for
// that stage gets one live read of GitHub (`refresh` reads the run on the merge commit, the checks, the preview). If that changes
// the task, a webhook was missed: it is logged. Webhooks stay the primary signal; this is the reconcile net. The fixed deadlines
// are the upper bound and the default without history. One read per stage entry.
const liveReadDone = new Map<number, string>();

export async function liveReadIfSlow(t: Task, project: Project, settings: Record<string, unknown>): Promise<boolean> {
  const stage = inFlightStage({ state: t.state, prodState: t.prodState, checks: t.checks, previewDeploy: t.previewDeploy, phase: t.checks === 'running' ? 'checks' : null });
  if (!stage) return false;
  const since = Date.parse(t.prodState && t.state === 'merged' ? (t.prodStateAt ?? t.updatedAt) : t.updatedAt);
  const typical = await typicalFor(project.id, stage).catch(() => null);
  const bound = Number(settings[STAGE_DEADLINE_KEY[stage]] ?? 15);
  if (!overran(Date.now() - since, typical, bound)) return false;
  const mark = `${stage}:${since}`;
  if (liveReadDone.get(t.id) === mark) return false;
  liveReadDone.set(t.id, mark);
  const before = JSON.stringify([t.state, t.prodState, t.checks, t.previewDeploy]);
  await refresh(t.id);
  const now = await getTask(t.id);
  if (now && JSON.stringify([now.state, now.prodState, now.checks, now.previewDeploy]) !== before) {
    await logMissed(`${project.repoOwner}/${project.repoName}`, t.id, t.deploySha ?? t.headSha ?? null,
      `${stage} ran ${Math.round((Date.now() - since) / 60_000)} min (typical ${typical === null ? 'unknown' : Math.round(typical / 60) + ' min'}); GitHub says ${now.state}${now.prodState ? '/' + now.prodState : ''}`);
    return true;
  }
  return false;
}

export async function checkStuck(): Promise<number> {
  if (config.isPreview || config.environment !== 'production') return 0;
  let caught = 0;
  for (const t of await listTasks({ activeOnly: true, limit: 200 })) {
    try {
      // A run lost with its machine (OP #532) stays Stuck with Run again until the owner taps it or the task moves on.
      if (isMachineLost(t) && t.stuck!.state === t.state && !t.runActive) continue;
      const project = await getProject(t.projectId);
      if (!project) continue;
      const settings = (await getSettings(project.id)) ?? undefined;
      if (!settings) continue;
      if (await liveReadIfSlow(t, project, settings as unknown as Record<string, unknown>).catch(() => false)) continue;
      let c = judgeStuck(await stuckInput(t), settings);
      if (c?.retry === 'check_run' && (await runIsAlive(t))) c = null;
      if (!c) {
        if (t.stuck) await updateTask(t.id, { stuck: null }); // moved on by itself: the record goes away
        continue;
      }
      caught++;
      const step = nextStep(c, t.stuck);
      await logCatch(c, step);
      if (step === 'wait') continue;
      console.error(bugLine(c));
      const now = new Date().toISOString();
      const rec: StuckRecord = { what: c.what, missingEvent: c.missingEvent, state: c.state, since: t.stuck?.state === c.state ? t.stuck.since : now, retriedAt: t.stuck?.retriedAt ?? null, marked: false, button: c.button };
      if (step === 'retry') {
        await updateTask(t.id, { stuck: { ...rec, retriedAt: now } });
        await doSafeRetry(t, c);
        continue;
      }
      await updateTask(t.id, { stuck: { ...rec, marked: true } });
      await announce({ projectId: project.id, taskId: t.id, kind: 'failed', status: 'Stuck', title: `${project.name}: ${t.title}`, summary: `Stuck: ${c.what}.`, action: c.button === 'Retry' ? 'Open the task and tap Retry.' : 'Open the task and look at it.', body: `Stuck: ${c.what}.` }, true);
    } catch (err) {
      console.error(`stuck check of task ${t.id} failed`, err);
    }
  }
  return caught;
}

// The one button on a stuck card: clear the mark and do the safe action again now.
export async function retryStuck(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  if (!task.stuck) return `${idRef(taskId)} is not marked as stuck.`;
  if (isMachineLost(task)) return runAgainAfterLostMachine(task);
  await updateTask(taskId, { stuck: null });
  const c = judgeStuck({ ...(await stuckInput(task)), now: Date.now() }, (await getSettings(task.projectId)) ?? (await import('./settings.js')).defaultSettings());
  if (c && !c.unknownState) await doSafeRetry(task, c);
  else await refresh(taskId);
  return `Looked again at ${idRef(taskId)}. If it is still stuck it comes back here.`;
}

export async function sweepManualDone(): Promise<number> {
  if (config.isPreview || config.environment !== 'production') return 0;
  let n = 0;
  for (const t of await listTasks()) {
    if (!t.failure || t.failure.category !== 'owner' || t.manual) continue;
    const rounds = await listRounds({ taskId: t.id, limit: 200 });
    if (!stuckAfterDone(t, rounds)) continue;
    const project = await getProject(t.projectId);
    if (!project?.enabled) continue;
    await updateTask(t.id, { failure: null, lastNote: 'Manual step was already done: picking it up again' });
    const note = await rerunAfterManual(t, project);
    // Recorded whatever happened, so it runs once per task.
    await addRound({ taskId: t.id, kind: 'followup', origin: 'auto', brief: `${RERUN_BRIEF} (automatic): ${note}`, outcome: 'done' });
    n++;
  }
  return n;
}

export async function manualDone(taskId: number): Promise<string> {
  const { task, project } = await loadTask(taskId);
  const m = task.manual;
  if (!m) return 'Nothing is waiting for you on that task.';
  if (m.standalone) {
    await updateTask(task.id, { manual: null, state: 'closed', lastNote: `Done: ${m.reason}` });
    await addRound({ taskId: task.id, kind: 'close', brief: `${DONE_BRIEF}: ${m.reason}`, outcome: 'done' });
    return `Thanks. ${task.ref} is done and closed${m.from ? `; #${m.from} was never held up by it` : ''}.`;
  }
  if (m.env === 'agent') {
    // No deploy stopped: the task goes on to its normal stage. Tasks of the project waiting on the same secrets are cleared too.
    const same = m.secrets?.length ? (await listTasks()).filter((t) => t.projectId === task.projectId && t.manual?.env === 'agent' && t.manual.secrets?.some((x) => m.secrets!.includes(x))) : [task];
    const notes: string[] = [];
    for (const t of same) {
      // Clear the stage at once (manual step and the owner-action failure that would bring it back), then re-run what failed.
      await updateTask(t.id, { manual: null, failure: t.failure && (t.failure.category === 'owner' || t.failure.kind === 'preview') ? null : t.failure, lastNote: `Manual step done: ${m.reason}` });
      await addRound({ taskId: t.id, kind: 'kind', brief: `${DONE_BRIEF}: ${m.reason}`, outcome: 'done' });
      const p = t.id === task.id ? project : (await getProject(t.projectId)) ?? project;
      notes.push(await rerunAfterManual(t, p));
    }
    return `Thanks. ${same.length > 1 ? `${same.length} tasks` : 'The task'} can carry on. ${notes[0] ?? ''}`.trim();
  }
  const ref = m.env === 'prod' ? project.defaultBranch : 'staging';
  await trackedDispatch(task.id, repoOf(project), { kind: 'deploy', workflow: 'deploy.yml', ref, inputs: {}, requestIds: [], env: m.env === 'prod' ? 'prod' : 'staging' });
  await updateTask(task.id, { manual: null, lastNote: `Manual step done; the ${envName(m.env)} deploy is running again` });
  if (m.env === 'prod' && task.state === 'merged') await setProdState({ ...task, manual: null }, project, 'deploying', null, { reset: true, quiet: true });
  await addRound({ taskId: task.id, kind: m.env, brief: `Re-run the ${envName(m.env)} deploy after a manual step: ${m.reason}`, outcome: 'deployed' });
  return `Thanks. The ${envName(m.env)} deploy is running again; I'll tell you when it's live, or if it needs you again.`;
}

// Two calls, like deploy_to_prod: the first describes the change and gives a
// code; the second, with the code said back, re-runs the deploy with the
// plan's hash. The pipeline applies the change only if its fresh plan still
// has that hash, so newer commits can't slip a different change through.
const schemaKey = (project: Project, wait: SchemaWait) => `schema:${project.id}:${wait.id}:${wait.planHash}`;

// The tasks a waiting deploy belongs to: a prod batch shares one merge sha;
// on staging it is whatever sits there.
async function tasksOfWait(project: Project, wait: SchemaWait): Promise<Task[]> {
  if (wait.env === 'prod') {
    const staged = (await listTasks()).filter((t) => t.projectId === project.id && t.state === 'on_staging' && t.deploySha === wait.sha); // Vercel apps wait before the promote
    return [...(await tasksAwaitingProd(project.id)).filter((t) => t.deploySha === wait.sha), ...staged];
  }
  return (await listTasks()).filter((t) => t.projectId === project.id && t.state === 'on_staging');
}

// Re-runs the stopped deploy with the plan's hash and records who approved.
async function releaseSchema(project: Project, wait: SchemaWait, via: 'Claude' | 'the web app'): Promise<string> {
  const env = wait.env;
  // Apps on Vercel: no pipeline to re-run. The approval is stored and the next promote applies the plan (T32).
  if (env === 'prod' && (await vercelLink(project.id))) {
    await markApproved(wait.id);
    for (const t of await tasksOfWait(project, wait)) {
      await updateTask(t.id, { lastNote: `Database change approved through ${via}; promote again to apply it and go live` });
      await addRound({ taskId: t.id, kind: 'prod', brief: `Approved the production database change: it ${sayPlan(wait.plan)}`, outcome: 'running', detail: `Approved through ${via} at ${new Date().toISOString()}` });
    }
    return 'Approved. Promote to production again: the database change is applied first, right before the code goes live.';
  }
  const ref = env === 'prod' ? project.defaultBranch : 'staging';
  const inputs = { approve_schema: wait.planHash };
  const tasks = await tasksOfWait(project, wait);
  if (tasks[0]) await trackedDispatch(tasks[0].id, repoOf(project), { kind: 'deploy', workflow: 'deploy.yml', ref, inputs, requestIds: [], env: env === 'prod' ? 'prod' : 'staging' });
  else await github.dispatch(repoOf(project), 'deploy.yml', ref, inputs);
  await markApproved(wait.id);
  const at = new Date().toISOString();
  for (const t of tasks) {
    if (env === 'prod' && t.state === 'merged') await setProdState(t, project, 'deploying', null, { reset: true, quiet: true });
    await updateTask(t.id, { lastNote: `Database change approved through ${via}; the ${envName(env)} deploy is running again` });
    await addRound({ taskId: t.id, kind: env === 'prod' ? 'prod' : 'staging', brief: `Approved the ${envName(env)} database change: it ${sayPlan(wait.plan)}`, outcome: 'running', detail: `Approved through ${via} at ${at}`, runUrl: wait.runUrl });
  }
  return `Approved. The ${envName(env)} deploy is running again with the database change; I'll tell you when it's live.`;
}

// Two calls, like deploy_to_prod: the first describes the change and gives a
// code; the second, with the code said back, re-runs the deploy with the
// plan's hash. The pipeline applies the change only if its fresh plan still
// has that hash, so newer commits can't slip a different change through.
export async function approveSchema(project: Project, env: string, code?: string): Promise<string> {
  const wait = await openWait(project.id, env);
  if (!wait) return `Nothing is waiting for a database change on ${project.name} ${envName(env)}.`;
  const key = schemaKey(project, wait);
  const { destructive } = describePlan(wait.plan);
  const task = await findTaskByDeploySha(project.id, wait.sha);
  const asked = await confirmAction(
    project,
    key,
    code,
    schemaAsk(project, wait, task),
    'approve the database change',
    'nothing was changed.',
  );
  if (!asked.ok) {
    if (!asked.ask) return asked.message;
    return [
      `This changes the ${envName(env)} database for ${project.name}: it ${sayPlan(wait.plan)}.`,
      destructive.length ? `Careful: ${destructive.join('; ')}. That can't be undone.` : 'Nothing in it loses data.',
      asked.line,
    ].join(' ');
  }
  return releaseSchema(project, wait, 'Claude');
}

function schemaAsk(project: Project, wait: SchemaWait, task: Task | null): CodeAsk {
  const { destructive } = describePlan(wait.plan);
  return {
    subject: { project: project.name, taskId: task?.id, ref: task?.ref, taskTitle: task?.title },
    body: `Approve a ${envName(wait.env)} database change: it ${sayPlan(wait.plan)}.${destructive.length ? ` Loses data: ${destructive.join('; ')}.` : ''}${wait.runUrl ? `\n${wait.runUrl}` : ''}`,
    link: wait.runUrl || undefined,
  };
}

// ---- Web app: the same confirmation, as a sheet ----

export interface SchemaApprovalView {
  taskId: number;
  project: string;
  env: 'prod' | 'staging';
  envLabel: string;
  lines: string[];
  destructive: string[];
  loosesData: boolean;
  prUrl: string | null;
  filesUrl: string | null;
  runUrl: string | null;
  enhancedSecurity: boolean;
}

async function waitOfTask(taskId: number): Promise<{ task: Task; project: Project; wait: SchemaWait } | null> {
  const task = await getTask(taskId);
  if (!task || !task.schemaWait) return null;
  const project = await getProject(task.projectId);
  if (!project) return null;
  const wait = await openWait(project.id, task.schemaWait);
  if (!wait || wait.approvedAt) return null;
  if (wait.env === 'prod' && task.deploySha && wait.sha !== task.deploySha) return null;
  return { task, project, wait };
}

export async function schemaApprovalView(taskId: number): Promise<SchemaApprovalView | null> {
  const w = await waitOfTask(taskId);
  if (!w) return null;
  const { lines, destructive } = describePlan(w.wait.plan);
  return {
    taskId,
    project: w.project.name,
    env: w.wait.env as 'prod' | 'staging',
    envLabel: envName(w.wait.env),
    lines,
    destructive,
    loosesData: destructive.length > 0,
    prUrl: w.task.prUrl,
    filesUrl: w.task.prUrl ? `${w.task.prUrl}/files` : null,
    runUrl: w.wait.runUrl,
    enhancedSecurity: w.project.enhancedSecurity,
  };
}

export type SchemaCodeResult = { ok: true; code: string | null; sent: boolean; expiresInMinutes: number; text: string } | { ok: false; text: string };

// Makes a fresh code (the old one stops working). Enhanced security ON: it goes
// to the phone only and is never returned. OFF: it is returned for the sheet.
export async function requestSchemaCode(taskId: number, store?: CodeStore): Promise<SchemaCodeResult> {
  const w = await waitOfTask(taskId);
  if (!w) return { ok: false, text: 'Nothing is waiting for a database change on that task.' };
  const key = schemaKey(w.project, w.wait);
  if (await enhancedOn(w.project)) {
    const say = await confirmWithPhone(key, undefined, schemaAsk(w.project, w.wait, w.task), 'nothing was changed.', store);
    if (say !== codeSent()) return { ok: false, text: say ?? codeSent() };
    return { ok: true, code: null, sent: true, expiresInMinutes: 5, text: 'The code is on your phone. It works once and expires in 5 minutes.' };
  }
  let code = '';
  const issued = await issueCode(key, async (c) => void (code = c), store);
  if (!issued.ok) return { ok: false, text: issued.reason === 'locked' ? 'Too many wrong codes. Try again in a few minutes.' : "Couldn't make a code." };
  return { ok: true, code, sent: false, expiresInMinutes: 5, text: 'Type this code to approve. It works once and expires in 5 minutes.' };
}

export async function approveSchemaWeb(taskId: number, given: string, store?: CodeStore): Promise<{ ok: boolean; text: string }> {
  const w = await waitOfTask(taskId);
  if (!w) return { ok: false, text: 'Nothing is waiting for a database change on that task.' };
  const r = await checkCode(schemaKey(w.project, w.wait), given, store);
  if (r === 'ok') return { ok: true, text: await releaseSchema(w.project, w.wait, 'the web app') };
  if (r === 'locked') return { ok: false, text: 'Too many wrong codes. The code is cancelled; try again in a few minutes. Nothing was changed.' };
  if (r === 'wrong') return { ok: false, text: "That code didn't match. Nothing was changed." };
  return { ok: false, text: 'That code has expired or was already used. Get a new one. Nothing was changed.' };
}

export async function waitingProjects(): Promise<SchemaWait[]> {
  return openWaits();
}


// ---- Planning tasks: the plan document on the task's branch is the source of truth ----

export interface PlanView {
  path: string | null;
  text: string | null;
  questions: PlanQuestion[];
  answered: number;
  total: number;
  suggested: SuggestedTask[];
  spawned: number[];
  /** Answers held in the database until "Done answering". */
  held?: number;
}

// The plan file: the recorded path, else the first changed markdown file under docs/plans/.
async function planFile(task: Task, project: Project, changed: string[] = []): Promise<{ path: string; text: string; sha: string } | null> {
  if (config.isPreview) {
    // Preview copies have no GitHub: the demo plan document lives in the database.
    const { rows } = await pool.query<{ plan_doc: string | null }>('SELECT plan_doc FROM tasks WHERE id = $1', [task.id]);
    const doc = rows[0]?.plan_doc;
    return doc && task.planPath ? { path: task.planPath, text: doc, sha: 'preview' } : null;
  }
  const repo = repoOf(project);
  const candidates = [task.planPath, ...changed.filter((f) => /^docs\/plans\/.*\.md$/i.test(f))].filter((x): x is string => !!x);
  for (const path of [...new Set(candidates)]) {
    const f = await github.getFile(repo, path, task.branch);
    if (f) return { path, ...f };
  }
  return null;
}

async function readPlanProgress(task: Task, project: Project, changed: string[]): Promise<void> {
  try {
    const f = await planFile(task, project, changed);
    if (!f) return;
    const p = planProgress(parseQuestions(f.text));
    if (p.answered !== task.planAnswered || p.total !== task.planTotal || f.path !== task.planPath) {
      await updateTask(task.id, { planPath: f.path, planAnswered: p.answered, planTotal: p.total });
    }
  } catch (err) {
    console.error('readPlanProgress failed', err);
  }
}

export async function planView(taskId: number): Promise<PlanView> {
  const { task, project } = await loadTask(taskId);
  if (task.taskType !== 'planning') throw new Error('That is a change task, it has no plan document.');
  const f = await planFile(task, project);
  if (!f) return { path: task.planPath, text: null, questions: [], answered: 0, total: 0, suggested: [], spawned: task.planSpawned ?? [] };
  // Held answers (not committed yet) show as answered; the owner commits them with "Done answering".
  const text = applyHeldAnswers(f.text, await heldPlanAnswers(task.id));
  const questions = parseQuestions(text);
  const p = planProgress(questions);
  return { path: f.path, text, questions, answered: p.answered, total: p.total, suggested: parseSuggestedTasks(text), spawned: task.planSpawned ?? [], held: (await heldPlanAnswers(task.id)).length };
}

async function heldPlanAnswers(taskId: number): Promise<{ id: string; answer: string; at: Date }[]> {
  const { rows } = await pool.query<{ question_id: string; answer: string; updated_at: Date }>('SELECT question_id, answer, updated_at FROM plan_pending_answers WHERE task_id = $1 ORDER BY question_id', [taskId]);
  return rows.map((r) => ({ id: r.question_id, answer: r.answer, at: r.updated_at }));
}
function applyHeldAnswers(text: string, held: { id: string; answer: string }[]): string {
  let out = text;
  for (const h of held) out = applyAnswer(out, h.id, h.answer) ?? out;
  return out;
}

// OP #718: an answer is held in the database, not committed. One commit follows when the owner taps "Done answering",
// or after 10 quiet minutes (`commitQuietPlanAnswers`), so a plan is never left uncommitted overnight.
export async function answerPlanQuestion(taskId: number, questionId: string, answer: string): Promise<{ text: string; answered: number; total: number; held: number }> {
  const { task, project } = await loadTask(taskId);
  if (task.taskType !== 'planning') throw new Error('That is a change task, it has no plan document.');
  if (task.state === 'merged' || task.state === 'closed') throw new Error('The plan is already merged or closed, so it can no longer be edited.');
  if (task.runActive) throw new Error('The coding session is still working on the plan. Answer when it has finished.');
  const f = await planFile(task, project);
  if (!f) throw new Error('The plan document is not on the branch yet.');
  if (applyAnswer(f.text, questionId, answer) === null) throw new Error(`There is no question ${questionId} to answer in ${f.path}, or the answer was empty.`);
  const clean = answer.replace(/\s*\n\s*/g, ' ').trim();
  await pool.query(
    `INSERT INTO plan_pending_answers (task_id, question_id, answer) VALUES ($1, $2, $3)
     ON CONFLICT (task_id, question_id) DO UPDATE SET answer = EXCLUDED.answer, updated_at = now()`,
    [task.id, questionId.toUpperCase(), clean],
  );
  const held = await heldPlanAnswers(task.id);
  const p = planProgress(parseQuestions(applyHeldAnswers(f.text, held)));
  await updateTask(task.id, { planAnswered: p.answered, planTotal: p.total, lastNote: `Answered ${questionId.toUpperCase()} in the plan (${p.answered} of ${p.total}), tap Done answering to save` });
  return { text: `Held. ${p.answered} of ${p.total} answered. Tap "Done answering" to save them in one commit.`, answered: p.answered, total: p.total, held: held.length };
}

/** "Done answering": every held answer goes into the plan on the task's branch in one commit. */
export async function commitPlanAnswers(taskId: number): Promise<{ text: string; answered: number; total: number; held: number }> {
  const { task, project } = await loadTask(taskId);
  if (task.taskType !== 'planning') throw new Error('That is a change task, it has no plan document.');
  const held = await heldPlanAnswers(taskId);
  const f = await planFile(task, project);
  if (!f) throw new Error('The plan document is not on the branch yet.');
  if (!held.length) {
    const p = planProgress(parseQuestions(f.text));
    return { text: 'Nothing to save: no held answers.', answered: p.answered, total: p.total, held: 0 };
  }
  if (task.runActive) throw new Error('The coding session is still working on the plan. Save the answers when it has finished.');
  const next = applyHeldAnswers(f.text, held);
  if (config.isPreview) await pool.query('UPDATE tasks SET plan_doc = $2 WHERE id = $1', [task.id, next]);
  else await github.putFile(repoOf(project), f.path, task.branch, next, planAnswersMessage(task.id, held.map((h) => h.id)));
  // Only what was committed is released: an answer given meanwhile stays held.
  for (const h of held) await pool.query('DELETE FROM plan_pending_answers WHERE task_id = $1 AND question_id = $2 AND updated_at = $3', [taskId, h.id, h.at]);
  const p = planProgress(parseQuestions(next));
  await updateTask(task.id, { planPath: f.path, planAnswered: p.answered, planTotal: p.total, lastNote: `Saved ${held.length} plan answer${held.length === 1 ? '' : 's'} in one commit (${p.answered} of ${p.total})` });
  return { text: `Saved ${held.length} answer${held.length === 1 ? '' : 's'} in one commit. ${p.answered} of ${p.total} answered.`, answered: p.answered, total: p.total, held: 0 };
}

/** Sweep: held answers that have been quiet for 10 minutes are committed. */
export async function commitQuietPlanAnswers(): Promise<number> {
  const { rows } = await pool.query<{ task_id: string; last: Date }>('SELECT task_id, max(updated_at) AS last FROM plan_pending_answers GROUP BY task_id');
  let n = 0;
  for (const r of rows) {
    if (!planAnswersDue(r.last)) continue;
    try { await commitPlanAnswers(Number(r.task_id)); n++; } catch (err) { console.error('commitQuietPlanAnswers failed', r.task_id, err); }
  }
  return n;
}

export interface DiagnosisView {
  path: string | null;
  text: string | null;
  summary: string;
  confidence: Findings['confidence'];
  fixes: SuggestedFix[];
  missing: string[];
  /** The change tasks made from it, if any. */
  spawned: number[];
}

// The findings document: the recorded path on the task's branch (the demo copy lives in the database on previews).
async function diagnosisFile(task: Task, project: Project): Promise<{ path: string; text: string } | null> {
  if (!task.planPath) return null;
  if (config.isPreview) {
    const { rows } = await pool.query<{ plan_doc: string | null }>('SELECT plan_doc FROM tasks WHERE id = $1', [task.id]);
    return rows[0]?.plan_doc ? { path: task.planPath, text: rows[0].plan_doc } : null;
  }
  const f = await github.getFile(repoOf(project), task.planPath, task.branch);
  return f ? { path: task.planPath, text: f.text } : null;
}

async function readDiagnosisProgress(task: Task, project: Project): Promise<void> {
  try {
    const f = await diagnosisFile(task, project);
    if (!f) return;
    const p = parseFindings(f.text);
    if (p.confidence !== task.diagnosisConfidence || p.fixes.length !== task.diagnosisFixes) {
      await updateTask(task.id, { diagnosisConfidence: p.confidence, diagnosisFixes: p.fixes.length });
    }
  } catch (err) {
    console.error('readDiagnosisProgress failed', err);
  }
}

export async function diagnosisView(taskId: number): Promise<DiagnosisView> {
  const { task, project } = await loadTask(taskId);
  if (task.taskType !== 'diagnosis') throw new Error('That is not a diagnosis task.');
  const f = await diagnosisFile(task, project);
  const p = f ? parseFindings(f.text) : null;
  return { path: f?.path ?? task.planPath, text: f?.text ?? null, summary: p?.summary ?? '', confidence: p?.confidence ?? null, fixes: p?.fixes ?? [], missing: p?.missing ?? [], spawned: task.planSpawned ?? [] };
}

// "Turn into fix task": one change task from the picked suggested fixes (all when none are picked). It is made in the Backlog, so
// the owner can edit it before it starts; the diagnosis is then done (nothing deploys). Pressing twice makes one task.
export async function turnDiagnosisIntoTask(taskId: number, picked: number[] = [], start = false): Promise<{ text: string; id: number | null }> {
  const { task, project } = await loadTask(taskId);
  if (task.taskType !== 'diagnosis') throw new Error('Only a diagnosis can be turned into a fix task.');
  if (task.runActive) throw new Error('The diagnosis is still running. Turn it into a task when the findings are ready.');
  if (task.state === 'closed') throw new Error('The diagnosis is closed.');
  const made = task.planSpawned ?? [];
  if (made.length) return { text: `A fix task was already made from this diagnosis: #${made[0]}.`, id: made[0]! };
  const view = await diagnosisView(taskId);
  if (!view.text) throw new Error('The findings document is not on the branch yet.');
  const unknown = picked.filter((n) => !view.fixes.some((f) => f.n === n));
  if (unknown.length) throw new Error(`There is no suggested fix ${unknown.join(', ')} in the findings. They are ${view.fixes.map((f) => f.n).join(', ') || 'none'}.`);
  const chosen = picked.length ? view.fixes.filter((f) => picked.includes(f.n)) : view.fixes;
  if (!(await claimPlanSpawn(task.id))) {
    const again = (await getTask(task.id))?.planSpawned ?? [];
    return { text: `A fix task was already made from this diagnosis${again.length ? `: #${again[0]}` : ''}.`, id: again[0] ?? null };
  }
  try {
    const title = `Fix: ${task.title.replace(/^(find out why|diagnosis:?)\s*/i, '')}`.slice(0, 80);
    const brief = fixTaskBrief({ taskId: task.id, title: task.title, path: view.path, summary: view.summary, confidence: view.confidence, fixes: chosen, text: view.text });
    const fix = await startTask(project, title, brief, [], !start);
    await updateTask(fix.id, { planTaskId: task.id });
    await updateTask(task.id, { planSpawned: [fix.id], lastNote: `Turned into fix task ${idRef(fix.id)}` });
    await addRound({ taskId: task.id, kind: 'kind', brief: `Turned into fix task ${idRef(fix.id)}`, detail: chosen.length ? chosen.map((f) => `${f.n}. ${f.title}`).join('; ') : 'No suggested fixes were picked.', outcome: 'done' });
    return { text: start ? `Started fix task ${idRef(fix.id)} from the findings.` : `Made fix task ${idRef(fix.id)} in the Backlog from the findings. Edit it, then start it.`, id: fix.id };
  } catch (err) {
    await pool.query(`UPDATE tasks SET plan_spawned = NULL WHERE id = $1`, [task.id]);
    throw err;
  }
}

export interface SpawnItem { title: string; brief: string; after?: number | null }
export type SpawnMode = 'chain' | 'one_task' | 'milestones' | 'computer';
export const SPAWN_MODES: SpawnMode[] = ['chain', 'one_task', 'milestones', 'computer'];

// Turns a finished plan into change tasks. `after` is the 1-based position of an earlier item it waits for (until live).
// When effort and the chain say several small tasks would each pay the fixed overhead, nothing is created until the owner
// picks a size (`mode`): small tasks, milestones or one big task. The choice is stored on the plan and not asked again.
// Autopilot never passes a mode, so it always stops at the offer.
export async function spawnTasksFromPlan(taskId: number, items: SpawnItem[], modeIn?: SpawnMode, groupsIn?: { title: string; steps: number[] }[], replace: number[] = []): Promise<{ text: string; ids: number[]; offer?: { recommended: SpawnMode; reasons: string[]; milestones: number; groups: { title: string; steps: number[] }[] } }> {
  const { task, project } = await loadTask(taskId);
  if (task.taskType !== 'planning') throw new Error('Only a planning task can be turned into change tasks.');
  if (!items.length) throw new Error('Add at least one task.');
  if (items.length > 12 && !modeIn && !task.offerChoice) throw new Error('At most 12 tasks at once.');
  const view = await planView(taskId);
  if (!view.total ? false : view.answered < view.total) throw new Error(`Answer all the open questions first (${view.answered} of ${view.total} answered).`);
  items.forEach((it, i) => {
    if (!it.title.trim() || !it.brief.trim()) throw new Error(`Task ${i + 1} needs a title and a description.`);
    if (it.after != null && (it.after < 1 || it.after > i)) throw new Error(`Task ${i + 1} can only wait for an earlier task.`);
  });
  if ((task.planSpawned ?? []).length) {
    const made = task.planSpawned ?? [];
    return { text: `Tasks were already created from this plan${made.length ? `: ${made.map((n) => `#${n}`).join(', ')}` : ''}.`, ids: made };
  }
  const sizing = sizePlan(items, sizingFrom((await getSettings(project.id)) ?? defaultSettings()));
  const mode = (modeIn ?? (task.offerChoice as SpawnMode | null)) || null;
  if (!mode && sizing.offer) {
    await updateTask(task.id, { offerRecommended: sizing.recommended });
    return { text: offerText(sizing, items.length), ids: [], offer: { recommended: sizing.recommended, reasons: sizing.reasons, milestones: sizing.milestones.length, groups: sizing.milestones } };
  }
  const chosen: SpawnMode = mode ?? 'chain';
  if (items.length > 12 && chosen === 'chain') throw new Error('At most 12 tasks at once.');
  // Pressing it twice must not create the tasks twice: the first call claims the plan, later ones report what exists.
  if (!(await claimPlanSpawn(task.id))) {
    const made = (await getTask(task.id))?.planSpawned ?? [];
    return { text: `Tasks were already created from this plan${made.length ? `: ${made.map((n) => `#${n}`).join(', ')}` : ''}.`, ids: made };
  }
  await updateTask(task.id, { offerChoice: chosen, ...(sizing.offer ? { offerRecommended: sizing.recommended } : {}) });
  const planText = (view.text ?? '').slice(0, 30000);
  // OP #696 (Q3): the tasks made from a plan live in the plan task's own feature, as long as it is still open for tasks.
  const planFeature = await releaseOfTask(task.id).catch(() => null);
  const planFeatureId = planFeature && planFeature.state === 'open' && planFeature.stage === 'building' ? planFeature.id : null;
  const ids: number[] = [];
  const link = async (id: number, effort: number) => { await updateTask(id, { planTaskId: task.id, effortEstimate: effort }); };
  try {
    if (chosen === 'computer') {
      const created = await startComputerTask(project, task, items, view.path, view.questions, replace);
      ids.push(created.id);
      await link(created.id, Math.min(100, items.reduce((n, _, i) => n + sizing.efforts[i]!.score, 0)));
      await updateTask(task.id, { planSpawned: ids });
    } else if (chosen === 'chain') {
      for (const [i, it] of items.entries()) {
        const dep = spawnDeps(it.after, ids);
        const brief = [
          briefWithAnswers(it.brief, it, view.questions),
          ``,
          `This is part ${i + 1} of ${items.length} of the plan from OpenPocket task ${task.ref} (${task.title}). Build only this part. The plan is kept on ${project.defaultBranch} at \`${view.path ?? 'docs/plans'}\` (once merged); the whole plan, with the owner's answers, follows.`,
          ``,
          `<plan path="${view.path ?? ''}">`,
          planText,
          `</plan>`,
        ].join('\n');
        const created = await startTask(project, spawnTitle(it.title, it.after), brief, dep, false, 'change', undefined, undefined, undefined, planFeatureId);
        ids.push(created.id);
        await link(created.id, sizing.efforts[i]!.score);
        await updateTask(task.id, { planSpawned: ids });
      }
    } else {
      // One big task, or one per milestone in build order, each after the previous is live. One session per feature, inside the brief.
      // The owner may have regrouped the milestones: every step exactly once, in build order within and across groups.
      if (groupsIn && chosen === 'milestones') {
        const flat = groupsIn.flatMap((g) => g.steps);
        if (flat.length !== items.length || [...flat].sort((a, b) => a - b).some((n, i) => n !== i + 1) || groupsIn.some((g) => !g.steps.length || !g.title.trim())) throw new Error('Every step must be in exactly one milestone, and each milestone needs a title.');
      }
      const groups = chosen === 'one_task' ? [{ title: task.title, steps: items.map((_, i) => i + 1) }] : groupsIn && chosen === 'milestones' ? groupsIn : sizing.milestones.length ? sizing.milestones : [{ title: task.title, steps: items.map((_, i) => i + 1) }];
      const maxMinutes = Number(((await getSettings(project.id)) ?? defaultSettings()).big_max_minutes);
      for (const g of groups) {
        const brief = bigBrief({
          taskId: task.id, planTitle: task.title, planPath: view.path, planText, title: g.title, total: items.length, maxMinutes,
          steps: g.steps.map((n) => ({ n, item: items[n - 1]!, brief: briefWithAnswers(items[n - 1]!.brief, items[n - 1]!, view.questions) })),
        });
        const created = await startTask(project, chosen === 'one_task' ? g.title : g.title.slice(0, 120), brief, ids.length ? spawnDeps(ids.length, ids) : [], false, 'change', undefined, undefined, g.steps.map((n) => ({ n, title: items[n - 1]!.title })), planFeatureId);
        ids.push(created.id);
        await link(created.id, Math.min(100, g.steps.reduce((n, k) => n + sizing.efforts[k - 1]!.score, 0)));
        await updateTask(task.id, { planSpawned: ids });
      }
    }
  } catch (err) {
    // Nothing made: release the claim so it can be retried. Some made: keep them, so a retry cannot duplicate.
    if (!ids.length) await pool.query('UPDATE tasks SET plan_spawned = NULL, offer_choice = NULL WHERE id = $1', [task.id]);
    throw err;
  }
  await updateTask(task.id, { lastNote: `Turned into change tasks: ${ids.map((n) => `#${n}`).join(', ')}` });
  return { text: `Created ${ids.length} change task${ids.length === 1 ? '' : 's'}: ${ids.map((n) => `#${n}`).join(', ')}.`, ids };
}

// "Do it on your computer" (#446): no run, no minutes. The task waits in awaiting_push (Needs action, Do it) with the Claude Code prompt as
// its plan; the owner pushes the branch and OpenPocket opens the PR (checkAwaitingPush). The items stay on the task for the PR summary.
// Tasks it replaces (an existing chain) are closed when not started; their dependents now wait for this one, after_ready becoming after_live.
async function startComputerTask(project: Project, planTask: Task, items: SpawnItem[], planPath: string | null, questions: PlanView['questions'], replace: number[]): Promise<Task> {
  if (!project.enabled) throw new Error(`${project.name} is switched off in OpenPocket.`);
  const branch = await freeBranch(project, planTask.title);
  const steps = items.map((it, i) => ({ n: i + 1, title: it.title, brief: briefWithAnswers(it.brief, it, questions) }));
  const prompt = computerPrompt({ taskId: planTask.id, title: planTask.title, branch, defaultBranch: project.defaultBranch, planPath, steps });
  const task = await createTask(project.id, planTask.title, prompt, branch, [], false, 'change', null);
  const planFeature = await releaseOfTask(planTask.id).catch(() => null);
  await featureFor(task.id, planFeature && planFeature.state === 'open' && planFeature.stage === 'building' ? planFeature.id : null, project.userId, await featureDeps()).catch((err) => console.error('feature for the computer task failed', err));
  await saveBrief(task.id, prompt);
  await updateTask(task.id, { isComputer: true, computerItems: steps, state: 'awaiting_push', lastNote: `Run the prompt on your computer, then push ${branch}` });
  await addRound({ taskId: task.id, kind: 'start', brief: prompt, detail: 'Done on your computer: no run started' });
  if (replace.length) await replaceWithComputer(project, task.id, replace);
  return (await getTask(task.id))!;
}

// Tasks replaced by a computer task: not started ones are closed with the note, dependents are re-pointed (never silently after_ready).
async function replaceWithComputer(project: Project, computerId: number, replaced: number[]): Promise<void> {
  for (const id of replaced) {
    const t = await getTask(id);
    if (t && t.projectId === project.id && ['awaiting', 'backlog'].includes(t.state)) {
      await updateTask(id, { state: 'closed', lastNote: `Replaced by ${idRef(computerId)} (done on the computer)` });
      await addRound({ taskId: id, kind: 'close', brief: `Replaced by ${idRef(computerId)} (done on the computer)`, outcome: 'stopped' });
    }
  }
  for (const t of await listTasks({ projectId: project.id, limit: 500 })) {
    if (t.id === computerId || replaced.includes(t.id) || !t.dependsOn?.some((d) => replaced.includes(d.taskId))) continue;
    const sw = switchReplacedDeps(t.dependsOn, replaced, computerId);
    const had = t.dependsOn.some((d) => replaced.includes(d.taskId) && d.criterion === 'after_ready');
    await updateTask(t.id, { dependsOn: sw.deps, lastNote: had ? `Now waits for ${idRef(computerId)} to be live (it was "after ready"; the computer task has no ready stage before its pull request)` : `Now waits for ${idRef(computerId)}` });
  }
}

// The sweep: a computer task whose branch has been pushed gets its pull request from OpenPocket, titled "OpenPocket #n: title" with one
// summary line per step, and from then on is tracked like any task (refresh, checks, preview rule, deploy, the 40+ files rule).
// No reminder and no cancelling here, however long the push takes.
export async function checkAwaitingPush(): Promise<void> {
  for (const t of await awaitingPushTasks()) await openPushedPull(t.id).catch((err) => console.error(`push check of task ${t.id} failed`, err));
}

export async function openPushedPull(taskId: number): Promise<'opened' | 'waiting' | 'gone'> {
  const task = await getTask(taskId);
  if (!task || task.state !== 'awaiting_push') return 'gone';
  const project = (await getProject(task.projectId))!;
  const repo = repoOf(project);
  const prog = await github.branchProgress(repo, project.defaultBranch, task.branch);
  if (!prog.exists || !hasPushedWork(prog.aheadBy)) return 'waiting';
  const summaries = stepSummaries(prog.subjects ?? [], (task.computerItems ?? []).map((s) => ({ n: s.n, title: s.title })));
  const pr = await github.createPull(repo, task.branch, await taskPrBase(project, task), task.title, computerPrBody(task.id, task.planTaskId, summaries), task.id);
  await updateTask(task.id, { state: 'pr_open', prNumber: pr.number, prUrl: pr.url, lastNote: 'Pull request opened from your pushed branch', checks: 'running', checksDetail: null, conflicts: false });
  await addRound({ taskId: task.id, kind: 'followup', brief: 'Pushed from your computer: OpenPocket opened the pull request', detail: summaries.join('\n'), outcome: 'done' });
  await announce({ projectId: project.id, taskId: task.id, kind: 'pr', title: `${project.name}: ${task.title}: pull request opened`, body: `Your pushed branch has a pull request now (#${pr.number}); checks are running.`, link: pr.url });
  await refresh(task.id).catch(() => null);
  return 'opened';
}

// The owner's "Done, I pushed it": look right now instead of waiting for the sweep.
export async function computerPushed(taskId: number): Promise<string> {
  const r = await openPushedPull(taskId);
  if (r === 'gone') throw new Error(`${idRef(taskId)} is not waiting for a push.`);
  return r === 'opened' ? 'Found your branch and opened the pull request.' : "I can't see the pushed branch yet. Push it with the command at the end of the prompt, then try again.";
}

// The owner sets the kind by hand (source chosen). Planning is decided at creation (it has a plan
// document), so a task cannot become or stop being one here.
export async function setTaskKind(taskId: number, kind: Kind): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  const isPlanning = task.kind === 'planning' || task.taskType === 'planning';
  if (kind === 'diagnosis' || task.taskType === 'diagnosis') throw new Error('A diagnosis is decided when it is started: a change task cannot become one, and a diagnosis cannot become another kind.');
  if ((kind === 'planning') !== isPlanning) {
    throw new Error(kind === 'planning' ? 'A change task cannot become a planning task. Start a planning task instead.' : 'A planning task cannot become another kind.');
  }
  if (task.kind === kind && task.kindSource === 'chosen') return `Task ${idRef(taskId)} is already a ${kindLabel(kind)} task.`;
  const c = chooseKind(kind);
  await updateTask(taskId, { kind: c.kind, kindSource: c.source, kindAlso: c.also, kindChangedFrom: null, kindReason: null });
  if (task.state !== 'backlog') {
    await addRound({ taskId, kind: 'kind', brief: task.kind ? `Changed from ${kindLabel(task.kind)} to ${kindLabel(kind)} by you.` : `Set to ${kindLabel(kind)} by you.`, outcome: 'done' });
  }
  return `Task ${idRef(taskId)} is now a ${kindLabel(kind)} task.`;
}

// The diff is the truth about the kind: store it and say so in History when the kind changed.
// An auto-deploy that the kind no longer allows: back to waiting for the owner, nothing merged.
async function cancelAutoDeploy(task: Task, project: Project): Promise<void> {
  const why = autoDeployBlock(task) ?? 'its kind changed';
  await leaveTrain(trainRepo, task.id, Date.now());
  await updateTask(task.id, { state: task.previewUrl ? 'preview_ready' : 'pr_open', prodQueuedAt: null, prodForce: false, autoQueued: false, lastNote: `Auto-deploy cancelled: ${why}` });
  await addRound({ taskId: task.id, kind: 'prod', brief: 'Auto-deploy cancelled', outcome: 'failed', detail: `Not merged: ${why}.` });
  await announce({ projectId: project.id, taskId: task.id, kind: 'update', status: 'Auto-deploy cancelled', title: `${project.name}: ${task.title} auto-deploy cancelled`, summary: `It was not deployed by itself: ${why}.`, action: kindAction(task.kind, 'Check it, then deploy.'), body: `Auto-deploy was cancelled before the merge: ${why}.`, link: task.prUrl }, true);
}

async function applyKindFromDiff(task: Task, detected: ReturnType<typeof kindsFromChange>, files: string[]): Promise<void> {
  const u = applyDetected({ kind: task.kind, source: task.kindSource, also: task.kindAlso }, detected);
  // Risk: from the kind and the files; lowered only for preview, review and planning (risk.ts).
  const prevRisk = task.riskScore === null ? null : { score: task.riskScore, reasons: task.riskReasons };
  const r = updateRisk(prevRisk, scoreRisk({ kind: u.kind, kindAlso: u.also, files, aiFixes: await aiConflictCount(task.id) }), u.kind, u.also);
  const riskChanged = r.score !== task.riskScore || r.reasons.join('|') !== task.riskReasons.join('|');
  if (riskChanged) await updateTask(task.id, { riskScore: r.score, riskReasons: r.reasons });
  if (riskChanged && r.lowered && task.state !== 'backlog') await addRound({ taskId: task.id, kind: 'kind', brief: `Risk lowered from ${task.riskScore} to ${r.score}: ${riskText(r)}.`, outcome: 'done' });
  if (u.kind === task.kind && u.source === task.kindSource && u.also.join() === task.kindAlso.join()) return;
  await updateTask(task.id, {
    kind: u.kind, kindSource: u.source, kindAlso: u.also,
    ...(u.changedFrom ? { kindChangedFrom: u.changedFrom, kindReason: u.reason } : {}),
  });
  if (u.event) await addRound({ taskId: task.id, kind: 'kind', brief: u.event, outcome: 'done' });
  const project = await getProject(task.projectId);
  // A queued auto-deploy that the new kind forbids is cancelled now, not only at the merge.
  const now = await getTask(task.id);
  if (project && now && now.state === 'prod_queued' && now.autoQueued && autoDeployBlock(now)) await cancelAutoDeploy(now, project);
  // Only a riskier kind is news: the owner's next step changed. Archived and backlog tasks stay silent (announce / state).
  if (u.riskier && project && u.changedFrom && u.kind && !['backlog', 'awaiting'].includes(task.state)) {
    await announce({
      projectId: task.projectId, taskId: task.id, kind: 'update', status: `Now a ${u.kind} change`,
      title: `${project.name}: ${task.title} is now a ${u.kind} change`,
      summary: `It was a ${u.changedFrom} task, but ${u.reason}, so it is now a ${u.kind} change.`,
      action: kindAction(u.kind, 'Open it to see what changed.'), body: u.event ?? '', link: task.prUrl, pushClass: 'risky_kind',
    }, true);
  }
}

// ---- Autopilot engine (autopilotengine.ts) ----
// The sweep step: for each project with autopilot on, does in the owner's place what its settings allow on tasks
// in Needs action: re-runs hiccups, sends failing checks back, approves low-risk work. One action per task per
// sweep. Every action is an audit row (task_rounds kind 'autopilot', origin auto) and a quiet line in History;
// the only push is when it hands a task back. Counters come from those rows and are never reset by autopilot.
const toEngine = (t: Task): EngineTask => ({
  state: t.state, runActive: t.runActive, archived: t.archiveOverride === 'archived' || t.status.key === 'paused', taskType: t.taskType,
  checks: t.checks, previewDeploy: t.previewDeploy, conflicts: t.conflicts, failure: t.failure, manual: !!t.manual,
  agentSteps: t.agentSteps, agentSafe: t.agentSafe, schemaWait: !!t.schemaWait, depBlock: t.depBlock, followups: t.followups.length,
  kind: t.kind, kindAlso: t.kindAlso, changeType: t.changeType, riskScore: t.riskScore, approved: !!t.autopilotApprovedAt,
  previewStale: t.status.key === 'nopreview' && t.needsPreview !== false && t.state !== 'merged',
});

const ACTION_BRIEF: Record<AutoAction, string> = {
  send_back: 'Autopilot sent it back', rerun_checks: 'Autopilot re-ran the checks', rerun_preview: 'Autopilot re-ran the preview',
  approve: 'Autopilot approved it', give_up: 'Autopilot handed it back',
};

export async function runAutopilot(): Promise<number> {
  if (config.isPreview || config.environment !== 'production') return 0;
  let acted = 0;
  const projects = new Map<number, Project | null>();
  for (const t of await listTasks({ activeOnly: true, limit: 200 })) {
    try {
      if (!projects.has(t.projectId)) projects.set(t.projectId, await getProject(t.projectId));
      const project = projects.get(t.projectId);
      // Self-fix (re-runs, send-backs, max 2 tries) runs for every project; only approving needs autopilot switched on.
      if (!project?.enabled) continue;
      const budget = await autopilotRunsToday(project.id);
      const v = autopilotDecide(project.autopilot, toEngine(t), await autopilotCounts(t.id), budget);
      if (!v.action) continue;
      // Written first, so a crash in the middle cannot repeat the action.
      const record = (outcome: 'done' | 'failed', detail: string) => addRound({ taskId: t.id, kind: 'autopilot', origin: 'auto', autoAction: v.action!, brief: ACTION_BRIEF[v.action!], detail, outcome });
      try {
        if (v.action === 'send_back') await continueTask(t.id, v.brief!, [], 'auto');
        else if (v.action === 'rerun_checks') await rerunFailedChecks(t.id, 'auto');
        else if (v.action === 'rerun_preview') { const r = await rebuildPreview(t.id); if (!r.done) throw new Error(r.message); }
        else if (v.action === 'approve') {
          await updateTask(t.id, { autopilotApprovedAt: new Date().toISOString(), lastNote: 'Approved by autopilot' });
          // The driver acts only through the machine: the same move the owner's "go live" makes, judged by the table.
          if (mayGoLive(project.autopilot, t) && t.prNumber && checkMove(t.taskType, t.state, 'prod_queued', AUTOPILOT_EVENT).ok) {
            await enqueueProd(project, t, t.prNumber, false, 'Approved by autopilot', null, false, { cause: AUTOPILOT_EVENT, actor: 'autopilot' });
            await updateTask(t.id, { autoQueued: true });
          }
        } else {
          await announce({
            projectId: project.id, taskId: t.id, kind: 'failed', status: 'Autopilot gave up',
            title: `${project.name}: ${t.title}`, summary: `Autopilot gave up: ${v.why}`, action: 'Open it and decide what to do.', body: v.why, link: t.prUrl,
          }, true);
        }
        await record('done', v.why);
      } catch (err) {
        await record('failed', `${v.why} It did not work: ${(err as Error).message}`);
        console.error(`autopilot ${v.action} on task ${t.id} failed`, err);
      }
      acted++;
    } catch (err) {
      console.error(`autopilot check of task ${t.id} failed`, err);
    }
  }
  return acted;
}


// ---- live progress of machine runs (OP #528) ---------------------------------------------------------------------

// An open machine job, shaped like the GitHub run refresh reads: queued until the machine took it, then in progress.
function machineAsRun(m: MachineRun): github.Run {
  return { id: -m.jobId, url: m.url, status: m.status === 'running' ? 'in_progress' : 'queued', conclusion: null, startedAt: m.startedAt ?? m.queuedAt, createdAt: m.queuedAt };
}

// The machine took the job: the task shows as running at once, with the machine's live log as its run link,
// and the follow-ups it carries count as ran (a GitHub run gets the same from checkDispatch).
export async function machineRunStarted(taskId: number, jobId: number, machineName: string, requestIds: number[]): Promise<void> {
  const task = await getTask(taskId);
  if (!task) return;
  const url = runLogUrl(taskId, jobId);
  await updateTask(task.id, {
    runActive: true,
    runUrl: url,
    waitReason: null,
    ...(task.state === 'stopped' ? {} : { state: 'working' as const }),
    lastNote: `Running on ${machineName}`,
  });
  if (requestIds.length) await markRan(requestIds, url);
}

// Stages a running task can sit in while its run is on or waiting for a machine (the same list status.ts treats as running).
const RUN_STAGES = ['queued', 'working', 'pr_open', 'preview_ready', 'failed', 'no_changes', 'prod_skipped'];

// Puts the run flag back from the open job, as machineRunStarted does. True when it changed anything.
export async function repairMachineRun(taskId: number): Promise<boolean> {
  const task = await getTask(taskId);
  if (!task || task.runActive || !RUN_STAGES.includes(task.state)) return false;
  const open = await openMachineRun(taskId).catch(() => null);
  if (!open) return false;
  await updateTask(task.id, { runActive: true, state: 'working', runUrl: open.url, lastNote: `Running on ${open.machineName}` });
  console.log(`task ${taskId}: run flag restored from open machine job ${open.jobId}`);
  return true;
}

// Sweep net (1 minute, like reconcileStaleChecks): the flag follows the jobs. Open job and flag off: set it. No job, flag on,
// and the latest machine run finished (never a GitHub run, never one in its grace window): the flag is cleared by reconcileRun's rules.
export async function reconcileRunFlags(): Promise<number> {
  if (config.isPreview) return 0;
  let n = 0;
  const { rows } = await pool.query<{ id: string; has_open: boolean }>(
    `SELECT t.id, EXISTS (SELECT 1 FROM runner_jobs j WHERE j.task_id = t.id AND j.status IN ('queued','leased')) AS has_open
       FROM tasks t WHERE t.state IN ('queued','working','pr_open','preview_ready','failed','no_changes','prod_skipped')
        AND ((t.run_active = false AND EXISTS (SELECT 1 FROM runner_jobs j WHERE j.task_id = t.id AND j.status IN ('queued','leased')))
          OR (t.run_active = true AND t.pending_dispatch IS NULL AND t.updated_at < now() - interval '2 minutes'
              AND NOT EXISTS (SELECT 1 FROM runner_jobs j WHERE j.task_id = t.id AND j.status IN ('queued','leased'))
              AND EXISTS (SELECT 1 FROM runner_jobs j WHERE j.task_id = t.id AND t.run_url LIKE '%/run-log?%job=' || j.id AND j.status IN ('done','lost','cancelled'))))
      ORDER BY t.id LIMIT 100`);
  for (const r of rows) {
    try {
      if (!r.has_open) { if (await reconcileRun(Number(r.id))) n++; continue; }
      if (await repairMachineRun(Number(r.id))) n++;
    } catch (err) { console.error(`run flag reconcile of task ${r.id} failed`, err); }
  }
  return n;
}

// A failed machine run: the failing phase and its key error line, from the run log the agent streamed.
export async function diagnoseMachineRun(taskId: number): Promise<boolean> {
  const task = await getTask(taskId);
  if (!task) return false;
  const m = await latestMachineRun(taskId);
  if (!m || m.status === 'queued' || m.status === 'running' || m.outcome === 'success' || m.outcome === 'cancelled') return false;
  // A later GitHub run is not this one's to explain.
  if (task.runUrl && task.runUrl !== m.url && !task.runUrl.includes('/run-log?')) return false;
  if (task.failure && task.failure.runUrl === m.url && task.failure.error) return false;
  const log = await fullLog(m.jobId);
  if (!log) return false;
  const f = failureFromLog(log, m.phase, m.machineName);
  await recordFailure(task, { step: f.step, error: f.error, runUrl: m.url, kind: 'run', cancelled: m.status === 'cancelled', conclusion: m.status === 'lost' ? 'lost' : 'failure' });
  return true;
}

// What a local machine's agent gets: the same inputs as the workflow, plus where the code is. No repo tokens or project secrets.
// A machine run's agent: Grok runs with the machine's own XAI_API_KEY and opencode; the agent falls back to Claude without them.
const coderPayload = (c: CoderChoice): Record<string, unknown> => (c.coder === 'grok' ? { coder: 'grok', coderModel: c.model } : {});

function localPayload(project: Project, task: Task, text: string, requestIds: number[], model: RunModel, checks: ChecksMode = 'full'): Record<string, unknown> {
  return {
    taskId: task.id, title: task.title.slice(0, 100), branch: task.branch, brief: text, requestIds, model: runModelId(model),
    repo: `${project.repoOwner}/${project.repoName}`, defaultBranch: project.defaultBranch, projectName: project.name, projectId: project.id,
    webTools: !!project.webSearch, maxTurns: runCaps(task).turns, timeoutMinutes: runCaps(task).minutes, ...(task.baseBranch ? { base: task.baseBranch } : {}), ...(checks !== 'full' ? { checks } : {}),
  };
}

// Sweep step: runs waiting for a sleeping machine move on after the wake wait; runs whose lease ran out, or whose machine
// went silent (machinerelease.ts SILENT_MS), are released like a restart: handleLostJobs.
export async function checkMachines(): Promise<number> {
  if (config.isPreview || config.environment !== 'production') return 0;
  let n = 0;
  await pruneLogs().catch((err) => console.error('machine log prune failed', err));
  for (const j of await queuedJobs()) {
    try {
      const task = await getTask(j.taskId);
      const project = task ? await getProject(task.projectId) : null;
      if (!task || !project) continue;
      const placed = await placeRun(project.id, task.id);
      if (placed.kind === 'wait' && placed.machine?.id === j.runnerId) continue;
      if (placed.kind === 'machine' && placed.machine.id === j.runnerId) { await recordMachine(task.id, placed.machine.id, placed.machine.name); await updateTask(task.id, { waitReason: null }); continue; }
      if (placed.kind === 'none') continue;
      await moveJob(j.id);
      await dispatchClaudeActions(project, task, String(j.payload.brief ?? ''), (j.payload.requestIds as number[] | undefined) ?? [], j.op);
      n++;
    } catch (err) { console.error(`machine wait of task ${j.taskId} failed`, err); }
  }
  n += await handleLostJobs(await takeLostJobs());
  return n;
}

// ---- releasing jobs a machine no longer runs (OP #532) -----------------------------------------------------------

// Jobs released because their machine restarted, left them out of its heartbeats, went silent or let the lease run out.
// The rules are machinerelease.ts lostPlan: a stop that waited completes (Paused, queued follow-ups start), a run that
// pushed nothing moves once to the next machine or GitHub, otherwise Stuck with "Run again". Queued follow-ups are kept.
export async function handleLostJobs(jobs: LostJob[]): Promise<number> {
  let n = 0;
  for (const j of jobs) {
    try { if (await handleLostJob(j)) n++; } catch (err) { console.error(`released job ${j.id} of task ${j.taskId} failed`, err); }
  }
  return n;
}

async function handleLostJob(j: LostJob): Promise<boolean> {
  const task = await getTask(j.taskId);
  const project = task ? await getProject(task.projectId) : null;
  if (!task || !project) return false;
  // A newer run of the task is already on its way (a later job): this one has nothing left to move.
  if (await hasOpenJob(task.id)) return false;
  const runUrl = runLogUrl(task.id, j.id);
  const happened = machineHappened(j.machineName, j.why);
  const stopping = task.state === 'stopped';
  const tried = [...new Set([...(await triedMachines(task.id)), j.runnerId])];
  let next: string | null = null;
  let retryExclude = tried;
  if (!stopping && retryable(j)) {
    let placed = await placeRun(project.id, task.id, tried);
    // OP #693 B: nowhere new to go (one Mac, locked or asleep): the same machine gets the run again, it takes it when it is back.
    if (placed.kind === 'none') { placed = await placeRun(project.id, task.id, []); if (placed.kind !== 'none') retryExclude = []; }
    if (placed.kind !== 'none') next = placed.machine ? placeName(placed.machine) : 'the next machine';
  }
  let plan = lostPlan({ why: j.why, machineName: j.machineName, pushed: j.pushed, attempt: j.attempt, stopping, next });
  console.log(`machine job ${j.id} of task ${task.id} released (${j.why}): ${plan.action}`);

  if (plan.action === 'pause') {
    await updateTask(task.id, { runActive: false, lastNote: plan.note });
    await finishRound(task.id, { outcome: 'stopped', detail: happened, runUrl });
    await addRound({ taskId: task.id, kind: 'machine', origin: 'auto', brief: happened, outcome: 'done', detail: plan.note, runUrl });
    await startQueued(task.id);
    return true;
  }

  if (plan.action === 'move') {
    try {
      await dispatchClaudeActions(project, task, String(j.payload.brief ?? ''), (j.payload.requestIds as number[] | undefined) ?? [], j.op, retryExclude);
      // dispatchClaudeActions made a new job (attempt 1): count the tries.
      await pool.query(`UPDATE runner_jobs SET attempt = ${Math.min(j.attempt + 1, 9)} WHERE id = (SELECT max(id) FROM runner_jobs WHERE task_id = $1 AND status IN ('queued','leased'))`, [task.id]);
      await updateTask(task.id, { runActive: true, lastNote: plan.note });
      await addRound({ taskId: task.id, kind: 'machine', origin: 'auto', brief: plan.note, outcome: 'done', detail: j.pushed ? 'Work already pushed stays on the branch; the run started again from it by itself.' : 'Nothing had been pushed, so the run started again from the beginning.', runUrl });
      return true;
    } catch (err) {
      plan = { action: 'stuck', what: `${happened} during the run, and the run could not start elsewhere (${(err as Error).message.slice(0, 160)})`, button: 'Run again' };
    }
  }

  const now = new Date().toISOString();
  await updateTask(task.id, { runActive: false, lastNote: `Stuck: ${plan.what}.`, stuck: { what: plan.what, missingEvent: MACHINE_LOST, state: task.state, since: now, retriedAt: now, marked: true, button: plan.button } });
  await finishRound(task.id, { outcome: 'failed', detail: plan.what, runUrl });
  await addRound({ taskId: task.id, kind: 'machine', origin: 'auto', brief: plan.what, outcome: 'done', detail: j.pushed ? 'Work was already pushed to the branch, so it was not run again by itself. Run again when you are ready.' : 'Run again when you are ready.', runUrl });
  await announce({ projectId: project.id, taskId: task.id, kind: 'failed', status: 'Stuck', title: `${project.name}: ${task.title}`, summary: `Stuck: ${plan.what}.`, action: 'Open the task and tap Run again.', body: `Stuck: ${plan.what}.`, link: runUrl }, true);
  return true;
}

// The stuck record of a run lost with its machine; Run again (retryStuck) starts it again.
const MACHINE_LOST = 'machine.lost';
const isMachineLost = (t: Task): boolean => t.stuck?.missingEvent === MACHINE_LOST;

// A task already Paused (finishing up) whose machine no longer runs the job: the stop completes now.
async function finishOrphanedStop(taskId: number): Promise<boolean> {
  const r = await releaseForStop(taskId);
  if (r.running) return false;
  if (r.lost.length) return (await handleLostJobs(r.lost)) > 0;
  if (!r.cancelledQueued) return false;
  await updateTask(taskId, { runActive: false, lastNote: 'Paused. It had not started on the machine yet.' });
  await finishRound(taskId, { outcome: 'stopped', detail: 'It had not started on the machine yet' });
  await startQueued(taskId);
  return true;
}

// OP #771: "Run it on GitHub instead". The queued run leaves the offline machine and goes to GitHub Actions once.
export async function runOnGithubInstead(taskId: number): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  const project = await getProject(task.projectId);
  const job = (await queuedJobs()).find((j) => j.taskId === taskId);
  if (!project || !job) return `${task.ref} has no run waiting for a machine.`;
  await moveJob(job.id);
  await addRound({ taskId, kind: 'machine', brief: `Run on GitHub instead: ${task.machineOffline?.name ?? 'the machine'} was offline` });
  try {
    await dispatchClaudeActions(project, task, String(job.payload.brief ?? ''), (job.payload.requestIds as number[] | undefined) ?? [], job.op, [], true);
  } catch (err) {
    await updateTask(taskId, { runActive: false, lastNote: `Couldn't start the run on GitHub: ${(err as Error).message}`.slice(0, 200) });
    throw err;
  }
  await updateTask(taskId, { waitReason: null, lastNote: 'Running on GitHub instead' });
  return `${task.ref} is running on GitHub instead of ${task.machineOffline?.name ?? 'the machine'}.`;
}

// "Run again" on a task Stuck after its machine was lost: the same instructions, placed again from the top.
async function runAgainAfterLostMachine(task: Task): Promise<string> {
  const project = await getProject(task.projectId);
  const job = await latestLostJob(task.id);
  if (!project || !job) {
    await refresh(task.id);
    return `Looked again at ${task.ref}. There was no lost run to start again.`;
  }
  await updateTask(task.id, { stuck: null, runActive: true, state: 'queued', lastNote: 'Running again' });
  await addRound({ taskId: task.id, kind: 'followup', brief: 'Run again: the same instructions, after the machine was lost' });
  try {
    await dispatchClaudeActions(project, task, String(job.payload.brief ?? ''), (job.payload.requestIds as number[] | undefined) ?? [], job.op);
  } catch (err) {
    const why = `Couldn't start the run: ${(err as Error).message}`;
    await updateTask(task.id, { runActive: false, lastNote: why });
    await finishRound(task.id, { outcome: 'failed', detail: why.slice(0, 160) });
    throw err;
  }
  return `${task.ref} is running again.`;
}
