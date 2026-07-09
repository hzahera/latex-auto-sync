# Change Log

## 0.2.1

- Published to the VS Code Marketplace as `hamadazahera.latex-auto-sync`.

## 0.2.0

- Conflict-safe pulls: `--autostash` + automatic rebase abort, with a prompt to
  resolve in Source Control instead of leaving conflict markers in `.tex` files.
- Managed LaTeX `.gitignore` block for build artifacts.
- Periodic background pull to pick up collaborators' changes while writing.
- Optional compile-before-push guard (`latexmk`), skips the push if the build fails.
- Smart commit messages derived from the changed file names (`${files}`).

## 0.1.0

- Initial release.
- Auto-pull on workspace open.
- Debounced auto-commit and push on save.
- Best-effort commit and push on close.
- Manual commands: Sync Now, Pull, Commit & Push, Toggle Auto-Push.
- Status bar indicator and output channel logging.
- Configurable remote, branch, pull strategy, debounce, and commit message.
