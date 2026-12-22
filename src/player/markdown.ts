// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import MarkdownIt = require("markdown-it");
import { replaceEmoji } from "./icons";

// This module deliberately doesn't depend on "vscode", and
// instead, has everything it needs from the editor passed in.
export interface MarkdownHost {
  // Resolves a workspace-relative path to its file URI,
  // and the URI that a webview can use to load it.
  resolveFile(path: string): { uri: string; webviewUri: string } | null;

  // Resolves the title used in a tour reference to the tour's full title.
  resolveTour(title: string): string | null;

  getVideoUrl(youtubeId: string): string;
}

const TOUR_REFERENCE_PATTERN =
  /(?:\[([^\]]+)\])?\[(?=\s*[^\]\s])([^\]#]+)?(?:#(\d+))?\](?!\()/y;

// Command links can include raw JSON arguments, and file links can include
// spaces, neither of which are valid link destinations in standard Markdown.
const LOOSE_LINK_PATTERN =
  /(!?)\[([^\]]*)\]\((command:[\w.+\-]+(?:\?\[.*?\])?|\.[^)\n]+)\)/y;

const SHELL_SCRIPT_PATTERN = /^>>\s+(.+)$/;
const CALLOUT_PATTERN = /^\[!(\w+)\][ \t]*([^\n]*)(?:\n|$)/;
const URL_SCHEME_PATTERN = /^[a-z][a-z\d+.\-]*:/i;

const md: MarkdownIt = new MarkdownIt({ html: false, linkify: true });
const { escapeHtml } = md.utils;
export { escapeHtml };

// Only link explicit URLs, since otherwise, file
// names such as "README.md" are detected as domains.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function youtubeId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/^www\./, "");
  let id = "";
  if (host === "youtu.be") {
    id = parsed.pathname.slice(1).split("/")[0];
  } else if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "youtube-nocookie.com"
  ) {
    if (parsed.pathname === "/watch") {
      id = parsed.searchParams.get("v") || "";
    } else {
      const [kind, value] = parsed.pathname.split("/").filter(Boolean);
      if (kind === "embed" || kind === "shorts" || kind === "live") {
        id = value || "";
      }
    }
  }
  return /^[\w-]{11}$/.test(id) ? id : null;
}

// Registers a block that occupies a single line, and
// can directly follow a paragraph without a blank line.
function addLineBlock(name: string, match: (line: string) => string | null) {
  md.block.ruler.before(
    "blockquote",
    name,
    (state, startLine, _endLine, silent) => {
      if (state.sCount[startLine] - state.blkIndent >= 4) {
        return false;
      }

      const start = state.bMarks[startLine] + state.tShift[startLine];
      const content = match(
        state.src.slice(start, state.eMarks[startLine]).trim()
      );
      if (content === null) {
        return false;
      }

      if (!silent) {
        const token = state.push(name, "", 0);
        token.content = content;
        token.map = [startLine, startLine + 1];
        state.line = startLine + 1;
      }
      return true;
    },
    { alt: ["paragraph", "blockquote", "list"] }
  );
}

addLineBlock("shell_script", line => {
  const match = line.match(SHELL_SCRIPT_PATTERN);
  return match && match[1];
});

addLineBlock("youtube", line => {
  const link = line.match(/^!?\[[^\]]*\]\(([^)\s]+)\)$/);
  return youtubeId(link ? link[1] : line);
});

// Turns "> [!NOTE] Title" block quotes into callouts.
md.core.ruler.after("block", "callout", state => {
  const { tokens } = state;
  for (let i = 0; i < tokens.length - 2; i++) {
    const open = tokens[i];
    const inline = tokens[i + 2];
    if (open.type !== "blockquote_open" || inline.type !== "inline") {
      continue;
    }

    const match = inline.content.match(CALLOUT_PATTERN);
    if (!match) {
      continue;
    }

    const kind = match[1].toLowerCase();
    open.tag = "div";
    open.attrSet("class", `callout callout-${kind}`);
    const close = tokens.find(
      (token, index) =>
        index > i &&
        token.type === "blockquote_close" &&
        token.level === open.level
    );
    close!.tag = "div";

    const titleOpen = new state.Token("callout_title_open", "div", 1);
    titleOpen.block = true;
    titleOpen.attrSet("class", "callout-title");
    const title = new state.Token("inline", "", 0);
    title.content = match[2].trim() || kind;
    title.children = [];
    const titleClose = new state.Token("callout_title_close", "div", -1);
    titleClose.block = true;

    inline.content = inline.content.slice(match[0].length);
    // Drop the paragraph if the marker was all that it contained
    tokens.splice(i + 1, inline.content ? 0 : 3, titleOpen, title, titleClose);
  }
});

