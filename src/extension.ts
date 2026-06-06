import * as vscode from 'vscode';
import { exec } from 'child_process';
import * as util from 'util';
import * as path from 'path';
import * as fs from 'fs';

const execAsync = util.promisify(exec);

let output: vscode.OutputChannel;
let statusBar: vscode.StatusBarItem;
let debounceTimer: NodeJS.Timeout | undefined;
let backgroundTimer: NodeJS.Timeout | undefined;
let syncing = false;

const GITIGNORE_HEADER = '# >>> latex-auto-sync (managed) >>>';
const GITIGNORE_FOOTER = '# <<< latex-auto-sync (managed) <<<';
const LATEX_IGNORES = [
    '# LaTeX build artifacts',
    '*.aux', '*.bbl', '*.bcf', '*.blg', '*.fdb_latexmk', '*.fls',
    '*.lof', '*.log', '*.lot', '*.out', '*.run.xml', '*.synctex.gz',
    '*.synctex(busy)', '*.toc', '*.nav', '*.snm', '*.vrb', '*.idx',
    '*.ilg', '*.ind', '*.acn', '*.acr', '*.alg', '*.glg', '*.glo',
    '*.gls', '*.glsdefs', '*.fmt', '*.dvi', '*.xdv', '*.bak', '*.tmp',
    '*.brf', '*.lol', '*.loa', '*.tdo', '*.thm', '*.ptc',
    '# Editor / OS junk',
    '.DS_Store', 'Thumbs.db', 'desktop.ini', '*.swp', '*.swo', '*~',
    '.vscode/', '.idea/'
];

/** Read a setting with a fallback. */
function cfg<T>(key: string, fallback: T): T {
    return vscode.workspace.getConfiguration('latexAutoSync').get<T>(key, fallback);
}

/** Resolve the workspace folder path, or undefined if none. */
function workspacePath(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** Run a git command in the workspace and return stdout. Throws on failure. */
async function git(args: string, cwd: string): Promise<string> {
    const { stdout } = await execAsync(`git ${args}`, { cwd });
    return stdout.trim();
}

/** Verify the folder is a git repo with the configured remote. */
async function ensureRepo(cwd: string): Promise<boolean> {
    try {
        await git('rev-parse --is-inside-work-tree', cwd);
    } catch {
        log('Not a git repository — skipping.');
        return false;
    }
    const remote = cfg('remote', 'origin');
    try {
        await git(`remote get-url ${remote}`, cwd);
    } catch {
        log(`Remote "${remote}" not found — skipping.`);
        return false;
    }
    return true;
}

async function currentBranch(cwd: string): Promise<string> {
    const configured = cfg('branch', '').trim();
    if (configured) {
        return configured;
    }
    return git('rev-parse --abbrev-ref HEAD', cwd);
}

function log(message: string): void {
    const stamp = new Date().toISOString();
    output.appendLine(`[${stamp}] ${message}`);
}

function setStatus(text: string, tooltip?: string): void {
    statusBar.text = text;
    statusBar.tooltip = tooltip ?? 'LaTeX Auto Sync — click to sync now';
    statusBar.show();
}

/** Ensure a managed LaTeX ignore block exists in .gitignore. */
function ensureGitignore(cwd: string): void {
    if (!cfg('manageGitignore', true)) {
        return;
    }
    const file = path.join(cwd, '.gitignore');
    const block = [GITIGNORE_HEADER, ...LATEX_IGNORES, GITIGNORE_FOOTER, ''].join('\n');
    try {
        let existing = '';
        if (fs.existsSync(file)) {
            existing = fs.readFileSync(file, 'utf8');
        }
        if (existing.includes(GITIGNORE_HEADER)) {
            // Replace the managed block in case the ignore list changed.
            const re = new RegExp(`${GITIGNORE_HEADER}[\\s\\S]*?${GITIGNORE_FOOTER}\\n?`);
            const updated = existing.replace(re, block);
            if (updated !== existing) {
                fs.writeFileSync(file, updated);
                log('Updated managed LaTeX block in .gitignore.');
            }
            return;
        }
        const prefix = existing && !existing.endsWith('\n') ? existing + '\n\n' : existing + '\n';
        fs.writeFileSync(file, prefix + block);
        log('Added managed LaTeX block to .gitignore.');
    } catch (e: any) {
        log(`Could not manage .gitignore: ${e.message}`);
    }
}

/** Whether a rebase is currently in progress (i.e. conflict was hit). */
async function rebaseInProgress(cwd: string): Promise<boolean> {
    try {
        const gitDir = await git('rev-parse --git-path rebase-merge', cwd);
        const apply = await git('rev-parse --git-path rebase-apply', cwd);
        return fs.existsSync(path.join(cwd, gitDir)) || fs.existsSync(path.join(cwd, apply));
    } catch {
        return false;
    }
}

async function pull(cwd: string): Promise<void> {
    const remote = cfg('remote', 'origin');
    const branch = await currentBranch(cwd);
    const useRebase = cfg('pullStrategy', 'rebase') === 'rebase';
    setStatus('$(sync~spin) LaTeX: pulling…');
    log(`Pulling ${remote}/${branch} (${useRebase ? 'rebase' : 'merge'})`);
    try {
        const flags = useRebase ? '--rebase --autostash' : '--no-rebase';
        await git(`pull ${flags} ${remote} ${branch}`, cwd);
        log('Pull complete.');
    } catch (err: any) {
        // Conflict-safe recovery: abort the rebase so the working tree is never
        // left with conflict markers in the middle of a .tex file.
        if (await rebaseInProgress(cwd)) {
            await git('rebase --abort', cwd).catch(() => undefined);
            log('Pull hit a conflict — rebase aborted, working tree restored.');
            setStatus('$(warning) LaTeX: conflict', 'Resolve in Source Control, then Sync Now');
            const choice = await vscode.window.showWarningMessage(
                'LaTeX Auto Sync: remote changes conflict with your local edits. ' +
                'Auto-sync paused so nothing is overwritten.',
                'Open Source Control'
            );
            if (choice) {
                await vscode.commands.executeCommand('workbench.view.scm');
            }
            throw new Error('pull conflict (handled)');
        }
        throw err;
    }
}

/** Build a commit message, optionally derived from the changed files. */
function buildMessage(changedFiles: string[]): string {
    const template = cfg('commitMessage', 'Update ${files}');
    const names = changedFiles
        .map((f) => path.basename(f))
        .filter((n, i, a) => a.indexOf(n) === i);
    let fileList = names.slice(0, 4).join(', ');
    if (names.length > 4) {
        fileList += ` +${names.length - 4} more`;
    }
    return template
        .replace('${files}', fileList || 'changes')
        .replace('${date}', new Date().toLocaleString());
}

/** Parse `git status --porcelain` into a list of changed paths. */
function parseChanged(porcelain: string): string[] {
    return porcelain
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(3).trim().replace(/^.* -> /, ''));
}

