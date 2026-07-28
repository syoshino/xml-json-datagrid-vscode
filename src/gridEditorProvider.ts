import * as vscode from 'vscode';
import { ExtensionToWebviewMessage, WebviewToExtensionMessage, WireTree, XmlNodePath } from './treeTypes';
import {
  EditDescriptor,
  EditError,
  computeAddAttributeDescriptor,
  computeCloneNodeDescriptor,
  computeDeleteAttributeDescriptor,
  computeDeleteNodeDescriptor,
  computeEditDescriptor,
  computeFormatDescriptor,
  computeInsertChildDescriptor,
  parseXmlDocument,
  toWireNode,
} from './xmlDocument';
import { buildNamespaceMap } from './nsResolver';
import { runXPathQuery } from './xpathEngine';
import { clearActiveEditorIfCurrent, setActiveEditor } from './activeEditorRegistry';
import { getNonce } from './webviewUtil';

async function applyDescriptorResult(
  document: vscode.TextDocument,
  webview: vscode.Webview,
  result: EditDescriptor | EditError,
  rejectPath?: XmlNodePath
): Promise<void> {
  if ('error' in result) {
    const message: ExtensionToWebviewMessage = rejectPath
      ? { type: 'editRejected', path: rejectPath, reason: result.error }
      : { type: 'operationError', reason: result.error };
    webview.postMessage(message);
    return;
  }

  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    document.uri,
    new vscode.Range(document.positionAt(result.start), document.positionAt(result.end)),
    result.newText
  );

  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    const message: ExtensionToWebviewMessage = rejectPath
      ? { type: 'editRejected', path: rejectPath, reason: 'The edit could not be applied.' }
      : { type: 'operationError', reason: 'The edit could not be applied.' };
    webview.postMessage(message);
  }
}

async function handleFormat(document: vscode.TextDocument, webview: vscode.Webview): Promise<void> {
  const text = document.getText();
  const parseResult = parseXmlDocument(text);
  if (!parseResult.root || parseResult.error) {
    const message: ExtensionToWebviewMessage = {
      type: 'operationError',
      reason: parseResult.error ?? 'Document could not be parsed.',
    };
    webview.postMessage(message);
    return;
  }

  if (parseResult.hasNonElementConstructs) {
    const choice = await vscode.window.showWarningMessage(
      'This document has comments, processing instructions, or a doctype that Format Document does not preserve. Format anyway?',
      { modal: true },
      'Format Anyway'
    );
    if (choice !== 'Format Anyway') {
      return;
    }
  }

  const result = computeFormatDescriptor(parseResult, text);
  await applyDescriptorResult(document, webview, result);
}

export class GridEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'dataGridViewer.xmlEditor';

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new GridEditorProvider(context);
    return vscode.window.registerCustomEditorProvider(GridEditorProvider.viewType, provider, {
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

    const buildTree = (): WireTree => {
      const { root, error } = parseXmlDocument(document.getText());
      return {
        root: root ? toWireNode(root) : null,
        nsMap: root ? buildNamespaceMap(root) : {},
        parseError: error,
      };
    };

    const registerAsActive = () => {
      setActiveEditor({
        webview: webviewPanel.webview,
        sendCommand: (command) => {
          const message: ExtensionToWebviewMessage = { type: 'command', command };
          webviewPanel.webview.postMessage(message);
        },
        format: () => handleFormat(document, webviewPanel.webview),
      });
    };

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString()) {
        const message: ExtensionToWebviewMessage = { type: 'documentChanged', tree: buildTree() };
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

    webviewPanel.webview.onDidReceiveMessage(async (message: WebviewToExtensionMessage) => {
      switch (message.type) {
        case 'ready': {
          const initMsg: ExtensionToWebviewMessage = { type: 'init', tree: buildTree() };
          webviewPanel.webview.postMessage(initMsg);
          break;
        }
        case 'edit':
          await this.handleEdit(document, message, webviewPanel.webview);
          break;
        case 'xpathQuery':
          this.handleXPathQuery(document, message.query, webviewPanel.webview);
          break;
        case 'insertChild':
          await this.withParsedRoot(document, webviewPanel.webview, (root, text) =>
            computeInsertChildDescriptor(root, text, message.path, message.tagName)
          );
          break;
        case 'deleteNode':
          await this.withParsedRoot(document, webviewPanel.webview, (root, text) =>
            computeDeleteNodeDescriptor(root, text, message.path)
          );
          break;
        case 'cloneNode':
          await this.withParsedRoot(document, webviewPanel.webview, (root, text) =>
            computeCloneNodeDescriptor(root, text, message.path)
          );
          break;
        case 'addAttribute':
          await this.withParsedRoot(document, webviewPanel.webview, (root) =>
            computeAddAttributeDescriptor(root, message.path, message.name, message.value)
          );
          break;
        case 'deleteAttribute':
          await this.withParsedRoot(document, webviewPanel.webview, (root, text) =>
            computeDeleteAttributeDescriptor(root, text, message.path, message.attrName)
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
    message: Extract<WebviewToExtensionMessage, { type: 'edit' }>,
    webview: vscode.Webview
  ): Promise<void> {
    const { root, error } = parseXmlDocument(document.getText());
    if (!root || error) {
      const rejectMsg: ExtensionToWebviewMessage = {
        type: 'editRejected',
        path: message.path,
        reason: error ?? 'Document could not be parsed.',
      };
      webview.postMessage(rejectMsg);
      return;
    }
    const result = computeEditDescriptor(root, message.path, message.kind, message.attrName, message.newValue);
    await applyDescriptorResult(document, webview, result, message.path);
  }

  private async withParsedRoot(
    document: vscode.TextDocument,
    webview: vscode.Webview,
    compute: (root: import('./xmlDocument').ParsedElement, text: string) => EditDescriptor | EditError
  ): Promise<void> {
    const text = document.getText();
    const { root, error } = parseXmlDocument(text);
    if (!root || error) {
      const message: ExtensionToWebviewMessage = { type: 'operationError', reason: error ?? 'Document could not be parsed.' };
      webview.postMessage(message);
      return;
    }
    const result = compute(root, text);
    await applyDescriptorResult(document, webview, result);
  }

  private handleXPathQuery(document: vscode.TextDocument, query: string, webview: vscode.Webview): void {
    const text = document.getText();
    const { root } = parseXmlDocument(text);
    const nsMap = root ? buildNamespaceMap(root) : {};
    const result = runXPathQuery(text, query, nsMap);
    const message: ExtensionToWebviewMessage =
      'error' in result
        ? { type: 'xpathResult', matches: [], query, error: result.error }
        : { type: 'xpathResult', matches: result.matches, query };
    webview.postMessage(message);
  }

  private getHtml(webview: vscode.Webview): string {
    const commonScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'common.js'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.css'));
    const nonce = getNonce();

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link href="${styleUri}" rel="stylesheet" />
<title>XML Grid Viewer</title>
</head>
<body>
<div id="toolbar">
  <input id="text-search-input" type="text" placeholder="Find text (Ctrl+F)" />
  <span id="text-search-status"></span>
  <span class="toolbar-sep"></span>
  <input id="xpath-input" type="text" placeholder="XPath, e.g. //Status[@Name='Cancelado'] (Ctrl+Shift+F)" />
  <button id="xpath-run">Search</button>
  <span id="xpath-status"></span>
  <button id="xpath-prev" title="Previous match (Shift+F3)">&#9650;</button>
  <button id="xpath-next" title="Next match (F3)">&#9660;</button>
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
