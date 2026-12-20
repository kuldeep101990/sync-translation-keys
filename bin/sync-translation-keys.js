#!/usr/bin/env node
'use strict';

const { main } = require('../src/index');

main().catch((error) => {
  console.error(`[ERROR] ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
});
