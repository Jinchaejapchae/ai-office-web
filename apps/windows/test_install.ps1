# Installs the app silently, checks shortcuts, opens it, takes a screenshot, uninstalls. (GitHub Actions)
# ASCII only: PowerShell 5.1 misreads Korean in BOM-less scripts.
param([string]$Setup, [string]$Shots)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Shots | Out-Null
function Fail($m) { Write-Host "::error::$m"; exit 1 }
trap { Write-Host "::error::$_ (line $($_.InvocationInfo.ScriptLineNumber))"; exit 1 }

$p = Start-Process $Setup '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait -PassThru
if ($p.ExitCode) { Fail "setup exit $($p.ExitCode)" }
$name = "AI " + [string][char]0xBE44 + [char]0xC11C + [char]0xC2E4 + '.lnk'
$start = Join-Path ([Environment]::GetFolderPath('Programs')) $name
$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) $name
$auto = Join-Path ([Environment]::GetFolderPath('Startup')) $name
if (!(Test-Path $start)) { Fail "no start menu shortcut: $start | $((Get-ChildItem ([Environment]::GetFolderPath('Programs')) -Filter *.lnk).Name -join ', ')" }
if (!(Test-Path $desk)) { Fail 'no desktop shortcut' }
if (Test-Path $auto) { Fail 'autostart must be off by default' }
# WScript.Shell cannot open a shortcut with a Korean file name on an English system
$copy = Join-Path $env:TEMP 'app.lnk'
Copy-Item $start $copy -Force
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($copy)
Write-Host "$($lnk.TargetPath) $($lnk.Arguments)"
if (!(Test-Path $lnk.TargetPath) -or $lnk.TargetPath -notmatch 'msedge\.exe$') { Fail "shortcut target: $($lnk.TargetPath)" }
if (!(Test-Path ($lnk.IconLocation -replace ',\d+$', ''))) { Fail 'icon' }

Start-Process $start
$w = $null
foreach ($i in 1..30) {
  Start-Sleep 2
  $w = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match '^AI ' }
  if ($w) { break }
}
Start-Sleep 8
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen(0, 0, 0, 0, $bmp.Size)
$bmp.Save((Join-Path $Shots 'app.png'))
if (!$w) { Fail 'app window did not open' }

$un = Join-Path $env:LOCALAPPDATA 'Programs\AI-Office\unins000.exe'
Start-Process $un '/VERYSILENT /SUPPRESSMSGBOXES' -Wait
Start-Sleep 4
if ((Test-Path $start) -or (Test-Path $desk)) { Fail 'shortcuts left after uninstall' }
Write-Host 'OK: install, open, uninstall'
