import * as vscode from 'vscode';
import { WebviewCommand } from './treeTypes';

// Generic toolbar/keybinding commands (search, expand/collapse, table toggle,
// format) are registered once in extension.ts and need to reach whichever
// custom editor - XML or JSON - currently has focus. Each provider registers
// itself here when its webview becomes active, instead of each keeping its
// own static "current" state that the commands would need to know about.
interface ActiveEditorHandle {
  webview: vscode.Webview;
  sendCommand: (command: WebviewCommand) => void;
  format: () => Promise<void>;
}

let active: ActiveEditorHandle | undefined;

export function setActiveEditor(handle: ActiveEditorHandle): void {
  active = handle;
}

export function clearActiveEditorIfCurrent(webview: vscode.Webview): void {
  if (active?.webview === webview) {
    active = undefined;
  }
}

export function sendCommandToActiveEditor(command: WebviewCommand): void {
  active?.sendCommand(command);
}

export async function formatActiveEditor(): Promise<void> {
  await active?.format();
}
