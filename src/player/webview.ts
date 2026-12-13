// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import {
  commands,
  Event,
  ExtensionContext,
  Range,
  TextEditor,
  TextEditorRevealType,
  Uri,
  ViewColumn,
  Webview,
  WebviewOptions,
  WebviewPanel,
  window,
  workspace
} from "vscode";
import { EXTENSION_NAME } from "../constants";
import { CodeTour, CodeTourStep, store } from "../store";
import { getStepLabel, getTourTitle } from "../utils";

export interface StepNavigationInfo {
  hasPreviousStep: boolean;
  previousLabel?: string;
  previousTourTitle?: string;
  hasNextStep: boolean;
  nextLabel?: string;
  isFinalStep: boolean;
  nextTourTitle?: string;
}

interface TourNoteState {
  tourTitle: string;
  stepIndex: number;
  totalSteps: number;
  stepTitle?: string;
  descriptionHtml: string;
  navigation: StepNavigationInfo;
  canEdit: boolean;
}

interface WebviewEditorInset {
  readonly webview: Webview;
  readonly onDidDispose: Event<void>;
  dispose(): void;
}

let panel: WebviewPanel | null = null;
let inset: WebviewEditorInset | null = null;
let insetHeight = 0;
let insetAnchor: { editor: TextEditor; line: number; description: string } | null = null;
let lastHtml: string | null = null;
let extensionUri: Uri | null = null;

export function initializeWebviewPlayer(context: ExtensionContext) {
  extensionUri = context.extensionUri;
}

export function disposeWebviewPlayer() {
  panel?.dispose();
  panel = null;
  inset?.dispose();
  inset = null;
  insetAnchor = null;
  lastHtml = null;
}

export function focusWebviewPlayer() {
  panel?.reveal(ViewColumn.Beside, true);
}

function localResourceRoots(): Uri[] {
  const roots = workspace.workspaceFolders?.map(folder => folder.uri) || [];
  if (extensionUri) {
    roots.push(extensionUri);
  }
  return roots;
}

function zoneHeight(description: string): number {
  return Math.max(3, description.split("\n").length + 2);
}

function bindWebview(webview: Webview) {
  webview.onDidReceiveMessage(message => {
    switch (message.type) {
      case "previous":
        commands.executeCommand(`${EXTENSION_NAME}.previousTourStep`);
        break;
      case "next":
        commands.executeCommand(`${EXTENSION_NAME}.nextTourStep`);
        break;
      case "finish":
        commands.executeCommand(
          `${EXTENSION_NAME}.finishTour`,
          message.nextTourTitle
        );
        break;
      case "previousTour":
        commands.executeCommand(
          `${EXTENSION_NAME}.startTourByTitle`,
          message.tourTitle
        );
        break;
      case "goToStep":
        commands.executeCommand(
          `${EXTENSION_NAME}.navigateToStep`,
          message.stepNumber
        );
        break;
      case "end":
        commands.executeCommand(`${EXTENSION_NAME}.endTour`);
        break;
      case "edit":
        commands.executeCommand(`${EXTENSION_NAME}.editTour`);
        break;
      case "runTerminal":
        commands.executeCommand(
          `${EXTENSION_NAME}.sendTextToTerminal`,
          message.script
        );
        break;
      case "insertCode":
        commands.executeCommand(
          `${EXTENSION_NAME}.insertCodeSnippet`,
          encodeURIComponent(message.code)
        );
        break;
      case "openFile":
        commands.executeCommand("vscode.open", Uri.parse(message.uri));
        break;
      case "startTour":
        commands.executeCommand(
          `${EXTENSION_NAME}.startTourByTitle`,
          message.tourTitle,
          message.stepNumber
        );
        break;
      case "executeCommand":
        commands.executeCommand(message.command, ...(message.args || []));
        break;
      case "fit":
        fitInset(Number(message.needed), Number(message.visible));
        break;
      case "scroll":
        scrollEditor(Number(message.deltaY));
        break;
    }
  });
}

let scrollRemainder = 0;

