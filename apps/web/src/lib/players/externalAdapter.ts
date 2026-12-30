// External pages never receive player commands or privileged provider permissions.
export function externalPage(raw: string | null, origin: string) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return {
      href: url.href,
      host: url.host,
      // Never combine allow-scripts and allow-same-origin for our own pages.
      canEmbed: url.protocol === 'https:' && url.origin !== origin,
    };
  } catch {
    return null;
  }
}
