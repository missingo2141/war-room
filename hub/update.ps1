<#
  War Room Hub - update from GitHub.

  Downloads the latest copy of the repo named in update.json, copies the
  hub's code over this install (your data, photos and settings are not
  touched), then restarts the server. The iPads notice the new version
  and reload themselves.

  It runs:
    - from the admin page's "Update now" button
    - every night if you installed with -AutoUpdate
    - by hand:  powershell -ExecutionPolicy Bypass -File C:\WarRoom\update.ps1 [-Force]

  No git needed: it uses GitHub's zip download (public repos).
#>
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$Here = $PSScriptRoot
$Log = Join-Path $Here 'data\update.log'
function Log($m) { $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $m"; Add-Content -Path $Log -Value $line; Write-Host $line }

try {
  # Make sure the admin's "Update now" button has an on-demand task to start (runs as SYSTEM)
  if (-not (Get-ScheduledTask -TaskName 'WarRoomHub-UpdateNow' -ErrorAction SilentlyContinue)) {
    $a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$Here\update.ps1`" -Force"
    $pr = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    Register-ScheduledTask -TaskName 'WarRoomHub-UpdateNow' -Action $a -Principal $pr -Description 'War Room Hub: Update now (started from the admin)' -Force | Out-Null
    Log 'Registered the WarRoomHub-UpdateNow task for the admin button'
  }
  $conf = Get-Content (Join-Path $Here 'update.json') -Raw | ConvertFrom-Json
  $repo = $conf.repo; $branch = if ($conf.branch) { $conf.branch } else { 'main' }
  $port = if ($conf.port) { [int]$conf.port } else { 8080 }
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'
  $headers = @{ 'User-Agent' = 'war-room-hub' }

  # 1. Is there anything new?
  $latest = Invoke-RestMethod -Headers $headers "https://api.github.com/repos/$repo/commits/$branch"
  $current = $null
  $verFile = Join-Path $Here 'VERSION.json'
  if (Test-Path $verFile) { $current = (Get-Content $verFile -Raw | ConvertFrom-Json).sha }
  if (-not $Force -and $current -eq $latest.sha) { Log "Up to date ($($latest.sha.Substring(0,7)))."; exit 0 }
  Log "Updating $repo@$branch to $($latest.sha.Substring(0,7)): $(($latest.commit.message -split "`n")[0])"

  # 2. Download and unpack
  $tmp = Join-Path $env:TEMP ('warroom-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  $zip = Join-Path $tmp 'repo.zip'
  Invoke-WebRequest -UseBasicParsing -Headers $headers "https://codeload.github.com/$repo/zip/refs/heads/$branch" -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $hub = Get-ChildItem -Path $tmp -Directory -Recurse -Filter 'hub' | Where-Object { Test-Path (Join-Path $_.FullName 'server.js') } | Select-Object -First 1
  if (-not $hub) { throw "No hub\server.js found in $repo@$branch - has the hub folder been uploaded to GitHub?" }
  $src = $hub.FullName
  # Sanity check before touching anything
  if (-not (Test-Path (Join-Path $src 'public\display.js'))) { throw 'Downloaded copy looks incomplete; not updating.' }

  # 3. Copy code only (never data\, photos\, start.cmd or update.json)
  foreach ($f in 'server.js', 'package.json', 'README.md', 'CHANGELOG.md', 'update.ps1', 'install-windows.ps1', 'install.cmd') {
    $p = Join-Path $src $f
    if (Test-Path $p) { Copy-Item $p $Here -Force }
  }
  New-Item -ItemType Directory -Force -Path (Join-Path $Here 'public') | Out-Null
  Copy-Item (Join-Path $src 'public\*') (Join-Path $Here 'public') -Recurse -Force
  @{ sha = $latest.sha; date = $latest.commit.committer.date; message = (($latest.commit.message -split "`n")[0]); installed = (Get-Date).ToString('s') } |
    ConvertTo-Json | Set-Content -Path $verFile -Encoding UTF8
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

  # 4. Restart: stop node; the start.cmd loop brings it back within 3 seconds
  Log 'Files updated; restarting the server.'
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
  Log 'Done.'
} catch {
  Log "Update failed: $($_.Exception.Message)"
  exit 1
}
