import { isInstagramUrl, isTikTokUrl, isYouTubeUrl, normalizeMediaQuery } from './downloader.js';

// Links em texto e em legendas. Inclui convites sem http:// e domínios comuns.
const LINK_RE = /(?:https?:\/\/|www\.|(?:^|[\s(])(?:[a-z0-9-]+\.)+(?:com|net|org|gg|io|app|dev|br|me|tv|ly|be)\b)/i;
const HTTP_URL_RE = /https?:\/\/[^\s<>"'`]+|www\.[^\s<>"'`]+/gi;

export function containsLink(value) {
  return LINK_RE.test(String(value || ''));
}

function isOtherVideoUrl(value) {
  try {
    const host = new URL(value).hostname.toLocaleLowerCase('en-US');
    return ['facebook.com', 'fb.watch', 'twitter.com', 'x.com'].some((domain) =>
      host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

// Um comando válido pode receber um único link de mídia. Outros links no
// texto, como convites de grupo junto do comando, continuam bloqueados.
export function isAllowedDownloadRequest(parsed, registry) {
  if (!parsed?.argText) return false;
  const command = registry?.resolve?.(parsed.command)?.name;
  if (!['play', 'playvideo', 'playdoc', 'tiktok', 'instagram'].includes(command)) return false;

  const links = String(parsed.argText).match(HTTP_URL_RE) || [];
  if (links.length !== 1) return false;
  const remainder = String(parsed.argText).replace(links[0], '');
  if (containsLink(remainder)) return false;
  const url = normalizeMediaQuery(parsed.argText);
  if (command === 'tiktok') return isTikTokUrl(url);
  if (command === 'instagram') return isInstagramUrl(url);
  if (command === 'play' || command === 'playdoc') return isYouTubeUrl(url);
  return isYouTubeUrl(url) || isTikTokUrl(url) || isInstagramUrl(url) || isOtherVideoUrl(url);
}

export function shouldBlockLinkMessage({
  enabled = false,
  isGroup = false,
  text = '',
  parsed = null,
  registry = null,
  fromMe = false,
  botGenerated = false,
  isAdmin = false,
  isOwner = false
} = {}) {
  if (!enabled || !isGroup || !containsLink(text)) return false;
  if (fromMe || botGenerated || isAdmin || isOwner) return false;
  return !isAllowedDownloadRequest(parsed, registry);
}
