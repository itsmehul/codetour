// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { Uri } from "vscode";

export const EXTENSION_NAME = "codetour";

export const FS_SCHEME = EXTENSION_NAME;
export const FS_SCHEME_CONTENT = `${FS_SCHEME}-content`;
export const CONTENT_URI = Uri.parse(`${FS_SCHEME_CONTENT}://current/CodeTour`);

let extensionUri: Uri;

export function initializeIcons(uri: Uri) {
  extensionUri = uri;
}

export function extensionIcon(name: string): Uri {
  return Uri.joinPath(extensionUri, "images", name);
}

export const VSCODE_DIRECTORY = ".vscode";
