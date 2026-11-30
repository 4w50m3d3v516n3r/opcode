/** Adding packages to a project: plan → install MSYS2 packages → review the
 *  diff → write (spec section 8: "a diff shown before writing"). */
import { createStore } from 'solid-js/store';
import { refreshInfo } from '../build/build.ts';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { toolchainApi } from '../toolchains/api.ts';
import { setup } from '../toolchains/setup.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { type Plan, type PlanItem, packagesApi } from './api.ts';

interface State {
  /** What is running now (shown in the Packages panel). */
  busy: string | null;
  review: Plan | null;
  /** Bumped after a change, so lists refresh their "installed" marks. */
  generation: number;
}

const [state, setState] = createStore<State>({ busy: null, review: null, generation: 0 });
export const pkg = state;

let pending: ((ok: boolean) => void) | null = null;

/** Show the plan in the Review Changes panel; resolves when the user decides. */
export function reviewPlan(plan: Plan): Promise<boolean> {
  pending?.(false);
  setState('review', plan);
  layoutActions.reveal('package-review');
  return new Promise((resolve) => {
    pending = resolve;
  });
}

export function decideReview(ok: boolean): void {
  const p = pending;
  pending = null;
  setState('review', null);
  layoutActions.close('package-review');
  p?.(ok);
}

/** The review panel was closed without a decision. */
export function reviewClosed(): void {
  const p = pending;
  pending = null;
  setState('review', null);
  p?.(false);
}

export function setBusy(message: string | null): void {
  setState('busy', message);
}

export async function installMsys2(packages: string[]): Promise<void> {
  setBusy(`Installing ${packages.join(', ')} (MSYS2)…`);
  const r = await toolchainApi.install({
    components: [],
    packages,
    arch: [settings.get<string>('build.architecture')],
    msys2Root: setup.status?.config?.environment.root,
  });
  if (!r.ok) {
    const logFile = (r.done as { log?: string } | null)?.log;
    throw new Error(`Installing ${packages.join(', ')} failed${logFile ? `; see ${logFile}` : ''}.`);
  }
}

/**
 * Add packages to the project at `root`. Returns false when the user
 * cancelled the review; throws on errors (also shown as a notification).
 */
export async function addPackages(
  root: string,
  items: PlanItem[],
  opts: { target?: string; title?: string } = {},
): Promise<boolean> {
  const title = opts.title ?? items.map((i) => i.package ?? i.catalogId).join(', ');
  try {
    setBusy(`Planning ${title}…`);
    let plan = await packagesApi.plan(root, items, opts.target);
    if (plan.install.length) {
      await installMsys2(plan.install);
      setBusy(`Planning ${title}…`);
      // Installed now: the package's CMake files tell its targets.
      plan = await packagesApi.plan(root, items, opts.target);
    }
    setBusy(null);
    if (!plan.files.length && !plan.dependencies.length && !plan.asmPackages.length) {
      notify({ message: `${title}: nothing to change`, detail: plan.notes.join('\n') || undefined, severity: 'info' });
      return true;
    }
    if (plan.files.length && !(await reviewPlan(plan))) return false;
    setBusy('Writing…');
    await packagesApi.apply(plan);
    setState('generation', (g) => g + 1);
    await refreshInfo();
    notify({
      message: `Added ${title}`,
      detail: [
        plan.files.length ? `Changed ${plan.files.map((f) => f.path).join(', ')}.` : 'CMakeLists.txt already uses it.',
        'Build to use it.',
      ].join(' '),
      severity: 'info',
    });
    return true;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log.error(`packages: ${message}`);
    notify({ message: `Could not add ${title}`, detail: message, severity: 'error' });
    throw e;
  } finally {
    setBusy(null);
  }
}

/** Restore a fresh clone: MSYS2 packages, assembly packages (vcpkg restores on configure). */
export async function restore(root: string): Promise<void> {
  try {
    setBusy('Checking the project’s packages…');
    const r = await packagesApi.restore(root);
    if (r.msys2Missing.length) await installMsys2(r.msys2Missing);
    const done = [
      r.msys2Missing.length ? `installed ${r.msys2Missing.join(', ')}` : '',
      r.asmInstalled.length ? `installed ${r.asmInstalled.join(', ')}` : '',
      r.vcpkg ? `${r.vcpkg} vcpkg port(s) build on the next configure` : '',
    ].filter(Boolean);
    if (r.errors.length) {
      notify({ message: 'Restore incomplete', detail: r.errors.join('\n'), severity: 'error' });
    } else {
      notify({
        message: 'Packages restored',
        detail: done.length ? `${done.join('; ')}.` : 'Everything was installed already.',
        severity: 'info',
      });
    }
    setState('generation', (g) => g + 1);
  } catch (e) {
    notify({ message: 'Restore failed', detail: String(e), severity: 'error' });
  } finally {
    setBusy(null);
  }
}

export async function setupVcpkg(): Promise<boolean> {
  const un = await packagesApi.onProgress((line) => setBusy(line));
  try {
    setBusy('Installing vcpkg…');
    const r = await packagesApi.vcpkgSetup();
    notify({ message: 'vcpkg is ready', detail: r.root, severity: 'info' });
    setState('generation', (g) => g + 1);
    return true;
  } catch (e) {
    notify({ message: 'vcpkg setup failed', detail: String(e), severity: 'error' });
    return false;
  } finally {
    un();
    setBusy(null);
  }
}
