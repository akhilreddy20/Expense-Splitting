# ADR-014: The mobile app installs on its own, outside the npm workspaces

**Status:** Accepted (Phase 1)

## Context

Phase 0 planned `apps/mobile` as an npm workspace. Workspaces hoist packages to the root `node_modules`, but the generated Android project looks for React Native, its Gradle plugin and the code generator in `apps/mobile/node_modules`. Hoisting would mean changing those paths in several Gradle files and keeping the changes through every React Native upgrade.

## Decision

`apps/mobile` has its own `package-lock.json` and `node_modules`. The Android project stays as the official template generated it. `@splitledger/shared` is mapped by path in Metro, TypeScript and Jest, so there is still one copy of the validation rules.

## Consequences

- Two installs: `npm install` in the root and in `apps/mobile`.
- `zod` is listed twice and must stay on the same version in both places.
- React Native upgrades follow the official upgrade guide without extra steps.
- The API's CI job does not download React Native.
