'use strict';
/** Token estimate used by the eval: ceil(length of the JSON text / 4). */
const tokens = (obj) => Math.ceil(JSON.stringify(obj === undefined ? null : obj).length / 4);

/** Build a ToolResult {success, data, error, answerTokens}. answerTokens counts success, data and error. */
function toolResult(success, data, error) {
  const base = { success, data: data === undefined ? null : data, error: error || null };
  return { ...base, answerTokens: tokens(base) };
}
const ok = (data) => toolResult(true, data, null);
const err = (message) => toolResult(false, null, message);

module.exports = { tokens, toolResult, ok, err };
