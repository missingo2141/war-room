<#
  War Room Hub - one-shot installer for Windows Server 2016/2019/2022.

  What it does:
    1. Installs Node.js 22 LTS (skipped if Node 18+ is already installed)
    2. Copies the hub to C:\WarRoom (your data\state.json is kept on reinstall)
    3. Opens the port in Windows Firewall (local subnet only)
    4. Registers a startup task that runs as SYSTEM, starts at boot with
       nobody logged in, and restarts the server within 3 s if it ever exits
    5. Starts it and prints the URLs for the admin and each iPad

  Usage (from an elevated PowerShell in the unzipped hub folder):
    .\install-windows.ps1
    .\install-windows.ps1 -Port 8080 -AdminPin 1234
    .\install-windows.ps1 -SharePhotos         # also share the photos folder on the network
    .\install-windows.ps1 -AutoUpdate          # check GitHub for updates every night at 4:10am
    .\install-windows.ps1 -Https               # also serve https:// on port 8443 (needed for Twitch)
    .\install-windows.ps1 -RenewHttps          # just refresh the HTTPS certificate (adds new names), keep everything else
    .\install-windows.ps1 -Ffmpeg              # install ffmpeg (needed for X1/H2 printer and RTSP cameras)
    .\install-windows.ps1 -Repo you/your-repo  # where updates come from (default missingo2141/war-room)
    .\install-windows.ps1 -Uninstall
  Or just double-click install.cmd.
#>
param(
  [int]$Port = 8080,
  [string]$AdminPin = '',
  [string]$InstallDir = 'C:\WarRoom',
  [string]$PhotosDir = '',
  [switch]$SharePhotos,
  [string]$Repo = 'missingo2141/war-room',
  [string]$Branch = 'gh-pages',
  [switch]$AutoUpdate,
  [switch]$Https,
  [switch]$Ffmpeg,
  [int]$HttpsPort = 8443,
  [string[]]$HttpsName = @(),   # extra names for the HTTPS certificate, e.g. wall.example.com
  [switch]$RenewHttps,          # only (re)issue the HTTPS certificate and restart the hub; nothing else changes
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$TaskName = 'WarRoomHub'
$RuleName = 'War Room Hub'

function Say($msg, $color = 'Cyan') { Write-Host "==> $msg" -ForegroundColor $color }

# ---------- Must be admin ----------
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Please run this from an elevated (Run as administrator) PowerShell.' -ForegroundColor Red
  exit 1
}

function Stop-Hub {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  }
  # Kill the restart loop and node processes that belong to this install
  Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -in 'node.exe', 'cmd.exe') -and $_.CommandLine -and $_.CommandLine -like "*$InstallDir*"
  } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  # node.exe's own command line doesn't mention the folder, so also stop whatever holds the port
  Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}

