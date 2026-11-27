# DeskReps

A small local app for Linux that reminds you to do short workouts while you work from home, and logs what you did.

## Install

Needs Node.js 24.

```sh
npm ci
```

To add or update a dependency, run `npm install <pkg>`; `.npmrc` makes npm refuse any version published less than 3 days ago.

## Run in dev

```sh
npm run dev
```

Starts the daemon on `http://127.0.0.1:4777` and the Vite dev server, which proxies `/api` to the daemon. Open the URL Vite prints.

## Build and start

```sh
npm run build
npm start
```

The daemon serves the built UI and the API on `http://127.0.0.1:4777`.

## Checks

```sh
npm run typecheck
npm run lint
npm test
```
