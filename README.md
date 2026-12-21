<p align="center">
  <img src=".github/rozoom-banner.svg" alt="ROZOOM - K8s Linter IDE" width="640" />
</p>

<p align="center">
  <a href="https://github.com/ceh13-community/rozoom/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/ceh13-community/rozoom?label=release&include_prereleases&sort=semver" /></a>
  <a href="https://github.com/ceh13-community/rozoom/actions/workflows/cicd.yml?query=branch%3Amain"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/ceh13-community/rozoom/cicd.yml?branch=main&label=CI" /></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/ceh13-community/rozoom" /></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-blue" />
</p>

<p align="center">
  <img src=".github/rozoom-hero-screenshot.png" alt="ROZOOM Fleet Health Overview" width="900" />
</p>

<p align="center">
  <strong>Kubernetes clarity. Without the friction.</strong> — a desktop IDE that shows platform engineers and DevOps teams what is actually happening in their clusters, with no black box between them and the API server.
</p>

<p align="center">
  Built with <strong>Tauri</strong> and <strong>SvelteKit</strong>, ROZOOM combines real-time runtime health signals with configuration risk scoring in a single cross-platform desktop app.
</p>

---

## 30-second quickstart

1. Download the installer for your OS from the [latest release](https://github.com/ceh13-community/rozoom/releases/latest):
   - **macOS** — `.dmg` (Apple Silicon)
   - **Linux** — `.deb` or `.rpm` (x64)
   - **Arch Linux** (no AUR package yet) — build it from the repository: `git clone --depth 1 https://github.com/ceh13-community/rozoom.git && cd rozoom/packaging/arch && makepkg -si` (details in [packaging/arch](packaging/arch/README.md))
   - **Windows** — `.msi` or `.exe` installer (x64)
2. Install and launch ROZOOM. No sign-in, no cloud account.
3. On the first screen, **Manage Kubernetes Clusters**, pick your path:
   - **Local cluster**: open **Connect Cluster** at the bottom of the page and click **Scan local clusters**. The scan reads your kubeconfig (the same file as `kubectl config view`) and lists the minikube, kind, k3d and Docker Desktop contexts in it, so start the cluster first. **Connect** on a row adds that cluster.
   - **Remote cluster**: in the same panel pick **Bearer Token** and paste the API server **URL, a service-account token and the cluster's CA certificate**. No OIDC setup, no kubeconfig editing. `kubectl get configmap kube-root-ca.crt -o jsonpath='{.data.ca\.crt}'` prints the CA. From 0.26.3 a remote cluster without a CA is refused, unless you tick **Skip TLS verification (insecure)**. The token must be allowed to list nodes: with only the built-in `view` role the app shows the cluster as offline.
   - **Existing kubeconfig**: contexts from `~/.kube/config` (and `$KUBECONFIG`) are listed under **Detected kubeconfig files**, ready to check and add. OIDC, cloud import (full builds, not slim) and exec plugins are in **Connect Cluster**.

You're now looking at fleet health, Helm releases, and triaged workloads across every connected cluster. RBAC risks come with the free **Security Suite** plugin: enable it under **Marketplace > Plugin Marketplace**.

**Full user documentation:** https://rozoom.app/docs

> **macOS:** builds are unsigned and not notarized, so macOS blocks the app on first launch. Launch it once and click Done, then open System Settings > Privacy & Security, scroll to Security and click **Open Anyway**. Launch ROZOOM again and click Open. macOS remembers the choice. Do not remove the quarantine attribute with `xattr`: it strips a system protection from the whole bundle.

Something confusing or broken? [Tell us what's wrong](https://github.com/ceh13-community/rozoom/discussions).

---

## Connecting installs nothing on your cluster

ROZOOM runs on your machine. Connecting needs no agent, no operator, no DaemonSet and no `helm install`. The app talks to the Kubernetes API server directly, the same way `kubectl` does, with the credentials you provide. Removing a cluster from ROZOOM does not touch the cluster. Anything you install through the app yourself, such as a Helm release or a plugin's operator, stays on the cluster until you remove it.

---

## Repository Structure

```text
.
├── dashboard-app/        # Tauri + SvelteKit desktop application
└── README.md             # Repository overview (this file)
```

The primary application lives in `dashboard-app/`. See the detailed developer guide there for local development, build, and release steps.

---

## What this project delivers

- **Frictionless connection**: auto-detect local clusters or paste a URL, token and CA for remote ones. Connected in under a minute, with nothing installed on the cluster.
- **Runtime Health Score**: shows what is failing right now across control plane, nodes, workloads, observability, and platform hygiene.
- **Config Reliability & Security Score**: highlights configuration risks that can cause incidents.
- **Actionable remediation**: top issues are ranked by impact with minimal fix guidance.
- **Cross-platform desktop app**: Linux, macOS, Windows via Tauri.

---

## Building from source

### 1) Install prerequisites

- Node.js ≥ 20
- pnpm
- Rust (stable)
- Tauri system dependencies (see https://tauri.app/v2/)

### 2) Run the app locally

```bash
cd dashboard-app
pnpm install
pnpm format
pnpm run check
pnpm vitest
pnpm download:binaries
pnpm tauri dev
```

For full developer documentation and build steps, read `dashboard-app/README.md`.

---

## Contributing

We welcome contributions that improve cluster visibility, reliability scoring, and user experience.

### How to contribute

1. Fork the repository
2. Create a feature branch
3. Make your changes with tests and documentation
4. Submit a Pull Request with a clear description of impact

### Contribution focus areas

- New runtime health signals (API, etcd, node conditions, workloads)
- Config risk checks and scoring improvements
- UI/UX improvements to surface risk and remediation clarity
- Performance optimizations and request minimization

---

## Versioning

The desktop application follows **Semantic Versioning**.

- **MAJOR**: breaking changes in app behavior or configuration
- **MINOR**: new features or significant enhancements
- **PATCH**: fixes and small improvements

The current version is defined in four places, changed together in one pull request:

- `dashboard-app/package.json`
- `dashboard-app/src-tauri/tauri.conf.json`
- `dashboard-app/src-tauri/Cargo.toml`
- `dashboard-app/src-tauri/Cargo.lock` (the `rozoom-k8s-linter-ide` entry)

---

## Releases and rollback

Releases are built by `.github/workflows/cicd.yml` and published on
[GitHub Releases](https://github.com/ceh13-community/rozoom/releases) under the tag `app-v<version>`.

1. Merge a pull request that bumps the version (the four files above) and adds a
   `## [<version>]` section to `CHANGELOG.md`. Its first paragraph becomes the release
   notes; the build fails if the section is missing
   (`bash dashboard-app/scripts/extract-release-notes.sh <version>` shows what it reads).
2. Start the workflow by hand on `main`: Actions > "CI/CD for Tauri App" > Run workflow, or
   `gh workflow run cicd.yml --ref main`. Push and pull request runs never release.
3. The run builds the full and the slim installers for Linux, macOS (Apple Silicon) and
   Windows into a **draft** release, signs the updater files, writes `latest.json` (full
   builds) and `latest-slim.json` (slim builds), points the draft at the commit it built
   and smoke-tests the `.deb` on several distributions.
4. Install the draft's packages and check them. A second run for the same version
   refreshes the same draft.
5. Publish the draft (`gh release edit app-v<version> --draft=false`). Installed apps find
   the update through `https://github.com/ceh13-community/rozoom/releases/latest/download/latest.json`
   (or `latest-slim.json`); the landing page picks up the new download links within 30 minutes.

Updates are installed in place on Windows and macOS. `.deb` and `.rpm` installs only show
a notice; install the new package by hand.

**Rollback.** A published version cannot be pulled back from the machines that already
updated: the updater only moves to a higher version.

- To stop the spread at once, make the previous release the latest again:
  `gh release edit app-v<previous> --latest`. The updater endpoints and the landing page
  follow the latest release, so new installs and not-yet-updated apps get the previous
  version.
- Then fix forward: ship the fix as the next patch version (`<version>+1`), which also
  reaches the machines that already took the bad one.
- Prefer `--latest` to deleting the bad release: deletion also hands "latest" back to the
  previous release, but it breaks every download link already shared for the bad one.

---

## Maintainers

ROZOOM is maintained by the ROZOOM team. Bugs and requests go to
[GitHub Issues](https://github.com/ceh13-community/rozoom/issues); security reports go
through [private vulnerability reporting](https://github.com/ceh13-community/rozoom/security/advisories/new).

---

## License

The ROZOOM core is licensed under the Apache License 2.0. See [LICENSE](LICENSE) for details.

The bundled command-line tools (kubectl, Helm and the others) and the libraries the app is built from are distributed under their own licenses, listed with their texts in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md). The same file ships inside every installer.

Marketplace plugins may be subject to their own license terms.

Copyright (c) 2024-2026 ROZOOM contributors.

ROZOOM and the ROZOOM Logo are unregistered trademarks of the ROZOOM contributors.

Kubernetes® and the Kubernetes logo are registered trademarks of The Linux Foundation in the United States and other countries. ROZOOM is not affiliated with, endorsed by, or sponsored by The Linux Foundation or the Kubernetes project.