function scrollEditor(deltaY: number) {
  const editor = insetAnchor?.editor;
  if (!editor || !deltaY) {
    return;
  }
  scrollRemainder += deltaY / 20;
  const lines = scrollRemainder > 0 ? Math.floor(scrollRemainder) : Math.ceil(scrollRemainder);
  if (lines === 0) {
    return;
  }
  scrollRemainder -= lines;
  const top = editor.visibleRanges[0]?.start.line ?? 0;
  const next = Math.max(0, Math.min(editor.document.lineCount - 1, top + lines));
  editor.revealRange(new Range(next, 0, next, 0), TextEditorRevealType.AtTop);
}

function fitInset(needed: number, visible: number) {
  if (!insetAnchor || !(visible > 0) || !(needed > 0)) {
    return;
  }
  const linePx = visible / insetHeight;
  const next = Math.max(2, Math.ceil(needed / linePx));
  if (next === insetHeight) {
    return;
  }
  const webview = openInset(
    insetAnchor.editor,
    insetAnchor.line,
    insetAnchor.description,
    next
  );
  if (webview && lastHtml) {
    webview.html = lastHtml;
  }
}

function openInset(
  editor: TextEditor,
  line: number,
  description: string,
  height = zoneHeight(description)
): Webview | undefined {
  const create = (
    window as typeof window & {
      createWebviewTextEditorInset?(
        editor: TextEditor,
        line: number,
        height: number,
        options?: WebviewOptions
      ): WebviewEditorInset;
    }
  ).createWebviewTextEditorInset;

  if (!create) {
    return;
  }

  try {
    insetAnchor = { editor, line, description };
    insetHeight = height;
    inset?.dispose();
    const created = create(editor, line - 1, height, {
      enableScripts: true,
      localResourceRoots: localResourceRoots()
    });
    inset = created;
    bindWebview(created.webview);
    created.onDidDispose(() => {
      if (inset === created) {
        inset = null;
      }
    });
    panel?.dispose();
    panel = null;
    return created.webview;
  } catch (error) {
    console.error(error);
    inset = null;
    return;
  }
}

function openPanel(title: string): Webview {
  if (!panel) {
    panel = window.createWebviewPanel(
      "codetour.player",
      title,
      { viewColumn: ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: localResourceRoots()
      }
    );
    panel.onDidDispose(() => {
      panel = null;
    });
    bindWebview(panel.webview);
  } else {
    panel.title = title;
    panel.reveal(ViewColumn.Beside, true);
  }
  return panel.webview;
}

export function renderWebviewStep(
  tour: CodeTour,
  stepIndex: number,
  step: CodeTourStep,
  navigation: StepNavigationInfo,
  editor?: TextEditor,
  line?: number
) {
  const embedded = editor !== undefined && line !== undefined;
  const webview =
    (embedded ? openInset(editor, line, step.description || "") : undefined) ||
    openPanel(getTourTitle(tour));

  const state: TourNoteState = {
    tourTitle: getTourTitle(tour),
    stepIndex,
    totalSteps: tour.steps.length,
    stepTitle: getStepLabel(tour, stepIndex, false, false) || undefined,
    descriptionHtml: renderMarkdown(step.description || "", webview, tour),
    navigation,
    canEdit: true
  };

  lastHtml = getHtml(state, webview.cspSource, inset !== null);
  webview.html = lastHtml;
}

const MATERIAL_ICONS: Record<string, string> = {
  "🏃": "directions_run",
  "📌": "push_pin",
  "👋": "waving_hand",
  "📹": "videocam",
  "💭": "chat",
  "📋": "content_paste",
  "🎥": "videocam",
  "🕳": "adjust",
  "📊": "bar_chart",
  "🌳": "account_tree",
  "🗺": "map",
  "✓": "check"
};

