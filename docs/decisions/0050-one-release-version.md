# ADR-0050: One version for the firmware and the plugin

Status: **Accepted** (2026-12-10)

## Context
- **Three numbers for one release:** release 0.7.0 was firmware 0.7.0, `signalk-esphelm` 0.5.0 (the plugin, with the editor in it) and `@esphelm/schema` 1.4.0. They are built and released together (ADR-0045), but the numbers had drifted apart.
- **Where people see them:**
  - the display's *Info* tab and the editor's display list show the firmware version;
  - the SignalK App Store and *Server → Plugin Config* show the plugin's version.
- **Confusion:** people asked which editor goes with which firmware, or took 0.5.0 in the App Store for an old release.

## Decision
- **One number for the firmware, `signalk-esphelm` and the editor package** (`@esphelm/editor`, private, shipped inside the plugin), from 0.7.1. The plugin jumped from 0.5.0 to 0.7.1 to catch up.
- **`@esphelm/schema` keeps its own semver.** It is the layout contract, a library others may depend on, and its major version says when layouts stop being compatible (golden rule 7). It only gets a new version when it changes.
- **Enforced:** `firmware/test/versions.test.ts` (in `npm test`, so on every PR) fails when `ESPHELM_FIRMWARE_VERSION`, the plugin's and the editor's versions differ. `release.yml` already refuses a tag that doesn't match the firmware version, so the tag matches all three.
- **The changelog heading** names them as `Firmware and signalk-esphelm 0.7.1 · @esphelm/schema 1.4.0`, which `changelog.ts check-npm` still reads.

## Consequences
- **Every release bumps both.** A firmware-only fix still publishes a new plugin version, and a plugin-only fix a new firmware tag. That is cheap: both are built by CI, and releasing together was already the rule (ADR-0045).
- **Versions skip:** a plugin version may jump (0.5.0 to 0.7.1), and neither package's version says on its own what changed. The changelog does.
- **Compatibility is unchanged:** the plugin and the firmware still check capabilities (`hello`), not version numbers. An older display keeps working with a newer plugin and the reverse, as before.
