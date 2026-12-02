import { readFile } from 'node:fs/promises';

const configSource = await readFile(new URL('../supabase-config.js', import.meta.url), 'utf8');

function readConfigValue(name) {
  const match = configSource.match(new RegExp(`\\b${name}:\\s*(['"])(.*?)\\1`));
  if (!match) {
    throw new Error(`Não foi possível encontrar "${name}" em supabase-config.js.`);
  }

  return match[2];
}

const supabaseUrl = readConfigValue('url').replace(/\/+$/, '');
const publishableKey = readConfigValue('publishableKey');

if (new URL(supabaseUrl).protocol !== 'https:') {
  throw new Error('A URL do Supabase precisa usar HTTPS.');
}

const response = await fetch(`${supabaseUrl}/rest/v1/rpc/keepalive`, {
  method: 'POST',
  headers: {
    apikey: publishableKey,
    Authorization: `Bearer ${publishableKey}`,
    'Content-Type': 'application/json',
  },
  body: '{}',
  signal: AbortSignal.timeout(20_000),
});

if (!response.ok) {
  const responseBody = await response.text();
  throw new Error(`Keep-alive do Supabase falhou (${response.status}): ${responseBody}`);
}

console.log(`Supabase ativo; RPC keepalive respondeu ${response.status}.`);
