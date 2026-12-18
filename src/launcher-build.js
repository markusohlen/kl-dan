const path = require('path');

const LAUNCHER_SRC = path.join(__dirname, '..', 'launcher', 'Launcher.cs');

function cscPath() {
  return path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
}

function launcherCscArgs(out, icon) {
  return [
    '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', '/win32icon:' + icon,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
    '/out:' + out, LAUNCHER_SRC,
  ];
}

module.exports = { LAUNCHER_SRC, cscPath, launcherCscArgs };
