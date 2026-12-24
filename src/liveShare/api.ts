import { Event, extensions, Uri } from "vscode";

// The subset of the Live Share extension's API that we use. It's declared here,
// as opposed to being imported from the "vsls" package, because that package's
// license doesn't allow it to be redistributed as part of this extension.

const LIVE_SHARE_EXTENSION_ID = "ms-vsliveshare.vsliveshare";
const LIVE_SHARE_API_VERSION = "1.0.2532";

export enum Role {
  None = 0,
  Host = 1,
  Guest = 2
}

export interface Session {
  readonly id: string | null;
  readonly role: Role;
  readonly peerNumber: number;
}

interface ServiceBase {
  notify(name: string, args: object): void;
  onNotify(name: string, handler: (args: any) => void): void;
}

export interface SharedService extends ServiceBase {
  onRequest(name: string, handler: (args: any[]) => any): void;
}

export interface SharedServiceProxy extends ServiceBase {
  request(name: string, args: any[]): Promise<any>;
}

export interface LiveShare {
  readonly session: Session;
  readonly onDidChangeSession: Event<{ readonly session: Session }>;
  shareService(name: string): Promise<SharedService | null>;
  getSharedService(name: string): Promise<SharedServiceProxy | null>;
  convertLocalUriToShared(localUri: Uri): Uri;
  convertSharedUriToLocal(sharedUri: Uri): Uri;
}

interface LiveShareExtension {
  getApi?(version: string, callerId: string): Promise<LiveShare | null>;
}

export async function getLiveShareApi(
  callerId: string
): Promise<LiveShare | null> {
  const extension = extensions.getExtension<LiveShareExtension | undefined>(
    LIVE_SHARE_EXTENSION_ID
  );

  const liveShare = await extension?.activate();
  return (await liveShare?.getApi?.(LIVE_SHARE_API_VERSION, callerId)) ?? null;
}