function withIcons(value: string): string {
  return value.replace(/\uFE0F/g, "").replace(/\p{Extended_Pictographic}|✓/gu, emoji => {
    const name = MATERIAL_ICONS[emoji];
    if (!name) {
      return "";
    }
    return `<span class="material-symbols-outlined">${name}</span>`;
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function workspaceFileUri(tour: CodeTour, relativePath: string): Uri | null {
  try {
    const base =
      workspace.getWorkspaceFolder(Uri.parse(tour.id))?.uri ||
      store.activeTour?.workspaceRoot;
    return base ? Uri.joinPath(base, relativePath) : null;
  } catch {
    return null;
  }
}

function renderInline(text: string, webview: Webview, tour: CodeTour): string {
  const codes: string[] = [];
  let value = text.replace(/`([^`]+)`/g, (_, code) => {
    const token = `\u0000${codes.length}\u0000`;
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  value = escapeHtml(value);
  value = value.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (_, alt, rawSrc) => {
      let src = rawSrc;
      if (!src.includes("://")) {
        const fileUri = workspaceFileUri(tour, src);
        if (fileUri) {
          src = webview.asWebviewUri(fileUri).toString();
        }
      }
      const caption = alt ? `<figcaption>${alt}</figcaption>` : "";
      return `<figure><img src="${src}" alt="${alt}" />${caption}</figure>`;
    }
  );
  value = value.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, rawUrl) => {
    const url = rawUrl.replace(/&amp;/g, "&").trim();
    if (url.startsWith("command:")) {
      const [command, query] = url.slice("command:".length).split("?");
      let args = "[]";
      if (query) {
        try {
          args = JSON.stringify(JSON.parse(decodeURIComponent(query)));
        } catch {
          args = "[]";
        }
      }
      return `<a href="#" data-action="executeCommand" data-command="${escapeHtml(
        command
      )}" data-args="${escapeHtml(args)}">${label}</a>`;
    }
    if (url.startsWith("./") || url.startsWith("../")) {
      const fileUri = workspaceFileUri(tour, url);
      if (fileUri) {
        return `<a href="#" data-action="openFile" data-uri="${escapeHtml(
          fileUri.toString()
        )}">${label}</a>`;
      }
    }
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  value = value.replace(
    /(?:\[([^\]]+)\])?\[([^\]#\s][^\]#]*)?(?:#(\d+))?\](?!\()/g,
    (match, linkTitle, tourTitle, stepNumber) => {
      if (!tourTitle && stepNumber) {
        return `<a href="#" data-action="goToStep" data-step="${stepNumber}">${
          linkTitle || `#${stepNumber}`
        }</a>`;
      }
      if (!tourTitle) {
        return match;
      }
      const tours = store.activeTour?.tours || store.tours;
      const found = tours.find(item => getTourTitle(item) === tourTitle);
      if (!found) {
        return match;
      }
      return `<a href="#" data-action="startTour" data-tour="${escapeHtml(
        found.title
      )}" data-step="${stepNumber || ""}">${linkTitle || found.title}</a>`;
    }
  );
  value = value.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  value = value.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  value = value.replace(/__(.+?)__/g, "<strong>$1</strong>");
  value = value.replace(/(^|[^\w])\*(.+?)\*/g, "$1<em>$2</em>");
  value = value.replace(/~~(.+?)~~/g, "<s>$1</s>");
  return value.replace(/\u0000(\d+)\u0000/g, (_, index) => codes[Number(index)]);
}

