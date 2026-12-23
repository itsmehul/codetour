// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { reaction, runInAction } from "mobx";
import {
  commands,
  env,
  ExtensionContext,
  QuickPickItem,
  Uri,
  Webview,
  WebviewView,
  WebviewViewProvider,
  window,
  workspace
} from "vscode";
import { EXTENSION_NAME } from "../constants";
import { saveTour } from "../recorder/commands";
import { CodeTour, CodeTourStep, store } from "../store";
import { progress } from "../store/storage";
import {
  getStepLabel,
  getTourRoot,
  getTourTitle,
  getWorkspaceUri
} from "../utils";
import { icon } from "./icons";
import { escapeHtml, MarkdownHost, renderMarkdown } from "./markdown";
import { CodeTourNode, CodeTourStepNode } from "./tree/nodes";

export interface StepNavigationInfo {
  previousTour?: CodeTour;
  nextTour?: CodeTour;
}

interface TourStepNote {
  index: number;
  title: string;
  descriptionHtml: string;
  active: boolean;
  complete: boolean;
}

interface TourSection {
  id: string;
  title: string;
  label: string;
  stepCount: number;
  active: boolean;
  complete: boolean;
  steps: TourStepNote[];
}

interface TourNoteState {
  tours: TourSection[];
  navigation?: StepNavigationInfo;
  notice?: string;
  isRecording: boolean;

  // The markdown to edit, when the current step is being edited.
  editorText?: string;
  focusEditor: boolean;
}

// The unsaved edits to a step's description. Saving a tour causes it to be
// re-read from disk, so the step can't always be identified by reference.
interface StepDraft {
  tour: CodeTour;
  step: CodeTourStep;
  stepIndex: number;
  originalText: string;
  text: string;
}

const STEP_VIEW_ID = "codetour.step";

let stepView: WebviewView | null = null;
let renderRequest: {
  tour: CodeTour;
  stepIndex: number;
  navigation: StepNavigationInfo;

  // Explains why the step's file isn't displayed
  notice?: string;
} | null = null;
let draft: StepDraft | null = null;

// Whether the step editor should be focused once it's displayed. The page can
// be replaced before that happens, so this is set until it confirms the focus.
let isEditorFocusPending = false;

// The step that was just added, and is still being written for the first time.
// Tours are re-read from disk when they're saved, so this isn't a reference.
let newStep: { tourId: string; stepIndex: number; stepCount: number } | null =
  null;
let extensionContext: ExtensionContext | null = null;
let youtubeRelayUrl: string | null = null;
let isYoutubeRelayStarted = false;

// This is started on-demand, since in a remote
// workspace, it requires a port to be forwarded.
function startYoutubeRelay() {
  if (isYoutubeRelayStarted) {
    return;
  }
  isYoutubeRelayStarted = true;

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
    server.on("error", error => console.error(error));
    server.listen(0, "127.0.0.1", async () => {
      const address = server.address();
      if (address && typeof address !== "string") {
        try {
          // The webview always runs on the user's machine, whereas this
          // server could be running on a remote (e.g. SSH, Codespaces).
          const uri = await env.asExternalUri(
            Uri.parse(`http://127.0.0.1:${address.port}/`)
          );
          youtubeRelayUrl = uri.toString(true);
        } catch (error) {
          console.error(error);
          return;
        }
        if (stepView) {
          paintStep(stepView);
        }
      }
    });
    extensionContext?.subscriptions.push({
      dispose: () => {
        youtubeRelayUrl = null;
        server.close();
      }
    });
  } catch (error) {
    console.error(error);
  }
}

