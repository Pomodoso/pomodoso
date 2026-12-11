import { Marked } from 'marked';

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

// Task text can arrive from sync, an import or a connected agent. Markdown
// formatting is allowed; raw HTML and resources that load just by opening
// the popup are not. Links are the only outbound action and require a click.
const markdown = new Marked({
  breaks: true,
  renderer: {
    html({ text }) { return escapeHtml(text); },
    image({ text }) { return escapeHtml(text); },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      let url: URL;
      try { url = new URL(href); } catch { return label; }
      if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) return label;
      const safeUrl = escapeHtml(url.href);
      return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
  },
});

export function renderTaskMarkdown(text: string): string {
  return markdown.parse(text, { async: false });
}
