// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { reaction } from "mobx";
import {
  commands,
  Event,
  ExtensionContext,
  Range,
  TextEditor,
  TextEditorRevealType,
  Uri,
  Webview,
  WebviewOptions,
  WebviewView,
  WebviewViewProvider,
  window,
  workspace
} from "vscode";
import { EXTENSION_NAME } from "../constants";
import { CodeTour, CodeTourStep, store } from "../store";
import { progress } from "../store/storage";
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

interface TourStepNote {
  index: number;
  title: string;
  descriptionHtml: string;
  active: boolean;
}

interface TourSection {
  title: string;
  stepCount: number;
  active: boolean;
  complete: boolean;
  steps: TourStepNote[];
}

interface TourNoteState {
  tours: TourSection[];
}

interface WebviewEditorInset {
  readonly webview: Webview;
  readonly onDidDispose: Event<void>;
  dispose(): void;
}

const STEP_VIEW_ID = "codetour.step";

let stepView: WebviewView | null = null;
let renderRequest: {
  tour: CodeTour;
  stepIndex: number;
  step: CodeTourStep;
  navigation: StepNavigationInfo;
} | null = null;
let inset: WebviewEditorInset | null = null;
let insetHeight = 0;
let insetAnchor: { editor: TextEditor; line: number; description: string } | null = null;
let lastHtml: string | null = null;
let extensionUri: Uri | null = null;
let youtubeRelayOrigin: string | null = null;

function startYoutubeRelay(context: ExtensionContext) {
  if (typeof process === "undefined" || !process.versions?.node) {
    return;
  }
  try {
    const http = (eval("require") as NodeRequire)("http") as typeof import("http");
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      const id = parsed.searchParams.get("v") || "";
      if (!/^[\w-]{11}$/.test(id)) {
        res.writeHead(400);
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "strict-origin-when-cross-origin"
      });
      res.end(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="referrer" content="strict-origin-when-cross-origin" /><style>html,body{margin:0;height:100%;background:#000}iframe{width:100%;height:100%;border:0}</style></head><body><iframe src="https://www.youtube-nocookie.com/embed/${id}" title="YouTube video" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></body></html>`
      );
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address !== "string") {
        youtubeRelayOrigin = `http://127.0.0.1:${address.port}`;
        if (stepView) {
          paintStep(stepView);
        }
      }
    });
    context.subscriptions.push({
      dispose: () => {
        youtubeRelayOrigin = null;
        server.close();
      }
    });
  } catch {
    youtubeRelayOrigin = null;
  }
}

const stepViewProvider: WebviewViewProvider = {
  resolveWebviewView(webviewView) {
    stepView = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: localResourceRoots()
    };
    bindWebview(webviewView.webview);
    webviewView.onDidDispose(() => {
      if (stepView === webviewView) {
        stepView = null;
      }
    });
    paintStep(webviewView);
  }
};

export function initializeWebviewPlayer(context: ExtensionContext) {
  extensionUri = context.extensionUri;
  startYoutubeRelay(context);
  context.subscriptions.push(
    window.registerWebviewViewProvider(STEP_VIEW_ID, stepViewProvider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );
  const disposeReaction = reaction(
    () => [
      store.tours.map(tour => [tour.id, tour.title, tour.steps.length]),
      store.activeTour?.tour.id,
      store.activeTour?.step
    ],
    () => {
      if (stepView) {
        paintStep(stepView);
      }
    }
  );
  context.subscriptions.push({ dispose: disposeReaction });
}

export function disposeWebviewPlayer() {
  inset?.dispose();
  inset = null;
  insetAnchor = null;
  renderRequest = null;
  lastHtml = null;
  if (stepView) {
    paintStep(stepView);
  }
}

export function focusWebviewPlayer() {
  if (stepView) {
    stepView.show?.(true);
    return;
  }
  void commands.executeCommand(`${STEP_VIEW_ID}.focus`);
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
      case "openStep":
        if (store.activeTour) {
          const sameStep = store.activeTour.step === message.stepNumber;
          void Promise.resolve(
            commands.executeCommand(
              `${EXTENSION_NAME}.startTour`,
              store.activeTour.tour,
              message.stepNumber,
              store.activeTour.workspaceRoot,
              store.activeTour.tours
            )
          ).then(() => {
            if (sameStep) {
              commands.executeCommand(`${EXTENSION_NAME}.focusStep`);
            }
          });
        }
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
    return created.webview;
  } catch (error) {
    console.error(error);
    inset = null;
    return;
  }
}