// These run after the standard link rule, so
// they only see what it was unable to parse.
md.inline.ruler.after("image", "loose_link", (state, silent) => {
  LOOSE_LINK_PATTERN.lastIndex = state.pos;
  const match = LOOSE_LINK_PATTERN.exec(state.src);
  if (!match || match.index + match[0].length > state.posMax) {
    return false;
  }

  if (!silent) {
    const [, isImage, label, url] = match;
    const text = new state.Token("text", "", 0);
    text.content = label;

    if (isImage) {
      const token = state.push("image", "img", 0);
      token.attrs = [["src", encodeURI(url)]];
      token.content = label;
      token.children = [text];
    } else {
      state.push("link_open", "a", 1).attrs = [["href", encodeURI(url)]];
      state.push("text", "", 0).content = label;
      state.push("link_close", "a", -1);
    }
  }
  state.pos += match[0].length;
  return true;
});

md.inline.ruler.after("loose_link", "tour_reference", (state, silent) => {
  TOUR_REFERENCE_PATTERN.lastIndex = state.pos;
  const match = TOUR_REFERENCE_PATTERN.exec(state.src);
  if (!match || match.index + match[0].length > state.posMax) {
    return false;
  }

  const [, linkTitle, tourTitle, stepNumber] = match;
  let label = linkTitle;
  let attrs: [string, string][];
  if (tourTitle) {
    const title = (state.env as MarkdownHost).resolveTour(tourTitle);
    if (!title) {
      return false;
    }
    label = label || title;
    attrs = [
      ["data-action", "startTour"],
      ["data-tour", title],
      ["data-step", stepNumber || ""]
    ];
  } else {
    label = label || `#${stepNumber}`;
    attrs = [
      ["data-action", "goToStep"],
      ["data-step", stepNumber]
    ];
  }

  if (!silent) {
    state.push("link_open", "a", 1).attrs = [["href", "#"], ...attrs];
    state.push("text", "", 0).content = label;
    state.push("link_close", "a", -1);
  }
  state.pos += match[0].length;
  return true;
});

md.renderer.rules.text = (tokens, index) =>
  replaceEmoji(escapeHtml(tokens[index].content));

md.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const token = tokens[index];
  const href = token.attrGet("href") || "";

  if (href.startsWith("command:")) {
    const [, command, query] = href.match(/^command:([^?]*)\??(.*)$/s)!;
    let args = "[]";
    try {
      const parsed = JSON.parse(decode(query));
      args = JSON.stringify(Array.isArray(parsed) ? parsed : [parsed]);
    } catch {}
    token.attrs = [
      ["href", "#"],
      ["data-action", "executeCommand"],
      ["data-command", command],
      ["data-args", args]
    ];
  } else if (href.startsWith(".")) {
    const file = (env as MarkdownHost).resolveFile(decode(href));
    if (file) {
      token.attrs = [
        ["href", "#"],
        ["data-action", "openFile"],
        ["data-uri", file.uri]
      ];
    }
  } else if (href !== "#") {
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noopener noreferrer");
  }

  return self.renderToken(tokens, index, options);
};

md.renderer.rules.image = (tokens, index, options, env, self) => {
  const token = tokens[index];
  let src = token.attrGet("src") || "";
  if (!URL_SCHEME_PATTERN.test(src)) {
    src = (env as MarkdownHost).resolveFile(decode(src))?.webviewUri || src;
  }
  const alt = escapeHtml(
    self.renderInlineAsText(token.children || [], options, env)
  );
  const caption = alt ? `<span class="caption">${alt}</span>` : "";
  return `<span class="figure"><img src="${escapeHtml(
    src
  )}" alt="${alt}" />${caption}</span>`;
};

function renderCode(code: string, language: string) {
  const raw = code.replace(/\n$/, "");
  const encoded = encodeURIComponent(raw);
  return `<pre data-lang="${escapeHtml(
    language
  )}"><div class="pre-tools"><button data-action="copyCode" data-code="${encoded}">Copy</button><button data-action="insertCode" data-code="${encoded}">Insert</button></div><code>${escapeHtml(
    raw
  )}</code></pre>\n`;
}

md.renderer.rules.fence = (tokens, index) =>
  renderCode(tokens[index].content, tokens[index].info.trim().split(/\s+/)[0]);

md.renderer.rules.code_block = (tokens, index) =>
  renderCode(tokens[index].content, "");

md.renderer.rules.shell_script = (tokens, index) => {
  const script = tokens[index].content;
  return `<pre data-lang="shell"><div class="pre-tools"><button data-action="runTerminal" data-script="${encodeURIComponent(
    script
  )}">Run</button></div><code>${escapeHtml(script)}</code></pre>\n`;
};

md.renderer.rules.youtube = (tokens, index, _options, env) => {
  const src = (env as MarkdownHost).getVideoUrl(tokens[index].content);
  return `<div class="video"><iframe src="${escapeHtml(
    src
  )}" title="YouTube video" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></div>\n`;
};

export function renderMarkdown(markdown: string, host: MarkdownHost): string {
  return md.render(markdown, host);
}
