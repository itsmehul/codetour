import { ExtensionContext } from "vscode";
import { registerRecorderCommands } from "./commands";
import { registerCommentInputHandler } from "./commentInput";
import { registerCompletionProvider } from "./completionProvider";

export function registerRecorderModule(context: ExtensionContext) {
  registerRecorderCommands();
  registerCompletionProvider();
  registerCommentInputHandler(context);
}
