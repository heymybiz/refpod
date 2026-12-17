'use strict';

class LLMError extends Error {
  constructor(message, code = 'LLM_ERROR', status = 500, detail = '') {
    super(message);
    this.name = 'LLMError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

module.exports = { LLMError };
