// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { Uri } from "vscode";
import { EXTENSION_NAME } from "../constants";
import { store } from "../store";
import { LiveShare } from "./api";
import initializeBaseService from "./service";

export async function initializeService(vslsApi: LiveShare) {
  const service = await vslsApi.shareService(EXTENSION_NAME);
  if (!service) return;

  service.onRequest("getCurrentTourStep", () => {
    if (!store.activeTour) {
      return null;
    }

    const tour = { ...store.activeTour.tour };
    tour.id = vslsApi.convertLocalUriToShared(Uri.parse(tour.id)).toString();

    return {
      tour,
      stepNumber: store.activeTour.step
    };
  });

  initializeBaseService(vslsApi, service);
}
