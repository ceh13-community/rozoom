# Security

ROZOOM is a desktop application that manages Kubernetes clusters. Security is a core design principle.

## Architecture

ROZOOM is built with [Tauri v2](https://v2.tauri.app/), which provides process isolation between the frontend (WebView) and backend (Rust). The frontend reaches the system only through the Tauri capability system described below.

## What ROZOOM accesses

### Filesystem (read-only unless stated)

| Path                | Purpose                                          | Write                      |
| ------------------- | ------------------------------------------------ | -------------------------- |
| `~/.kube/`          | Kubeconfig files for cluster authentication      | Yes (copies for isolation) |
| `~/.aws/`           | AWS credentials for EKS clusters                 | No                         |
| `~/.config/gcloud/` | GCP credentials for GKE clusters                 | No                         |
| `~/.azure/`         | Azure credentials for AKS clusters               | No                         |
| `~/.config/doctl/`  | DigitalOcean credentials for DOKS clusters       | No                         |
| `~/.config/hcloud/` | Hetzner credentials for HKE clusters             | No                         |
| App data directory  | Cluster configs, health check cache, preferences | Yes                        |

### Network

| Destination                                          | When                                                                                  | Purpose                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Kubernetes API servers                               | Working with a cluster; opening the cluster manager, for clusters in `~/.kube/config` | Cluster operations and access tests (via kubectl/helm sidecars)    |
| `127.0.0.1` / `localhost`                            | While the app runs                                                                    | Internal API routes and port-forwards                              |
| `github.com`, `release-assets.githubusercontent.com` | Every start                                                                           | Update check                                                       |
| `eu.i.posthog.com`                                   | Only after you allow usage telemetry                                                  | Usage events, see [the privacy notice](https://rozoom.app/privacy) |
| Cloud provider APIs                                  | When you use a provider CLI from the app                                              | Provider CLIs bundled in the full-offline build                    |
| Helm repository hosts                                | When you add a repository or install a chart                                          | Chart downloads via the helm sidecar                               |
| External web pages                                   | When you click an external link in the app                                            | The page opens in an app window                                    |
| Trivy database hosts                                 | When you run a local Trivy scan, full-offline build                                   | The Trivy sidecar downloads its vulnerability database             |
| `raw.githubusercontent.com`                          | Editing a Kubernetes manifest in the YAML editor, full-offline build                  | kubeconform gets the kind schema; see below                        |
| `fonts.googleapis.com`, `fonts.gstatic.com`          | Every start, releases up to and including 0.26.0                                      | Removed in 0.26.1. No font was loaded                              |

An exec plugin named in a kubeconfig is started by kubectl and makes its own connections.

The YAML editor of the full-offline build checks manifests against the Kubernetes JSON schemas. Only
documents whose API group is core, has no dot or ends in `.k8s.io` are checked; other custom
resources, Helm values and YAML that is not a manifest cause no request. The request names the kind
in lower case, the first label of its API group and the version; the manifest, its name and its
namespace are not sent. A schema that exists is downloaded once per kind and app version and read
from a disk cache afterwards. A kind without a published schema, such as a custom resource in a
`.k8s.io` group (Gateway API, VolumeSnapshot) or a misspelt kind, is asked for again on every check,
because the not-found answer is not cached.

### CLI tools (bundled sidecars)

For its own work ROZOOM runs its bundled copies of these tools. The slim build bundles only kubectl and Helm; the full-offline build bundles the rest. Each binary is allowlisted in the Tauri capability system:

| Binary                        | Purpose                         |
| ----------------------------- | ------------------------------- |
| kubectl                       | Kubernetes API operations       |
| helm                          | Helm chart management           |
| stern                         | Multi-pod log tailing           |
| pluto                         | Kubernetes deprecation scanning |
| kubeconform                   | YAML validation                 |
| kustomize                     | Kustomize rendering             |
| yq                            | YAML processing                 |
| velero                        | Backup management               |
| doctl, gcloud, hcloud, oc, az | Cloud provider CLIs             |
| aws (bundled dist)            | AWS CLI                         |

Your system PATH is used in three places:

- The **Scan cloud providers** button runs `which` (`where.exe` on Windows), then each tool it finds, to read its version. This happens on the click and each time the page loads after that.
- kubectl starts any credential plugin your kubeconfig names, such as `aws` or `gke-gcloud-auth-plugin`, from PATH.
- The debug terminal runs the commands you type through your platform shell.

## Tauri security configuration

### Content Security Policy (CSP)

The app enforces a CSP that restricts:

- Scripts: only from app bundle (`'self'`)
- Styles: from app bundle + inline (required by Svelte component styles)
- Images: from app bundle + data URIs + blobs
- Connections: localhost and, for opt-in usage telemetry, the PostHog EU hosts
- No eval, no remote script loading

### Capability system

Tauri v2 capabilities (defined in `src-tauri/capabilities/default.json`) enforce least-privilege:

- **Shell**: allowlisted bundled tools; `which`, `where.exe` and the same tools from the system PATH for the scan described above; and the platform shell (`sh`, `cmd`, `powershell`) for the debug terminal, which runs the commands you type
- **Filesystem**: scoped to specific directories (kubeconfig, cloud credentials, app data)
- **HTTP**: only localhost connections allowed

### DevTools

DevTools (the web inspector) are not compiled into release builds: `src-tauri/Cargo.toml` builds the `tauri` crate without its `devtools` feature, so a release build has no inspector and no "Inspect Element" menu item. A unit test (`scripts/release-devtools.test.ts`) fails if `src-tauri/Cargo.toml` enables it. In development mode, DevTools are available only when running via `cargo tauri dev` or `pnpm tauri:dev:rozoom` - Tauri enables them automatically for debug builds. Running with `pnpm dev` (Vite-only, no Tauri shell) does not provide F12 DevTools.

## Kubeconfig isolation

ROZOOM copies kubeconfig files to its own app data directory. This prevents:

- Accidental modification of the user's kubeconfig
- Conflicts with other tools modifying kubeconfig simultaneously
- Exposure of kubeconfig paths in process arguments

## Data storage

- Health check results are cached locally in the app data directory
- Cluster data, credentials and kubeconfig content are not part of usage telemetry
- Crash reporting is not configured in release builds: no Sentry DSN is set, and the CSP does not allow it

## Compliance posture

Suitable today for **internal dev-team use**: strong RBAC/PSS/hygiene checks,
restrictive CSP, no telemetry unless you opt in.

Not yet suitable for **regulated environments** (SOC 2 Type II, ISO 27001,
PCI-DSS 4.0, HIPAA, FedRAMP). Known gaps and their compliance mapping:

| Gap                                     | Risk                         | Blocks                                                                                |
| --------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------- |
| Plaintext kubeconfig on disk            | CRITICAL                     | PCI-DSS req 3, ISO 27001 A.10.1, SOC 2 CC6.1, FedRAMP SC-28, HIPAA §164.312(a)(2)(iv) |
| Audit log has no tamper protection      | HIGH                         | SOC 2 CC7.3, ISO 27001 A.12.4.2, FedRAMP AU-9                                         |
| `readOnly` flag not enforced everywhere | MEDIUM                       | ISO 27001 A.9.4.1                                                                     |
| Bundled binaries not fully verified     | MEDIUM                       | SLSA Level 3+                                                                         |
| Plugins not sandboxed                   | HIGH (when marketplace live) | OWASP ASVS V14                                                                        |
| No HTTP_PROXY / custom CA support       | MEDIUM                       | enterprise MITM proxies                                                               |
| No SIEM export                          | MEDIUM                       | SOC 2 CC7.2                                                                           |
| No app-level session lock               | MEDIUM                       | NIST 800-53 IA-11                                                                     |

Encrypted kubeconfig at rest (Tauri Stronghold or OS keyring) is the
highest-priority item and unlocks PCI-DSS, HIPAA, and SOC 2.

Bundled binaries are downloaded at build time and checked against the checksum
their upstream publishes for that release, or its PGP signature for the AWS CLI.
Nothing is pinned in this repository. `yq` is checked against the SHA-256
column of its multi-hash `checksums` file, and the build stops when that file or
the line is missing. `doggo`, `grpcurl`, `websocat` and `tcping` are checked
only when upstream publishes a checksum.

## Reporting security issues

If you discover a security vulnerability, please report it responsibly:

- Use [GitHub Private Vulnerability Reporting](https://github.com/ceh13-community/rozoom/security/advisories/new)
- Do not open a public GitHub issue for security vulnerabilities
