import assert from 'node:assert/strict';
import test from 'node:test';
import { redact } from '../src/doctor.js';
import { aiAdvice } from '../src/ai.js';

test('redacts quoted JSON secrets and common compound credential fields', () => {
  for (const sample of [
    '{"password":"dummy-json-secret"}',
    '{"api_key":"dummy-api-key"}',
    '{"client_secret":"dummy-client-json"}',
    'client_secret=dummy-client-secret',
    'refresh_token=dummy-refresh-token',
    'access_token=dummy-access-token',
    '{"password":"dummy-escaped-\\\"-secret"}',
    '{"password":"dummy-truncated dummy-remainder with spaces',
  ]) {
    const masked = redact(sample);
    assert.doesNotMatch(masked, /dummy-/);
    assert.match(masked, /\[REDACTED\]/);
  }
  assert.match(redact('{"password":"dummy-secret","status":"healthy"}'), /"status":"healthy"/);
  assert.match(redact('password="dummy-first dummy-second\nINFO: healthy'), /\nINFO: healthy/);
});

test('local AI prompt excludes JSON and compound credential values', async () => {
  let prompt;
  const fetcher = async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/show')) return Response.json({model_info:{'general.architecture':'local'}});
    prompt = body.messages[1].content;
    return Response.json({message:{content:'ok'}});
  };
  await aiAdvice({enabled:true, model:'local', prompt:'{"password":"dummy-json-secret"} client_secret=dummy-client-secret', language:'en'}, fetcher);
  assert.doesNotMatch(prompt, /dummy-/);
});
