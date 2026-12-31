![GitHub Downloads (all assets, all releases)](https://img.shields.io/github/downloads/hrzlgnm/zux/total)
[![GitHub Downloads (all assets, latest release)](https://img.shields.io/github/downloads/hrzlgnm/zux/latest/total)](https://github.com/hrzlgnm/zux/releases/latest)
[![GitHub Release](https://img.shields.io/github/v/release/hrzlgnm/zux)](https://github.com/hrzlgnm/zux/releases/latest)
[![GitHub Release Date](https://img.shields.io/github/release-date/hrzlgnm/zux)](https://github.com/hrzlgnm/zux/releases/latest)
[![AUR Version](https://img.shields.io/aur/version/zux)](https://aur.archlinux.org/packages/zux)
[![AUR Version](https://img.shields.io/aur/version/zux-bin)](https://aur.archlinux.org/packages/zux-bin)
[![WinGet Version](https://img.shields.io/winget/v/hrzlgnm.zux)](https://winget.run/hrzlgnm.zux)
[![FlatPark Version](https://img.shields.io/badge/dynamic/regex?url=https%3A%2F%2Fraw.githubusercontent.com%2Fflatpark%2Fflatpark%2Fmain%2Fregistry%2Fio.github.hrzlgnm.zux%2Fio.github.hrzlgnm.zux.yml&search=download%2Fv%3F%28%3F%3Cversion%3E%5B0-9.%5D%2B%29%2F&replace=%24%3Cversion%3E&label=FlatPark&color=blue)](https://flatpark.org/apps/io.github.hrzlgnm.zux)
[![zux-viz](https://snapcraft.io/zux-viz/badge.svg)](https://snapcraft.io/zux-viz)
[![License: MIT](https://img.shields.io/github/license/hrzlgnm/zux)](https://github.com/hrzlgnm/zux/blob/main/LICENSE)
[![Build Status](https://img.shields.io/github/actions/workflow/status/hrzlgnm/zux/ci.yml)](https://github.com/hrzlgnm/zux/actions)
[![Test Coverage](https://codecov.io/gh/hrzlgnm/zux/branch/main/graph/badge.svg)](https://codecov.io/gh/hrzlgnm/zux)

# zux

zux is an **mDNS-SD visualizer** with force-directed graph visualization. It automatically
discovers all services advertised on your local network via multicast DNS service
discovery, then renders them as an interactive force-directed graph so you can see at a
glance which services, instances, hosts and addresses are present and how they relate to
one another.

For a list-based mDNS browser for the desktop, check out
[mDNS-Browser](https://github.com/hrzlgnm/mdns-browser). If you prefer to browse mDNS
services from a terminal, take a look at
[mDNS-TUI-Browser](https://github.com/hrzlgnm/mdns-tui-browser).

## Screenshots

![zux](./docs/assets/screenshot.png)

## Features

- **Automatic discovery** of every mDNS service type advertised on the network
- **Force-directed graph** built on [vis-network](https://visjs.org/), with multiple
  physics solvers (`forceAtlas2Based`, `barnesHut`, `repulsion`, `hierarchicalRepulsion`)
- **Typed nodes** distinguished by shape and color:
  - Service types (diamond)
  - Service instances (circle)
  - Hosts (square)
  - IP addresses (triangle)
- **Live statistics** showing the number of types, instances, hosts, addresses and links
- **Offline detection**: instances and their hosts grey out when a service stops being
  advertised and come back online once it is seen again
- **Detail panel** for any node showing the service type, subtypes, hostname, port,
  addresses with their interfaces, TXT records and clickable URLs for HTTP(S) services
- **Filtering** of nodes by query, and toggling of whole groups via the legend
- **Physics controls** to tune the layout live
- **SVG export** of the current graph
- **Auto-update** on Windows, macOS and Linux (deb/rpm), plus manual update on Android
- **Cross-platform**: Windows (MSI/NSIS), macOS (universal DMG), Linux (deb/rpm) and
  Android (APK)

<!--toc:start-->

- [zux Overview](#zux)
    - [Screenshots](#screenshots)
    - [Features](#features)
    - [Command line options](#command-line-options)
        - [include-non-link-local-ipv6](#include-non-link-local-ipv6)
        - [log-level](#log-level)
        - [log-to-file](#log-to-file)
        - [disable-dmabuf-renderer](#disable-dmabuf-renderer)
        - [disable-nv-explicit-sync](#disable-nv-explicit-sync)
        - [no-nvidia-workaround](#no-nvidia-workaround)
        - [nvidia-workaround-verbose](#nvidia-workaround-verbose)
    - [Where to find the executables?](#where-to-find-the-executables)
        - [GitHub Releases](#github-releases)
        - [WinGet installation](#winget-installation)
        - [Arch Linux (AUR)](#arch-linux-aur)
        - [Snap (Linux)](#snap-linux)
        - [Homebrew (macOS)](#homebrew-macos)
        - [Flatpak (FlatPark)](#flatpak-flatpark)
        - [Android](#android)
    - [Building](#building)
        - [Building for Android](#building-for-android)
    - [Attested build artifacts](#attested-build-artifacts)
    - [Verifying the Windows build signature](#verifying-the-windows-build-signature)
    - [Immutable releases](#immutable-releases)
    - [Acknowledgments](#acknowledgments)

<!--toc:end-->

## Command line options

```console
Usage: zux [OPTIONS]

Options:
  -I, --include-non-link-local-ipv6  Include non-link-local IPv6 addresses (global and ULA)
      --log-level <LOG_LEVEL>        Log level (trace, debug, info, warn, error) [default: info]
      --log-to-file                  Log to file in the OS-specific log directory
  -d, --disable-dmabuf-renderer      Disable dmabuf renderer (Linux only), useful when having rendering issues
  -e, --disable-nv-explicit-sync     Disable NVIDIA explicit sync even if NVIDIA is not detected (Linux only)
  -n, --no-nvidia-workaround         Disable all NVIDIA workarounds entirely (Linux only)
  -v, --nvidia-workaround-verbose    Print diagnostic notes when applying an NVIDIA workaround (Linux only)
  -h, --help                         Print help
  -V, --version                      Print version
```

### include-non-link-local-ipv6

By default, only IPv4 addresses and link-local IPv6 addresses are shown in the graph.
If enabled, non-link-local IPv6 addresses (global and ULA) are also included.

Filtering is enabled by default to avoid leaking your public IPv6 address.

### log-level

Sets the minimum log level. Possible values are `trace`, `debug`, `info`, `warn` and
`error`. The default is `info`.

### log-to-file

If enabled, a log file will be created in a platform-specific location:

- Windows: `%LOCALAPPDATA%\com.github.hrzlgnm.zux\logs`
- Linux: `$XDG_DATA_HOME/com.github.hrzlgnm.zux/logs` or `$HOME/.local/share/com.github.hrzlgnm.zux/logs`
- macOS: `~/Library/Logs/com.github.hrzlgnm.zux`

The log file will be named `zux.log` and will contain log messages with a log level of
at least the level specified by the `log-level` option.

When the log file reaches 2 MiB, it is renamed to include the date and a new one is
started. The three most recent older files are kept.

### disable-dmabuf-renderer

Disable the dmabuf renderer. Useful when having rendering issues (Linux only).

### disable-nv-explicit-sync

Disable NVIDIA explicit sync even if NVIDIA is not detected (Linux only).

### no-nvidia-workaround

Disable all NVIDIA workarounds entirely (Linux only).

### nvidia-workaround-verbose

Print diagnostic notes when applying an NVIDIA workaround (Linux only).

The shared [`webkit2gtk-nvidia-quirk`](https://docs.rs/webkit2gtk-nvidia-quirk) crate (also used by
applications such as mdns-browser) provides additional tracing through the `WEBKIT2GTK_NVIDIA_QUIRK_VERBOSE`
environment variable. Set it to `debug` (or `trace`/`verbose`/`2`) to print a full detection summary —
session type, whether the primary GPU and NVIDIA driver are in use, the detected compositor, the
supplied WebKitGTK version, and the chosen workaround — in addition to the per-workaround note above. This crate is Linux-only, so the
environment variable has no effect on other platforms. See the crate's
[documentation](https://docs.rs/webkit2gtk-nvidia-quirk) for the full list of accepted values.

## Where to find the executables?

### GitHub Releases

You can download the latest version of the application from the
[GitHub Release page](https://github.com/hrzlgnm/zux/releases/latest)

Linux release builds are built on and supported for Ubuntu 26.04 or newer
(glibc 2.43); older releases may work but are not supported.

### WinGet installation

To install on Windows via WinGet, run the following command:

```console
winget install hrzlgnm.zux
```

### Arch Linux (AUR)

To install on Arch Linux using the AUR, you can use an AUR helper like yay or paru.

The `zux` package builds the application from source, while `zux-bin` installs the
prebuilt binary.

With `yay`:

```console
yay -S zux
```

Alternatively using the -bin package:

```console
yay -S zux-bin
```

With `paru`:

```console
paru -S zux
```

Alternatively using the -bin package:

```console
paru -S zux-bin
```

### Snap (Linux)

To install the strictly-confined snap from the Snap Store, run:

```console
sudo snap install zux-viz
```

The snap is packaged from the prebuilt `zux_linux_x64` release binary; its
SLSA build provenance is verified before packaging. Updates are delivered
via `snap refresh`. The packaging repository is
[hrzlgnm/zux-snap](https://github.com/hrzlgnm/zux-snap).

### Homebrew (macOS)

To install on macOS using Homebrew, you can use the custom tap:

```console
brew install --cask hrzlgnm/tap/zux
```

Or add the tap first:

```console
brew tap hrzlgnm/tap
brew install --cask zux
```

### Flatpak (FlatPark)

To install on Linux via Flatpak, use the community-maintained [FlatPark](https://flatpark.org/) repository:

```console
flatpak remote-add --if-not-exists flatpark https://dl.flatpark.org/flatpark.flatpakrepo
flatpak install flatpark io.github.hrzlgnm.zux
```

The package page is available at <https://flatpark.org/apps/io.github.hrzlgnm.zux>.

### Android

Prebuilt APKs are attached to each [GitHub Release](https://github.com/hrzlgnm/zux/releases/latest).
The app checks for updates at startup and will open the release page so you can download
the latest APK. To build the APK yourself, see [Building for Android](#building-for-android).

## Building

### Prerequisites

Before you begin, make sure you meet the necessary prerequisites. You can find more
details in the official [Tauri Guide](https://tauri.app/start/prerequisites/).

- [Rust](https://www.rust-lang.org/tools/install)
- [Node.js](https://nodejs.org/) and [pnpm](https://pnpm.io/) (the project pins
  `pnpm@11.20.0`)
- Platform-specific system libraries, e.g. WebKitGTK on Linux

### Run in development

```console
pnpm install
pnpm run tauri dev
```

The frontend can also be run standalone in a web browser with demo data:

```console
pnpm run dev
```

### Build a release bundle

```console
pnpm install
pnpm run tauri build
```

The bundles are created in `target/release/bundle/`.

Release binaries are auditable: install
[cargo-auditable](https://github.com/rust-secure-code/cargo-auditable) and put
`scripts/` on `PATH` so the `cargo` spawned by the Tauri CLI is routed through
it:

```console
cargo install --locked cargo-auditable
PATH="$PWD/scripts:$PATH" pnpm run tauri build
```

Anyone can audit a release binary for known vulnerabilities with
[`cargo audit bin`](https://github.com/rustsec/rustsec/tree/main/cargo-audit#cargo-audit-bin-subcommand):

```console
cargo install --locked cargo-audit
cargo audit bin path/to/zux
```

### Building for Android

Building for Android requires a few additional prerequisites on top of the ones above. You
can find more details on setting those up in the official
[Tauri Guide — Android prerequisites](https://tauri.app/start/prerequisites/#android):

- [Java](https://developer.android.com/build/jdks) (JDK 17)
- The [Android SDK](https://developer.android.com/studio) and NDK
- The Rust Android targets:

```console
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

Generate the Android project, generate the app icons from the icon source, and build the
APK:

```console
pnpm install
pnpm run tauri android init
pnpm run tauri icon src-tauri/icons/icon.png
pnpm run tauri android build
```

The unsigned APK is written to
`src-tauri/gen/android/app/build/outputs/apk/universal/release/`. It needs to be signed
before it can be installed.

To run the app in development on an emulator or a connected device:

```console
pnpm run tauri android dev
```

On Android 17, grant local-network access once per fresh install before
starting dev: the dev frontend is served over the LAN, so until the
permission is granted the app cannot load at all — and the in-app
consent UI lives behind that same load:

```console
adb shell pm grant com.github.hrzlgnm.zux.debug android.permission.ACCESS_LOCAL_NETWORK
```

Reinstalls preserve the grant, full uninstalls wipe it. Release builds
bundle the frontend locally and always reach the in-app consent flow,
so they need no such step.

## Attested build artifacts

The release binaries and bundles are attested with GitHub Artifact Attestations, and a
software bill of materials (SBOM) is generated for each release. The attestations for the
binaries are available [here](https://github.com/hrzlgnm/zux/attestations). For more
information and details on how to verify those, see
[Verifying artifact attestations with the GitHub CLI](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds#verifying-artifact-attestations-with-the-github-cli)

Since release v0.7.1

## Verifying the Windows build signature

The Windows MSI and NSIS bundles are signed with a self-signed code-signing certificate.
The release workflow verifies the signature of every bundle before it is published. The
standalone `zux.exe` binary is intentionally not signed.

To verify a downloaded bundle, run the following in PowerShell:

```powershell
Get-AuthenticodeSignature -FilePath .\zux_1.2.0_x64-setup.exe | Format-List Status, StatusMessage, @{n='Thumbprint'; e={$_.SignerCertificate.Thumbprint}}
```

Because the certificate is self-signed, `Status` will typically be `UnknownError` or
`NotTrusted` with the message `certificate chain processed, but terminated in a root
certificate which is not trusted by the trust provider.` — this is expected and only means
the certificate is not in the Windows trust store. An `UnknownError` status is acceptable
only when `StatusMessage` contains `trusted by the trust provider`. The important thing is
that the signature is cryptographically intact, i.e. `Status` is **not** `HashMismatch`,
`NotSigned`, `NotSupported` or `Incompatible`.

You can additionally confirm the signer certificate matches the certificate used for
releases by comparing the thumbprint:

```powershell
(Get-AuthenticodeSignature -FilePath .\zux_1.2.0_x64-setup.exe).SignerCertificate.Thumbprint
```

It must be `4f3cc75f545c898d57c5cc4349873a3bff8d4527`.

This process is established since zux v1.2.0.

## Immutable releases

The GitHub releases are now immutable: a release is first created as a draft, all its assets (binaries, checksums, attestations) are uploaded while it is still a draft, and it is only published once everything is in place. This ensures that a published release is always complete and cannot be altered afterward.

This process has been used since release v0.1.0.

## Acknowledgments

This app uses the fantastic [mdns-sd library](https://github.com/keepsimple1/mdns-sd) to
handle all mDNS functionality, and [vis-network](https://visjs.org/) for the
force-directed graph. If you find this app helpful, consider giving them a star on GitHub!

This app uses the [Inter font](https://github.com/rsms/inter) by The Inter Project Authors, licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL) (see `LICENSES/Inter-OFL.txt`).
