# SplitLedger mobile app

React Native (Android first), TypeScript. Design: [`phase-1-lld.md`](../../docs/design/phase-1-lld.md) section 9 and [`phase-2-lld.md`](../../docs/design/phase-2-lld.md) section 8.

## Run it on Windows

You need Node 22.13+ (or 24.3+), JDK 17 and Android Studio with an emulator or a phone with USB debugging. In this folder, `npx react-native doctor` shows what is missing.

```powershell
# 1. In the repository root: databases and API (leave this window open)
npm run db:up
npm run api:dev

# 2. In a second window
cd apps/mobile
npm install
npm run android
```

`npm run android` builds the app, installs it, opens it and connects port 3000 of the phone to port 3000 of this PC. That works the same for an emulator and a USB phone, so there is no address to configure. The first build downloads a lot and can take 10 minutes or more.

**Pulled a change that adds a native library?** Run `npm install` and `npm run android` again: reloading JavaScript is not enough. If you forget, the app stops at start with a red screen that names the missing module.

**"No connection to the server" in the app?** The phone was restarted or replugged. Run `npm run ports`, and check that http://localhost:3000/readyz answers on the PC.

**The build fails and the log mentions a path that is too long or cut off at a space?** Android's C++ tools are sensitive to both. Give the repository a short path without spaces, then build from there:

```powershell
subst S: "C:\path\to\splitledger"
S:
cd apps\mobile
npm run android
```

## Checks

```powershell
npm run typecheck
npm test
npm run bundle:check
```

## Good to know

- This folder is **not** an npm workspace and has its own `package-lock.json` (ADR-014). Run `npm install` here as well as in the root.
- `@splitledger/shared` is used straight from `packages/shared`. It is mapped in `metro.config.js`, `tsconfig.json` and `jest.config.js`.
- `src/api`, `src/session/session.ts`, `src/expenses` and `src/ids.ts` contain no React Native, so `apps/api/test/integration/mobileClient.test.ts` can run them against the real server.
- There is no iOS project yet: it cannot be built or tested on Windows.
