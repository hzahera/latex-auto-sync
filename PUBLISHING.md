# Publishing LaTeX Auto Sync

> **Status:** live on the VS Code Marketplace as
> [`hamadazahera.latex-auto-sync`](https://marketplace.visualstudio.com/items?itemName=hamadazahera.latex-auto-sync).
> The steps below are kept for reference when publishing updates or a new extension.

Two marketplaces matter: the **VS Code Marketplace** (Microsoft, used by VS Code)
and **Open VSX** (used by VSCodium, Cursor, Gitpod, code-server). Publish to both
if you want maximum reach. Both use the same `.vsix` package and the `vsce` /
`ovsx` CLI tools.

## 0. One-time prep

```bash
npm install -g @vscode/vsce ovsx
```

Make sure `package.json` is filled in correctly before publishing:

- `publisher` — must match the publisher ID you create in step 2.
- `version` — semver; bump it on every publish.
- `repository`, `license`, `icon` (128×128 PNG in `images/icon.png`), `README.md`,
  `CHANGELOG.md` — the Marketplace listing is built from these.

## 1. Create an Azure DevOps Personal Access Token (PAT)

The VS Code Marketplace authenticates through Azure DevOps.

1. Sign in at <https://dev.azure.com> (create a free organization if needed).
2. Click your profile avatar → **Personal access tokens** → **New Token**.
3. Configure it carefully — two settings trip people up:
   - **Organization:** set to **All accessible organizations** (not a single org).
   - **Scopes:** click *Show all scopes* and grant **Marketplace → Manage**.
4. Set an expiry and click **Create**. Copy the token now — you can't see it again.

## 2. Create your publisher

1. Go to <https://marketplace.visualstudio.com/manage>.
2. Click **Create publisher**. Choose an **ID** (lowercase, unique — this is the
   `publisher` field in `package.json`) and a display **Name**.
3. Save it.

## 3. Log in with vsce

```bash
vsce login hamadazahera
# paste the PAT when prompted
```

## 4. Package and test locally first

```bash
vsce package        # produces latex-auto-sync-0.1.0.vsix
code --install-extension latex-auto-sync-0.1.0.vsix
```

Open a real LaTeX repo and confirm pull-on-open and push-on-save work before going
public.

## 5. Publish to the VS Code Marketplace

```bash
vsce publish
# or bump + publish in one step:
vsce publish patch     # 0.1.0 -> 0.1.1
vsce publish minor     # 0.1.0 -> 0.2.0
```

The listing goes live within a minute or two at
[`https://marketplace.visualstudio.com/items?itemName=hamadazahera.latex-auto-sync`](https://marketplace.visualstudio.com/items?itemName=hamadazahera.latex-auto-sync).

## 6. (Optional) Publish to Open VSX

1. Sign in at <https://open-vsx.org> with GitHub and create an access token.
2. Create a namespace matching your publisher ID:
   ```bash
   ovsx create-namespace hamadazahera -p <openvsx-token>
   ```
3. Publish:
   ```bash
   ovsx publish latex-auto-sync-0.1.0.vsix -p <openvsx-token>
   ```

## 7. Automate later (optional CI)

In CI, set `VSCE_PAT` as a secret env var and run `vsce publish` — it reads the PAT
from the environment, so no `vsce login` step is needed. Same idea for `ovsx` with
`OVSX_PAT` / `-p`.

## Updating

Bump the version (`vsce publish patch|minor|major`), update `CHANGELOG.md`, and
re-run the publish command. Users get the update automatically.

---

### Sources

- [Publishing Extensions — VS Code API docs](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
- [Continuous Integration — VS Code API docs](https://code.visualstudio.com/api/working-with-extensions/continuous-integration)
