<#
  Installer for TNet tools: free desktop apps from Transformaiton.net.
  Every TNet tool ships this same script; only $Repo below changes.

  What it does, and nothing else:
    1. Downloads the app runtime (Electron, from Electron's official GitHub releases) the first
       time, into %USERPROFILE%\.transformaiton\runtime, and checks its SHA-256 checksum.
       Every TNet tool shares it, so later tools install in seconds.
    2. Copies this tool into %USERPROFILE%\.transformaiton\apps\<tool>.
    3. Puts a shortcut on the Desktop and opens the tool.
  No admin rights needed. No tracking: nothing about you or your computer is sent anywhere.

  Install or update:  powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
  Remove:             powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Uninstall
  Without git:        irm https://raw.githubusercontent.com/transformaiton-ai/<tool>/main/install.ps1 | iex
#>
param([switch]$Uninstall, [switch]$NoLaunch)

$Repo = 'transformaiton-ai/tnet-tokentracker'

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$Base = Join-Path $env:USERPROFILE '.transformaiton'
$Tmp = Join-Path $Base 'tmp'
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null

function Save-Url([string]$Url, [string]$Out) {
    $curl = Join-Path $env:WINDIR 'System32\curl.exe'
    for ($i = 1; $i -le 3; $i++) {
        try {
            if (Test-Path $curl) {
                & $curl -fsSL --retry 2 -o $Out $Url
                if ($LASTEXITCODE -ne 0) { throw "download failed ($LASTEXITCODE): $Url" }
            } else {
                Invoke-WebRequest -Uri $Url -OutFile $Out -UseBasicParsing
            }
            return
        } catch {
            if ($i -eq 3) { throw }
            Start-Sleep -Seconds (3 * $i)
        }
    }
}

# --- 1. the tool's files: this folder, or a fresh download when run without git ---------------
$Src = $null
if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'tnet.json'))) {
    $Src = $PSScriptRoot
} else {
    $name = ($Repo -split '/')[1]
    $zip = Join-Path $Tmp "$name.zip"
    $dir = Join-Path $Tmp "$name-src"
    Write-Host "Downloading $Repo ..."
    Save-Url "https://github.com/$Repo/archive/refs/heads/main.zip" $zip
    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $dir)
    Remove-Item $zip -Force
    $Src = (Get-ChildItem $dir -Directory | Select-Object -First 1).FullName
}

$M = Get-Content (Join-Path $Src 'tnet.json') -Raw | ConvertFrom-Json
$Id = $M.id
$Name = $M.name
$AppDir = Join-Path $Base "apps\$Id"
$Arch = 'x64'
if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { $Arch = 'arm64' }
elseif (-not [Environment]::Is64BitOperatingSystem) { $Arch = 'ia32' }
$RtName = "electron-v$($M.electron)-win32-$Arch"
$Rt = Join-Path $Base "runtime\$RtName"
$Exe = Join-Path $Rt 'electron.exe'
$Desktop = [Environment]::GetFolderPath('Desktop')
$Lnk = Join-Path $Desktop "$Name.lnk"

function Get-ToolProcesses {
    Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($AppDir, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
}

function Stop-Tool {
    $p = @(Get-ToolProcesses)
    foreach ($x in $p) { Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue }
    if ($p.Count) { Start-Sleep -Milliseconds 1200 }
}

function Remove-Folder([string]$Path) {
    for ($i = 1; $i -le 5; $i++) {
        if (-not (Test-Path $Path)) { return }
        try { Remove-Item $Path -Recurse -Force; return } catch { Start-Sleep -Milliseconds 800 }
    }
    Remove-Item $Path -Recurse -Force
}

function New-Shortcut([string]$Path, [string]$Arguments) {
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut($Path)
    $s.TargetPath = $Exe
    $s.Arguments = $Arguments
    $s.WorkingDirectory = $AppDir
    $s.IconLocation = (Join-Path $AppDir ($M.iconWin -replace '/', '\')) + ',0'
    $s.Description = $M.description
    $s.Save()
}

# Start the app the way a double-click would (through Explorer). When this script runs inside
# an app container (Claude desktop is one), that keeps the tool outside it, as a normal app.
function Start-ViaExplorer([string]$LnkPath) {
    Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('"' + $LnkPath + '"')
}

# Runtimes no installed tool uses any more (after updates) are deleted.
function Remove-UnusedRuntimes {
    $used = @{}
    Get-ChildItem (Join-Path $Base 'apps') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $j = Join-Path $_.FullName 'tnet.json'
        if (Test-Path $j) { $used["electron-v$((Get-Content $j -Raw | ConvertFrom-Json).electron)-win32-$Arch"] = $true }
    }
    Get-ChildItem (Join-Path $Base 'runtime') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        if (-not $used[$_.Name]) { Remove-Folder $_.FullName }
    }
}

# --- uninstall ----------------------------------------------------------------------------------
if ($Uninstall) {
    Stop-Tool
    if ((Test-Path $Exe) -and (Test-Path $AppDir)) {
        # the app removes its own "start with Windows" entry and Start Menu shortcut
        $u = Join-Path $Tmp "uninstall-$Id.lnk"
        New-Shortcut $u ('"' + $AppDir + '" --tnet-uninstall')
        Start-ViaExplorer $u
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 500
            if ($i -ge 4 -and -not @(Get-ToolProcesses).Count) { break }
        }
        Remove-Item $u -Force -ErrorAction SilentlyContinue
    }
    # the same again directly, in case the app could not run
    Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name "Transformaiton.$Id" -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$Name.lnk") -Force -ErrorAction SilentlyContinue
    Remove-Item $Lnk -Force -ErrorAction SilentlyContinue
    Remove-Folder $AppDir
    Remove-UnusedRuntimes
    if (-not (Get-ChildItem (Join-Path $Base 'apps') -ErrorAction SilentlyContinue)) { Remove-Folder $Base }
    Write-Host "$Name is uninstalled."
    Write-Host "Its settings are still in $(Join-Path $env:APPDATA $Name). Delete that folder to remove them too."
    return
}