# ---------- HTTPS certificate (Twitch only plays on https pages, and only on a NAME, not an IP address) ----------
# A small private certificate authority (kept in this server's certificate store) signs a certificate for this
# server's name, its IP addresses and "<ip-with-dashes>.sslip.io" names, which point back at those IP addresses so
# Twitch accepts them. Each iPad trusts the authority once; re-issuing the certificate later needs nothing on the iPads.
function Set-HubCert {
  $pfxFile = "$InstallDir\data\https.pfx"; $caFile = "$InstallDir\data\warroom-ca.cer"
  New-Item -ItemType Directory -Force -Path "$InstallDir\data" | Out-Null
  $ipList = @((Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }).IPAddress)
  $names = @($env:COMPUTERNAME, "$($env:COMPUTERNAME.ToLower()).local") + ($ipList | ForEach-Object { ($_ -replace '\.', '-') + '.sslip.io' }) + $HttpsName |
    Where-Object { $_ } | Select-Object -Unique
  $need = -not (Test-Path $pfxFile)
  if (-not $need) {
    try {
      $cur = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($pfxFile, 'warroom')
      $sanText = (($cur.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }) | ForEach-Object { $_.Format($false) }) -join ' '
      $missing = @($names | Where-Object { $sanText -notlike "*=$_*" })
      $need = $missing.Count -gt 0 -or $cur.NotAfter -lt (Get-Date).AddDays(30)
      if ($need) { Say "HTTPS certificate is missing: $($missing -join ', ')" Yellow }
    } catch { $need = $true }
  }
  if (-not $need) { Say 'HTTPS certificate already covers every name' Green; Set-Content "$InstallDir\data\https-names.txt" ($names -join "`r`n"); return }
  # reuse the authority the iPads already trust; only make a new one if it's gone
  $ca = Get-ChildItem Cert:\LocalMachine\My | Where-Object { $_.Subject -eq 'CN=War Room Hub CA' -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } |
    Sort-Object NotAfter -Descending | Select-Object -First 1
  if (-not $ca) {
    Say 'Creating a new certificate authority (each iPad will need to trust it once)' Yellow
    $ca = New-SelfSignedCertificate -Subject 'CN=War Room Hub CA' -FriendlyName 'War Room Hub CA' `
      -KeyUsage CertSign, CRLSign, DigitalSignature -KeyExportPolicy Exportable -KeyLength 2048 -HashAlgorithm SHA256 `
      -NotAfter (Get-Date).AddYears(10) -CertStoreLocation Cert:\LocalMachine\My `
      -TextExtension @('2.5.29.19={critical}{text}ca=1&pathlength=0')
    Export-Certificate -Cert $ca -FilePath $caFile -Type CERT | Out-Null
  } else { Say 'Using the existing certificate authority (the iPads already trust it)' }
  $san = ($names | ForEach-Object { "DNS=$_" }) + ($ipList | ForEach-Object { "IPAddress=$_" })
  # iOS rules for server certificates: names in SAN, serverAuth EKU, at most 825 days
  $leaf = New-SelfSignedCertificate -Subject "CN=$env:COMPUTERNAME" -Signer $ca -FriendlyName 'War Room Hub' `
    -KeyUsage DigitalSignature, KeyEncipherment -KeyExportPolicy Exportable -KeyLength 2048 -HashAlgorithm SHA256 `
    -NotAfter (Get-Date).AddDays(800) -CertStoreLocation Cert:\LocalMachine\My `
    -TextExtension @("2.5.29.17={text}$($san -join '&')", '2.5.29.37={text}1.3.6.1.5.5.7.3.1')
  if (-not (Test-Path $caFile)) { Export-Certificate -Cert $ca -FilePath $caFile -Type CERT | Out-Null }
  $pw = ConvertTo-SecureString 'warroom' -AsPlainText -Force
  # Node (OpenSSL 3) can't read the old TripleDES/RC2 PFX encryption, so ask for AES256 (Server 2019+ / Windows 10 1709+)
  try { Export-PfxCertificate -Cert $leaf -FilePath $pfxFile -Password $pw -ChainOption BuildChain -CryptoAlgorithmOption AES256_SHA256 -Force -ErrorAction Stop | Out-Null }
  catch { Say 'This Windows cannot write AES256 certificate files; using the older format (HTTPS may not start on newer Node versions)' Yellow
          Export-PfxCertificate -Cert $leaf -FilePath $pfxFile -Password $pw -ChainOption BuildChain -Force | Out-Null }
  Set-Content "$InstallDir\data\https-names.txt" ($names -join "`r`n")
  Say "HTTPS certificate covers: $($names -join ', ')" Green
}

if ($RenewHttps) {
  Set-HubCert
  Say 'Restarting the hub'
  Stop-Hub
  Start-ScheduledTask -TaskName $TaskName
  $ip0 = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress
  Write-Host ''
  Write-Host "  Twitch-ready address: https://$($ip0 -replace '\.', '-').sslip.io:$HttpsPort/d/1" -ForegroundColor Green
  Write-Host '  In the admin, press  HTTPS  on a screen to move it there (it checks first, so nothing goes dark).'
  exit 0
}

