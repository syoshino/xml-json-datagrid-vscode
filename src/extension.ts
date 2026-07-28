import * as vscode from 'vscode';
import { GridEditorProvider } from './gridEditorProvider';
import { JsonGridEditorProvider } from './jsonGridEditorProvider';
import { formatActiveEditor, sendCommandToActiveEditor } from './activeEditorRegistry';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(GridEditorProvider.register(context), JsonGridEditorProvider.register(context));

  context.subscriptions.push(
    vscode.commands.registerCommand('dataGridViewer.focusStructuredSearch', () => {
      sendCommandToActiveEditor('focusSearch');
    }),
    vscode.commands.registerCommand('dataGridViewer.focusTextSearch', () => {
      sendCommandToActiveEditor('focusTextSearch');
    }),
    vscode.commands.registerCommand('dataGridViewer.nextMatch', () => {
      sendCommandToActiveEditor('nextMatch');
    }),
    vscode.commands.registerCommand('dataGridViewer.previousMatch', () => {
      sendCommandToActiveEditor('previousMatch');
    }),
    vscode.commands.registerCommand('dataGridViewer.expandAll', () => {
      sendCommandToActiveEditor('expandAll');
    }),
    vscode.commands.registerCommand('dataGridViewer.collapseAll', () => {
      sendCommandToActiveEditor('collapseAll');
    }),
    vscode.commands.registerCommand('dataGridViewer.toggleTableView', () => {
      sendCommandToActiveEditor('toggleTableView');
    }),
    vscode.commands.registerCommand('dataGridViewer.formatDocument', () => {
      void formatActiveEditor();
    })
  );
}

export function deactivate(): void {
  // No explicit cleanup needed: all listeners are registered as disposables
  // in context.subscriptions or scoped to individual webview panels.
}
