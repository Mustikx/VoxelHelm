import { promises as fs } from 'node:fs';
import path from 'node:path';

const MAX_MESSAGE_LEN = 1800;

function sanitizeMinecraftChat(text) {
  return String(text || '')
    .replace(/[\r\n\0]/g, ' ')
    .replace(/§[0-9a-fk-or]/gi, '')
    .trim()
    .slice(0, 240);
}

export function parseMinecraftChatLine(line) {
  const clean = String(line || '').trim();
  const chatMatch = /^\[[^\]]+\]\s+\[[^\]]+\]:\s+<([A-Za-z0-9_]{1,16})>\s+(.+)$/.exec(clean);
  if (chatMatch) return { kind: 'chat', player: chatMatch[1], message: chatMatch[2] };

  const joinMatch = /^\[[^\]]+\]\s+\[[^\]]+\]:\s+([A-Za-z0-9_]{1,16})\s+joined the game$/.exec(clean);
  if (joinMatch) return { kind: 'join', player: joinMatch[1] };

  const leaveMatch = /^\[[^\]]+\]\s+\[[^\]]+\]:\s+([A-Za-z0-9_]{1,16})\s+left the game$/.exec(clean);
  if (leaveMatch) return { kind: 'leave', player: leaveMatch[1] };

  return null;
}

export function createDiscordBridge(stateRoot) {
  const configPath = stateRoot ? path.join(stateRoot, 'discord-config.json') : null;
  let config = {
    enabled: false,
    webhookUrl: '',
    botToken: '',
    channelId: '',
    notifyEvents: { start: true, stop: true, crash: true, chat: true, playerJoinLeave: true },
  };
  let lastMessageId = null;

  async function loadConfig() {
    if (!configPath) return config;
    try {
      const raw = JSON.parse(await fs.readFile(configPath, 'utf8'));
      config = { ...config, ...raw };
    } catch {}
    return config;
  }

  async function saveConfig(next) {
    if (next.webhookUrl && !/^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\//.test(next.webhookUrl)) {
      throw Error('Invalid Discord webhook URL');
    }
    config = {
      enabled: Boolean(next.enabled),
      webhookUrl: typeof next.webhookUrl === 'string' ? next.webhookUrl.trim() : config.webhookUrl,
      botToken: typeof next.botToken === 'string' ? next.botToken.trim() : config.botToken,
      channelId: typeof next.channelId === 'string' ? next.channelId.trim() : config.channelId,
      notifyEvents: { ...config.notifyEvents, ...(next.notifyEvents || {}) },
    };
    if (configPath) {
      await fs.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });
      await fs.writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
    }
    return publicStatus();
  }

  function publicStatus() {
    return {
      enabled: config.enabled,
      hasWebhook: Boolean(config.webhookUrl),
      hasBotToken: Boolean(config.botToken),
      channelId: config.channelId || '',
      notifyEvents: config.notifyEvents,
    };
  }

  async function sendNotification(content, { fetcher = fetch } = {}) {
    if (!config.enabled) return { sent: false, reason: 'disabled' };
    const safeContent = String(content || '').slice(0, MAX_MESSAGE_LEN);
    if (!safeContent) return { sent: false, reason: 'empty' };

    if (config.webhookUrl) {
      const res = await fetcher(config.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'VoxelHelm/2.0.0' },
        body: JSON.stringify({ content: safeContent, username: 'VoxelHelm' }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw Error(`Discord webhook HTTP ${res.status}`);
      return { sent: true, transport: 'webhook' };
    }

    if (config.botToken && /^\d{15,25}$/.test(config.channelId)) {
      const res = await fetcher(`https://discord.com/api/v10/channels/${config.channelId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${config.botToken}`,
          'User-Agent': 'VoxelHelm/2.0.0',
        },
        body: JSON.stringify({ content: safeContent }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw Error(`Discord bot API HTTP ${res.status}`);
      return { sent: true, transport: 'bot' };
    }

    return { sent: false, reason: 'not-configured' };
  }

  async function pollIncomingMessages({ fetcher = fetch } = {}) {
    if (!config.enabled || !config.botToken || !/^\d{15,25}$/.test(config.channelId)) {
      return [];
    }
    const url = new URL(`https://discord.com/api/v10/channels/${config.channelId}/messages`);
    url.searchParams.set('limit', '10');
    if (lastMessageId) url.searchParams.set('after', lastMessageId);

    const res = await fetcher(url.toString(), {
      headers: { Authorization: `Bot ${config.botToken}`, 'User-Agent': 'VoxelHelm/2.0.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw Error(`Discord poll HTTP ${res.status}`);
    const msgs = await res.json();
    if (!Array.isArray(msgs) || msgs.length === 0) return [];

    const ordered = [...msgs].reverse();
    lastMessageId = ordered[ordered.length - 1].id;
    return ordered
      .filter((m) => !m.author?.bot && typeof m.content === 'string' && m.content.trim())
      .map((m) => ({
        id: m.id,
        author: sanitizeMinecraftChat(m.author?.username || 'Discord'),
        content: sanitizeMinecraftChat(m.content),
        command: `say [Discord] <${sanitizeMinecraftChat(m.author?.username || 'Discord')}> ${sanitizeMinecraftChat(m.content)}`,
      }));
  }

  return {
    loadConfig,
    saveConfig,
    status: publicStatus,
    sendNotification,
    pollIncomingMessages,
  };
}