# ---------- Uninstall ----------
if ($Uninstall) {
  Say 'Removing War Room Hub'
  Stop-Hub
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName "$TaskName-Update" -Confirm:$false -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName "$TaskName-UpdateNow" -Confirm:$false -ErrorAction SilentlyContinue
  Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Get-SmbShare -Name 'WarRoomPhotos' -ErrorAction SilentlyContinue | Remove-SmbShare -Force
  Say "Done. Files left in $InstallDir (delete the folder to remove your layouts too)." Green
  exit 0
}

if (-not $PhotosDir) { $PhotosDir = Join-Path $InstallDir 'photos' }
$Source = $PSScriptRoot
if (-not (Test-Path (Join-Path $Source 'server.js'))) {
  Write-Host "server.js not found next to this script. Run it from inside the unzipped 'hub' folder." -ForegroundColor Red
  exit 1
}

# ---------- 1. Node.js ----------
function Get-NodeExe {
  $cands = @("$env:ProgramFiles\nodejs\node.exe")
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $cands = @($cmd.Source) + $cands }
  foreach ($c in $cands) {
    if ($c -and (Test-Path $c)) {
      $v = (& $c --version) -replace '^v', ''
      if ([int]($v.Split('.')[0]) -ge 18) { return $c }
    }
  }
  return $null
}

$node = Get-NodeExe
if ($node) {
  Say "Node.js already installed: $node ($(& $node --version))" Green
} else {
  Say 'Downloading Node.js 22 LTS'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'   # makes Invoke-WebRequest ~10x faster on PS 5.1
  $base = 'https://nodejs.org/dist/latest-v22.x'
  $sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content
  $line = ($sums -split "`n") | Where-Object { $_ -match 'node-v[\d.]+-x64\.msi$' } | Select-Object -First 1
  if (-not $line) { throw 'Could not find the Node.js MSI on nodejs.org' }
  $hash, $file = $line.Trim() -split '\s+'
  $msi = Join-Path $env:TEMP $file
  Invoke-WebRequest -UseBasicParsing "$base/$file" -OutFile $msi
  if ((Get-FileHash $msi -Algorithm SHA256).Hash -ne $hash.ToUpper()) { throw 'Node.js download failed its checksum' }
  Say "Installing $file"
  $p = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait -PassThru
  if ($p.ExitCode -notin 0, 3010) { throw "Node.js installer exited with code $($p.ExitCode)" }
  Remove-Item $msi -ErrorAction SilentlyContinue
  $node = Get-NodeExe
  if (-not $node) { throw 'Node.js installed but node.exe was not found' }
  Say "Node.js installed: $(& $node --version)" Green
}

