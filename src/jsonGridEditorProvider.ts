import * as vscode from 'vscode';
import { Node as JsoncNode } from 'jsonc-parser';
import {
  JsonExtensionToWebviewMessage,
  JsonPathArr,
  JsonWebviewToExtensionMessage,
  JsonWireTree,
} from './jsonTreeTypes';
import {
  EditError,
  EditResult,
  applyEdits,
  computeAddArrayItemDescriptor,
  computeAddPropertyDescriptor,
  computeCloneArrayItemDescriptor,
  computeDeleteDescriptor,
  computeFormatDescriptor,
  computeSetScalarValue,
  parseJsonDocument,
  toWireNode,
} from './jsonDocument';
import { runJsonPathQuery } from './jsonPathEngine';
import { clearActiveEditorIfCurrent, setActiveEditor } from './activeEditorRegistry';
import { getNonce } from './webviewUtil';

async function applyEditResult(
  document: vscode.TextDocument,
  webview: vscode.Webview,
  result: EditResult | EditError,
  rejectPath?: JsonPathArr
): Promise<void> {
  if ('error' in result) {
    const message: JsonExtensionToWebviewMessage = rejectPath
      ? { type: 'editRejected', path: rejectPath, reason: result.error }
      : { type: 'operationError', reason: result.error };
    webview.postMessage(message);
    return;
  }

  if (result.edits.length === 0) {
    return;
  }

  const edit = new vscode.WorkspaceEdit();
  for (const e of result.edits) {
    edit.replace(document.uri, new vscode.Range(document.positionAt(e.offset), document.positionAt(e.offset + e.length)), e.content);
  }

  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    const message: JsonExtensionToWebviewMessage = rejectPath
      ? { type: 'editRejected', path: rejectPath, reason: 'The edit could not be applied.' }
      : { type: 'operationError', reason: 'The edit could not be applied.' };
    webview.postMessage(message);
  }
}

async function handleFormat(document: vscode.TextDocument, webview: vscode.Webview): Promise<void> {
  const text = document.getText();
  const { error } = parseJsonDocument(text);
  if (error) {
    const message: JsonExtensionToWebviewMessage = { type: 'operationError', reason: error };
    webview.postMessage(message);
    return;
  }
  const result = computeFormatDescriptor(text);
  await applyEditResult(document, webview, result);
}

