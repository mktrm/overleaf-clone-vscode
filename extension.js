const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { extractId, suggestName, findExisting, sanitizeName, tabTitleToName } = require('./lib');

const PENDING_KEY = 'overleafClone.pendingClaude';
const PENDING_MAX_AGE_MS = 2 * 60 * 1000;

function config() {
  return vscode.workspace.getConfiguration('overleafClone');
}

function reposDir() {
  const dir = config().get('reposDir') || '~/Documents/repos';
  return dir.startsWith('~') ? path.join(os.homedir(), dir.slice(1)) : dir;
}

function gitPath() {
  const configured = config().get('gitPath');
  if (configured) return configured;
  try {
    const p = vscode.extensions.getExtension('vscode.git')?.exports?.getAPI(1)?.git?.path;
    if (p) return p;
  } catch { /* fall through */ }
  return 'git';
}

function git(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(gitPath(), args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, // fail instead of hanging on a password prompt
      maxBuffer: 16 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout) => resolve(err ? '' : stdout.trim()));
  });
}

// The real Overleaf project name, read from the title of the browser tab that has the project open.
// Only asks browsers that are already running. Returns '' if the project isn't open anywhere.
const BROWSERS = [
  ['Safari', 'name'],
  ['Google Chrome', 'title'],
  ['Arc', 'title'],
  ['Brave Browser', 'title'],
  ['Microsoft Edge', 'title'],
];
async function projectNameFromBrowser(id) {
  if (process.platform !== 'darwin') return '';
  for (const [app, prop] of BROWSERS) {
    if (!(await run('/usr/bin/pgrep', ['-x', app]))) continue;
    const title = await run('/usr/bin/osascript', ['-e', `
      tell application "${app}"
        repeat with w in windows
          repeat with t in tabs of w
            if URL of t contains "overleaf.com/project/${id}" then return ${prop} of t
          end repeat
        end repeat
      end tell
      return ""`]);
    const name = tabTitleToName(title);
    if (name) return name;
  }
  return '';
}

function realpath(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

async function openProject(context, dest) {
  if (config().get('openClaudeCode')) {
    await context.globalState.update(PENDING_KEY, { path: realpath(dest), at: Date.now() });
  }
  const emptyWindow = !vscode.workspace.workspaceFolders?.length;
  await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dest), { forceNewWindow: !emptyWindow });
}

// Runs in every window on startup: if this window is the project we just opened, start Claude Code.
async function openClaudeIfPending(context) {
  const pending = context.globalState.get(PENDING_KEY);
  if (!pending) return;
  if (Date.now() - pending.at > PENDING_MAX_AGE_MS) {
    await context.globalState.update(PENDING_KEY, undefined);
    return;
  }
  const here = (vscode.workspace.workspaceFolders || []).some((f) => realpath(f.uri.fsPath) === pending.path);
  if (!here) return;
  await context.globalState.update(PENDING_KEY, undefined);
  try {
    await vscode.commands.executeCommand(config().get('claudeCommand') || 'claude-vscode.editor.open');
  } catch (e) {
    vscode.window.showWarningMessage(`Overleaf Clone: could not open Claude Code (${e.message}).`);
  }
}

async function cloneFromLink(context) {
  let input = await vscode.env.clipboard.readText();
  let id = extractId(input);
  if (!id) {
    input = await vscode.window.showInputBox({
      title: 'Overleaf: Clone Project',
      prompt: 'Overleaf project link or id',
      placeHolder: 'https://www.overleaf.com/project/…',
      ignoreFocusOut: true,
      validateInput: (v) => (extractId(v) ? undefined : 'No Overleaf project id (24 hex characters) found'),
    });
    if (!input) return;
    id = extractId(input);
  }

  const root = reposDir();
  fs.mkdirSync(root, { recursive: true });

  const existing = findExisting(root, id);
  if (existing) {
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Updating ${path.basename(existing)} from Overleaf…` },
        () => git(['pull', '--ff-only'], existing));
    } catch (e) {
      vscode.window.showWarningMessage(`Overleaf Clone: opened ${path.basename(existing)} without pulling (${e.message.split('\n')[0]}).`);
    }
    return openProject(context, existing);
  }

  const browserName = projectNameFromBrowser(id); // runs alongside the clone
  const tmp = path.join(root, `.ol-${id}.tmp`);
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Cloning Overleaf project ${id}…` },
      () => git(['clone', `https://git@git.overleaf.com/${id}`, tmp]));
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    const auth = /Authentication failed|could not read (Username|Password)|terminal prompts disabled|403/i.test(e.message);
    vscode.window.showErrorMessage(auth
      ? 'Overleaf Clone: git could not authenticate. Clone any Overleaf project once in a terminal (user "git", password = your Overleaf git token) so the token is saved, then retry.'
      : `Overleaf Clone: clone failed — ${e.message}`);
    return;
  }

  // Real project name (from the open browser tab) is used as is; otherwise guess from \title and confirm.
  const real = await browserName;
  let name = real;
  if (!real || fs.existsSync(path.join(root, real)) || config().get('alwaysConfirmName')) {
    name = await vscode.window.showInputBox({
      title: 'Overleaf: Clone Project',
      prompt: real
        ? `Folder name in ${root}`
        : `Project isn't open in a browser tab, so this name is a guess from the paper title. Folder name in ${root}`,
      value: real || suggestName(tmp) || id,
      ignoreFocusOut: true,
      validateInput: (v) => {
        const n = sanitizeName(v);
        if (!n || n.startsWith('.')) return 'Enter a folder name';
        if (fs.existsSync(path.join(root, n))) return `${n} already exists in ${root}`;
        return undefined;
      },
    });
  }
  if (!name) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return;
  }

  const dest = path.join(root, sanitizeName(name));
  fs.renameSync(tmp, dest);
  return openProject(context, dest);
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('overleafClone.clone', () =>
      cloneFromLink(context).catch((e) => vscode.window.showErrorMessage(`Overleaf Clone: ${e.message}`))));
  openClaudeIfPending(context).catch(() => {});
}

function deactivate() {}

module.exports = { activate, deactivate };
