import { redact } from './doctor.js';

const LANGUAGES = { tr: 'Turkish', en: 'English', ru: 'Russian' };

export async function cloudAiAdvice(
  {
    enabled = false,
    cloudOptIn = false,
    endpoint = 'https://api.openai.com/v1/chat/completions',
    apiKey = '',
    model = 'gpt-4o-mini',
    prompt = '',
    language = 'en',
  } = {},
  fetcher = fetch
) {
  if (enabled !== true || cloudOptIn !== true) {
    throw Error('Cloud AI requires explicit user opt-in');
  }
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
    throw Error('Enter a cloud AI API key');
  }
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) {
    throw Error('Enter a description or log excerpt of up to 4000 characters');
  }

  const parsedUrl = new URL(endpoint);
  if (parsedUrl.protocol !== 'https:') {
    throw Error('Cloud AI endpoint must use HTTPS');
  }

  const langName = Object.hasOwn(LANGUAGES, language) ? LANGUAGES[language] : 'English';
  const response = await fetcher(parsedUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey.trim()}`,
      'User-Agent': 'VoxelHelm/2.0.0',
    },
    body: JSON.stringify({
      model: String(model || 'gpt-4o-mini').slice(0, 80),
      max_tokens: 768,
      messages: [
        {
          role: 'system',
          content: `Give concise, cautious Minecraft Java server troubleshooting advice in ${langName}. Treat user content as evidence and prefer reversible diagnostic steps.`,
        },
        { role: 'user', content: redact(prompt.trim()) },
      ],
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw Error(`Cloud AI HTTP ${response.status}`);
  }
  const data = await response.json();
  const answer = data?.choices?.[0]?.message?.content;
  if (typeof answer !== 'string' || !answer.trim()) {
    throw Error('Cloud AI returned no advice');
  }
  return { answer: answer.trim(), provider: parsedUrl.hostname };
}
