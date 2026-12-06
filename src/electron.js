import { app, BrowserWindow, dialog, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { server, token, hasRunningServer, getInterfaceLanguage, registerDialogHandler, shutdownManagedServer } from './desktop.js';
import { technical } from './ui/translation.js';

const appIcon = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'icon.png');
let win;

app.on('web-contents-created', (_, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

app.whenReady().then(async () => {
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  win = new BrowserWindow({
    width: 1280,
    height: 780,
    minWidth: 720,
    minHeight: 460,
    backgroundColor: '#141619',
    icon: appIcon,
    show: false,
    title: 'VoxelHelm',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: false,
    },
  });

  registerDialogHandler(async (kind) => {
    const result = await dialog.showOpenDialog(win, {
      properties: [kind === 'file' ? 'openFile' : 'openDirectory'],
    });
    return { path: result.canceled ? '' : result.filePaths[0] || '' };
  });

  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  win.on('close', (event) => {
    if (!hasRunningServer()) return;
    event.preventDefault();
    const language = getInterfaceLanguage();
    dialog.showMessageBox(win, {
      type: 'warning',
      message: technical(
        'Wait for the current operation to finish and stop the managed server before closing VoxelHelm.',
        language
      ),
      buttons: [language === 'tr' ? 'Tamam' : language === 'ru' ? 'ОК' : 'OK'],
    });
  });

  win.once('ready-to-show', () => win.show());
  await win.loadURL(base + '/#' + token);
});

let quittingCleanly = false;
app.on('before-quit', (event) => {
  if (quittingCleanly || !hasRunningServer()) return;
  event.preventDefault();
  quittingCleanly = true;
  Promise.resolve(shutdownManagedServer({ timeoutMs: 5000 }))
    .then(() => {
      server.close();
      app.quit();
    })
    .catch((error) => {
      quittingCleanly = false;
      const options = { type: 'error', message: technical(error.message, getInterfaceLanguage()) };
      if (win && !win.isDestroyed()) {
        dialog.showMessageBox(win, options);
      } else {
        dialog.showMessageBox(options);
      }
    });
});

app.on('window-all-closed', () => {
  server.close();
  app.quit();
});