function getVideoUrl(id: string): string {
  startYoutubeRelay();
  if (!youtubeRelayUrl) {
    return `https://www.youtube-nocookie.com/embed/${id}`;
  }
  const url = new URL(youtubeRelayUrl);
  url.searchParams.set("v", id);
  return url.toString();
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
  extensionContext = context;
  context.subscriptions.push(
    window.registerWebviewViewProvider(STEP_VIEW_ID, stepViewProvider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );
  const disposeReaction = reaction(
    () => [
      store.tours.map(tour => [tour.id, tour.title, tour.steps.length]),
      store.activeTour?.tour.id,
      store.activeTour?.step,
      store.isRecording,
      store.isEditing,
      store.progress.map(([id, steps]) => [id, steps.length])
    ],
    () => {
      if (stepView) {
        paintStep(stepView);
      }
    }
  );
  context.subscriptions.push({ dispose: disposeReaction });
}

function locateDraft(): { tour: CodeTour; stepIndex: number } | null {
  if (!draft) {
    return null;
  }

  const { step, originalText } = draft;
  const tour = findTour(draft.tour.id) || draft.tour;
  let stepIndex = tour.steps.indexOf(step);
  if (stepIndex === -1) {
    stepIndex =
      tour.steps[draft.stepIndex]?.description === originalText
        ? draft.stepIndex
        : tour.steps.findIndex(item => item.description === originalText);
  }
  return stepIndex === -1 ? null : { tour, stepIndex };
}

function updateDraft(tourId: string, stepIndex: number, text: string) {
  const location = locateDraft();
  if (
    draft &&
    location?.tour.id === tourId &&
    location.stepIndex === stepIndex
  ) {
    draft.text = text;
    return;
  }

  commitDraft();
  const tour = findTour(tourId);
  const step = tour?.steps[stepIndex];
  if (tour && step) {
    const originalText = step.description;
    draft = { tour, step, stepIndex, originalText, text };
  }
}

// Marks the current step as new, so that canceling its editor removes it
export function trackNewStep() {
  const { tour, step } = store.activeTour!;
  newStep = {
    tourId: tour.id,
    stepIndex: step,
    stepCount: tour.steps.length
  };
}

function isEditingNewStep() {
  const activeTour = store.activeTour;
  return Boolean(
    newStep &&
      activeTour &&
      store.isRecording &&
      store.isEditing &&
      activeTour.tour.id === newStep.tourId &&
      activeTour.step === newStep.stepIndex &&
      activeTour.tour.steps.length === newStep.stepCount &&
      !activeTour.tour.steps[activeTour.step].description
  );
}

function cancelEdit() {
  discardDraft();
  if (!isEditingNewStep()) {
    store.isEditing = false;
    return;
  }

  newStep = null;
  const activeTour = store.activeTour!;
  const { tour, step } = activeTour;
  runInAction(() => {
    tour.steps.splice(step, 1);
    activeTour.step = Math.max(step - 1, tour.steps.length > 0 ? 0 : -1);
    store.isEditing = false;
  });
  saveTour(tour).catch(error =>
    window.showErrorMessage(`Unable to remove the tour step: ${error}`)
  );
}

export function focusStepEditor() {
  isEditorFocusPending = true;
}

export function discardDraft() {
  draft = null;
}

// Saves any edits that were made to a step, so that
// they aren't lost when the user navigates away from it.
function commitDraft() {
  const location = locateDraft();
  const text = draft?.text;
  draft = null;

  if (!location || text === undefined) {
    return;
  }

  const { tour, stepIndex } = location;
  const step = tour.steps[stepIndex];
  if (step.description === text) {
    return;
  }

  step.description = text;
  saveTour(tour).catch(error =>
    window.showErrorMessage(`Unable to save the tour step: ${error}`)
  );
}

function isDraftVisible() {
  const location = locateDraft();
  return Boolean(
    location &&
      store.isRecording &&
      store.isEditing &&
      store.activeTour?.tour.id === location.tour.id &&
      store.activeTour.step === location.stepIndex
  );
}

export function disposeWebviewPlayer() {
  commitDraft();
  isEditorFocusPending = false;
  renderRequest = null;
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
  if (extensionContext) {
    roots.push(extensionContext.extensionUri);
  }
  return roots;
}

interface TourAction extends QuickPickItem {
  command: string;
}

async function showStepActions() {
  if (!store.activeTour) {
    return;
  }

  const { tour, step: stepIndex } = store.activeTour;
  const step = tour.steps[stepIndex];
  if (!step) {
    return;
  }

  const actions: TourAction[] = [];
  if (stepIndex > 0) {
    actions.push({
      label: "$(arrow-up) Move Up",
      command: "moveTourStepBack"
    });
  }
  if (stepIndex < tour.steps.length - 1) {
    actions.push({
      label: "$(arrow-down) Move Down",
      command: "moveTourStepForward"
    });
  }
  actions.push(
    { label: "Change Title", command: "changeTourStepTitle" },
    { label: "Change Icon", command: "changeTourStepIcon" }
  );
  if (step.file) {
    actions.push({ label: "Change Line", command: "changeTourStepLine" });
  }
  actions.push(
    { label: "$(add) Add Tour Step", command: "addContentStep" },
    { label: "$(trash) Delete Step", command: "deleteTourStep" }
  );

  const action = await window.showQuickPick(actions, {
    placeHolder: getStepLabel(tour, stepIndex)
  });
  if (action) {
    commands.executeCommand(
      `${EXTENSION_NAME}.${action.command}`,
      new CodeTourStepNode(tour, stepIndex)
    );
  }
}

// The tour tree is hidden by default, so this provides
// access to its context menu when it isn't visible.
async function showTourActions(tourId: string) {
  const tour = findTour(tourId);
  if (!tour || !extensionContext) {
    return;
  }

  const isActive = store.activeTour?.tour.id === tour.id;
  const isRecording = isActive && store.isRecording;
  const actions: TourAction[] = [
    isActive
      ? { label: "$(primitive-square) End Tour", command: "endTour" }
      : { label: "$(play) Start Tour", command: "startTour" }
  ];

  // Tours that were opened from a URL can't be saved
  if (!/^https?:/.test(tour.id)) {
    actions.push(
      ...(isRecording
        ? [
            { label: "$(add) Add Tour Step", command: "addContentStep" },
            { label: "$(preview) Preview Tour", command: "previewTour" }
          ]
        : [{ label: "$(edit) Edit Tour", command: "editTour" }]),
      { label: "Change Title", command: "changeTourTitle" },
      { label: "Change Description", command: "changeTourDescription" },
      { label: "Change Git Ref", command: "changeTourRef" },
      tour.isPrimary
        ? { label: "Unmake Primary", command: "unmakeTourPrimary" }
        : { label: "Make Primary", command: "makeTourPrimary" }
    );
  }
  actions.push({ label: "Export Tour", command: "exportTour" });
  if (!/^https?:/.test(tour.id)) {
    actions.push({ label: "$(trash) Delete Tour", command: "deleteTour" });
  }

  const action = await window.showQuickPick(actions, {
    placeHolder: tour.title
  });
  if (!action) {
    return;
  }

  if (action.command === "endTour" || action.command === "addContentStep") {
    commands.executeCommand(`${EXTENSION_NAME}.${action.command}`);
  } else {
    commands.executeCommand(
      `${EXTENSION_NAME}.${action.command}`,
      new CodeTourNode(tour, extensionContext.extensionPath)
    );
  }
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
        if (store.activeTour?.step === message.stepNumber) {
          commands.executeCommand(`${EXTENSION_NAME}.focusStep`);
        } else if (store.activeTour) {
          commands.executeCommand(
            `${EXTENSION_NAME}.startTour`,
            store.activeTour.tour,
            message.stepNumber,
            store.activeTour.workspaceRoot,
            store.activeTour.tours
          );
        }
        break;
      case "startTourStep": {
        // Titles can be repeated across workspace
        // folders, so the list identifies tours by ID.
        const tour = findTour(message.tourId);
        if (tour) {
          commands.executeCommand(
            `${EXTENSION_NAME}.startTour`,
            tour,
            message.stepNumber,
            getTourRoot(tour, store.activeTour?.workspaceRoot),
            store.activeTour?.tours
          );
        }
        break;
      }
      case "draft":
        updateDraft(message.tourId, message.stepIndex, message.text);
        break;
      case "editorFocused":
        isEditorFocusPending = false;
        break;
      case "saveStep":
        discardDraft();
        commands.executeCommand(
          `${EXTENSION_NAME}.saveTourStep`,
          message.text
        );
        break;
      case "cancelEdit":
        cancelEdit();
        break;
      case "editStep":
        store.isEditing = true;
        break;
      case "stepActions":
        commitDraft();
        showStepActions();
        break;
      case "addStep":
        commands.executeCommand(`${EXTENSION_NAME}.addContentStep`);
        break;
      case "previewTour":
        commands.executeCommand(`${EXTENSION_NAME}.previewTour`);
        break;
      case "tourActions":
        commitDraft();
        showTourActions(message.tourId);
        break;
      case "runTerminal":
        commands.executeCommand(
          `${EXTENSION_NAME}.sendTextToTerminal`,
          message.script
        );
        break;
      case "insertCode":
        if (renderRequest?.notice) {
          // The active editor isn't the step's file
          window.showWarningMessage(renderRequest.notice);
          break;
        }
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
    }
  });
}