# ---------- Optional ffmpeg (turns RTSP camera streams into pictures the iPads can show) ----------
# Downloaded before the hub is stopped, so the wall keeps running meanwhile.
$ffExe = "$InstallDir\bin\ffmpeg.exe"
if ($Ffmpeg -and -not (Test-Path $ffExe)) {
  Say 'Downloading ffmpeg (about 150 MB)'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $ffTmp = Join-Path $env:TEMP ('ffmpeg-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $ffTmp | Out-Null
  $ffZip = "$ffTmp\ff.zip"
  $sources = @('https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
               'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip')
  $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
  foreach ($src in $sources) {
    Write-Host "  from $src"
    # curl.exe (built into Windows) is fast and shows progress; Invoke-WebRequest is the fallback
    if (Test-Path $curl) { & $curl -L --fail --progress-bar --connect-timeout 20 -o $ffZip $src }
    else { $ProgressPreference = 'SilentlyContinue'; try { Invoke-WebRequest -UseBasicParsing $src -OutFile $ffZip } catch { } }
    if ((Test-Path $ffZip) -and (Get-Item $ffZip).Length -gt 10MB) { break }
    Remove-Item $ffZip -ErrorAction SilentlyContinue
  }
  if (-not (Test-Path $ffZip)) { throw 'Could not download ffmpeg; the hub works without it except for RTSP cameras.' }
  Expand-Archive -Path $ffZip -DestinationPath $ffTmp -Force
  $found = Get-ChildItem -Path $ffTmp -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
  if (-not $found) { throw 'ffmpeg.exe not found in the download' }
  New-Item -ItemType Directory -Force -Path "$InstallDir\bin" | Out-Null
  Copy-Item $found.FullName $ffExe -Force
  Remove-Item $ffTmp -Recurse -Force -ErrorAction SilentlyContinue
  Say "ffmpeg installed: $ffExe" Green
}

# ---------- 2. Copy files (keep existing data) ----------
Say "Installing to $InstallDir"
Stop-Hub
New-Item -ItemType Directory -Force -Path $InstallDir, "$InstallDir\data", "$InstallDir\public", $PhotosDir, "$InstallDir\videos" | Out-Null
# Re-running from inside the install folder (e.g. C:\WarRoom) is fine: the files are already in place
$sameDir = (Resolve-Path $Source).Path.TrimEnd('\') -eq (Resolve-Path $InstallDir -ErrorAction SilentlyContinue).Path.TrimEnd('\')
if ($sameDir) { Say 'Running from the install folder: keeping the files that are there' }
else {
  Copy-Item (Join-Path $Source 'server.js'), (Join-Path $Source 'package.json') $InstallDir -Force
  Copy-Item (Join-Path $Source 'public\*') "$InstallDir\public" -Recurse -Force
  foreach ($f in 'README.md', 'CHANGELOG.md', 'update.ps1', 'install-windows.ps1', 'install.cmd') {
    if (Test-Path (Join-Path $Source $f)) { Copy-Item (Join-Path $Source $f) $InstallDir -Force }
  }
}
# Where updates come from (read by update.ps1 and the admin's Update button)
@{ repo = $Repo; branch = $Branch; port = $Port; autoUpdate = [bool]$AutoUpdate } | ConvertTo-Json |
  Set-Content -Path "$InstallDir\update.json" -Encoding UTF8

# Launcher: sets config and restarts node within 3 s if it ever exits.
$pinLine = if ($AdminPin) { "set `"ADMIN_PIN=$AdminPin`"" } else { 'set "ADMIN_PIN="' }
@"
@echo off
rem War Room Hub launcher - generated by install-windows.ps1
cd /d "$InstallDir"
set PORT=$Port
set HTTPS_PORT=$HttpsPort
set WARROOM_SUPERVISED=1
set DATA_DIR=$InstallDir\data
set "PHOTOS_DIR=$PhotosDir"
$pinLine
:loop
echo [%date% %time%] starting >> "$InstallDir\data\hub.log"
"$node" server.js >> "$InstallDir\data\hub.log" 2>&1
echo [%date% %time%] exited with %errorlevel%, restarting in 3s >> "$InstallDir\data\hub.log"
timeout /t 3 /nobreak > nul
goto loop
"@ | Set-Content -Path "$InstallDir\start.cmd" -Encoding ASCII

# Keep the log from growing forever: trim it on each install
$log = "$InstallDir\data\hub.log"
if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Remove-Item $log }

# ---------- Optional HTTPS (Twitch only plays on https pages) ----------
# A small private certificate authority signs a certificate for this server's
# name and IP addresses. Each iPad installs and trusts the authority once.
if ($Https) { Set-HubCert }
$HttpsOn = Test-Path "$InstallDir\data\https.pfx"

# Lock the folder down (the PIN is stored in start.cmd)
icacls $InstallDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' | Out-Null
# ...but anyone signed in to this server can drop pictures into the photos folder
icacls $PhotosDir /grant 'Users:(OI)(CI)M' | Out-Null
icacls "$InstallDir\videos" /grant 'Users:(OI)(CI)M' | Out-Null
if ($SharePhotos) {
  if (-not (Get-SmbShare -Name 'WarRoomPhotos' -ErrorAction SilentlyContinue)) {
    New-SmbShare -Name 'WarRoomPhotos' -Path $PhotosDir -ChangeAccess 'Authenticated Users' -FullAccess 'Administrators' | Out-Null
  }
  Say "Photos shared as \\$env:COMPUTERNAME\WarRoomPhotos" Green
}

# ---------- 3. Firewall ----------
Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
$fwPorts = if ($HttpsOn) { @($Port, $HttpsPort) } else { @($Port) }
New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Protocol TCP -LocalPort $fwPorts `
  -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
Say "Firewall: TCP $Port open to your local network only" Green

# ---------- 4. Startup task ----------
$action    = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$InstallDir\start.cmd`"" -WorkingDirectory $InstallDir
$trigger   = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) `
  -StartWhenAvailable -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
  -Settings $settings -Description 'War Room Hub (wall iPad clocks)' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Say 'Startup task registered and started' Green

# On-demand task the admin's "Update now" button starts
$nAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$InstallDir\update.ps1`" -Force"
Register-ScheduledTask -TaskName "$TaskName-UpdateNow" -Action $nAction -Principal $principal `
  -Description 'War Room Hub: Update now (started from the admin)' -Force | Out-Null

# Nightly update check (optional)
Unregister-ScheduledTask -TaskName "$TaskName-Update" -Confirm:$false -ErrorAction SilentlyContinue
if ($AutoUpdate) {
  $uAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$InstallDir\update.ps1`""
  $uTrigger = New-ScheduledTaskTrigger -Daily -At 4:10am
  Register-ScheduledTask -TaskName "$TaskName-Update" -Action $uAction -Trigger $uTrigger -Principal $principal `
    -Description 'War Room Hub: install updates from GitHub' -Force | Out-Null
  Say "Nightly updates from github.com/$Repo ($Branch) at 4:10am" Green
}

# ---------- 5. Check it ----------
Start-Sleep -Seconds 3
$ok = $false
for ($i = 0; $i -lt 10 -and -not $ok; $i++) {
  try { $r = Invoke-RestMethod "http://localhost:$Port/ping" -TimeoutSec 3; $ok = $r.ok } catch { Start-Sleep 1 }
}
if (-not $ok) {
  Write-Host "The server didn't answer on port $Port. Check $log" -ForegroundColor Red
  exit 1
}

$ips = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
  Select-Object -ExpandProperty IPAddress
$ip = $ips | Select-Object -First 1

Write-Host ''
Write-Host '  WAR ROOM HUB IS RUNNING' -ForegroundColor Red
Write-Host "  Admin:   http://${ip}:$Port/admin" -ForegroundColor Green
1..6 | ForEach-Object { Write-Host "  iPad $_`:  http://${ip}:$Port/d/$_" }
if ($ips.Count -gt 1) { Write-Host "  (this server has several IPs: $($ips -join ', '))" -ForegroundColor DarkGray }
if ($AdminPin) { Write-Host '  Admin PIN is set.' }
Write-Host "  Photos:  $PhotosDir  (drop JPEGs here; subfolders = albums)"
Write-Host "  Videos:  $InstallDir\videos  (or pick any folder in the admin's Videos section)"
if ($HttpsOn) {
  Write-Host "  HTTPS:   https://${ip}:$HttpsPort/d/1  (for Twitch)" -ForegroundColor Green
  Write-Host "           On each iPad first open http://${ip}:$Port/warroom-ca.cer, install it, then trust it in"
  Write-Host "           Settings > General > About > Certificate Trust Settings."
}
Write-Host "  Logs:    $log"
Write-Host ''
Write-Host '  Tip: give this server a DHCP reservation / static IP so the iPads never lose it.' -ForegroundColor DarkGray