/** Optionally compile the document; return false if the build fails. */
async function compileOk(cwd: string): Promise<boolean> {
    if (!cfg('compileBeforePush', false)) {
        return true;
    }
    const command = cfg('compileCommand', 'latexmk -pdf');
    setStatus('$(sync~spin) LaTeX: building…');
    log(`Building before push: ${command}`);
    try {
        await execAsync(command, { cwd });
        log('Build succeeded.');
        return true;
    } catch (e: any) {
        log(`Build failed — push skipped:\n${e.stdout || ''}\n${e.message}`);
        setStatus('$(error) LaTeX: build failed', 'Fix LaTeX errors, then Sync Now');
        vscode.window.showErrorMessage('LaTeX build failed — changes were not pushed.');
        return false;
    }
}

/** Stage, commit and push if there are changes. Returns true if something was pushed. */
async function commitAndPush(cwd: string): Promise<boolean> {
    const status = await git('status --porcelain', cwd);
    if (!status) {
        log('Nothing to commit.');
        return false;
    }
    if (!(await compileOk(cwd))) {
        return false;
    }
    const remote = cfg('remote', 'origin');
    const branch = await currentBranch(cwd);
    const message = buildMessage(parseChanged(status));

    setStatus('$(sync~spin) LaTeX: pushing…');
    await git('add -A', cwd);
    await git(`commit -m ${JSON.stringify(message)}`, cwd);
    await git(`push ${remote} ${branch}`, cwd);
    log(`Pushed to ${remote}/${branch}: ${message}`);
    return true;
}

/** Full sync: pull then commit/push. Guards against concurrent runs. */
async function syncNow(silent = false): Promise<void> {
    if (syncing) {
        return;
    }
    const cwd = workspacePath();
    if (!cwd || !(await ensureRepo(cwd))) {
        return;
    }
    syncing = true;
    try {
        await pull(cwd);
        const pushed = await commitAndPush(cwd);
        setStatus('$(check) LaTeX: synced');
        if (!silent && pushed) {
            vscode.window.setStatusBarMessage('$(check) LaTeX synced to GitHub', 3000);
        }
    } catch (err: any) {
        if (err.message !== 'pull conflict (handled)') {
            setStatus('$(error) LaTeX: sync failed', err.message);
            log(`ERROR: ${err.message}`);
            if (!silent) {
                vscode.window.showErrorMessage(`LaTeX Auto Sync failed: ${err.message}`);
            }
        }
    } finally {
        syncing = false;
    }
}

