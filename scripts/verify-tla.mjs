import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const SPECS = [
  {
    name: 'folder_size_job',
    safety: [
      'TypeOK',
      'EmitOnlyWhileRunningCurrent',
      'StaleEventsNeverMutate',
      'SupersedeAlwaysCancelsPrevious',
      'FreshStartOnlyFromNonRunning',
      'CancelOnlyFromRunningToIdle',
      'DoneOnlyEnteredByCompleteCurrent',
    ],
    reach: ['neverRuns', 'neverDone', 'neverEmits', 'neverSupersedes', 'neverCancels'],
  },
  {
    name: 'dir_watcher',
    safety: [
      'TypeOK',
      'InitHappensAtMostOnce',
      'UninitOnlyAfterInitFailure',
      'EmitAOnlyOnLeadingOrTrailingEdge',
      'EmitBOnlyOnLeadingOrTrailingEdge',
      'CooldownBlocksDuplicateEmit',
      'PendingChangeIsNeverLost',
      'UninitNeverEmits',
      'UnwatchingClearsCooldown',
      'FailedWatchIsForgotten',
    ],
    reach: [
      'neverInitOnly',
      'neverEmitsA',
      'neverEmitsB',
      'neverBothCool',
      'neverBothPending',
      'neverTrailingEmit',
      'neverReconciles',
    ],
  },
  {
    name: 'mouse_gesture',
    safety: [
      'TypeOK',
      'BlockedRightDownNeverTracks',
      'ClickWithoutDragNeverSuppressesOrExecutes',
      'ExecuteOnlyOnEngagedPatternWithMatch',
      'PreventContextMenuOnlyWhenSuppressing',
      'LostButtonAlwaysReturnsToIdle',
      'ShowOverlayOnlyWhenEnteringEngaged',
    ],
    reach: [
      'neverTracks',
      'neverEngages',
      'neverExecutes',
      'neverPreventsContextMenu',
      'neverAbortsEngaged',
    ],
  },
  {
    name: 'undo_redo',
    safety: [
      'TypeOK',
      'BusyLockBlocksNewOperations',
      'StartUndoOnlyWhenIdleWithItems',
      'StartRedoOnlyWhenIdleWithItems',
      'RecordClearsRedo',
      'FinishErrPreservesStacks',
      'CommittedUndoTransfersItem',
      'CommittedRedoTransfersItem',
    ],
    reach: [
      'neverUndoing',
      'neverRedoing',
      'neverCommitsUndo',
      'neverCommitsRedo',
      'neverReachesBothStacks',
    ],
  },
  {
    name: 'tab_history',
    safety: [
      'TypeOK',
      'IndexAlwaysInBounds',
      'NavigateNewEndsAtTip',
      'NavigateSameNeverChanges',
      'BackAtZeroIsNoop',
      'ForwardAtTipIsNoop',
      'BackDecrementsIndexByOne',
      'ForwardIncrementsIndexByOne',
      'OutOfBoundsJumpIsNoop',
    ],
    reach: [
      'neverAtMaxLen',
      'neverMovesBack',
      'neverMovesForward',
      'neverJumps',
      'neverTruncatesForward',
    ],
  },
  {
    name: 'pane_tabs',
    safety: [
      'TypeOK',
      'NeverEmpty',
      'ActiveTabAlwaysValid',
      'PinnedTabProtectedFromNormalClose',
      'LastTabProtectedFromAllCloses',
      'CloseRecordsClosedHistory',
      'DedupNeverRemovesPinnedTabs',
    ],
    reach: ['neverBlocksPinned', 'neverBlocksLast', 'neverCloses', 'neverReopens', 'neverDedups'],
  },
];

function runOrDie(cmd, args, cwd = root) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

function hasCommand(cmd, args = ['--version']) {
  const res = spawnSync(cmd, args, { stdio: 'ignore' });
  return res.status === 0;
}

function findTlc() {
  if (process.env.TLA2TOOLS_JAR && fs.existsSync(process.env.TLA2TOOLS_JAR)) {
    return {
      cmd: 'java',
      prefix: ['-XX:+UseParallelGC', '-cp', process.env.TLA2TOOLS_JAR, 'tlc2.TLC'],
    };
  }
  const defaultJar = path.join(os.homedir(), '.tla', 'tla2tools.jar');
  if (fs.existsSync(defaultJar)) {
    return {
      cmd: 'java',
      prefix: ['-XX:+UseParallelGC', '-cp', defaultJar, 'tlc2.TLC'],
    };
  }
  if (hasCommand('tlc', ['-h'])) {
    return { cmd: 'tlc', prefix: [] };
  }
  return null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const mode = process.argv.includes('--gen')
    ? 'gen'
    : process.argv.includes('--check')
    ? 'check'
    : 'verify';

  if (mode === 'gen') {
    if (hasCommand('cargo')) {
      runOrDie('cargo', [
        'run',
        '--manifest-path',
        path.join(root, 'src-tauri/Cargo.toml'),
        '--bin',
        'gen_tla',
      ]);
    }
    runOrDie('node', [path.join(root, 'scripts/gen-ts-tla.mjs')]);
    process.exit(0);
  }

  if (hasCommand('cargo')) {
    runOrDie('cargo', [
      'run',
      '--manifest-path',
      path.join(root, 'src-tauri/Cargo.toml'),
      '--bin',
      'gen_tla',
      '--',
      '--check',
    ]);
  }
  runOrDie('node', [path.join(root, 'scripts/gen-ts-tla.mjs'), '--check']);

  if (mode === 'check') {
    process.exit(0);
  }

  const tlc = findTlc();
  if (!tlc) {
    console.error('TLC not found. Install tlc or set TLA2TOOLS_JAR=/path/to/tla2tools.jar');
    process.exit(1);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftexplorer-tlc-'));
  const propDir = path.join(root, 'specs/properties');
  const genDir = path.join(root, 'specs/generated');

  const stageSpec = (specName) => {
    const dir = path.join(tmpDir, specName);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of [
      path.join(genDir, `${specName}.tla`),
      path.join(propDir, `${specName}_properties.tla`),
    ]) {
      fs.copyFileSync(file, path.join(dir, path.basename(file)));
    }
    return dir;
  };

  const runTlc = (specName, inv, expectViolation) => {
    const dir = stageSpec(specName);
    const cfg = path.join(dir, `${specName}_${inv}.cfg`);
    fs.writeFileSync(cfg, `SPECIFICATION Spec\nINVARIANT ${inv}\n`, 'utf8');
    const propFile = path.join(dir, `${specName}_properties.tla`);
    const res = spawnSync(
      tlc.cmd,
      [...tlc.prefix, '-cleanup', '-workers', '1', '-config', cfg, propFile],
      { cwd: dir, encoding: 'utf8' }
    );
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    if (expectViolation) {
      if (res.status === 0 || !combined.includes(`Invariant ${inv} is violated`)) {
        console.error(`FAIL reachability ${specName}.${inv}: expected violation`);
        console.error(combined);
        process.exit(1);
      }
      console.log(`PASS reachability ${specName}.${inv}`);
    } else {
      if (res.status !== 0) {
        console.error(`FAIL safety ${specName}.${inv}`);
        console.error(combined);
        process.exit(1);
      }
      console.log(`PASS safety ${specName}.${inv}`);
    }
  };

  try {
    for (const spec of SPECS) {
      for (const inv of spec.safety) runTlc(spec.name, inv, false);
      for (const inv of spec.reach) runTlc(spec.name, inv, true);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