function paintStep(view: WebviewView) {
  view.title = "Code Tour 2";
  const webview = view.webview;
  const activeTour = renderRequest?.tour || store.activeTour?.tour || null;
  const stepIndex = renderRequest?.stepIndex ?? store.activeTour?.step ?? -1;
  const state: TourNoteState = {
    tours: buildTourSections(activeTour, stepIndex, webview)
  };
  lastHtml = getHtml(state, webview.cspSource, false);
  webview.html = lastHtml;
}

export function renderWebviewStep(
  tour: CodeTour,
  stepIndex: number,
  step: CodeTourStep,
  navigation: StepNavigationInfo,
  _editor?: TextEditor,
  _line?: number
) {
  inset?.dispose();
  inset = null;
  insetAnchor = null;
  renderRequest = { tour, stepIndex, step, navigation };
  revealStepView();
}

function buildTourSections(
  activeTour: CodeTour | null,
  stepIndex: number,
  webview: Webview
): TourSection[] {
  const tours = [...(store.activeTour?.tours || store.tours)];
  if (activeTour && !tours.some(item => item.id === activeTour.id)) {
    tours.unshift(activeTour);
  }
  return tours.map(item => {
    const active = Boolean(activeTour && item.id === activeTour.id);
    return {
      title: getTourTitle(item),
      stepCount: item.steps.length,
      active,
      complete: progress?.isComplete(item) ?? false,
      steps: item.steps.map((step, index) => ({
        index,
        title: getStepLabel(item, index, false, false) || `Step ${index + 1}`,
        descriptionHtml: renderMarkdown(step.description || "", webview, item),
        active: active && index === stepIndex
      }))
    };
  });
}

function revealStepView(attempt = 0) {
  if (!renderRequest) {
    return;
  }
  if (stepView) {
    paintStep(stepView);
    stepView.show?.(true);
    return;
  }
  void commands.executeCommand(`${STEP_VIEW_ID}.focus`);
  if (attempt < 8) {
    setTimeout(() => revealStepView(attempt + 1), 50);
  }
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
        return `<a href="#" data-action="goToStep" data-step="${stepNumber}">${linkTitle || `#${stepNumber}`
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
  } else if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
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

function youtubeFrame(id: string): string {
  const src = youtubeRelayOrigin
    ? `${youtubeRelayOrigin}/?v=${id}`
    : `https://www.youtube-nocookie.com/embed/${id}`;
  return `<div class="video"><iframe src="${src}" title="YouTube video" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></div>`;
}