# --- 2. the runtime (once, shared by every TNet tool) --------------------------------------------
if ([Environment]::OSVersion.Version.Major -lt 10) { throw "$Name needs Windows 10 or 11." }
if (-not (Test-Path $Exe)) {
    $zipName = "$RtName.zip"
    $rel = "https://github.com/electron/electron/releases/download/v$($M.electron)"
    $zip = Join-Path $Tmp $zipName
    $sums = Join-Path $Tmp 'SHASUMS256.txt'
    Write-Host "Downloading the app runtime (Electron $($M.electron), about 110 MB, only the first time) ..."
    Save-Url "$rel/$zipName" $zip
    Save-Url "$rel/SHASUMS256.txt" $sums
    $line = Get-Content $sums | Where-Object { $_ -match ('[ *]' + [regex]::Escape($zipName) + '$') } | Select-Object -First 1
    if (-not $line) { throw "No checksum published for $zipName." }
    $want = ($line -split '\s+')[0]
    $got = (Get-FileHash $zip -Algorithm SHA256).Hash
    if ($got -ne $want) { Remove-Item $zip -Force; throw "The runtime download is damaged (checksum mismatch). Run setup again." }
    $part = "$Rt.part"
    if (Test-Path $part) { Remove-Folder $part }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $part)
    if (Test-Path $Rt) { Remove-Folder $Rt }
    Move-Item $part $Rt
    Remove-Item $zip, $sums -Force
}

# --- 3. the app ------------------------------------------------------------------------------------
$wasRunning = @(Get-ToolProcesses).Count -gt 0
Stop-Tool
Remove-Folder $AppDir
New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
Copy-Item (Join-Path (Join-Path $Src $M.app) '*') $AppDir -Recurse -Force
Copy-Item (Join-Path $Src 'tnet.json') $AppDir -Force
Copy-Item (Join-Path $Src 'install.ps1') $AppDir -Force
Remove-UnusedRuntimes

# --- 4. Desktop shortcut, then open it ------------------------------------------------------------
New-Shortcut $Lnk ('"' + $AppDir + '"')
$running = $false
if (-not $NoLaunch) {
    Start-ViaExplorer $Lnk
    for ($i = 0; $i -lt 40 -and -not $running; $i++) {
        Start-Sleep -Milliseconds 500
        $running = @(Get-ToolProcesses).Count -gt 0
    }
}
if ($Src -like "$Tmp*") { Remove-Folder (Split-Path $Src -Parent) }

Write-Host ''
if ($wasRunning) { $verb = 'updated' } else { $verb = 'installed' }
Write-Host "$Name $($M.version) is $verb."
Write-Host "  App:      $AppDir"
Write-Host "  Shortcut: $Lnk"
Write-Host "  Help:     $($M.help)"
if ($NoLaunch) { Write-Host 'Not started (-NoLaunch). Double-click the Desktop shortcut to open it.' }
elseif ($running) { Write-Host "$Name is running." }
else { Write-Host "$Name did not start within 20 seconds. Double-click '$Name' on the Desktop to open it." }
Write-Host ''
Write-Host 'Tell the user:'
foreach ($t in $M.afterInstall) { Write-Host "  - $t" }
