import assert from 'node:assert/strict';
import test from 'node:test';
import { aiAdvice } from '../src/ai.js';

const input = {enabled:true,model:'qwen2.5:3b',prompt:'OutOfMemoryError\npassword=secretxxx',language:'tr'};

test('sends a minimized and redacted prompt only after opt-in and local model verification', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({url, options, data:JSON.parse(options.body)});
    const reply = url.endsWith('/show') ? {model_info:{'general.architecture':'qwen2'}} : {message:{content:'Belleği ölçün.'}};
    return Response.json(reply);
  };
  await assert.rejects(aiAdvice({...input,enabled:false},fetcher), /Enable/);
  await assert.rejects(aiAdvice({...input,model:'qwen:cloud'},fetcher), /local Ollama model/);
  assert.equal(calls.length,0);
  assert.deepEqual(await aiAdvice(input,fetcher),{answer:'Belleği ölçün.'});
  assert.equal(calls.length,2);
  assert.equal(calls[0].url,'http://127.0.0.1:11434/api/show');
  assert.deepEqual(calls[0].data,{model:input.model});
  assert.equal(calls[1].url,'http://127.0.0.1:11434/api/chat');
  assert.equal(calls[1].options.redirect,'error');
  assert.equal(calls[1].data.stream,false);
  assert.match(calls[1].data.messages[0].content,/Turkish/);
  assert.match(calls[1].data.messages[1].content,/OutOfMemoryError/);
  assert.doesNotMatch(calls[1].data.messages[1].content,/secretxxx/);
  assert.equal('tools' in calls[1].data,false);
});

test('rejects remote models and oversized provider responses', async () => {
  let calls = 0;
  await assert.rejects(aiAdvice(input,async()=>{
    calls++;
    return Response.json({remote_host:'https://external.example',model_info:{'general.architecture':'qwen2'}});
  }),/did not verify/);
  assert.equal(calls,1);
  await assert.rejects(aiAdvice(input,async()=>new Response('x'.repeat(513*1024))),/size limit/);
});