export class JsonGridEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'dataGridViewer.jsonEditor';

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new JsonGridEditorProvider(context);
    return vscode.window.registerCustomEditorProvider(JsonGridEditorProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    });
  }

  private constructor(private readonly context: vscode.ExtensionContext) {}

  public resolveCustomTextEditor(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel): void {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };
    webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

    const buildTree = (): JsonWireTree => {
      const { root, error } = parseJsonDocument(document.getText());
      return { root: root ? toWireNode(root, '', []) : null, parseError: error };
    };

    const registerAsActive = () => {
      setActiveEditor({
        webview: webviewPanel.webview,
        sendCommand: (command) => {
          const message: JsonExtensionToWebviewMessage = { type: 'command', command };
          webviewPanel.webview.postMessage(message);
        },
        format: () => handleFormat(document, webviewPanel.webview),
      });
    };

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString()) {
        const message: JsonExtensionToWebviewMessage = { type: 'documentChanged', tree: buildTree() };
        webviewPanel.webview.postMessage(message);
      }
    });

    const viewStateSub = webviewPanel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        registerAsActive();
      }
    });

    webviewPanel.onDidDispose(() => {
      changeSub.dispose();
      viewStateSub.dispose();
      clearActiveEditorIfCurrent(webviewPanel.webview);
    });

    webviewPanel.webview.onDidReceiveMessage(async (message: JsonWebviewToExtensionMessage) => {
      switch (message.type) {
        case 'ready': {
          const initMsg: JsonExtensionToWebviewMessage = { type: 'init', tree: buildTree() };
          webviewPanel.webview.postMessage(initMsg);
          break;
        }
        case 'edit':
          await this.handleEdit(document, message, webviewPanel.webview);
          break;
        case 'jsonPathQuery':
          this.handleJsonPathQuery(document, message.query, webviewPanel.webview);
          break;
        case 'addProperty':
          await this.withParsedRoot(document, webviewPanel.webview, (root, text) =>
            computeAddPropertyDescriptor(text, root, message.path, message.key, message.valueType, message.newValue)
          );
          break;
        case 'addArrayItem':
          await this.withParsedRoot(document, webviewPanel.webview, (root, text) =>
            computeAddArrayItemDescriptor(text, root, message.path, message.valueType, message.newValue)
          );
          break;
        case 'deleteNode':
          await this.withParsedRoot(document, webviewPanel.webview, (_root, text) =>
            computeDeleteDescriptor(text, message.path)
          );
          break;
        case 'cloneArrayItem':
          await this.withParsedRoot(document, webviewPanel.webview, (root, text) =>
            computeCloneArrayItemDescriptor(text, root, message.path)
          );
          break;
        case 'formatDocument':
          await handleFormat(document, webviewPanel.webview);
          break;
        default:
          break;
      }
    });

    registerAsActive();
  }

  private async handleEdit(
    document: vscode.TextDocument,
    message: Extract<JsonWebviewToExtensionMessage, { type: 'edit' }>,
    webview: vscode.Webview
  ): Promise<void> {
    const text = document.getText();
    const { error } = parseJsonDocument(text);
    if (error) {
      const rejectMsg: JsonExtensionToWebviewMessage = { type: 'editRejected', path: message.path, reason: error };
      webview.postMessage(rejectMsg);
      return;
    }
    const result = computeSetScalarValue(text, message.path, message.kind, message.newValue);
    await applyEditResult(document, webview, result, message.path);
  }

  private async withParsedRoot(
    document: vscode.TextDocument,
    webview: vscode.Webview,
    compute: (root: JsoncNode, text: string) => EditResult | EditError
  ): Promise<void> {
    const text = document.getText();
    const { root, error } = parseJsonDocument(text);
    if (!root || error) {
      const message: JsonExtensionToWebviewMessage = { type: 'operationError', reason: error ?? 'Document could not be parsed.' };
      webview.postMessage(message);
      return;
    }
    const result = compute(root, text);
    await applyEditResult(document, webview, result);
  }

  private handleJsonPathQuery(document: vscode.TextDocument, query: string, webview: vscode.Webview): void {
    const text = document.getText();
    let rootValue: unknown;
    try {
      rootValue = JSON.parse(text);
    } catch (err) {
      const message: JsonExtensionToWebviewMessage = {
        type: 'jsonPathResult',
        matches: [],
        query,
        error: err instanceof Error ? err.message : String(err),
      };
      webview.postMessage(message);
      return;
    }
    const result = runJsonPathQuery(rootValue, query);
    const message: JsonExtensionToWebviewMessage =
      'error' in result
        ? { type: 'jsonPathResult', matches: [], query, error: result.error }
        : { type: 'jsonPathResult', matches: result.matches, query };
    webview.postMessage(message);
  }

  private getHtml(webview: vscode.Webview): string {
    const commonScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'common.js'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'json-main.js'));
    const sharedStyleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.css'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'json-main.css'));
    const nonce = getNonce();

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link href="${sharedStyleUri}" rel="stylesheet" />
<link href="${styleUri}" rel="stylesheet" />
<title>JSON Grid Viewer</title>
</head>
<body>
<div id="toolbar">
  <input id="text-search-input" type="text" placeholder="Find text (Ctrl+F)" />
  <span id="text-search-status"></span>
  <span class="toolbar-sep"></span>
  <input id="jsonpath-input" type="text" placeholder="JSONPath, e.g. $.store.books[?(@.price<20)] (Ctrl+Shift+F)" />
  <button id="jsonpath-run">Search</button>
  <span id="jsonpath-status"></span>
  <button id="jsonpath-prev" title="Previous match (Shift+F3)">&#9650;</button>
  <button id="jsonpath-next" title="Next match (F3)">&#9660;</button>
  <button id="expand-all">Expand All</button>
  <button id="collapse-all">Collapse All</button>
  <button id="toggle-table-view" title="Toggle table/tree view for everything (Ctrl+Alt+T)">Table/Tree</button>
  <button id="format-document" title="Reformat the whole document with consistent indentation">Format</button>
</div>
<div id="grid-root"></div>
<script nonce="${nonce}" src="${commonScriptUri}"></script>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