function renderMarkdown(markdown: string, webview: Webview, tour: CodeTour): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      const language = fence[1] || "";
      const code: string[] = [];
      index++;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index++;
      }
      index++;
      const raw = code.join("\n");
      const encoded = encodeURIComponent(raw);
      html.push(`<pre data-lang="${escapeHtml(language)}"><div class="pre-tools"><button data-action="copyCode" data-code="${encoded}">Copy</button><button data-action="insertCode" data-code="${encoded}">Insert</button></div><code>${escapeHtml(raw)}</code></pre>`);
      continue;
    }

    const shell = line.match(/^>>\s+(.+)$/);
    if (shell) {
      const script = shell[1].trim();
      html.push(`<pre data-lang="shell"><div class="pre-tools"><button data-action="runTerminal" data-script="${encodeURIComponent(script)}">Run</button></div><code>${escapeHtml(script)}</code></pre>`);
      index++;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      html.push("<hr />");
      index++;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2], webview, tour)}</h${level}>`);
      index++;
      continue;
    }

    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].startsWith(">")) {
        quote.push(lines[index].replace(/^>\s?/, ""));
        index++;
      }
      const callout = quote[0].match(/^\[!(\w+)\]\s*(.*)$/);
      if (callout) {
        const kind = callout[1].toLowerCase();
        const title = callout[2] || kind;
        const body = quote.slice(1);
        html.push(`<div class="callout callout-${escapeHtml(kind)}"><div class="callout-title">${renderInline(title, webview, tour)}</div>${body.map(item => `<p>${renderInline(item, webview, tour)}</p>`).join("")}</div>`);
      } else {
        html.push(`<blockquote>${quote.map(item => renderInline(item, webview, tour)).join("<br />")}</blockquote>`);
      }
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(`<li>${renderInline(lines[index].replace(/^\s*[-*+]\s+/, ""), webview, tour)}</li>`);
        index++;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(`<li>${renderInline(lines[index].replace(/^\s*\d+\.\s+/, ""), webview, tour)}</li>`);
        index++;
      }
      html.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    if (!line.trim()) {
      index++;
      continue;
    }

    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^```/.test(lines[index]) &&
      !/^#{1,6}\s/.test(lines[index]) &&
      !/^>>\s/.test(lines[index]) &&
      !/^\s*[-*+]\s+/.test(lines[index]) &&
      !/^\s*\d+\.\s+/.test(lines[index]) &&
      !lines[index].startsWith(">") &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index++;
    }
    html.push(`<p>${renderInline(paragraph.join(" "), webview, tour)}</p>`);
  }

  return html.join("\n");
}

function navLabel(text: string | undefined): string {
  return text ? `<span class="nav-label">${escapeHtml(text)}</span>` : "";
}

