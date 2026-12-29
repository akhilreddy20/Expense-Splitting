# apps/mobile

Intentionally empty in Phase 0 (no feature code).

The React Native CLI app is generated in **Phase 1, Gate B**, after the Phase 1 design is approved:

```powershell
npx @react-native-community/cli@latest init SplitLedger --directory apps/mobile --skip-git-init
```

It is then added to the root `workspaces`, configured to consume `@splitledger/shared`, and linted with the
React Native ESLint preset (the root ESLint config currently ignores this folder). Reason for waiting: the
generated template is a large, version-specific blob. Committing it before the API contract is approved would
only add noise to the Phase 0 review.