function youtubeBlock(text: string): string | null {
  const trimmed = text.trim();
  const link = trimmed.match(/^!?\[([^\]]*)\]\(([^)\s]+)\)$/);
  const id = youtubeId(link ? link[2] : trimmed);
  return id ? youtubeFrame(id) : null;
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

    const video = youtubeBlock(line);
    if (video) {
      html.push(video);
      index++;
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
      !youtubeBlock(lines[index]) &&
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

function wizardNav(count: number, index: number): string {
  const previous = index > 0 ? "" : " disabled";
  const next = index < count - 1 ? "" : " disabled";
  return `<div class="wizard-nav"><button type="button" class="nav" data-action="openStep" data-step="${index - 1}"${previous}><span class="material-symbols-outlined">arrow_back</span><span class="nav-label">Previous</span></button><span class="wizard-count">${index + 1} / ${count}</span><button type="button" class="nav" data-action="openStep" data-step="${index + 1}"${next}><span class="nav-label">Next</span><span class="material-symbols-outlined">arrow_forward</span></button></div>`;
}

function stepAttrs(tour: TourSection, index: number): string {
  return tour.active
    ? `data-action="openStep" data-step="${index}"`
    : `data-action="startTour" data-tour="${escapeHtml(tour.title)}" data-step="${index + 1}"`;
}

function getHtml(
  state: TourNoteState,
  cspSource: string,
  embedded: boolean
): string {
  const activeTour = state.tours.find(tour => tour.active);
  const activeIndex = activeTour?.steps.findIndex(step => step.active) ?? -1;
  const rail = state.tours
    .map(tour => {
      const links = tour.steps
        .map(step => {
          const active = step.active ? " is-active" : "";
          return `<button type="button" class="rail-step${active}" ${stepAttrs(tour, step.index)}><span class="step-number">${step.index + 1}</span><span class="rail-label">${escapeHtml(step.title)}</span></button>`;
        })
        .join("");
      const open = tour.active ? " open" : "";
      const active = tour.active ? " is-active" : "";
      return `<details class="tour-group${active}"${open} data-tour="${escapeHtml(tour.title)}"><summary class="tour-summary"><span class="chevron" aria-hidden="true"></span><span class="tour-name">${escapeHtml(tour.title)}</span><span class="tour-meta">${tour.stepCount}</span></summary><div class="rail-steps">${links}</div></details>`;
    })
    .join("");
  const visibleSteps = (activeTour?.steps || []).filter(
    step => step.active || activeIndex < 0
  );
  const readingSteps = visibleSteps
    .map(step => {
      const active = step.active ? " is-active" : "";
      const description = step.descriptionHtml
        ? `<div class="markdown">${withIcons(step.descriptionHtml)}</div>`
        : "";
      const tour = activeTour!;
      return `<section class="step-block${active}" ${stepAttrs(tour, step.index)}><div class="step-title">${escapeHtml(step.title)}</div>${description}</section>`;
    })
    .join("");
  const wizard =
    activeTour && activeTour.steps.length > 1
      ? wizardNav(activeTour.steps.length, activeIndex < 0 ? 0 : activeIndex)
      : "";
  const reading = activeTour
    ? `<div class="reading-body"><div class="steps">${readingSteps}</div></div>${wizard}`
    : `<div class="reading-body"><p class="empty">No tours found in this workspace.</p></div>`;
  const embeddedNote = `<article class="note"><div class="tours">${rail || '<p class="empty">No tours found in this workspace.</p>'}</div></article>`;
  const panelNote = `<div class="panel-shell"><nav class="rail" aria-label="Tours">${rail || ""}</nav><section class="reading">${reading}</section></div>`;

  return `<!DOCTYPE html>
<html lang="en" class="${embedded ? "embedded" : "panel"}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline' https://fonts.googleapis.com; font-src ${cspSource} https://fonts.gstatic.com; script-src 'unsafe-inline'; frame-src ${youtubeRelayOrigin ? `${youtubeRelayOrigin} ` : ""}https://www.youtube-nocookie.com;" />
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
    font-size: 13.5px;
    line-height: 1.6;
  }
  html.embedded, html.embedded body {
    overflow: hidden;
    height: 100%;
  }
  html.panel, html.panel body {
    height: 100%;
    overflow: hidden;
    background: var(--vscode-panel-background);
    padding: 0 !important;
  }
  html.panel .panel-shell {
    display: flex;
    height: 100%;
    min-height: 0;
  }
  html.panel .rail {
    flex: none;
    width: 240px;
    overflow: auto;
    border-right: 1px solid var(--line);
    background: var(--vscode-sideBar-background, var(--vscode-panel-background));
    padding: 8px 0 12px;
  }
  html.panel .reading {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  html.panel .reading-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 4px 16px 12px;
  }
  html.panel .steps { gap: 16px; }
  html.panel .step-block + .step-block {
    padding-top: 14px;
  }
  html.panel .markdown p { margin: 0 0 0.65em; }
  html.panel .markdown h1,
  html.panel .markdown h2,
  html.panel .markdown h3,
  html.panel .markdown h4 { margin: 0.9em 0 0.3em; }
  html.panel .wizard-nav {
    position: static;
    flex: none;
    margin: 0;
    background: var(--vscode-panel-background);
  }
  .rail-steps { display: flex; flex-direction: column; padding: 4px 0 10px; }
  .rail-step {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 22px;
    padding: 1px 14px 1px 22px;
    border-radius: 0;
    color: var(--text);
    font-size: 13px;
    font-weight: 450;
    line-height: 1.25;
  }
  .rail-step:hover { background: var(--vscode-list-hoverBackground); }
  .rail-step.is-active {
    background: var(--vscode-list-inactiveSelectionBackground, var(--vscode-list-hoverBackground));
    color: var(--vscode-list-inactiveSelectionForeground, var(--text));
  }
  .rail-step .step-number {
    min-width: 0;
    height: auto;
    padding: 0;
    border-radius: 0;
    background: none;
    color: var(--muted);
    font-size: 11px;
    font-weight: 500;
  }
  .rail-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  html.panel .tour-group > summary { margin: 0 10px; }
  html.panel .tour-group.is-active .step-block:not(.is-active) { opacity: 1; }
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
    gap: 4px;
    max-width: 700px;
    margin: 8px auto;
    padding: 4px 0;
    background: transparent;
  }
  body.embedded .note {
    max-width: none;
    margin: 6px 0;
    padding: 0;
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
  .tour-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
    font-size: 12.5px;
    font-weight: 500;
    letter-spacing: -0.011em;
    line-height: 1;
  }
  .step-title {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-bottom: 6px;
    color: var(--muted);
    font-size: 11.5px;
    font-weight: 450;
    letter-spacing: 0.01em;
    line-height: 1.3;
    text-align: center;
    opacity: 0.72;
  }
  .step-number {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--text) 10%, transparent);
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .step-block.is-active .step-number {
    background: color-mix(in srgb, var(--text) 14%, transparent);
    color: var(--text);
  }
  .steps { display: flex; flex-direction: column; gap: 24px; }
  .step-block { cursor: pointer; }
  .step-block + .step-block {
    padding-top: 20px;
    border-top: 1px solid color-mix(in srgb, var(--text) 8%, transparent);
  }
  .tour-group.is-active .step-block:not(.is-active) { opacity: 0.45; }
  .tour-group.is-active .step-block:not(.is-active):hover { opacity: 1; }
  .tours {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tour-group > summary {
    list-style: none;
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 26px;
    margin: 0 8px;
    padding: 0 8px 0 6px;
    cursor: pointer;
    user-select: none;
    border-radius: 6px;
    background: transparent;
    border: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
  }
  .tour-group > summary::-webkit-details-marker { display: none; }
  .tour-group > summary:hover {
    border-color: color-mix(in srgb, var(--text) 18%, transparent);
  }
  .tour-group .chevron {
    flex: none;
    width: 5px;
    height: 5px;
    margin: 0 1px 0 2px;
    border-right: 1.25px solid color-mix(in srgb, var(--text) 55%, transparent);
    border-bottom: 1.25px solid color-mix(in srgb, var(--text) 55%, transparent);
    transform: rotate(-45deg);
    transition: transform 0.12s ease;
  }
  .tour-group[open] > summary .chevron { transform: rotate(45deg); }
  .tour-meta {
    margin-left: auto;
    color: color-mix(in srgb, var(--text) 38%, transparent);
    font-size: 11.5px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }
  body.is-wizard .tour-group.is-active .step-block:not(.is-active) { display: none; }
  body.is-wizard .tour-group.is-active .step-block + .step-block { padding-top: 0; border-top: 0; }
  body.is-wizard .tour-group.is-active .steps { gap: 12px; padding: 20px 16px 24px; }
  .wizard-nav {
    display: none;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    position: sticky;
    bottom: 0;
    margin: 0 12px;
    padding: 12px 4px;
    border-top: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
    background: var(--vscode-sideBar-background);
  }
  body.is-wizard .tour-group.is-active .wizard-nav,
  html.panel body.is-wizard .reading > .wizard-nav { display: flex; }
  .wizard-nav .nav { max-width: none; }
  .wizard-count {
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .tour-group .steps {
    padding: 18px 16px 12px;
  }
  .nav:hover:not(:disabled) {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }
  .nav:disabled { opacity: 0.35; cursor: default; }
  .nav {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 46%;
    min-height: 28px;
    padding: 4px 8px;
    border-radius: 6px;
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.2;
    transition: background 0.12s ease, color 0.12s ease;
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
  .markdown {
    color: color-mix(in srgb, var(--text) 85%, transparent);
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
  .markdown .video {
    position: relative;
    margin: 0 0 1em;
    aspect-ratio: 16 / 9;
  }
  .markdown .video iframe {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: 0;
    border-radius: 8px;
  }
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
  .video {
    position: relative;
    height: 0;
    margin: 0 0 1em;
    padding-bottom: 56.25%;
  }
  .video iframe {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: 0;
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
  .ghost {
    color: var(--muted);
    font-size: 12px;
    line-height: 1.2;
    min-height: 24px;
    padding: 2px 8px;
    border-radius: 4px;
  }
  .ghost:hover { color: var(--link); background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground)); }
</style>
</head>
<body class="${embedded ? "embedded" : "panel"} is-wizard">
  ${embedded ? embeddedNote : panelNote}
  <script>
    const vscode = acquireVsCodeApi();
    document.addEventListener("click", event => {
      const target = event.target.closest("[data-action]");
      if (!target || target.disabled) return;
      if (target.tagName === "A") event.preventDefault();
      const action = target.getAttribute("data-action");
      const payload = { type: action };
      if (action === "goToStep" || action === "openStep") payload.stepNumber = Number(target.getAttribute("data-step"));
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
    document.querySelectorAll("details.tour-group").forEach(group => {
      group.addEventListener("toggle", () => {
        if (!group.open || group.classList.contains("is-active")) return;
        vscode.postMessage({
          type: "startTour",
          tourTitle: group.getAttribute("data-tour"),
          stepNumber: 1
        });
      });
    });
    document.querySelector(".rail-step.is-active, .step-block.is-active")?.scrollIntoView({ block: "nearest" });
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
