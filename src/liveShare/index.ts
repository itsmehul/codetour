// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { getLiveShareApi, LiveShare, Role } from "./api";

export async function registerLiveShareModule() {
  const vslsApi = await getLiveShareApi(`mehulgawde.code-tour-2`);
  if (!vslsApi) return;

  vslsApi.onDidChangeSession(e => {
    if (e.session.id) {
      initializeService(vslsApi);
    }
  });

  if (vslsApi.session.id) {
    initializeService(vslsApi);
  }
}

async function initializeService(vslsApi: LiveShare) {
  let { initializeService } =
    vslsApi.session.role === Role.Host
      ? require("./hostService")
      : require("./guestService");

  await initializeService(vslsApi);
}
