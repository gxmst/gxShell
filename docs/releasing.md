# Releasing

Releases are tag-driven. The `v*` workflow validates the version, runs the
full Windows verification suite, builds the desktop app and CLI, and publishes
exactly two assets:

```text
gxShell-v<version>-windows-amd64.zip
SHA256SUMS.txt
```

The zip keeps `gxShell.exe`, `LICENSE`, and `BUILD-MANIFEST.txt` at its root.
The optional CLI is grouped under `CLI/` with `gxshell-cli.exe`,
`CLI-README.md`, `CLI-README.zh-CN.md`, `agent-guide.md`, `mcp.md`, and
`mcp.zh-CN.md`. This keeps the
desktop entry point unambiguous while making the CLI, its Chinese quick-start,
and its automation safety contract discoverable together. The release body is
extracted from the matching section in the root `CHANGELOG.md`; there is no
separate release-notes source.

Windows packages also include `skills/gxshell/`, the installation guide at
`skills/README.md`, and `scripts/install-skill.ps1`. Run `scripts/sync-skill.ps1`
after editing the CLI/agent documentation; packaging and Windows CI use `-Check`
to reject stale bundled references. Already published packages are unchanged.

## Local preparation

1. Update `backend/version/version.go`, `build/windows/info.json`, `build/darwin/Info.plist`, `frontend/package.json`, and the root versions in `frontend/package-lock.json` to the same version.
2. Add the version section to `CHANGELOG.md` using `## [x.y.z] - YYYY-MM-DD`.
3. Run the checks in [development.md](development.md).
4. Review the staged file names and make sure local staging directories, credentials, and build caches are excluded.
5. Push the commit and wait for Windows `verify` on that exact commit to pass.
6. Create and push the version tag from the verified commit, for example:

```powershell
git push origin main
# Wait for the main-branch verify run before creating the release tag.
git tag -a v<version> -m "gxShell v<version>"
git push origin v<version>
```

Branch pushes run Windows verification; release tags run the complete Windows
checks and packaging in `release.yml` without starting a duplicate `verify` run.
Linux/macOS jobs require a manual cross-platform dispatch and are not part of
the ordinary release flow.

The GitHub workflow then creates the Release and uploads the package. Do not
upload raw build directories, PDB files, frontend `dist`, local databases, or
user configuration.

## Supported release target

For a local archived candidate, run `./scripts/build-archive.ps1` from PowerShell.
It builds in the standard locations, then copies only deliverables into a new
`../_build_artifacts/gxShell/<timestamp>-<commit>[-dirty]/` directory, checks copied
file hashes, smoke-tests the CLI version, and creates the zip and SHA-256 list.
It does not publish, tag, prune caches, or overwrite previous archives. A dirty
candidate is for local review; official publication still requires the exact
committed source to pass CI as described above.

To include a Windows installer in the local candidate, add `-Installer`. The script
looks for NSIS on PATH or in its standard installation directory. For a portable
copy, pass `-MakensisPath <path-to-makensis.exe>`. Wails supplies the WebView2
bootstrapper. The script checks the installer version and copies the verified
`build/bin/gxShell-<arch>-installer.exe` into the same archive.

Windows x64 is the supported downloadable target. Branch pushes and pull
requests run Windows verification, including mobile web and Go tests. Changes to
the mobile app or shared backup package also trigger a separate Android debug APK
build on branch pushes. The Android workflow accepts manual runs. Release tags
run only the Windows release workflow. For optional Linux and macOS checks,
manually run `verify` with `cross_platform` enabled; those desktop builds remain
compile-only CI artifacts until they receive runtime testing.
