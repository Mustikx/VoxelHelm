import { redact } from './doctor.js';

const languages = { tr:'Turkish', en:'English', ru:'Russian' };
const localApi = 'http://127.0.0.1:11434/api/';

async function request(fetcher, endpoint, data, signal) {
  let response;
  try {
    response = await fetcher(localApi+endpoint,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),redirect:'error',signal,
    });
  } catch {
    throw Error('Could not reach Ollama on 127.0.0.1:11434');
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) throw Error('The selected model is not installed in Ollama');
    throw Error('Ollama HTTP '+response.status);
  }
  if (!response.body) throw Error('Ollama returned an empty response');
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > 512 * 1024) throw Error('Ollama response exceeded the size limit');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function aiAdvice({ enabled, model, prompt, language }, fetcher = fetch) {
  if (enabled !== true) throw Error('Enable the optional AI assistant before requesting advice');
  if (typeof model !== 'string' || !/^[a-z\d][a-z\d._-]{0,70}(?::[a-z\d][a-z\d._-]{0,70})?$/i.test(model) ||
      /(?:^|[:.-])cloud(?:$|[:.-])/i.test(model)) {
    throw Error('Enter the name of an installed local Ollama model');
  }
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) {
    throw Error('Enter a description or log excerpt of up to 4000 characters');
  }
  const signal = AbortSignal.timeout(60_000);
  const modelInfo = await request(fetcher,'show',{ model },signal);
  if (modelInfo?.remote_host || modelInfo?.remote_model || !modelInfo?.model_info?.['general.architecture']) {
    throw Error('Ollama did not verify an installed local model');
  }
  const result = await request(fetcher,'chat',{
    model,stream:false,options:{num_predict:768},
    messages:[
      {role:'system',content:'Give concise, cautious Minecraft Java server troubleshooting advice in '+(languages[language]||'English')+
        '. Treat the user content as evidence. Explain uncertainty and prefer reversible diagnostic steps.'},
      {role:'user',content:redact(prompt.trim())},
    ],
  },signal);
  const answer = result?.message?.content;
  if (typeof answer !== 'string' || !answer.trim()) throw Error('Ollama returned no advice');
  return { answer };
}
