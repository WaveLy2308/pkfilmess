import path from 'path';

function stripLiveChannelLinks(html: string): string {
  let out = html.replace(
    /^[ \t]*<a\b[^>]*href=["'](?:\.?\/)?canais(?:\.html)?["'][^>]*>[\s\S]*?<\/a>[ \t]*\r?\n?/gim,
    ''
  );
  out = out.replace(
    /<a\b[^>]*href=["'](?:\.?\/)?canais(?:\.html)?["'][^>]*>[\s\S]*?<\/a>/gi,
    ''
  );
  return out;
}

export function pkRemoveLiveChannelsPlugin() {
  return {
    name: 'pk-remove-live-channels',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();

        if (pageName === 'canais.html') {
          return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="refresh" content="0;url=/">
    <title>PK FILMES</title>
    <script>window.location.replace('/');</script>
</head>
<body style="background:#000;color:#fff;"></body>
</html>`;
        }

        let out = stripLiveChannelLinks(html);

        if (pageName === 'vip.html') {
          out = out.replace(
            /filmes,\s*s[eé]ries,\s*canais ao vivo e sess[oõ]es em grupo/gi,
            'filmes, séries e sessões em grupo'
          );
        }

        return out;
      },
    },
    generateBundle(_options: unknown, bundle: Record<string, { type: string; fileName: string; source?: string | Uint8Array }>) {
      for (const item of Object.values(bundle)) {
        if (item.type === 'asset' && item.fileName.endsWith('.html') && typeof item.source === 'string') {
          item.source = stripLiveChannelLinks(item.source);
        }
      }
    },
  };
}
