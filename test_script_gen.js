const path = require('path');

const tmpAsarPath = 'C:\Users\27C6~1\AppData\Local\Temp\app-2.7.12.asar';
const pendingAsarPath = 'C:\Program Files\GummerCraft Launcher\resources\app-pending.asar';
const targetAsarPath = 'C:\Program Files\GummerCraft Launcher\resources\app.asar';
const launcherExe = 'C:\Program Files\GummerCraft Launcher\GummerCraft Launcher.exe';
const logPath = 'C:\Windows\Temp\gc-asar-update.log';

const pid = 12345;
const esc = p => p.replace(/'/g, "''");

const ps = `
$pid = ${pid}
"[ASAR Update] Waiting for launcher (PID $pid) to exit..." | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
while (Get-Process -Id $pid -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 100 }
"[ASAR Update] Launcher exited, waiting 400ms..." | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
Start-Sleep -Milliseconds 400
try {
    "[ASAR Update] Removing old pending file..." | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
    Remove-Item -Force -LiteralPath '${esc(pendingAsarPath)}' -ErrorAction SilentlyContinue

    "[ASAR Update] Copying '$${esc(tmpAsarPath)}' to '$${esc(pendingAsarPath)}'..." | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
    Copy-Item -LiteralPath '${esc(tmpAsarPath)}' -Destination '${esc(pendingAsarPath)}' -Force

    "[ASAR Update] Removing temp file..." | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
    Remove-Item -Force -LiteralPath '${esc(tmpAsarPath)}' -ErrorAction SilentlyContinue

    "[ASAR Update] Moving pending to active '$${esc(targetAsarPath)}'..." | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
    Move-Item -Force -LiteralPath '${esc(pendingAsarPath)}' -Destination '${esc(targetAsarPath)}'

    "[ASAR Update] Success! Relaunching..." | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
} catch {
    "[ASAR Update] ERROR: \$_" | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
    Write-Error $_
    exit 1
}
Start-Process -LiteralPath '${esc(launcherExe)}'
"[ASAR Update] Launcher started" | Out-File -FilePath '${esc(logPath)}' -Append -Encoding utf8
Remove-Item -Force -LiteralPath $PSCommandPath -ErrorAction SilentlyContinue
`.trim();

console.log(ps);
