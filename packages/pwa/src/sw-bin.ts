#!/usr/bin/env node
/// <reference types="node" />
// F021.14 — the `pwa-sw` entry point; the logic lives in sw-cli.ts so tests can call it.
import { main, readBundledWorker } from "./sw-cli.js";

process.exit(main(process.argv.slice(2), { env: process.env, readWorker: readBundledWorker }));