function paintStep(view: WebviewView) {
  view.title = "Code Tour 2";
  if (!isDraftVisible()) {
    commitDraft();
  }
  if (!store.isRecording || !store.isEditing) {
    isEditorFocusPending = false;
  }
  if (!isEditingNewStep()) {
    newStep = null;
  }

  const webview = view.webview;
  const activeTour = renderRequest?.tour || store.activeTour?.tour || null;
  const stepIndex = renderRequest?.stepIndex ?? store.activeTour?.step ?? -1;
  const step = activeTour?.steps[stepIndex];
  const isDraftStep =
    draft !== null &&
    locateDraft()?.stepIndex === stepIndex &&
    activeTour?.id === draft.tour.id;
  const state: TourNoteState = {
    tours: buildTourSections(activeTour, stepIndex, webview),
    navigation: renderRequest?.navigation,
    notice: renderRequest?.notice,
    isRecording: store.isRecording,
    editorText:
      store.isRecording && store.isEditing && step
        ? isDraftStep
          ? draft!.text
          : step.description || ""
        : undefined,
    focusEditor: isEditorFocusPending
  };
  webview.html = getHtml(state, webview.cspSource);
}

export function renderWebviewStep(
  tour: CodeTour,
  stepIndex: number,
  navigation: StepNavigationInfo,
  notice?: string
) {
  renderRequest = { tour, stepIndex, navigation, notice };
  revealStepView();
}

