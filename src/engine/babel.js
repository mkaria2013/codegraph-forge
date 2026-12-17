'use strict';
/**
 * Loader for @babel/parser (version 7, CommonJS). It loads with require().
 * init() does nothing. It stays so that callers that await it keep working.
 */
const babel = require('@babel/parser');

async function init() {
  return babel;
}

function getParser() {
  return babel;
}

module.exports = { init, getParser };