/** Background pull only — pick up collaborators' changes without pushing. */
async function backgroundPull(): Promise<void> {
    if (syncing) {
        return;
    }
    const cwd = workspacePath();
    if (!cwd || !(await ensureRepo(cwd))) {
        return;
    }
    syncing = true;
    try {
        await pull(cwd);
        setStatus('$(check) LaTeX: up to date');
    } catch (err: any) {
        if (err.message !== 'pull conflict (handled)') {
            log(`Background pull error: ${err.message}`);
        }
    } finally {
        syncing = false;
    }
}

function restartBackgroundPull(): void {
    if (backgroundTimer) {
        clearInterval(backgroundTimer);
        backgroundTimer = undefined;
    }
    const minutes = cfg('backgroundPullMinutes', 5);
    if (minutes > 0) {
        backgroundTimer = setInterval(() => void backgroundPull(), minutes * 60 * 1000);
        log(`Background pull every ${minutes} min.`);
    }
}

function scheduleAutoPush(): void {
    if (!cfg('autoPushOnSave', true)) {
        return;
    }
    if (debounceTimer) {
        clearTimeout(debounceTimer);
    }
    const seconds = Math.max(1, cfg('debounceSeconds', 10));
    setStatus('$(clock) LaTeX: pending…', `Auto-push in ${seconds}s`);
    debounceTimer = setTimeout(() => void syncNow(true), seconds * 1000);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    output = vscode.window.createOutputChannel('LaTeX Auto Sync');
    statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBar.command = 'latexAutoSync.syncNow';
    setStatus('$(git-merge) LaTeX: ready');

    context.subscriptions.push(
        output,
        statusBar,
        new vscode.Disposable(() => {
            if (backgroundTimer) {
                clearInterval(backgroundTimer);
            }
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
        }),
        vscode.commands.registerCommand('latexAutoSync.syncNow', () => syncNow()),
        vscode.commands.registerCommand('latexAutoSync.pull', async () => {
            const cwd = workspacePath();
            if (cwd && (await ensureRepo(cwd))) {
                try {
                    await pull(cwd);
                    setStatus('$(check) LaTeX: pulled');
                } catch (e: any) {
                    if (e.message !== 'pull conflict (handled)') {
                        vscode.window.showErrorMessage(`Pull failed: ${e.message}`);
                    }
                }
            }
        }),
        vscode.commands.registerCommand('latexAutoSync.push', async () => {
            const cwd = workspacePath();
            if (cwd && (await ensureRepo(cwd))) {
                try {
                    await commitAndPush(cwd);
                    setStatus('$(check) LaTeX: pushed');
                } catch (e: any) {
                    vscode.window.showErrorMessage(`Push failed: ${e.message}`);
                }
            }
        }),
        vscode.commands.registerCommand('latexAutoSync.toggleAutoPush', async () => {
            const current = cfg('autoPushOnSave', true);
            await vscode.workspace
                .getConfiguration('latexAutoSync')
                .update('autoPushOnSave', !current, vscode.ConfigurationTarget.Workspace);
            vscode.window.showInformationMessage(
                `LaTeX auto-push on save: ${!current ? 'ON' : 'OFF'}`
            );
        }),
        vscode.workspace.onDidSaveTextDocument(() => scheduleAutoPush()),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('latexAutoSync.backgroundPullMinutes')) {
                restartBackgroundPull();
            }
            if (e.affectsConfiguration('latexAutoSync.manageGitignore')) {
                const cwd = workspacePath();
                if (cwd) {
                    ensureGitignore(cwd);
                }
            }
        })
    );

    const cwd = workspacePath();
    if (cwd && (await ensureRepo(cwd))) {
        ensureGitignore(cwd);
        if (cfg('pullOnOpen', true)) {
            try {
                await pull(cwd);
                setStatus('$(check) LaTeX: up to date');
            } catch (e: any) {
                if (e.message !== 'pull conflict (handled)') {
                    setStatus('$(error) LaTeX: pull failed', e.message);
                    vscode.window.showErrorMessage(`LaTeX Auto-Pull failed: ${e.message}`);
                }
            }
        }
        restartBackgroundPull();
    }
}

export async function deactivate(): Promise<void> {
    if (!cfg('pushOnClose', true)) {
        return;
    }
    if (debounceTimer) {
        clearTimeout(debounceTimer);
    }
    if (backgroundTimer) {
        clearInterval(backgroundTimer);
    }
    const cwd = workspacePath();
    if (!cwd) {
        return;
    }
    // WARNING: VS Code gives deactivate() ~5s. A slow push may be killed.
    try {
        if (await ensureRepo(cwd)) {
            await commitAndPush(cwd);
        }
    } catch (err) {
        console.error('LaTeX Auto-Push on close failed:', err);
    }
}
