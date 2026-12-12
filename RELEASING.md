# Putting out a release

Club Manager checks `github.com/kc9mne/club-manager` for newer releases. It
only ever *looks* — it tells the treasurer what it found and waits to be told
to download, and again to install. Nothing restarts underneath her.

## One-time setup

1. Create the repository on GitHub: **kc9mne/club-manager**, public, empty (no
   README, no .gitignore — the local repo already has both).
2. Push what is here:

```powershell
git branch -M main; git push -u origin main
```

The repository must be **public**. A private one would need a GitHub token
shipped inside the app, where anyone with the laptop could read it.

## Each release

1. Bump the version in `package.json`. Patch digit for fixes, middle digit for
   features.
2. Check it:

```powershell
npm run typecheck; npm test
```

   `npm run typecheck` is the real one. `tsc -p tsconfig.json` checks nothing —
   that file is a solution file with `"files": []` and always passes.

3. Build:

```powershell
npm run dist
```

4. Commit and push, then tag it `v<version>` — the tag must match the version
   in package.json or the updater will not match them up:

```powershell
git tag v0.3.0; git push origin main --tags
```

5. On GitHub: **Releases → Draft a new release**, choose the tag, and attach
   **all three** of these from `release\`:

   - `Club-Manager-Setup-<version>.exe`
   - `Club-Manager-Setup-<version>.exe.blockmap`
   - `latest.yml`

   `latest.yml` is what the app reads. Without it nothing is found. The
   blockmap lets the updater download only the changed parts of the installer
   rather than 130 MB each time.

   Upload the file **exactly as named** — `latest.yml` asks for the hyphenated
   name, and a mismatch gives a 404 with an unhelpful message.

6. Publish the release. Installed copies notice within a few hours, or
   straight away via **Help → Check for updates**.

`release\` is gitignored, so installers never go into the repository itself —
only onto the release.

## What the app does with it

- Looks 8 seconds after starting, then every 6 hours.
- Shows a notice on the Dashboard and a panel under Setup.
- Downloads only when asked; installs only when asked again.
- Verifies the download against the sha512 in `latest.yml` before running it.
- Puts a copy of the books in `<records folder>\before-update\` before any
  schema change, keeping the last three. That is what makes accepting an
  update a reversible decision.

## Code signing

The installer is not signed, so Windows SmartScreen warns and Smart App
Control may refuse it outright. That applies to an update the same as a fresh
install. The sha512 check means an update cannot be tampered with in transit,
but it does not stop Windows complaining.

The fix is a certificate. Microsoft's Artifact Signing is about $10/month,
against a few hundred a year for a traditional one. Worth it if this spreads
beyond these two clubs.
