(function initMarkdown() {
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isSafeHref(rawHref) {
    if (!rawHref) return false;
    try {
      const parsed = new URL(rawHref);
      return (
        parsed.protocol === "http:" ||
        parsed.protocol === "https:" ||
        parsed.protocol === "file:" ||
        parsed.protocol === "t3code:"
      );
    } catch {
      return false;
    }
  }

  function isDirectImageSrc(rawSrc) {
    if (!rawSrc) return false;
    if (/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,/i.test(rawSrc)) {
      return true;
    }
    try {
      const parsed = new URL(rawSrc);
      return (
        parsed.protocol === "http:" ||
        parsed.protocol === "https:" ||
        parsed.protocol === "file:"
      );
    } catch {
      return false;
    }
  }

  if (!window.marked || !window.marked.Marked) {
    window.renderMarkdown = function fallbackRender(raw) {
      return `<p>${escapeHtml(raw).replace(/\n/g, "<br>")}</p>`;
    };
    return;
  }

  const { Marked } = window.marked;
  const renderer = {
    html({ text }) {
      return escapeHtml(text);
    },
    code({ text, lang }) {
      const cleanLang = (lang || "").trim().split(/\s+/)[0] || "text";
      return (
        `<div class="code-block">` +
        `<div class="code-head">` +
        `<span class="code-lang">${escapeHtml(cleanLang)}</span>` +
        `<button class="copy-code-btn" type="button" aria-label="Copy code">Copy</button>` +
        `</div>` +
        `<pre><code>${escapeHtml(text)}</code></pre>` +
        `</div>`
      );
    },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      if (!isSafeHref(href)) {
        return label;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="#" class="md-link" data-href="${escapeHtml(href)}"${titleAttr}>${label}</a>`;
    },
    image({ href, title, text }) {
      const alt = escapeHtml(text || title || "Image");
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      if (isDirectImageSrc(href)) {
        return `<img class="md-img" src="${escapeHtml(href)}" alt="${alt}"${titleAttr} loading="lazy" />`;
      }
      if (href && typeof href === "string" && href.trim()) {
        return `<img class="md-img is-loading" data-pending-src="${escapeHtml(href.trim())}" alt="${alt}"${titleAttr} />`;
      }
      return `<span>${alt}</span>`;
    },
  };

  const md = new Marked({
    gfm: true,
    breaks: true,
    renderer,
  });

  window.renderMarkdown = function renderMarkdown(raw) {
    return md.parse(String(raw ?? ""));
  };
})();
