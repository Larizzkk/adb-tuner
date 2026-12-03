#!/usr/bin/env node
import { run } from '../src/cli.js';

// A closed pipe (adbtune list | head) is not an error worth a stack trace.
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

run(process.argv).catch((error) => {
  if (!error.handled) console.error(error.message || String(error));
  if (process.env.ADBTUNE_DEBUG && error.stack) console.error(error.stack);
  process.exitCode = 1;
});
