// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import * as vscode from "vscode";
import { store } from "../store";

const SUBMIT_ATTEMPTS = 20;
const SUBMIT_INTERVAL = 50;

function isStepInput({ uri }: vscode.TextDocument, extensionId: string) {
  return (
    uri.scheme === "comment" &&
    uri.path.toLowerCase().startsWith(`/${extensionId.toLowerCase()}/`)
  );
}

// Clicking the + next to a line opens VS Code's comment widget, which can't be
// styled to match the step panel. There isn't an event for this, but the
// widget's input is a document, so submit it as soon as it's opened. That runs
// the addTourStep command, and the step is then written in the panel. If the
// submission doesn't work, the widget can still be filled in by hand.
async function submitStepInput(document: vscode.TextDocument) {
  const stepCount = store.activeTour?.tour.steps.length;
  const isPending = () =>
    !document.isClosed && store.activeTour?.tour.steps.length === stepCount;

  for (let i = 0; i < SUBMIT_ATTEMPTS && isPending(); i++) {
    const text = document.getText();
    if (text.trim()) {
      // The user has already started writing in the widget
      return;
    }

    // VS Code won't submit an empty comment. It also resets the input after
    // opening it, which can reject this edit, so it might need to be retried.
    if (!text) {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(document.uri, new vscode.Position(0, 0), " ");
      await vscode.workspace.applyEdit(edit);
    }

    // This only applies to the focused comment, and
    // the widget is focused shortly after it's opened.
    await vscode.commands.executeCommand("editor.action.submitComment");
    await new Promise(resolve => setTimeout(resolve, SUBMIT_INTERVAL));
  }
}

export function registerCommentInputHandler(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(document => {
      if (store.isRecording && isStepInput(document, context.extension.id)) {
        submitStepInput(document).catch(error => console.error(error));
      }
    })
  );
}
