const { spawn, execSync } = require('child_process');
const path = require('path');

// Clean up any lingering processes on ports 5173 and 4000, and lingering electron processes
try {
  console.log('[root] Cleaning up any old processes on ports 5173, 4000, and Electron instances...');
  if (process.platform === 'win32') {
    execSync('powershell -Command "Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Get-NetTCPConnection -LocalPort 5173,4000 -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"');
  }
} catch (err) {
  // ignore if no processes found or command fails
}

console.log('[root] Starting Vite Frontend Dev Server...');
const vite = spawn('npm', ['run', 'dev'], {
  cwd: path.join(__dirname, 'frontend'),
  shell: true,
  stdio: 'inherit'
});

console.log('[root] Starting Electron app...');
const electron = spawn('npm', ['start'], {
  cwd: path.join(__dirname, 'overlay-ai'),
  shell: true,
  stdio: 'inherit'
});

// Ensure that closing one process terminates the other
vite.on('exit', () => {
  electron.kill();
  process.exit();
});

electron.on('exit', () => {
  vite.kill();
  process.exit();
});