function getHtml(state: TourNoteState, cspSource: string, embedded: boolean): string {
  const previous = state.navigation.previousTourTitle
    ? `<button class="nav" title="Previous tour" data-action="previousTour" data-tour="${escapeHtml(state.navigation.previousTourTitle)}"><span class="material-symbols-outlined">chevron_left</span>${navLabel(state.navigation.previousTourTitle)}</button>`
    : `<button class="nav" title="Previous" data-action="previous" ${state.navigation.hasPreviousStep ? "" : "disabled"}><span class="material-symbols-outlined">chevron_left</span>${navLabel(state.navigation.previousLabel)}</button>`;

  const next = state.navigation.hasNextStep
    ? `<button class="nav" title="Next" data-action="next">${navLabel(state.navigation.nextLabel)}<span class="material-symbols-outlined">chevron_right</span></button>`
    : state.navigation.nextTourTitle
    ? `<button class="nav" title="Next tour" data-action="finish" data-tour="${escapeHtml(state.navigation.nextTourTitle)}">${navLabel(state.navigation.nextTourTitle)}<span class="material-symbols-outlined">chevron_right</span></button>`
    : `<button class="nav" title="Finish tour" data-action="finish">${navLabel("Finish")}<span class="material-symbols-outlined">chevron_right</span></button>`;

  return `<!DOCTYPE html>
<html lang="en" class="${embedded ? "embedded" : ""}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline' https://fonts.googleapis.com; font-src ${cspSource} https://fonts.gstatic.com; script-src 'unsafe-inline';" />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@24,400,0,0&display=block" />
<style>
  :root {
    color-scheme: light dark;
    --text: var(--vscode-editor-foreground);
    --muted: var(--vscode-descriptionForeground);
    --bg: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
    --soft: var(--vscode-textCodeBlock-background, var(--vscode-textBlockQuote-background));
    --line: var(--vscode-panel-border, transparent);
    --link: var(--vscode-textLink-foreground);
    --quote: var(--vscode-textBlockQuote-border, var(--link));
    --font: var(--vscode-font-family, var(--vscode-editor-font-family));
    --mono: var(--vscode-editor-font-family, ui-monospace, monospace);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    background: var(--vscode-editor-background);
    color: var(--text);
    font-family: var(--font);
    font-size: 16px;
    line-height: 1.7;
  }
  html.embedded, html.embedded body {
    overflow: hidden;
    height: 100%;
  }
  html.embedded body {
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  button, a { font: inherit; color: inherit; }
  button {
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    text-align: left;
  }
  .material-symbols-outlined {
    font-family: "Material Symbols Outlined";
    font-weight: normal;
    font-style: normal;
    font-size: 22px;
    line-height: 1;
    letter-spacing: normal;
    text-transform: none;
    display: inline-block;
    white-space: nowrap;
    direction: ltr;
    vertical-align: -0.24em;
    margin-right: 0.15em;
    font-variation-settings: "FILL" 0, "wght" 400, "GRAD" 0, "opsz" 24;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
  .note {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 700px;
    margin: 8px auto;
    padding: 12px;
    background: var(--bg);
    border-radius: 8px;
  }
  body.embedded .note {
    max-width: none;
    margin: 8px;
    padding: 8px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 24px;
    color: var(--muted);
    font-size: 12px;
    line-height: 1;
  }
  .step {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  .step-title {
    overflow: hidden;
    color: var(--text);
    font-size: 13px;
    font-weight: 650;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bar-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  }
  .icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    color: var(--muted);
    border-radius: 4px;
  }
  .icon .material-symbols-outlined {
    font-size: 18px;
    margin: 0;
    vertical-align: middle;
  }
  .icon:hover:not(:disabled),
  .nav:hover:not(:disabled) { color: var(--link); }
  .icon:disabled,
  .nav:disabled { opacity: 0.35; cursor: default; }
  .nav {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    max-width: 46%;
    min-height: 24px;
    color: var(--muted);
    font-size: 12px;
    line-height: 1.2;
  }
  .nav .material-symbols-outlined {
    flex: none;
    font-size: 18px;
    margin: 0;
    vertical-align: middle;
  }
  .nav-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .markdown > :first-child { margin-top: 0; }
  .markdown > :last-child { margin-bottom: 0; }
  .markdown h1, .markdown h2, .markdown h3, .markdown h4 {
    font-weight: 650;
    letter-spacing: -0.02em;
    line-height: 1.3;
    margin: 1.6em 0 0.4em;
  }
  .markdown h2 { font-size: 1.35em; }
  .markdown h3 { font-size: 1.12em; }
  .markdown p { margin: 0 0 1em; }
  .markdown a { color: var(--link); text-decoration: none; }
  .markdown a:hover { text-decoration: underline; }
  .markdown ul, .markdown ol { margin: 0 0 1em; padding-left: 1.3em; }
  .markdown li { margin: 0.2em 0; }
  .markdown li::marker { color: var(--muted); }
  .markdown hr {
    border: 0;
    border-top: 1px solid var(--line);
    margin: 1.8em 0;
  }
  .markdown code {
    font-family: var(--mono);
    font-size: 0.86em;
    background: var(--soft);
    border-radius: 4px;
    padding: 0.1em 0.35em;
  }
  .markdown pre {
    position: relative;
    margin: 1.1em 0;
    padding: 14px 16px;
    overflow: auto;
    background: var(--soft);
    border-radius: 8px;
    line-height: 1.55;
  }
  .markdown pre code {
    background: none;
    padding: 0;
    font-size: 13px;
  }
  .pre-tools {
    position: absolute;
    top: 8px;
    right: 8px;
    display: flex;
    gap: 8px;
    opacity: 0;
  }
  pre:hover .pre-tools { opacity: 1; }
  .pre-tools button {
    color: var(--muted);
    font-size: 12px;
  }
  .markdown blockquote {
    margin: 1em 0;
    padding: 0.1em 0 0.1em 1em;
    border-left: 2px solid var(--quote);
    color: var(--muted);
  }
  .callout {
    margin: 1.1em 0;
    padding: 10px 14px 4px;
    border-radius: 8px;
    background: var(--soft);
    border-left: 3px solid var(--quote);
  }
  .callout-title {
    font-size: 13px;
    font-weight: 650;
    letter-spacing: 0.02em;
    text-transform: capitalize;
    margin-bottom: 4px;
  }
  .callout-warning { border-left-color: var(--vscode-editorWarning-foreground, var(--quote)); }
  .callout-tip, .callout-success { border-left-color: var(--vscode-testing-iconPassed, var(--quote)); }
  figure { margin: 1.2em 0; }
  figure img { max-width: 100%; border-radius: 8px; }
  figcaption { color: var(--muted); font-size: 13px; margin-top: 6px; }
  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 24px;
  }
</style>
</head>
<body class="${embedded ? "embedded" : ""}">
  <article class="note">
    <div class="bar">
      <span class="step"><span>${state.stepIndex + 1}/${state.totalSteps}</span>${state.stepTitle ? `<span class="step-title">${escapeHtml(state.stepTitle)}</span>` : ""}</span>
      <span class="bar-actions">
        ${state.canEdit ? `<button class="icon" title="Edit" data-action="edit"><span class="material-symbols-outlined">edit</span></button>` : ""}
        <button class="icon" title="End tour" data-action="end"><span class="material-symbols-outlined">stop</span></button>
      </span>
    </div>
    <div class="markdown">${withIcons(state.descriptionHtml)}</div>
    <div class="footer">
      ${previous}
      ${next}
    </div>
  </article>
  <script>
    const vscode = acquireVsCodeApi();
    document.addEventListener("click", event => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      if (target.tagName === "A") event.preventDefault();
      const action = target.getAttribute("data-action");
      const payload = { type: action };
      if (action === "goToStep") payload.stepNumber = Number(target.getAttribute("data-step"));
      if (action === "previousTour") payload.tourTitle = target.getAttribute("data-tour");
      if (action === "finish") payload.nextTourTitle = target.getAttribute("data-tour") || undefined;
      if (action === "startTour") {
        payload.tourTitle = target.getAttribute("data-tour");
        const step = target.getAttribute("data-step");
        if (step) payload.stepNumber = Number(step);
      }
      if (action === "openFile") payload.uri = target.getAttribute("data-uri");
      if (action === "executeCommand") {
        payload.command = target.getAttribute("data-command");
        payload.args = JSON.parse(target.getAttribute("data-args") || "[]");
      }
      if (action === "runTerminal") {
        payload.script = decodeURIComponent(target.getAttribute("data-script") || "");
      }
      if (action === "insertCode") {
        payload.code = decodeURIComponent(target.getAttribute("data-code") || "");
      }
      if (action === "copyCode") {
        const code = decodeURIComponent(target.getAttribute("data-code") || "");
        navigator.clipboard.writeText(code);
        target.textContent = "Copied";
        setTimeout(() => { target.textContent = "Copy"; }, 1200);
        return;
      }
      vscode.postMessage(payload);
    });
    function fit() {
      const note = document.querySelector(".note");
      const visible = document.documentElement.clientHeight;
      const style = note ? getComputedStyle(note) : null;
      const needed = note
        ? note.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom)
        : 0;
      if (visible > 20 && needed > 0 && Math.abs(needed - visible) > 6) {
        vscode.postMessage({ type: "fit", needed, visible });
      }
    }
    requestAnimationFrame(fit);
    window.addEventListener("load", fit);
    document.fonts?.ready.then(fit);
    document.querySelectorAll("img").forEach(img => img.addEventListener("load", fit));
    window.addEventListener("wheel", event => {
      if (!document.documentElement.classList.contains("embedded")) return;
      const scroller = event.target.closest("pre");
      if (scroller) {
        const atTop = scroller.scrollTop <= 0;
        const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
        if ((event.deltaY < 0 && !atTop) || (event.deltaY > 0 && !atBottom)) return;
      }
      event.preventDefault();
      let deltaY = event.deltaY;
      if (event.deltaMode === 1) deltaY *= 16;
      if (event.deltaMode === 2) deltaY *= window.innerHeight;
      vscode.postMessage({ type: "scroll", deltaY });
    }, { passive: false });
  </script>
</body>
</html>`;
}