function getTours(): CodeTour[] {
  const tours = [...(store.activeTour?.tours || store.tours)];
  const activeTour = store.activeTour?.tour;
  if (activeTour && !tours.some(item => item.id === activeTour.id)) {
    tours.unshift(activeTour);
  }
  return tours;
}

function findTour(id: string): CodeTour | undefined {
  return store.activeTour?.tour.id === id
    ? store.activeTour.tour
    : getTours().find(tour => tour.id === id);
}

function buildTourSections(
  activeTour: CodeTour | null,
  stepIndex: number,
  webview: Webview
): TourSection[] {
  return getTours().map(item => {
    const active = Boolean(activeTour && item.id === activeTour.id);
    const host = createMarkdownHost(webview, item);
    return {
      id: item.id,
      title: item.title,
      label: getTourTitle(item),
      stepCount: item.steps.length,
      active,
      complete: item.steps.length > 0 && progress.isComplete(item),
      steps: item.steps.map((step, index) => ({
        index,
        title: getStepLabel(item, index, false, false) || `Step ${index + 1}`,
        // Only the current step's description is displayed
        descriptionHtml:
          active && index === stepIndex
            ? renderMarkdown(step.description || "", host)
            : "",
        active: active && index === stepIndex,
        complete: progress.isComplete(item, index)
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
    stepView.show?.(!isEditorFocusPending);
    return;
  }
  void commands.executeCommand(`${STEP_VIEW_ID}.focus`);
  if (attempt < 8) {
    setTimeout(() => revealStepView(attempt + 1), 50);
  }
}

function createMarkdownHost(webview: Webview, tour: CodeTour): MarkdownHost {
  return {
    resolveFile(path) {
      const isActive = store.activeTour?.tour.id === tour.id;
      const root =
        (isActive && store.activeTour?.workspaceRoot) || getWorkspaceUri(tour);
      if (!root) {
        return null;
      }
      const uri = Uri.joinPath(root, path);
      return {
        uri: uri.toString(),
        webviewUri: webview.asWebviewUri(uri).toString()
      };
    },
    resolveTour(title) {
      return (
        getTours().find(item => getTourTitle(item) === title)?.title || null
      );
    },
    getVideoUrl
  };
}

function navButton(
  action: string,
  label: string,
  isForward: boolean,
  tour?: CodeTour
): string {
  const data = tour ? ` data-tour="${escapeHtml(tour.title)}"` : "";
  const text = `<span class="nav-label">${escapeHtml(label)}</span>`;
  const content = isForward
    ? `${text}${icon((action === "finish" && !tour) || action === "previewTour" ? "check" : "arrow_forward")}`
    : `${icon("arrow_back")}${text}`;
  return `<button type="button" class="nav" title="${escapeHtml(label)}" data-action="${action}"${data}>${content}</button>`;
}

function wizardNav(
  count: number,
  index: number,
  { previousTour, nextTour }: StepNavigationInfo,
  isRecording: boolean
): string {
  let previous = "<span></span>";
  if (index > 0) {
    previous = navButton("previous", "Previous", false);
  } else if (previousTour) {
    const label = `Previous Tour (${getTourTitle(previousTour)})`;
    previous = navButton("previousTour", label, false, previousTour);
  }

  let next: string;
  if (index < count - 1) {
    next = navButton("next", "Next", true);
  } else if (isRecording) {
    next = navButton("previewTour", "Finish Editing", true);
  } else if (nextTour) {
    const label = `Next Tour (${getTourTitle(nextTour)})`;
    next = navButton("finish", label, true, nextTour);
  } else {
    next = navButton("finish", "Finish Tour", true);
  }

  return `<div class="wizard-nav">${previous}<span class="wizard-count">${index + 1} / ${count}</span>${next}</div>`;
}

function stepAttrs(tour: TourSection, index: number): string {
  return tour.active
    ? `data-action="openStep" data-step="${index}"`
    : `data-action="startTourStep" data-tour-id="${escapeHtml(tour.id)}" data-step="${index}"`;
}

// Displays the current step while its tour is being recorded, which only
// differs from the player in that the description can be edited in place.
function recordedStep(
  tour: TourSection,
  step: TourStepNote,
  description: string,
  editorText?: string
): string {
  const isEditing = editorText !== undefined;
  const title = `<div class="step-title">${escapeHtml(step.title)}</div>`;
  // The parser drops a textarea's first newline, so add one for it to drop
  const body = isEditing
    ? `<textarea class="step-editor" aria-label="Step description" placeholder="Describe this step using markdown..." spellcheck="true">\n${escapeHtml(editorText!)}</textarea>`
    : description || '<p class="empty">This step has no description.</p>';
  const buttons = isEditing
    ? `<button type="button" class="button" data-action="saveStep">Save Step</button><button type="button" class="button is-secondary" data-action="cancelEdit">Cancel</button>`
    : `<button type="button" class="button" data-action="editStep">Edit Step</button>`;
  return `<section class="step-block is-active is-recording" data-tour-id="${escapeHtml(tour.id)}" data-step-index="${step.index}">${title}${body}<div class="step-tools">${buttons}<button type="button" class="tour-actions" title="Step Actions..." aria-label="Step Actions" data-action="stepActions">${icon("more_horiz")}</button></div></section>`;
}

function getHtml(state: TourNoteState, cspSource: string): string {
  const activeTour = state.tours.find(tour => tour.active);
  const activeStep = activeTour?.steps.find(step => step.active);
  const check = `<span class="complete" title="Completed">${icon("check")}</span>`;
  const rail = state.tours
    .map(tour => {
      const links = tour.steps
        .map(step => {
          const active = step.active ? " is-active" : "";
          return `<button type="button" class="rail-step${active}" ${stepAttrs(tour, step.index)}><span class="step-number">${step.index + 1}</span><span class="rail-label">${escapeHtml(step.title)}</span>${step.complete ? check : ""}</button>`;
        })
        .join("");
      const open = tour.active ? " open" : "";
      const active = tour.active ? " is-active" : "";
      return `<details class="tour-group${active}"${open} data-tour-id="${escapeHtml(tour.id)}"><summary class="tour-summary"><span class="chevron" aria-hidden="true"></span><span class="tour-name">${escapeHtml(tour.label)}</span><span class="tour-meta">${tour.complete ? check : ""}${tour.stepCount}</span><button type="button" class="tour-actions" title="Tour Actions..." aria-label="Actions for ${escapeHtml(tour.label)}" data-action="tourActions" data-tour-id="${escapeHtml(tour.id)}">${icon("more_horiz")}</button></summary><div class="rail-steps">${links || '<p class="empty">This tour has no steps.</p>'}</div></details>`;
    })
    .join("");

  let reading: string;
  if (activeTour && activeStep) {
    const description = activeStep.descriptionHtml
      ? `<div class="markdown">${activeStep.descriptionHtml}</div>`
      : "";
    const nav = wizardNav(
      activeTour.steps.length,
      activeStep.index,
      state.navigation || {},
      state.isRecording
    );
    const section = state.isRecording
      ? recordedStep(activeTour, activeStep, description, state.editorText)
      : `<section class="step-block is-active" ${stepAttrs(activeTour, activeStep.index)}><div class="step-title">${escapeHtml(activeStep.title)}</div>${description}</section>`;
    const notice = state.notice
      ? `<div class="callout callout-warning notice" role="status">${escapeHtml(state.notice)}</div>`
      : "";
    reading = `<div class="reading-body">${notice}<div class="steps">${section}</div></div>${nav}`;
  } else if (activeTour && state.isRecording) {
    reading = `<div class="reading-body"><p class="empty">Open a file and click the + next to a line of code to add a step, or add one that isn't tied to a file.</p><div class="step-tools"><button type="button" class="button" data-action="addStep">Add Tour Step</button></div></div>`;
  } else {
    const message = activeTour
      ? "This tour has no steps."
      : state.tours.length > 0
      ? "Select a step to start a tour."
      : "No tours found in this workspace.";
    reading = `<div class="reading-body"><p class="empty">${message}</p></div>`;
  }

  const videoOrigin = youtubeRelayUrl ? new URL(youtubeRelayUrl).origin : "";

  return `<!DOCTYPE html>
<html lang="en" class="panel">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline'; script-src 'unsafe-inline'; frame-src ${videoOrigin} https://www.youtube-nocookie.com;" />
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
  html.panel .rail {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 8px 12px;
  }
  html.panel .tour-group { margin: 0; }
  html.panel .tour-group.is-active .step-block:not(.is-active) { opacity: 1; }
  button, a { font: inherit; color: inherit; }
  button {
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    text-align: left;
  }
  .icon {
    width: 22px;
    height: 22px;
    margin-right: 0.15em;
    fill: currentColor;
    vertical-align: -0.24em;
  }
  .complete { display: inline-flex; flex: none; }
  .complete .icon {
    width: 14px;
    height: 14px;
    margin: 0;
    fill: var(--vscode-testing-iconPassed, currentColor);
  }
  .rail-step .complete { margin-left: auto; }
  .tour-actions {
    flex: none;
    display: inline-flex;
    border-radius: 4px;
    color: var(--muted);
  }
  .tour-actions:hover { background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground)); }
  .tour-actions .icon { width: 18px; height: 18px; margin: 0; }
  .empty { margin: 4px 0; padding: 0 8px; color: var(--muted); }
  .note {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 700px;
    margin: 8px auto;
    padding: 4px 0;
    background: transparent;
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
  .step-block.is-recording {
    flex: 1;
    display: flex;
    flex-direction: column;
    cursor: auto;
  }
  html.panel .steps { min-height: 100%; }
  .step-editor {
    flex: 1;
    width: 100%;
    min-height: 120px;
    padding: 10px 12px;
    resize: none;
    border: 1px solid var(--vscode-input-border, var(--line));
    border-radius: 8px;
    background: var(--vscode-input-background, var(--soft));
    color: var(--vscode-input-foreground, var(--text));
    font-family: var(--mono);
    font-size: 13px;
    line-height: 1.55;
  }
  .step-editor::placeholder { color: var(--vscode-input-placeholderForeground, var(--muted)); }
  .step-editor:focus {
    outline: 1px solid var(--vscode-focusBorder, currentColor);
    outline-offset: -1px;
  }
  .step-tools {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 10px;
  }
  .step-tools .tour-actions { margin-left: auto; }
  .button {
    min-height: 26px;
    padding: 3px 12px;
    border-radius: 6px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    font-size: 12.5px;
    line-height: 1.2;
  }
  .button:hover { background: var(--vscode-button-hoverBackground); }
  .button.is-secondary {
    background: var(--vscode-button-secondaryBackground, transparent);
    color: var(--vscode-button-secondaryForeground, var(--text));
  }
  .button.is-secondary:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-list-hoverBackground)); }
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
  .tour-group { margin: 0 8px; }
  .tour-group > summary {
    list-style: none;
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 26px;
    margin: 0;
    padding: 0 8px 0 6px;
    border-radius: 6px;
    cursor: pointer;
    user-select: none;
    background: transparent;
  }
  .tour-group > summary:hover {
    background: color-mix(in srgb, var(--text) 6%, transparent);
  }
  .tour-group[open] > summary { color: var(--text); }
  .tour-group > summary::-webkit-details-marker { display: none; }
  .tour-group > summary:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, currentColor);
    outline-offset: -1px;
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
    display: inline-flex;
    align-items: center;
    gap: 4px;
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
  .nav .icon {
    flex: none;
    width: 18px;
    height: 18px;
    margin: 0;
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
  .notice { padding-bottom: 10px; }
  .callout-warning { border-left-color: var(--vscode-editorWarning-foreground, var(--quote)); }
  .callout-tip, .callout-success { border-left-color: var(--vscode-testing-iconPassed, var(--quote)); }
  .figure { display: block; margin: 1.2em 0; }
  .figure img { max-width: 100%; border-radius: 8px; }
  .caption { display: block; color: var(--muted); font-size: 13px; margin-top: 6px; }
  .markdown table { display: block; overflow: auto; margin: 0 0 1em; border-collapse: collapse; }
  .markdown th, .markdown td { padding: 4px 10px; border: 1px solid color-mix(in srgb, var(--text) 18%, transparent); }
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
<body class="panel is-wizard">
  <div class="panel-shell"><nav class="rail" aria-label="Tours">${rail}</nav><section class="reading">${reading}</section></div>
  <script>
    const vscode = acquireVsCodeApi();
    const updateState = change => vscode.setState({ ...vscode.getState(), ...change });
    const editor = document.querySelector(".step-editor");
    const recordedStep = document.querySelector(".is-recording");
    const stepKey = recordedStep && recordedStep.dataset.tourId + "#" + recordedStep.dataset.stepIndex;
    document.addEventListener("click", event => {
      const target = event.target.closest("[data-action]");
      if (!target || target.disabled) return;
      if (target.tagName === "A" || target.closest("summary")) event.preventDefault();
      const action = target.getAttribute("data-action");
      const payload = { type: action };
      if (action === "saveStep") payload.text = editor.value;
      if (action === "editStep") updateState({ editor: { key: stepKey } });
      if (action === "goToStep" || action === "openStep" || action === "startTourStep") payload.stepNumber = Number(target.getAttribute("data-step"));
      if (action === "previousTour") payload.tourTitle = target.getAttribute("data-tour");
      if (action === "finish") payload.nextTourTitle = target.getAttribute("data-tour") || undefined;
      if (action === "startTour") {
        payload.tourTitle = target.getAttribute("data-tour");
        const step = target.getAttribute("data-step");
        if (step) payload.stepNumber = Number(step);
      }
      if (action === "tourActions" || action === "startTourStep") payload.tourId = target.getAttribute("data-tour-id");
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
    // The page is replaced whenever the tour state changes,
    // so keep track of which tours the user has expanded.
    const openTours = new Set((vscode.getState() || {}).openTours || []);
    document.querySelectorAll("details.tour-group:not(.is-active)").forEach(group => {
      const id = group.getAttribute("data-tour-id");
      group.open = openTours.has(id);
      group.addEventListener("toggle", () => {
        if (group.open) openTours.add(id);
        else openTours.delete(id);
        updateState({ openTours: [...openTours] });
      });
    });
    if (editor) {
      // The page can also be replaced while a step is being
      // edited, so restore the cursor if the editor had focus.
      const previous = (vscode.getState() || {}).editor;
      if (${state.focusEditor}) {
        const confirmFocus = () => vscode.postMessage({ type: "editorFocused" });
        window.addEventListener("focus", () => editor.focus(), { once: true });
        editor.addEventListener("focus", confirmFocus, { once: true });
        editor.focus();
      }
      if (previous && previous.key === stepKey) {
        editor.focus();
        const end = editor.value.length;
        editor.setSelectionRange(previous.start ?? end, previous.end ?? end);
        editor.scrollTop = previous.scrollTop ?? editor.scrollHeight;
      }
      const trackCursor = () => {
        if (document.activeElement !== editor) return;
        updateState({
          editor: {
            key: stepKey,
            start: editor.selectionStart,
            end: editor.selectionEnd,
            scrollTop: editor.scrollTop
          }
        });
      };
      ["focus", "input", "keyup", "mouseup", "scroll"].forEach(name => editor.addEventListener(name, trackCursor));
      // Replacing the page also blurs the editor, but unlike when the
      // user moves the focus, this timer is destroyed along with it.
      editor.addEventListener("blur", () => setTimeout(() => {
        if (!document.hasFocus() || document.activeElement !== editor) updateState({ editor: undefined });
      }, 250));
      editor.addEventListener("input", () => vscode.postMessage({
        type: "draft",
        tourId: recordedStep.dataset.tourId,
        stepIndex: Number(recordedStep.dataset.stepIndex),
        text: editor.value
      }));
      editor.addEventListener("keydown", event => {
        if (!event.metaKey && !event.ctrlKey) return;
        if (event.key === "s" || event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          vscode.postMessage({ type: "saveStep", text: editor.value });
        } else if (event.key.startsWith("Arrow")) {
          // VS Code would otherwise run the tour navigation
          // keybindings, as opposed to moving the cursor.
          event.stopPropagation();
        }
      });
    }
    document.querySelector(".rail-step.is-active")?.scrollIntoView({ block: "nearest" });
  </script>
</body>
</html>`;
}
